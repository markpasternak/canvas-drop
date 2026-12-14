import { useMutation, useQueryClient } from "@tanstack/react-query";
import { canvasRelativePaths, folderFormFromFiles } from "../components/DeployFiles.js";
import type { RunTransfer } from "../components/TransferStatus.js";
import {
  api,
  type Canvas,
  type CanvasCapabilitiesPatch,
  type CanvasSettings,
  type ConnectionProfileInput,
  type DraftView,
  isRestrictedRung,
  type Me,
} from "./api.js";
import { DEFAULT_UPLOAD_ARCHIVE_LIMITS } from "./canvas-archive.js";
import {
  publishProject,
  sendDraftFile,
  sendDraftSelection,
  uploadOptions,
} from "./draft-import.js";
import { checkPaths } from "./project-inspection.js";
import { keys } from "./queries.js";

/**
 * Settings update — OPTIMISTIC (reversible toggles). Snapshots the canvas, applies
 * the patch to the cache immediately, and rolls back on error. Password is a patch
 * field too, but the Settings UI awaits it (KTD-5) — optimism here is safe because
 * we never echo the password, only flip `hasPassword`.
 */
/** Transfer ownership to an editor (editor-roles plan, U7). The response carries the
 *  canvas as the caller now sees it (`role: "editor"`); lists refetch for both parties. */
export function useTransferCanvas(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (toUserId: string) => api.transferCanvas(id, toUserId),
    onSuccess: (r) => {
      qc.setQueryData(keys.canvas(id), r.canvas);
      qc.invalidateQueries({ queryKey: keys.canvases });
    },
  });
}

export function useUpdateSettings(id: string) {
  const qc = useQueryClient();
  return useMutation({
    // Serialize settings mutations for this canvas (TanStack `scope`) so rapid
    // overlapping toggles can't snapshot each other's optimistic state and roll
    // back to a stale value — each runs against the prior one's settled cache.
    scope: { id: `settings-${id}` },
    mutationFn: (patch: CanvasSettings) => api.updateSettings(id, patch),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: keys.canvas(id) });
      const prev = qc.getQueryData<Canvas>(keys.canvas(id));
      if (prev) {
        const optimistic: Canvas = { ...prev };
        if (patch.title !== undefined) optimistic.title = patch.title;
        if (patch.description !== undefined) optimistic.description = patch.description;
        if (patch.tags !== undefined) optimistic.tags = patch.tags;
        if (patch.shared !== undefined) optimistic.shared = patch.shared;
        if (patch.discoverability !== undefined) optimistic.discoverability = patch.discoverability;
        if (patch.sharedExpiresAt !== undefined) optimistic.sharedExpiresAt = patch.sharedExpiresAt;
        if (patch.spaFallback !== undefined) optimistic.spaFallback = patch.spaFallback;
        if (patch.previewMode !== undefined) optimistic.previewMode = patch.previewMode;
        if (patch.linkPreview !== undefined) optimistic.linkPreview = patch.linkPreview;
        if (patch.galleryListed !== undefined) optimistic.galleryListed = patch.galleryListed;
        if (patch.galleryTemplatable !== undefined)
          optimistic.galleryTemplatable = patch.galleryTemplatable;
        if (patch.guestAiEnabled !== undefined) optimistic.guestAiEnabled = patch.guestAiEnabled;
        if (patch.guestAiCap !== undefined) optimistic.guestAiCap = patch.guestAiCap;
        if (patch.access !== undefined) {
          optimistic.access = patch.access;
          // `shared` is the derived "open beyond the people-and-teams list" boolean (the two
          // wide rungs); keep it in lockstep so the rung and the legacy chip don't flicker
          // apart while the write is in flight. Team grants live on the list and survive
          // every rung change (restricted access model), so `teamIds` is left alone.
          optimistic.shared = !isRestrictedRung(patch.access);
          if (patch.access !== "whole_org") optimistic.discoverability = "link_only";
        }
        if (patch.galleryListed === true && optimistic.access === "whole_org") {
          optimistic.discoverability = "listed";
        }
        // A team grant change (access stays 'team', teams added/removed).
        if (patch.teamIds !== undefined) optimistic.teamIds = patch.teamIds;
        if (patch.password !== undefined) optimistic.hasPassword = patch.password !== null;
        qc.setQueryData(keys.canvas(id), optimistic);
      }
      return { prev };
    },
    onError: (_err, _patch, ctx) => {
      if (ctx?.prev) qc.setQueryData(keys.canvas(id), ctx.prev);
    },
    onSuccess: (canvas) => {
      qc.setQueryData(keys.canvas(id), canvas);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: keys.canvas(id) });
      qc.invalidateQueries({ queryKey: keys.canvases });
      // Access/discoverability changes move the canvas in/out of others' Shared view
      // (the `keys.canvases` prefix above already covers these keys, but be explicit).
      qc.invalidateQueries({ queryKey: ["canvases", "shared"] });
    },
  });
}

