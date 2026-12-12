import type { Config } from "@canvas-drop/shared";
import type { Manifest } from "@canvas-drop/shared/db";
import { rootEntry } from "./manifest.js";

/**
 * Pure request→manifest-entry resolution, shared by published-canvas serving
 * (serve.ts) and owner-only draft preview (draft-api.ts). Kept dependency-free so
 * the full resolution table stays unit-testable in one place.
 */

/** Reverse the segment encoding applied by manifestFiles. Read the raw URL
 * pathname so a literal percent sequence in a filename decodes exactly once. */
export function decodeAssetPath(raw: string): string | null {
  try {
    const parts = raw.split("/").map((part) => decodeURIComponent(part));
    if (
      parts.some(
        (p) => p === "." || p === ".." || p.includes("/") || p.includes("\\") || p.includes("\0"),
      )
    )
      return null;
    return parts.join("/");
  } catch {
    return null;
  }
}
/** Extract the asset path (after the slug) from the request path. */
export function assetPathFor(config: Config, slug: string, reqPath: string): string {
  let p = reqPath;
  if (config.urlMode === "path") {
    const prefix = `/c/${slug}`;
    p = p.startsWith(prefix) ? p.slice(prefix.length) : p;
  }
  p = p.replace(/^\/+/, ""); // strip leading slash
  return p;
}

/**
 * Resolve a request to a manifest entry path: exact hit → directory index →
 * root entry → SPA fallback → null.
 *
 * The canvas "root entry" is index.html, or — forgiving a one-file deploy whose
 * page isn't named index.html — the single HTML file ({@link rootEntry}). The
 * root request and the SPA fallback both resolve to that SAME entry, so a
 * single-page app with a non-index entry works at the root AND for deep client
 * routes when SPA fallback is on. With several HTML files and no index, the entry
 * is undefined and both 404 (there's no way to pick the home page).
 * A supported standalone file can answer at root but never as an SPA fallback.
 */
export function resolveAsset(
  manifest: Manifest,
  assetPath: string,
  spaFallback: boolean,
): { path: string } | null {
  // Exact file hit (non-root).
  if (assetPath !== "" && Object.hasOwn(manifest, assetPath)) return { path: assetPath };
  // Directory request → its own index.html.
  if (assetPath !== "") {
    const dirIndex = `${assetPath.replace(/\/$/, "")}/index.html`;
    if (Object.hasOwn(manifest, dirIndex)) return { path: dirIndex };
  }
  const root = rootEntry(manifest);
  // A standalone file has no client router. Never return it for a missing asset.
  if (root.reason === "media" || root.reason === "file")
    return assetPath === "" ? { path: root.path } : null;
  const entry = root.path;
  // Root → the entry.
  if (assetPath === "" && entry) return { path: entry };
  // SPA fallback → the entry for any unmatched path (client-side routing).
  if (spaFallback && entry) return { path: entry };
  return null;
}
