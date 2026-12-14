import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, type Canvas, type DraftView } from "../lib/api.js";
import {
  publishProject,
  readMarker,
  saveMarker,
  sendDraftSelection,
  transferProject,
} from "../lib/draft-import.js";

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const project = (length: number) => {
  const entries = Array.from({ length }, (_, i) => ({
    path: `${i}.txt`,
    hash: String(i),
    body: new Blob(["x"]),
    size: 1,
  }));
  return {
    entries,
    manifest: entries.map(({ path, hash, size }) => ({ path, hash, size })),
    digest: "e".repeat(64),
  };
};
const marker = { id: "test-1", digest: "e".repeat(64) };
function options() {
  return {
    signal: new AbortController().signal,
    run: <T,>(fn: () => Promise<T>) => fn(),
    started: vi.fn(),
    update: vi.fn(),
  };
}
describe("import recovery", () => {
  it("rejects duplicate paths before staging or a legacy write", async () => {
    const file = new Blob(["abc"]);
    const selection = [
      { path: "a.txt", file },
      { path: "a.txt", file },
    ];
    const send = vi.spyOn(api, "importDraft");
    const put = vi.spyOn(api, "uploadDraftFile");
    for (const opts of [undefined, { ...options(), partThreshold: 1000 }]) {
      await expect(sendDraftSelection("id", selection, opts)).rejects.toMatchObject({
        code: "duplicate_path",
      });
    }
    expect(send).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
  it("stores just the safe destination and project fingerprint per account", () => {
    const extra = { ...marker, files: ["hidden.html"], uploadId: "di_secret", password: "secret" };
    saveMarker("one", extra);
    expect(readMarker("two")).toBeNull();
    expect(readMarker("one")).toEqual(marker);
    saveMarker("one", null);
    expect(readMarker("one")).toBeNull();
  });
  it("pauses after the last acknowledged batch and resumes against a new missing set", async () => {
    const p = project(130);
    const send = vi.spyOn(api, "importDraft");
    const begin = { uploadId: "secret", revision: 1, missingHashes: p.manifest.map((m) => m.hash) };
    const stop = new AbortController();
    send.mockResolvedValueOnce(begin).mockImplementationOnce(async () => {
      stop.abort();
      return { accepted: begin.missingHashes.slice(0, 128) };
    });
    const first = options();
    await expect(transferProject(p, marker, { ...first, signal: stop.signal })).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
    expect(first.update).toHaveBeenLastCalledWith({
      phase: "Uploading",
      bytes: 128,
      count: 128,
      total: 130,
    });
    const rest = begin.missingHashes.slice(128);
    send
      .mockResolvedValueOnce({ ...begin, missingHashes: rest })
      .mockResolvedValueOnce({ accepted: rest })
      .mockResolvedValueOnce({ added: 130 });
    vi.spyOn(api, "getDraft").mockResolvedValue({ files: p.manifest } as DraftView);
    await transferProject(p, { ...marker, revision: 1 }, options());
    expect(send.mock.calls[3]?.[1]).toMatchObject({
      action: "batch",
      blobs: [{ hash: "128" }, { hash: "129" }],
    });
  });
  it("pauses after confirmed parts and reuses them without double counting", async () => {
    const p = project(1);
    const file = p.entries[0];
    if (!file) throw new Error("Missing file");
    file.body = new Blob(["12345"]);
    file.size = 5;
    p.manifest = [{ hash: file.hash, size: 5, path: file.path }];
    const start = { uploadId: "session", revision: 1, missingHashes: [file.hash] };
    const send = vi
      .spyOn(api, "importDraft")
      .mockResolvedValueOnce(start)
      .mockResolvedValueOnce({ partBytes: 2, received: [0] });
    const stop = new AbortController();
    const write = vi.spyOn(api, "uploadPart").mockImplementationOnce(async () => {
      stop.abort();
      return { acceptedIndex: 1 };
    });
    const first = options();
    await expect(
      transferProject(p, marker, { ...first, partThreshold: 1, signal: stop.signal }),
    ).rejects.toThrow();
    expect(first.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ bytes: 4, total: 5, reused: 2 }),
    );
    expect(send).toHaveBeenCalledTimes(2);
    send
      .mockResolvedValueOnce({ ...start, uploadId: "next" })
      .mockResolvedValueOnce({ partBytes: 2, received: [0, 1] })
      .mockResolvedValue({});
    write.mockResolvedValue({ acceptedIndex: 2 });
    vi.spyOn(api, "getDraft").mockResolvedValue({ files: p.manifest } as DraftView);
    const second = options();
    await transferProject(p, marker, { ...second, partThreshold: 1 });
    expect(write.mock.calls.map((args) => [args[4], args[5].size])).toEqual([
      [1, 2],
      [2, 1],
    ]);
    expect(second.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: "Finishing", bytes: 5, reused: 4 }),
    );
  });

  it("keeps the original live precondition when a paused transfer is resumed", async () => {
    vi.stubGlobal("crypto", { subtle: { digest: async () => new Uint8Array(32).buffer } });
    const file = {
      path: "movie.mp4",
      body: { size: 2, arrayBuffer: async () => new ArrayBuffer(2) } as Blob,
    };
    const read = vi
      .spyOn(api, "getCanvas")
      .mockResolvedValueOnce({ publicationToken: "before" } as Canvas)
      .mockResolvedValue({ publicationToken: "later" } as Canvas);
    const stage = vi
      .spyOn(api, "stagePublication")
      .mockRejectedValueOnce(new ApiError("network_error", "Interrupted"))
      .mockRejectedValueOnce(new ApiError("PUBLICATION_CHANGED", "Newer version"));
    const finalize = vi.spyOn(api, "finishPublication");
    await expect(publishProject("cv", [file], options(), "me")).rejects.toThrow("Interrupted");
    await expect(publishProject("cv", [file], options(), "me")).rejects.toThrow("Newer version");
    expect(read).toHaveBeenCalledTimes(2);
    expect(stage.mock.calls[1]?.[1]).toMatchObject({ expectedPublicationToken: "before" });
    expect(finalize).not.toHaveBeenCalled();
  });

  it("reports the changed path when another writer edits after commit", async () => {
    const p = project(2);
    const send = vi
      .spyOn(api, "importDraft")
      .mockResolvedValueOnce({ uploadId: "session", revision: 1, missingHashes: [] })
      .mockResolvedValueOnce({ added: 2 });
    vi.spyOn(api, "getDraft").mockResolvedValue({ files: p.manifest.slice(0, 1) } as DraftView);
    await expect(transferProject(p, marker, options())).rejects.toMatchObject({
      code: "draft_changed",
      message: expect.stringContaining("1.txt"),
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("keeps a later deletion or edit intact when a commit reply was lost", async () => {
    const p = project(1);
    const send = vi
      .spyOn(api, "importDraft")
      .mockResolvedValue({ uploadId: "opaque", revision: 2, missingHashes: [] });
    vi.spyOn(api, "getDraft").mockResolvedValue({ files: [] } as unknown as DraftView);
    await expect(transferProject(p, { ...marker, revision: 1 }, options())).rejects.toThrow(
      /changed/,
    );
    expect(send).toHaveBeenCalledTimes(1);
  });
});