/**
 * Custom preview image (plan 004). Uploading pins an owner-chosen cover
 * (previewMode="custom") that publishes never overwrite; clearing reverts to
 * "auto". Both return the updated canvas, so we seed the cache and invalidate the
 * preview-backed surfaces (the cover URL is cache-busted by `updatedAt`).
 */
export function useUploadPreview(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ image, contentType }: { image: ArrayBuffer; contentType: string }) =>
      api.uploadPreview(id, image, contentType),
    onSuccess: (canvas) => {
      qc.setQueryData(keys.canvas(id), canvas);
      qc.invalidateQueries({ queryKey: keys.canvas(id) });
      qc.invalidateQueries({ queryKey: keys.canvases });
    },
  });
}

export function useKeepScreenshotCover(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.keepScreenshotCover(id),
    onSuccess: (canvas) => {
      qc.setQueryData(keys.canvas(id), canvas);
      qc.invalidateQueries({ queryKey: keys.canvas(id) });
      qc.invalidateQueries({ queryKey: keys.canvases });
    },
  });
}

export function useClearPreview(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.clearPreview(id),
    onSuccess: (canvas) => {
      qc.setQueryData(keys.canvas(id), canvas);
      qc.invalidateQueries({ queryKey: keys.canvas(id) });
      qc.invalidateQueries({ queryKey: keys.canvases });
    },
  });
}

/**
 * Clone a canvas into a new one owned by the caller (plan 002). The source id is
 * the mutation variable (an own-canvas id or a gallery item's id), so one hook
 * serves every clone affordance. On success the caller navigates to the new
 * canvas's editor; we invalidate the canvases list so it shows up there too.
 */
export function useCloneCanvas() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sourceId: string) => api.cloneCanvas(sourceId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.canvases });
    },
  });
}

/**
 * Capability update (plan 006) — OPTIMISTIC, mirroring useUpdateSettings. Applies
 * the master/feature flags to the cached `capabilities`/`backendEnabled` and
 * recomputes `effective` so disabled-feature hints update without a round-trip.
 * The server is authoritative; onSettled re-syncs (e.g. operator-global gating).
 */
