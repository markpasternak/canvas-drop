import { createHash, webcrypto } from "node:crypto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFileTransfer } from "../components/TransferStatus.js";
import type { Canvas } from "../lib/api.js";
import { api, type DraftView } from "../lib/api.js";
import {
  useArchiveCanvas,
  useUnarchiveCanvas,
  useUpdateCapabilities,
  useUpdateSettings,
  useUploadDraftFiles,
} from "../lib/mutations.js";
import { keys, useDraft } from "../lib/queries.js";

const CANVAS: Canvas = {
  id: "c1",
  slug: "quiet-otter",
  slugCustom: false,
  url: "http://x/c/quiet-otter",
  hasPreview: false,
  title: "Demo",
  description: null,
  access: "private",
  discoverability: "link_only",
  teamIds: [],
  shared: false,
  orgId: null,
  guestAiEnabled: false,
  guestAiCap: 0,
  sharedExpiresAt: null,
  hasPassword: false,
  spaFallback: false,
  previewMode: "auto",
  linkPreview: false,
  galleryListed: false,
  galleryTemplatable: false,
  tags: null,
  clonedFromCanvasId: null,
  backendEnabled: false,
  capabilities: { kv: true, files: true, ai: true, realtime: true, authoring: true },
  effective: {
    identity: false,
    kv: false,
    files: false,
    ai: false,
    realtime: false,
    authoring: false,
  },
  status: "active",
  publicationState: "draft",
  disabledReason: null,
  currentVersionId: null,
  viewCount: 0,
  lastViewedAt: null,
  createdAt: 0,
  updatedAt: 0,
};

afterEach(() => vi.restoreAllMocks());

function wrapper(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe("useUpdateSettings (optimistic)", () => {
  it("keeps Whole-org gallery and discoverability state coherent before and after success", async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const wholeOrg = { ...CANVAS, access: "whole_org" as const, shared: true };
    qc.setQueryData(keys.canvas("c1"), wholeOrg);
    let resolve: (canvas: Canvas) => void = () => {};
    vi.spyOn(api, "updateSettings").mockReturnValue(
      new Promise((res) => {
        resolve = res;
      }),
    );

    const { result } = renderHook(() => useUpdateSettings("c1"), { wrapper: wrapper(qc) });
    result.current.mutate({ galleryListed: true });

    await waitFor(() =>
      expect(qc.getQueryData<Canvas>(keys.canvas("c1"))).toMatchObject({
        discoverability: "listed",
        galleryListed: true,
      }),
    );
    resolve({ ...wholeOrg, discoverability: "listed", galleryListed: true });
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(qc.getQueryData<Canvas>(keys.canvas("c1"))).toMatchObject({
      discoverability: "listed",
      galleryListed: true,
    });
  });

  it("keeps the team grants and derives `shared` from the family when the rung changes (restricted access model)", async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const teamShared = {
      ...CANVAS,
      access: "team" as const,
      teamIds: ["t1"],
      shared: false,
      discoverability: "listed" as const,
    };
    qc.setQueryData(keys.canvas("c1"), teamShared);
    vi.spyOn(api, "updateSettings").mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useUpdateSettings("c1"), { wrapper: wrapper(qc) });
    result.current.mutate({ access: "whole_org" });
    await waitFor(() =>
      expect(qc.getQueryData<Canvas>(keys.canvas("c1"))).toMatchObject({
        access: "whole_org",
        shared: true,
        // Team grants live on the people-and-teams list: a rung change never clears them.
        teamIds: ["t1"],
      }),
    );

    result.current.mutate({ access: "private" });
    await waitFor(() =>
      expect(qc.getQueryData<Canvas>(keys.canvas("c1"))).toMatchObject({
        access: "private",
        shared: false,
        teamIds: ["t1"],
        // Off whole_org the listing policy is pinned to link_only.
        discoverability: "link_only",
      }),
    );
  });

  it("uses the target access when Whole-org and gallery listing change together", async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    qc.setQueryData(keys.canvas("c1"), CANVAS);
    vi.spyOn(api, "updateSettings").mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useUpdateSettings("c1"), { wrapper: wrapper(qc) });
    result.current.mutate({ access: "whole_org", galleryListed: true });

    await waitFor(() =>
      expect(qc.getQueryData<Canvas>(keys.canvas("c1"))).toMatchObject({
        access: "whole_org",
        discoverability: "listed",
        galleryListed: true,
      }),
    );
  });

  it("applies the toggle immediately then rolls back on error", async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    qc.setQueryData(keys.canvas("c1"), CANVAS);

    // A deferred rejection so the optimistic intermediate state is observable.
    let reject: (e: Error) => void = () => {};
    vi.spyOn(api, "updateSettings").mockReturnValue(
      new Promise((_res, rej) => {
        reject = rej;
      }),
    );

    const { result } = renderHook(() => useUpdateSettings("c1"), { wrapper: wrapper(qc) });
    result.current.mutate({ shared: true });

    // optimistic: cache flips to shared immediately (before the request settles)
    await waitFor(() => expect(qc.getQueryData<Canvas>(keys.canvas("c1"))?.shared).toBe(true));
    // now fail the request → rollback to the snapshot
    reject(new Error("boom"));
    await waitFor(() => expect(qc.getQueryData<Canvas>(keys.canvas("c1"))?.shared).toBe(false));
  });

  it("rapid overlapping toggles converge to the last intent (scope-serialized)", async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    qc.setQueryData(keys.canvas("c1"), CANVAS);
    // Echo the patch back as the server would; mutations for this canvas are
    // scope-serialized, so they can't snapshot each other's optimistic state.
    vi.spyOn(api, "updateSettings").mockImplementation(async (_id, patch) => ({
      ...CANVAS,
      ...patch,
    }));

    const { result } = renderHook(() => useUpdateSettings("c1"), { wrapper: wrapper(qc) });
    result.current.mutate({ shared: true });
    result.current.mutate({ shared: false });

    // The cache converges to the LAST intent (false), not a stale rollback.
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(qc.getQueryData<Canvas>(keys.canvas("c1"))?.shared).toBe(false));
  });
});

