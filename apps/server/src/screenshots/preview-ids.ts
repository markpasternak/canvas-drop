import type { ScreenshotsRepository } from "../db/repositories/screenshots.js";
import type { Logger } from "../log/logger.js";

/**
 * Shared deps for the cosmetic preview-existence hint (plan 004). Both fields are
 * optional: when either is absent the pipeline is treated as OFF (no previews), so a
 * surface that doesn't wire screenshots behaves exactly like today. `screenshotsEnabled`
 * is the effective gate (env-available AND admin-enabled); `screenshots.doneCanvasIds`
 * is the batched captured-preview lookup.
 */
export interface PreviewHintDeps {
  screenshotsEnabled?: () => Promise<boolean>;
  screenshots?: Pick<ScreenshotsRepository, "doneCanvasIds"> &
    Partial<Pick<ScreenshotsRepository, "findByCanvas" | "discardCompleted">>;
  /** Optional — when present, a swallowed (degraded-to-empty) failure is logged (warn)
   *  so a persistent screenshot-subsystem break is visible to operators rather than
   *  indistinguishable from a healthy-but-empty pipeline (review server-canvas-6). */
  log?: Logger;
}

/**
 * Of the given canvas ids, those with a captured (`done`) preview — empty when the
 * screenshot pipeline is off (so `hasPreview` is false and every surface behaves like
 * today). The hint is COSMETIC, so any failure — the settings read or the batched
 * `doneCanvasIds` lookup throwing — degrades to "no preview" rather than erroring the
 * primary canvas/gallery/MCP response (a screenshot-subsystem hiccup must never 500 the
 * surfaces that merely decorate themselves with a cover).
 *
 * Single source of truth shared by the management routes, the gallery route, and the
 * MCP tool server so the gate + degrade semantics can't drift between them.
 */
export async function resolvePreviewIds(
  deps: PreviewHintDeps,
  canvasIds: string[],
): Promise<Set<string>> {
  if (!deps.screenshots || !deps.screenshotsEnabled) return new Set();
  try {
    if (!(await deps.screenshotsEnabled())) return new Set();
    return new Set(await deps.screenshots.doneCanvasIds(canvasIds));
  } catch (err) {
    // Cosmetic-degrade to "no previews" is correct, but a persistent failure here
    // would otherwise be invisible — log it so all-covers-vanished has a trail.
    deps.log?.warn({ err }, "preview-existence hint failed; degrading to no previews");
    return new Set();
  }
}

/**
 * Whether a canvas shows a preview cover, per its preview policy:
 *  - `custom` → always (owner-uploaded image; independent of the auto pipeline);
 *  - `off`    → never (generative cover);
 *  - `auto`   → only when it has a captured (`done`) preview (`doneIds`).
 * The single combiner used by every surface so the rule can't drift.
 */
export function previewVisible(
  cv: { id: string; previewMode: string },
  doneIds: Set<string>,
): boolean {
  if (cv.previewMode === "custom") return true;
  if (cv.previewMode === "off") return false;
  return doneIds.has(cv.id);
}