export function useUpdateCapabilities(id: string) {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: `capabilities-${id}` },
    mutationFn: (patch: CanvasCapabilitiesPatch) => api.updateCapabilities(id, patch),
    onSuccess: (data) => {
      qc.setQueryData(keys.canvas(id), data);
    },
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: keys.canvas(id) });
      const prev = qc.getQueryData<Canvas>(keys.canvas(id));
      if (prev) {
        const backendEnabled = patch.backendEnabled ?? prev.backendEnabled;
        const capabilities = {
          kv: patch.kv ?? prev.capabilities.kv,
          files: patch.files ?? prev.capabilities.files,
          ai: patch.ai ?? prev.capabilities.ai,
          realtime: patch.realtime ?? prev.capabilities.realtime,
          authoring: patch.authoring ?? prev.capabilities.authoring,
        };
        // Optimistic `effective`: kv/files have no operator global, so backend &&
        // flag is authoritative. ai/realtime are ALSO gated by an operator global
        // the browser can't see, so we NEVER optimistically turn them ON — we cap
        // at the prior effective state and let onSettled confirm any upward
        // transition. This keeps the "disabled by administrator" hint from briefly
        // clearing when a globally-disabled feature is toggled on (the server
        // remains authoritative either way).
        const localOn = (feature: keyof typeof capabilities) =>
          backendEnabled && capabilities[feature];
        const optimistic: Canvas = {
          ...prev,
          backendEnabled,
          aiAudience: patch.aiAudience ?? prev.aiAudience,
          connectionsAudience: patch.connectionsAudience ?? prev.connectionsAudience,
          authoringAudience: patch.authoringAudience ?? prev.authoringAudience,
          capabilities,
          effective: {
            identity: backendEnabled,
            kv: localOn("kv"),
            files: localOn("files"),
            ai: localOn("ai") && prev.effective.ai,
            realtime: localOn("realtime") && prev.effective.realtime,
            // authoring is operator-gated like ai/realtime — never optimistically ON.
            authoring: localOn("authoring") && prev.effective.authoring,
          },
        };
        qc.setQueryData(keys.canvas(id), optimistic);
      }
      return { prev };
    },
    onError: (_err, _patch, ctx) => {
      if (ctx?.prev) qc.setQueryData(keys.canvas(id), ctx.prev);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: keys.canvas(id) });
      qc.invalidateQueries({ queryKey: keys.canvases });
    },
  });
}

/** A new deploy to an existing canvas, by method. ZIP/folder report upload
 *  progress (0–1); paste is a small JSON request. */
export type DeployInput =
  | { kind: "paste"; html: string }
  | { kind: "folder"; files: File[] }
  | { kind: "zip"; file: File };

/** Deploy a new version to an existing canvas — await + invalidate (changes the
 *  live canvas and adds to its version history). */
export function useDeploy(
  id: string,
  transfer: RunTransfer,
  onProgress?: (fraction: number) => void,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: DeployInput) => {
      switch (input.kind) {
        case "paste":
          return api.deployPaste(id, input.html);
        case "folder":
          return transfer(input.files, async (controls) => {
            if (!controls)
              return api.deployFolder(id, folderFormFromFiles(input.files), onProgress);
            const me = qc.getQueryData<Me>(keys.me);
            const limits = me?.deployLimits ?? DEFAULT_UPLOAD_ARCHIVE_LIMITS;
            const paths = canvasRelativePaths(input.files);
            const files = checkPaths(
              input.files.map((body, i) => ({ path: paths[i] ?? body.name, body })),
              {
                ...limits,
                maxFileBytes: me?.resumableUploads?.maxFileBytes ?? limits.maxFileBytes,
              },
            );
            if (!me) throw new Error("Refresh your session before publishing.");
            return publishProject(id, files, uploadOptions(controls), me.id);
          });
        case "zip":
          return api.deployZip(id, await input.file.arrayBuffer(), onProgress);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.canvas(id) });
      qc.invalidateQueries({ queryKey: keys.versions(id) });
      qc.invalidateQueries({ queryKey: keys.canvases });
    },
  });
}

/** Rollback — await + invalidate (not optimistic; changes the live canvas). */
export function useRollback(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: number) => api.rollback(id, version),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.canvas(id) });
      qc.invalidateQueries({ queryKey: keys.versions(id) });
      qc.invalidateQueries({ queryKey: keys.canvases });
    },
  });
}

// --- In-browser editor / draft (M5) ---