describe("useUpdateCapabilities (optimistic)", () => {
  const ON: Canvas = {
    ...CANVAS,
    backendEnabled: true,
    capabilities: { kv: true, files: true, ai: true, realtime: true, authoring: true },
    effective: { identity: true, kv: true, files: true, ai: true, realtime: true, authoring: true },
  };

  it("flips a feature flag + effective immediately, then rolls back on error", async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    qc.setQueryData(keys.canvas("c1"), ON);
    let reject: (e: Error) => void = () => {};
    vi.spyOn(api, "updateCapabilities").mockReturnValue(
      new Promise((_res, rej) => {
        reject = rej;
      }),
    );

    const { result } = renderHook(() => useUpdateCapabilities("c1"), { wrapper: wrapper(qc) });
    result.current.mutate({ kv: false });

    await waitFor(() => {
      const cv = qc.getQueryData<Canvas>(keys.canvas("c1"));
      expect(cv?.capabilities.kv).toBe(false);
      expect(cv?.effective.kv).toBe(false);
    });
    reject(new Error("boom"));
    await waitFor(() =>
      expect(qc.getQueryData<Canvas>(keys.canvas("c1"))?.capabilities.kv).toBe(true),
    );
  });

  it("never optimistically turns an operator-gated feature ON (adversarial regression)", async () => {
    // Backend on, AI flag stored ON but operator has globally disabled AI, so
    // effective.ai is false (the "disabled by administrator" state).
    const gated: Canvas = { ...ON, effective: { ...ON.effective, ai: false } };
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    qc.setQueryData(keys.canvas("c1"), gated);
    vi.spyOn(api, "updateCapabilities").mockReturnValue(new Promise(() => {})); // never settles

    const { result } = renderHook(() => useUpdateCapabilities("c1"), { wrapper: wrapper(qc) });
    // Toggle an UNRELATED feature; the operator-gated AI hint must not clear.
    result.current.mutate({ kv: false });

    await waitFor(() =>
      expect(qc.getQueryData<Canvas>(keys.canvas("c1"))?.effective.kv).toBe(false),
    );
    expect(qc.getQueryData<Canvas>(keys.canvas("c1"))?.effective.ai).toBe(false);
  });

  it("toggling an operator-gated feature ON does not optimistically show it effective", async () => {
    // AI flag stored OFF and operator-disabled (effective.ai false).
    const gated: Canvas = {
      ...ON,
      capabilities: { ...ON.capabilities, ai: false },
      effective: { ...ON.effective, ai: false },
    };
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    qc.setQueryData(keys.canvas("c1"), gated);
    vi.spyOn(api, "updateCapabilities").mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useUpdateCapabilities("c1"), { wrapper: wrapper(qc) });
    result.current.mutate({ ai: true });

    await waitFor(() =>
      expect(qc.getQueryData<Canvas>(keys.canvas("c1"))?.capabilities.ai).toBe(true),
    );
    // stored flag flips, but effective stays false until the server confirms the global
    expect(qc.getQueryData<Canvas>(keys.canvas("c1"))?.effective.ai).toBe(false);
  });
});

