import { isStandaloneAsset, VIEW_PATH } from "@canvas-drop/shared";
import type { Manifest } from "@canvas-drop/shared/db";
import type { VersionsRepository } from "../db/repositories/versions.js";
import { mimeFor } from "./mime.js";

/** Metadata and browser URLs for the exact files in a published version. */
export function manifestFiles(manifest: Manifest, baseUrl: string) {
  return Object.keys(manifest)
    .sort()
    .map((path) => manifestFile(manifest, baseUrl, path));
}

/** Project only a selected manifest path, without sorting or mapping the rest. */
export function manifestFile(manifest: Manifest, baseUrl: string, path: string) {
  return {
    path,
    url: `${baseUrl.replace(/\/$/, "")}/${path.split("/").map(encodeURIComponent).join("/")}`,
    ...manifest[path],
    mime: mimeFor(path).contentType,
  };
}

/**
 * The live (current + ready) version's number and manifest for a canvas, or null
 * when nothing is live (never deployed, or the pointer is at a non-ready version).
 *
 * The single read path behind both the MCP `get_canvas_file` tool and the keyed
 * Deploy API `GET …/files` read-back, so the two verification surfaces resolve the
 * same bytes a browser would get. (The asset-serving middleware keeps its own copy
 * because it also needs the version row for ETag/cache handling.)
 */
export async function liveManifest(
  versions: VersionsRepository,
  currentVersionId: string | null,
): Promise<{ number: number; manifest: Manifest } | null> {
  if (!currentVersionId) return null;
  const version = await versions.findById(currentVersionId);
  if (version?.status !== "ready" || !version.manifest) return null;
  return { number: version.number, manifest: version.manifest as Manifest };
}

/**
 * The single HTML file in a manifest, or null when there are zero or several.
 *
 * A stored MIME may predate a rename or a new format. Match the extension
 * used by the HTTP response, including for previously published versions.
 */
export function soleHtmlEntry(manifest: Manifest): string | null {
  const html = htmlEntries(Object.keys(manifest));
  return html.length === 1 ? (html[0] ?? null) : null;
}

function htmlEntries(paths: string[]) {
  return paths.filter((p) => mimeFor(p).contentType.startsWith("text/html"));
}

/**
 * What a deploy serves at the canvas root, classified for display:
 *   - `index`     → an index.html (the normal case)
 *   - `single`    → no index.html, but one HTML file, which is served at the root
 *   - `ambiguous` → no index.html and several HTML files → root 404s (can't pick)
 *   - `media`     → one audio or video file, optionally with a chat view
 *   - `file`      → a standalone image, document, font, ZIP or data file
 *   - `none`      → other projects without HTML → root 404s
 * The same result drives deploy warnings and the serve resolver.
 */
export type RootEntry =
  | { path: string; reason: "index" | "single" | "media" | "file" }
  | { path: null; reason: "ambiguous" | "none" };

export function rootEntry(manifest: Manifest): RootEntry {
  if (manifest["index.html"]) return { path: "index.html", reason: "index" };
  const paths = Object.keys(manifest);
  const html = htmlEntries(paths);
  if (html.length === 1 && html[0]) return { path: html[0], reason: "single" };
  const only =
    paths.length === 1
      ? paths[0]
      : paths.length === 2 && Object.hasOwn(manifest, VIEW_PATH)
        ? paths.find((path) => path !== VIEW_PATH)
        : undefined;
  // Match serving by extension even for older versions whose MIME was downgraded.
  if (only && /^(?:audio|video)\//.test(mimeFor(only).contentType)) {
    return { path: only, reason: "media" };
  }
  if (only && isStandaloneAsset(only)) return { path: only, reason: "file" };
  return { path: null, reason: html.length > 1 ? "ambiguous" : "none" };
}

/**
 * Whether two manifests have identical content: same path set and same content
 * hash for every path (size/mime are derived from the bytes, so the hash is the
 * authoritative equality key). The single comparator for "did these files change",
 * shared by the editor's dirty check (draft vs live) and the deploy engine's
 * post-publish draft reconciliation (draft vs its base version) so the two can't
 * drift apart.
 */
export function manifestsEqual(a: Manifest, b: Manifest): boolean {
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  for (const path of ak) {
    if (a[path]?.hash !== b[path]?.hash) return false;
  }
  return true;
}