/** Save a draft file (autosaved by the editor). Updates the draft cache in place. */
export function useSaveDraftFile(id: string) {
  const qc = useQueryClient();
  return useMutation({
    // Serialize draft writes for this canvas so overlapping autosaves settle in order.
    scope: { id: `draft-${id}` },
    mutationFn: (input: { path: string; content: string; expectedHash?: string }) => {
      const me = qc.getQueryData<Me>(keys.me);
      if (me?.resumableUploads && me.deployLimits && globalThis.crypto?.subtle) {
        const file = new Blob([input.content]);
        if (
          file.size > me.deployLimits.maxFileBytes &&
          file.size <= me.resumableUploads.maxFileBytes
        )
          return sendDraftFile(
            id,
            { ...input, file },
            {
              signal: AbortSignal.timeout(60000),
              update: () => {},
              partThreshold: me.deployLimits.maxFileBytes,
            },
          );
      }
      return api.putDraftFile(id, input.path, input.content, { expectedHash: input.expectedHash });
    },
    onSuccess: (draft, input) => {
      qc.setQueryData(keys.draft(id), draft);
      // Write the saved content through to the per-file cache: a stale entry would
      // re-seed the editor with pre-edit content on file switch, and the next
      // autosave would clobber the edits that were just saved.
      qc.setQueryData(
        keys.draftRevision(id, input.path, draft.files.find((f) => f.path === input.path)?.hash),
        input.content,
      );
    },
  });
}

/**
 * Create a new empty draft file ("Add a file"). Distinct from useSaveDraftFile: it
 * uses the create-only endpoint, so adding a path that already exists fails with
 * PATH_EXISTS rather than truncating the existing file.
 */
export function useCreateDraftFile(id: string) {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: `draft-${id}` },
    mutationFn: (path: string) => api.createDraftFile(id, path),
    onSuccess: (draft: DraftView) => qc.setQueryData(keys.draft(id), draft),
  });
}

/** Replace/upload a single draft file with raw bytes (binary-safe). */
export function useUploadDraftFile(id: string, transfer: RunTransfer) {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: `draft-${id}` },
    mutationFn: (input: { path: string; file: Blob; expectedHash?: string }) =>
      transfer([input.file], (controls) => sendDraftFile(id, input, controls)),
    onSuccess: (draft: DraftView, input) => {
      qc.setQueryData(keys.draft(id), draft);
      qc.removeQueries({ queryKey: keys.draftFile(id, input.path) });
    },
  });
}

/**
 * Selections commit together against the observed hashes. Legacy writes are sequential:
 * each draft write is a full-manifest overwrite server-side, so parallel uploads
 * would race and lose entries. Reuse the verified readback to avoid another GET.
 */
export function useUploadDraftFiles(id: string, transfer: RunTransfer) {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: `draft-${id}` },
    mutationFn: async (files: Array<{ path: string; file: Blob; expectedHash?: string }>) => {
      return transfer(
        files.map((f) => f.file),
        (controls) => sendDraftSelection(id, files, controls),
        "draft",
      );
    },
    onSettled: async (draft, _err, files) => {
      for (const f of files) qc.removeQueries({ queryKey: keys.draftFile(id, f.path) });
      const queryKey = keys.draft(id);
      // An interrupted legacy import can have saved a prefix. An uncertain
      // commit must also reconcile with the server before publishing.
      if (!draft) return qc.invalidateQueries({ queryKey });
      await qc.cancelQueries({ queryKey, exact: true }, { revert: false });
      qc.setQueryData<DraftView>(queryKey, (current) =>
        current && current.updatedAt > draft.updatedAt ? current : draft,
      );
    },
  });
}

/** Delete a draft file. */
export function useDeleteDraftFile(id: string) {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: `draft-${id}` },
    mutationFn: (input: { path: string; expectedHash?: string }) =>
      api.deleteDraftFile(id, input.path, input.expectedHash),
    onSuccess: (draft: DraftView, input) => {
      qc.setQueryData(keys.draft(id), draft);
      qc.removeQueries({ queryKey: keys.draftFile(id, input.path) });
    },
  });
}

/** Rename/move a draft file. */
export function useRenameDraftFile(id: string) {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: `draft-${id}` },
    mutationFn: (input: { from: string; to: string; expectedHash?: string }) =>
      api.renameDraftFile(id, input.from, input.to, input.expectedHash),
    onSuccess: (draft: DraftView, input) => {
      qc.setQueryData(keys.draft(id), draft);
      // Carry the old path's cached content to the new path so re-opening the
      // renamed file doesn't refetch (or worse, show another file's stale entry).
      const hash = draft.files.find((f) => f.path === input.to)?.hash;
      const cached = qc.getQueryData<string>(keys.draftRevision(id, input.from, hash));
      qc.removeQueries({ queryKey: keys.draftFile(id, input.from) });
      if (cached !== undefined) qc.setQueryData(keys.draftRevision(id, input.to, hash), cached);
    },
  });
}

