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
  const { items, total } = await searchMatches(deps, scope, options);
  return {
    canvases: items.map((item) => item.card),
    total,
    offset: options.offset,
    limit: options.limit,
  };
}

// Trusted callers can project extra fields from the same authorized snapshot.
// Never return the raw rows on either transport.
export async function searchMatches(
  deps: Deps,
  scope: SharedCanvasScope,
  options: {
    workspace?: boolean;
    withView?: boolean;
    activeOnly?: boolean;
    q?: string;
    limit: number;
    offset: number;
    ids?: string[];
  },
) {
  const now = Date.now();
  const { items, total } = await deps.canvases.searchAccessible(
    { ...scope, publicLinksEnabled: (await deps.publicLinksEnabled?.()) ?? true },
    { ...options, now },
  );
  return {
    items: items.map(({ canvas: c, relationship, template, fallback }) => {
      const manage = relationship === "owner" || relationship === "editor";
      let url: string | null = canvasUrl(deps.config, c.slug);
      const entry = !manage && fallback && rootEntry(fallback);
      if (fallback && entry && (!entry.path || entry.reason === "file")) {
        // Prefer stable file links, but never disclose a filename before password
        // entry. The root still opens the prompt for a standalone document.
        if (!c.passwordHash && Object.keys(fallback).length === 1)
          url = manifestFiles(fallback, url)[0]?.url ?? null;
        else if (!entry.path) url = null;
      }
      const canClone = manage
        ? c.status === "active"
        : !!template ||
          ((relationship === "team" || relationship === "direct") &&
            isCloneableByViewerGrant(c, now));
      return {
        canvas: c,
        card: {
          id: c.id,
          slug: c.slug,
          title: c.title || "Untitled canvas",
          url,
          relationship,
          manage,
          canClone,
          requiresPassword: !!c.passwordHash && !manage,
        },
      };
    }),
    total,
    offset: options.offset,
    limit: options.limit,
  };
}
