import { afterEach, describe, expect, it, vi } from "vitest";
import { api, type DraftView } from "../lib/api.js";
import { readMarker, saveMarker, transferProject } from "../lib/draft-import.js";

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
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