/** Publish the draft as a new live version — invalidates the canvas, versions, and draft. */
export function usePublishDraft(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (review: { revision: number; token?: string; canvasRevision: number }) =>
      api.publishDraft(id, review),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.canvas(id) });
      qc.invalidateQueries({ queryKey: keys.versions(id) });
      qc.invalidateQueries({ queryKey: keys.canvases });
      qc.invalidateQueries({ queryKey: keys.draft(id) });
    },
  });
}

/** Restore a published version into the draft — replaces the draft cache. */
export function useRestoreToDraft(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: number) => api.restoreToDraft(id, version),
    onSuccess: (draft: DraftView) => {
      qc.setQueryData(keys.draft(id), draft);
      // Every draft file's content may have changed — drop the per-file content
      // cache wholesale so the editor can't show (and then re-save) pre-restore text.
      qc.removeQueries({ queryKey: keys.draftFiles(id) });
      // A restore changes which version the draft mirrors — refresh the Versions
      // tab (count / current pointer / dirty-state guard), mirroring useUnpublishCanvas.
      qc.invalidateQueries({ queryKey: keys.versions(id) });
    },
  });
}

/** Regenerate slug — await. Pass a slug for a custom one (or an own alias to promote it),
 *  omit for random; `keepOldAsAlias` keeps the old URL redirecting, otherwise it dies. */
export function useRegenerateSlug(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (opts: { slug?: string; keepOldAsAlias?: boolean }) => api.regenerateSlug(id, opts),
    onSuccess: (canvas) => {
      qc.setQueryData(keys.canvas(id), canvas);
      qc.invalidateQueries({ queryKey: keys.canvases });
      qc.invalidateQueries({ queryKey: keys.aliases(id) });
    },
  });
}

/** Add a slug alias (plan 2026-10-30-1815) — await; the response is the new alias list. */
export function useAddAlias(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) => api.addAlias(id, slug),
    onSuccess: (data) => qc.setQueryData(keys.aliases(id), data),
  });
}

/** Remove a slug alias — await; its URL stops working immediately. */
export function useRemoveAlias(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) => api.removeAlias(id, slug),
    onSuccess: (data) => qc.setQueryData(keys.aliases(id), data),
  });
}

/** Regenerate key — await; returns the new key once. */
export function useRegenerateKey(id: string) {
  return useMutation({ mutationFn: () => api.regenerateKey(id) });
}

/** Delete — await; removes from the list. */
export function useDeleteCanvas(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.deleteCanvas(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.canvases });
    },
  });
}

/** Invalidate every surface a lifecycle change moves a canvas between: the canvas
 *  detail and the canvas list (the `keys.canvases` prefix covers every parameterized
 *  list key, including the `?scope=archived` view). */
function invalidateLifecycle(qc: ReturnType<typeof useQueryClient>, id: string) {
  qc.invalidateQueries({ queryKey: keys.canvas(id) });
  qc.invalidateQueries({ queryKey: keys.canvases });
}

/** Archive — await; takes the canvas offline and moves it to the Archive view. */
export function useArchiveCanvas(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.archiveCanvas(id),
    onSuccess: (canvas) => {
      qc.setQueryData(keys.canvas(id), canvas);
      invalidateLifecycle(qc, id);
    },
  });
}

/** Unpublish — await; takes a Published canvas back to Draft (offline + de-listed).
 *  Invalidates versions too: the current pointer is cleared. */
export function useUnpublishCanvas(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.unpublishCanvas(id),
    onSuccess: (canvas) => {
      qc.setQueryData(keys.canvas(id), canvas);
      qc.invalidateQueries({ queryKey: keys.versions(id) });
      invalidateLifecycle(qc, id);
    },
  });
}

