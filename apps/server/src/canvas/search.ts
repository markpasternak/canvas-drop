import type { Config } from "@canvas-drop/shared";
import { z } from "zod";
import type { CanvasesRepository, SharedCanvasScope } from "../db/repositories/canvases.js";
import { isCloneableByViewerGrant } from "./clone-service.js";
import { manifestFiles, rootEntry } from "./manifest.js";
import { canvasUrl } from "./url.js";

export const searchShape = {
  q: z.string().trim().max(512).optional(),
  limit: z.number().int().min(1).max(100).default(24),
  offset: z.number().int().min(0).max(2147483647).default(0),
};
type Deps = {
  publicLinksEnabled?: () => Promise<boolean>;
  canvases: CanvasesRepository;
  config: Config;
};

/** One allowlisted projection for dashboard and agent search. No membership
 * lists, internal settings, thumbnails or reasons a canvas was disabled. */
export async function searchCanvases(
  deps: Deps,
  scope: SharedCanvasScope,
  options: { q?: string; limit: number; offset: number; ids?: string[] },
) {
  const now = Date.now();
  const { items, total } = await deps.canvases.searchAccessible(
    { ...scope, publicLinksEnabled: (await deps.publicLinksEnabled?.()) ?? true },
    { ...options, now },
  );
  return {
    canvases: items.map(({ canvas: c, relationship, template, fallback }) => {
      const manage = relationship === "owner" || relationship === "editor";
      let url: string | null = canvasUrl(deps.config, c.slug);
      if (!manage && fallback && !rootEntry(fallback).path) {
        // An exact link for the only file is safe for an authorized viewer.
        // Never disclose a filename before password entry or choose among many.
        url =
          !c.passwordHash && Object.keys(fallback).length === 1
            ? (manifestFiles(fallback, url)[0]?.url ?? null)
            : null;
      }
      const canClone = manage
        ? c.status === "active"
        : !!template ||
          ((relationship === "team" || relationship === "direct") &&
            isCloneableByViewerGrant(c, now));
      return {
        id: c.id,
        slug: c.slug,
        title: c.title || "Untitled canvas",
        url,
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