describe("useArchiveCanvas / useUnarchiveCanvas", () => {
  it("archive calls POST /archive and invalidates both the active and archive lists", async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    vi.spyOn(api, "archiveCanvas").mockResolvedValue({ ...CANVAS, status: "archived" });

    const { result } = renderHook(() => useArchiveCanvas("c1"), { wrapper: wrapper(qc) });
    result.current.mutate();

    await waitFor(() => expect(api.archiveCanvas).toHaveBeenCalledWith("c1"));
    // the canvas detail reflects the new status, and the canvas list is invalidated
    // (the `keys.canvases` prefix covers the active and `?scope=archived` views) so
    // the canvas visibly moves between them.
    await waitFor(() =>
      expect(qc.getQueryData<Canvas>(keys.canvas("c1"))?.status).toBe("archived"),
    );
    const invalidatedKeys = invalidate.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
    expect(invalidatedKeys).toContain(JSON.stringify(keys.canvases));
  });

  it("unarchive calls POST /unarchive and restores the active status", async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    vi.spyOn(api, "unarchiveCanvas").mockResolvedValue({ ...CANVAS, status: "active" });

    const { result } = renderHook(() => useUnarchiveCanvas("c1"), { wrapper: wrapper(qc) });
    result.current.mutate();

    await waitFor(() => expect(api.unarchiveCanvas).toHaveBeenCalledWith("c1"));
    await waitFor(() => expect(qc.getQueryData<Canvas>(keys.canvas("c1"))?.status).toBe("active"));
  });
});

describe("editor selections", () => {
  it("uses conditional PUTs on servers that predate replacement support", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    qc.setQueryData(keys.me, { id: "user", draftImports: true });
    const old = "a".repeat(64);
    const send = vi.spyOn(api, "importDraft");
    const put = vi.spyOn(api, "uploadDraftFile").mockResolvedValue({
      files: [],
      stale: false,
      dirty: true,
      updatedAt: 2,
      baseVersionId: null,
    });
    const { result } = renderHook(() => useUploadDraftFiles("c1", useFileTransfer().run), {
      wrapper: wrapper(qc),
    });
    await act(async () => {
      await result.current.mutateAsync([
        { path: "old.txt", file: new File(["abc"], "old.txt"), expectedHash: old },
        { path: "new.txt", file: new File(["def"], "new.txt"), expectedHash: "none" },
      ]);
    });
    expect(put.mock.calls.map((c) => c[3])).toEqual([old, "none"]);
    expect(send).not.toHaveBeenCalled();
  });
  it("checks all 100 small files with three writes and just one verified read", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    qc.setQueryData(keys.me, {
      id: "user",
      draftImports: true,
      resumableUploads: { maxFileBytes: 2048 },
    });
    const files = Array.from({ length: 100 }, (_, i) => {
      const bytes = new Uint8Array(1024).fill(i);
      const file = new File([bytes], `${i}.txt`);
      Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
      return {
        path: file.name,
        file,
        expectedHash: i === 0 ? "a".repeat(64) : "none",
        hash: createHash("sha256").update(bytes).digest("hex"),
      };
    });
    const saved: DraftView = {
      files: files.map(({ path, hash }) => ({ path, size: 1024, mime: "text/plain", hash })),
      stale: false,
      baseVersionId: null,
      updatedAt: 2,
      dirty: true,
    };
    qc.setQueryData(keys.draft("c1"), { ...saved, files: [], updatedAt: 1 });
    const hashes = files.map((f) => f.hash);
    const send = vi
      .spyOn(api, "importDraft")
      .mockResolvedValueOnce({ uploadId: "session", revision: 1, missingHashes: hashes })
      .mockResolvedValueOnce({ accepted: hashes })
      .mockResolvedValueOnce({ added: 100 });
    const get = vi.spyOn(api, "getDraft").mockResolvedValue(saved);
    const put = vi.spyOn(api, "uploadDraftFile");
    const { result } = renderHook(
      () => {
        useDraft("c1");
        return useUploadDraftFiles("c1", useFileTransfer().run);
      },
      { wrapper: wrapper(qc) },
    );
    await act(async () => {
      await result.current.mutateAsync(files);
    });
    expect(send.mock.calls.map((c) => c[1].action)).toEqual(["begin", "batch", "commit"]);
    expect(send.mock.calls[2]?.[1]).toMatchObject({
      replacements: [{ path: "0.txt", hash: "a".repeat(64) }],
    });
    expect(get).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
    expect(qc.getQueryData(keys.draft("c1"))).toEqual(saved);
  });
});