/** Unarchive — await; restores the canvas to active and back into the main list. */
export function useUnarchiveCanvas(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.unarchiveCanvas(id),
    onSuccess: (canvas) => {
      qc.setQueryData(keys.canvas(id), canvas);
      invalidateLifecycle(qc, id);
    },
  });
}

/** Outcome of a bulk lifecycle op: the ids that settled each way, so the caller
 *  can report "Archived 4 · 1 failed" and keep any failures selected. */
export interface BulkResult {
  succeeded: string[];
  failed: string[];
}

/** Run one per-canvas lifecycle call across many ids. The page only ever shows a
 *  single page of canvases, so the fan-out is small and bounded; allSettled lets a
 *  single failure (e.g. a canvas changed state in another tab) not sink the batch.
 *  Reuses the same endpoints as the single-row actions — no batch API or new MCP
 *  tool, so agent-native parity holds (an agent loops the existing per-id tool). */
function useBulkLifecycle(op: (id: string) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (ids: string[]): Promise<BulkResult> => {
      const settled = await Promise.allSettled(ids.map((id) => op(id)));
      const succeeded: string[] = [];
      const failed: string[] = [];
      settled.forEach((result, index) => {
        const id = ids[index];
        if (id === undefined) return;
        (result.status === "fulfilled" ? succeeded : failed).push(id);
      });
      return { succeeded, failed };
    },
    // A bulk op can move every selected canvas between lifecycle views — invalidate
    // the whole list prefix (covers the active + archived parameterized keys).
    onSettled: () => qc.invalidateQueries({ queryKey: keys.canvases }),
  });
}

/** Bulk archive selected canvases (Your-canvases active view). */
export function useBulkArchive() {
  return useBulkLifecycle((id) => api.archiveCanvas(id));
}

/** Bulk unarchive selected canvases (Your-canvases archived view). */
export function useBulkUnarchive() {
  return useBulkLifecycle((id) => api.unarchiveCanvas(id));
}

/** Bulk delete selected canvases (recoverable for 30 days, then purged). */
export function useBulkDelete() {
  return useBulkLifecycle((id) => api.deleteCanvas(id));
}

// --- Admin (§6.10, M7). Confirm-and-await (not optimistic) — takedown/restore
//     are consequential. Each invalidates the admin list + overview. ---

function invalidateAdmin(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["admin"] });
}

export function useCreateConnection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ConnectionProfileInput) => api.admin.createConnection(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.adminConnections }),
  });
}

export function useUpdateConnection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: string;
      input: Omit<Partial<ConnectionProfileInput>, "key">;
    }) => api.admin.updateConnection(id, input),
    onSuccess: (_connection, { id }) => {
      qc.invalidateQueries({ queryKey: keys.adminConnections });
      qc.invalidateQueries({ queryKey: keys.adminConnectionCanvases(id) });
      qc.invalidateQueries({ queryKey: ["canvas"] });
    },
  });
}

export function useDeleteConnection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, affectedCanvasCount }: { id: string; affectedCanvasCount: number }) =>
      api.admin.deleteConnection(id, affectedCanvasCount),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.adminConnections });
      qc.invalidateQueries({ queryKey: ["canvas"] });
    },
  });
}

export function useAttachConnection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, canvasId }: { id: string; canvasId: string }) =>
      api.admin.attachConnection(id, canvasId),
    onSuccess: (_result, { id, canvasId }) => {
      qc.invalidateQueries({ queryKey: keys.adminConnections });
      qc.invalidateQueries({ queryKey: keys.adminConnectionCanvases(id) });
      qc.invalidateQueries({ queryKey: keys.adminCanvasConnections(canvasId) });
      qc.invalidateQueries({ queryKey: keys.canvasConnections(canvasId) });
    },
  });
}

export function useDetachConnection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, canvasId }: { id: string; canvasId: string }) =>
      api.admin.detachConnection(id, canvasId),
    onSuccess: (_result, { id, canvasId }) => {
      qc.invalidateQueries({ queryKey: keys.adminConnections });
      qc.invalidateQueries({ queryKey: keys.adminConnectionCanvases(id) });
      qc.invalidateQueries({ queryKey: keys.adminCanvasConnections(canvasId) });
      qc.invalidateQueries({ queryKey: keys.canvasConnections(canvasId) });
    },
  });
}

