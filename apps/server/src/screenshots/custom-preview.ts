import type { Canvas } from "@canvas-drop/shared/db";
import { SCREENSHOT_RENDITIONS, screenshotKey } from "../canvas/storage-keys.js";
import type { CanvasesRepository } from "../db/repositories/canvases.js";
import type { StorageDriver } from "../storage/driver.js";
import type { CaptureResult } from "./capture.js";
import { previewVisible } from "./preview-ids.js";

/** The supported deployment has one process. Serialize the final cover writes,
 *  settings changes and gated reads for one canvas only. Rendering and encoding
 *  happen outside this section. A failed operation must never poison the next. */
const pending = new Map<string, Promise<void>>();
export async function withPreviewLock<T>(id: string, task: () => Promise<T>): Promise<T> {
  const operation = (pending.get(id) ?? Promise.resolve()).then(task);
  const settled = operation.then(
    () => {},
    () => {},
  );
  pending.set(id, settled);
  try {
    return await operation;
  } finally {
    if (pending.get(id) === settled) pending.delete(id);
  }
}

type PreviewDeps = {
  canvases: Pick<CanvasesRepository, "findById" | "updateSettings">;
  storage: StorageDriver;
};

export function uploadCover(deps: PreviewDeps, id: string, renditions: CaptureResult) {
  return withPreviewLock(id, async () => {
    for (const rendition of SCREENSHOT_RENDITIONS) {
      await deps.storage.put(screenshotKey(id, rendition), renditions[rendition], {
        contentType: "image/webp",
      });
    }
    return deps.canvases.updateSettings(id, { previewMode: "custom" });
  });
}

/** Read the mode under the same lock as the worker to avoid returning an
 *  automatic screenshot to an unauthenticated link unfurler during a reset. */
export function readGatedCover(deps: PreviewDeps, canvas: Canvas) {
  return withPreviewLock(canvas.id, async () => {
    const current = await deps.canvases.findById(canvas.id);
    if (
      current?.status !== "active" ||
      current.previewMode !== "custom" ||
      current.updatedAt !== canvas.updatedAt
    )
      return null;
    return deps.storage.get(screenshotKey(canvas.id, "og"));
  });
}

export function clearCustomCover(deps: PreviewDeps, cv: Canvas) {
  return withPreviewLock(cv.id, async () => {
    const latest = await deps.canvases.findById(cv.id);
    if (latest?.previewMode !== "custom") return { changed: false, canvas: latest ?? cv };
    const canvas = await deps.canvases.updateSettings(cv.id, { previewMode: "auto" });
    await deletePreviewRenditions(deps.storage, cv.id);
    return { changed: true, canvas };
  });
}

/** A settings patch can also leave custom mode. Keep the existing atomic
 *  settings update intact and drop old covers before another writer starts. */
export async function applyPreviewSettings(
  deps: PreviewDeps,
  id: string,
  mode: Canvas["previewMode"] | undefined,
  apply: () => Promise<Canvas>,
) {
  if (mode === undefined) return { canvas: await apply(), recapture: false };
  return withPreviewLock(id, async () => {
    const previous = await deps.canvases.findById(id);
    const canvas = await apply();
    if (previous?.previewMode === "custom" && canvas.previewMode !== "custom")
      await deletePreviewRenditions(deps.storage, id);
    return { canvas, recapture: previous?.previewMode !== "auto" && canvas.previewMode === "auto" };
  });
}

/**
 * Best-effort delete of a canvas's stored preview renditions (plan 004). Used when
 * clearing a custom cover or transitioning a canvas AWAY from `custom`, so leftover
 * owner-uploaded bytes can never be served as a stale cover (serve.ts would otherwise
 * hand them back under `auto`). Swallows per-rendition errors — a missing/already-gone
 * blob is fine; this is cosmetic cleanup, never a hard failure.
 */
async function deletePreviewRenditions(storage: StorageDriver, canvasId: string): Promise<void> {
  for (const rendition of SCREENSHOT_RENDITIONS) {
    await storage.delete(screenshotKey(canvasId, rendition)).catch(() => {});
  }
}

/**
 * Keep the canvas's current automatic screenshot as its custom cover ("burn it in").
 * Screenshots and uploaded covers live under the same rendition keys, so nothing is
 * copied: flipping `previewMode` to `custom` pins the stored renditions exactly as an
 * upload would. From then on a publish never re-captures over it, it is served while the
 * screenshot pipeline is off, and it counts as the owner-approved cover for link
 * previews (an automatic screenshot never does).
 *
 * Only a screenshot the owner can actually see qualifies: `auto` mode with a captured
 * (`done`) preview under the effective pipeline gate (`previewVisible`), and the `og`
 * rendition present in storage. A canvas already on `custom` is left as it is
 * (idempotent). Shared by the management route and the MCP tool. The caller audits.
 */
export async function keepScreenshotAsCover(
  deps: {
    storage: Pick<StorageDriver, "exists">;
    canvases: Pick<CanvasesRepository, "updateSettings" | "findById">;
    previewIds: (canvasIds: string[]) => Promise<Set<string>>;
  },
  initial: Canvas,
): Promise<
  { ok: true; canvas: Canvas; changed: boolean } | { ok: false; code: string; message: string }
> {
  return withPreviewLock(initial.id, async () => {
    const cv = await deps.canvases.findById(initial.id);
    if (cv?.previewMode === "custom") return { ok: true as const, canvas: cv, changed: false };
    const noShot = {
      ok: false as const,
      code: "NO_SCREENSHOT",
      message: "this canvas has no automatic screenshot to keep",
    };
    if (cv?.previewMode !== "auto") return noShot;
    if (!previewVisible(cv, await deps.previewIds([cv.id]))) return noShot;
    if (!(await deps.storage.exists(screenshotKey(cv.id, "og")).catch(() => false))) return noShot;
    const canvas = await deps.canvases.updateSettings(cv.id, { previewMode: "custom" });
    return { ok: true as const, canvas, changed: true };
  });
}
