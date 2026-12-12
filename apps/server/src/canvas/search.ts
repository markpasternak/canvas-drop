import type { Config } from "@canvas-drop/shared";
import { z } from "zod";
import type { CanvasesRepository, SharedCanvasScope } from "../db/repositories/canvases.js";
import { isCloneableByViewerGrant } from "./clone-service.js";
import { canvasUrl } from "./url.js";

export const searchShape = {
  q: z.string().trim().max(512).optional(),
  limit: z.number().int().min(1).max(100).default(24),
  offset: z.number().int().min(0).max(2147483647).default(0),
};
type Deps = { canvases: CanvasesRepository; config: Config };

/** One allowlisted projection for dashboard and agent search. No membership
 * lists, internal settings, thumbnails or reasons a canvas was disabled. */
export async function searchCanvases(
  deps: Deps,
  scope: SharedCanvasScope,
  options: { q?: string; limit: number; offset: number; ids?: string[] },
) {
  const now = Date.now();
  const { items, total } = await deps.canvases.searchAccessible(scope, { ...options, now });
  return {
    canvases: items.map(({ canvas: c, relationship, template }) => {
      const manage = relationship === "owner" || relationship === "editor";
      const canClone = manage
        ? c.status === "active"
        : !!template ||
          ((relationship === "team" || relationship === "direct") &&
            isCloneableByViewerGrant(c, now));
      return {
        id: c.id,
        slug: c.slug,
        title: c.title || "Untitled canvas",
        url: canvasUrl(deps.config, c.slug),
        relationship,
        manage,
        canClone,
        requiresPassword: !!c.passwordHash && !manage,
      };
    }),
    total,
    offset: options.offset,
    limit: options.limit,
  };
}