export function usePublicConnectionPolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      canvasId,
      policy,
    }: {
      id: string;
      canvasId: string;
      policy: import("./api.js").PublicConnectionPolicy | null;
    }) => api.admin.setPublicConnectionPolicy(id, canvasId, policy),
    onSuccess: (_result, { id, canvasId }) => {
      qc.invalidateQueries({ queryKey: keys.adminConnectionCanvases(id) });
      qc.invalidateQueries({ queryKey: keys.adminCanvasConnections(canvasId) });
      qc.invalidateQueries({ queryKey: keys.canvasConnections(canvasId) });
    },
  });
}

export function useAdminDisableCanvas() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api.admin.disableCanvas(id, reason),
    onSuccess: () => invalidateAdmin(qc),
  });
}

export function useAdminReassignOwner() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, toUserId, reason }: { id: string; toUserId: string; reason: string }) =>
      api.admin.reassignOwner(id, { toUserId, reason }),
    onSuccess: () => invalidateAdmin(qc),
  });
}

export function useAdminEnableCanvas() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.admin.enableCanvas(id),
    onSuccess: () => invalidateAdmin(qc),
  });
}

export function useAdminRestoreCanvas() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.admin.restoreCanvas(id),
    onSuccess: () => invalidateAdmin(qc),
  });
}

/** Set/unset the admin-curated `galleryFeatured` flag (KTD3). Admin-only on the
 *  server; await-then-invalidate so the table + overview reflect the new state. */
export function useSetFeatured() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, featured }: { id: string; featured: boolean }) =>
      api.admin.setFeatured(id, featured),
    onSuccess: async () => {
      // Await both invalidations so the refetch is queued before the mutation's
      // loading state clears (the table + gallery resolve to fresh data, not stale).
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["admin"] }),
        // The featured flag drives the gallery's Featured row + `?sort=featured` — an
        // open gallery must reflect the change, so invalidate that tree too (the
        // ["gallery"] prefix covers every parameterized gallery query + the facets).
        qc.invalidateQueries({ queryKey: ["gallery"] }),
      ]);
    },
  });
}

// --- Admin user management (plan 006). Block/unblock + promote/demote; each
//     invalidates the admin tree (the user list + overview counts). The server
//     enforces self-protection + last-admin guards — the UI just surfaces them. ---

export function useAdminBlockUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, blocked }: { id: string; blocked: boolean }) =>
      blocked ? api.admin.blockUser(id) : api.admin.unblockUser(id),
    onSuccess: () => invalidateAdmin(qc),
  });
}

export function useAdminPromoteUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, admin }: { id: string; admin: boolean }) =>
      admin ? api.admin.promoteUser(id) : api.admin.demoteUser(id),
    onSuccess: () => invalidateAdmin(qc),
  });
}

/** Restore/revoke the per-user publish-public capability. Revoking sweeps the owner's
 *  public_link canvases back to private, so invalidate the canvas lists too — not
 *  just the admin views — or an owner's open list/detail shows a stale rung. */
export function useAdminPublishPublic() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, allowed }: { id: string; allowed: boolean }) =>
      allowed ? api.admin.grantPublic(id) : api.admin.revokePublic(id),
    onSuccess: () => {
      invalidateAdmin(qc);
      // The revoke sweep flips canvases to private — invalidate BOTH the list
      // (['canvases']) and every canvas detail (['canvas', id]) so an owner with a
      // detail tab open doesn't keep rendering a stale "Public" rung.
      qc.invalidateQueries({ queryKey: keys.canvases });
      qc.invalidateQueries({ queryKey: ["canvas"] });
    },
  });
}

/** Add an individual sign-in allowlist email (D14 supplement to env domains). */
export function useAddAllowedEmail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (email: string) => api.admin.addAllowedEmail(email),
    onSuccess: () => {
      invalidateAdmin(qc);
      qc.invalidateQueries({ queryKey: keys.adminAllowedEmails });
    },
  });
}

/** Remove an individual sign-in allowlist email. */
export function useRemoveAllowedEmail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.admin.removeAllowedEmail(id),
    onSuccess: () => {
      invalidateAdmin(qc);
      qc.invalidateQueries({ queryKey: keys.adminAllowedEmails });
    },
  });
}

/** Cancel an unconsumed pending delegated grant from the People directory. */
export function useCancelPendingInvitation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.admin.cancelPendingInvitation(id),
    onSuccess: () => {
      invalidateAdmin(qc);
      qc.invalidateQueries({ queryKey: keys.canvases });
      qc.invalidateQueries({ queryKey: keys.teams });
    },
  });
}

// --- Teams (plan 003 P2). Self-serve CRUD + roster. Each await-then-invalidate;
//     the server is the single authz layer (creator-or-admin for rename/delete,
//     same-org for add-member), so the UI just surfaces its denials. ---

/** Create a team in an org the caller belongs to. */
export function useCreateTeam() {
  const qc = useQueryClient();
  return useMutation({
    // `orgId` null = a personal team (plan 003 U6); an org id attaches it to that org.
    mutationFn: ({ orgId, name }: { orgId: string | null; name: string }) =>
      api.teams.create(orgId, name),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.teams }),
  });
}

/** Rename a team (creator or admin). */
export function useRenameTeam() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api.teams.rename(id, name),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.teams }),
  });
}

/** Delete a team (creator or admin). Sweeps its memberships + canvas grants server-side,
 *  so a team canvas may leave Shared too. */
export function useDeleteTeam() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.teams.remove(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.teams });
      qc.invalidateQueries({ queryKey: ["canvases", "shared"] });
    },
  });
}

/** Add an org member to a team by email. Invalidates that team's roster + the list
 *  (membership counts / `mine` flags can change for the actor when they join). */
export function useAddTeamMember(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (email: string) => api.teams.addMember(id, email),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.teamMembers(id) });
      qc.invalidateQueries({ queryKey: keys.teams });
      qc.invalidateQueries({ queryKey: ["canvases", "shared"] });
    },
  });
}

/** Remove a member (or leave, when userId is the caller). Leaving can change which
 *  team canvases the caller still reaches, so refresh Shared. */
export function useRemoveTeamMember(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.teams.removeMember(id, userId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.teamMembers(id) });
      qc.invalidateQueries({ queryKey: keys.teams });
      qc.invalidateQueries({ queryKey: ["canvases", "shared"] });
    },
  });
}

/** Cancel a pending team invite (self-serve mirror of the add). Refreshes the roster;
 *  the person never had access, so Shared/teams lists are unaffected. */
export function useCancelTeamInvite(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (inviteId: string) => api.teams.cancelPending(id, inviteId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.teamMembers(id) });
    },
  });
}

/** Set or clear (value === null) a DB override for an editable config setting. */
/** Email templates (plan 003 phase 3): override one template's subject/HTML/text, or reset
 *  it to the seeded default. Both refetch the templates list so the editor reflects the
 *  new `overridden` state. */
export function useAdminSetEmailTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      key,
      body,
    }: {
      key: string;
      body: { subject: string; bodyHtml: string; bodyText: string };
    }) => api.admin.setEmailTemplate(key, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.adminEmailTemplates }),
  });
}

export function useAdminResetEmailTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (key: string) => api.admin.resetEmailTemplate(key),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.adminEmailTemplates }),
  });
}

export function useAdminSetConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      key,
      value,
    }: {
      key: string;
      value: string | number | boolean | string[] | null;
    }) => (value === null ? api.admin.clearConfig(key) : api.admin.setConfig(key, value)),
    // The effective AI key/models also feed the capabilities view; refresh broadly.
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin"] });
      // Re-resolve /api/me so a design-skin Save/Clear converges the live <html data-skin> to
      // the effective value: Clear has no concrete value to commit eagerly, and any open
      // session reconciles on its next me refetch. SkinSync re-applies it + refreshes the cache.
      qc.invalidateQueries({ queryKey: keys.me });
    },
  });
}
