import type { Config } from "@canvas-drop/shared";
import type { Canvas } from "@canvas-drop/shared/db";
import type { Context } from "hono";
import { baseSecurityHeaders } from "../http/security-headers.js";
import type { AppEnv } from "../http/types.js";
import type { StorageDriver } from "../storage/driver.js";
import { decodeAssetPath } from "./asset-resolver.js";
import { assetResponse } from "./asset-response.js";
import { rootEntry } from "./manifest.js";
import { mimeFor } from "./mime.js";
import { sitePreviewResponse } from "./site-preview.js";
import { blobKey } from "./storage-keys.js";
import { VersionHistoryError, type VersionHistoryService } from "./version-history.js";

type Deps = { versionHistory: VersionHistoryService; storage: StorageDriver };

export const previewRoute = "/:id/versions/:number/preview/:versionId/:view/*";

function prefix(id: string, number: number, versionId: string, view: string) {
  return `/canvases/${id}/versions/${number}/preview/${versionId}/${view}/`;
}

export function previewAsset(
  id: string,
  number: number,
  versionId: string,
  kind: "site" | "media" | "document",
  path: string,
) {
  return (
    prefix(id, number, versionId, kind) +
    (kind === "site" ? "" : path.split("/").map(encodeURIComponent).join("/"))
  );
}
export async function previewInfo(
  deps: Deps,
  id: string,
  number: number,
  versionId: string,
  path?: string,
) {
  const target = await deps.versionHistory.preview(id, number, versionId, path);
  if ((await deps.storage.size(blobKey(id, target.file.hash))) !== target.file.size)
    throw new VersionHistoryError("BLOB_MISSING", "This preview is unavailable.");
  const asset = previewAsset(id, number, versionId, target.kind, target.path);
  return { versionId, kind: target.kind, path: target.path, asset };
}

/** The dashboard and OAuth transports supply their own freshly checked management grant. */
export async function serveVersionPreview(
  c: Context<AppEnv>,
  deps: Deps & { config: Config },
  canvas: Canvas | null,
  transport: "api" | "mcp",
) {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "sandbox; default-src 'none'",
  });
  baseSecurityHeaders(headers);
  const missing = () => new Response(null, { status: 404, headers });
  if (!canvas) return missing();
  const number = Number(c.req.param("number")),
    versionId = c.req.param("versionId") ?? "";
  const view = c.req.param("view");
  if (
    !view ||
    (view !== "media" && view !== "document" && !/^(site|run)(-[a-f0-9]{32})?$/.test(view))
  )
    return missing();
  const root = `/${transport}${prefix(canvas.id, number, versionId, view)}`;
  const raw = new URL(c.req.url).pathname;
  if (!raw.startsWith(root)) return missing();
  try {
    if (view !== "media" && view !== "document") {
      if (number === 0 && view.startsWith("run")) return missing();
      const manifest = await deps.versionHistory.previewSnapshot(canvas.id, number, versionId);
      const entry = rootEntry(manifest);
      if (entry.reason !== "single" && entry.reason !== "index") return missing();
      return (
        (await sitePreviewResponse(c.req, deps, canvas, manifest, root.slice(0, -1), {
          kind: "history",
          scripts: view.startsWith("run"),
        })) ?? missing()
      );
    }
    const path = decodeAssetPath(raw.slice(root.length));
    if (!path) return missing();
    const target = await deps.versionHistory.preview(canvas.id, number, versionId, path);
    if (target.kind !== view) return missing();
    if (view === "document") {
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Content-Disposition", "attachment");
    } else headers.set("Content-Type", mimeFor(target.path).contentType);
    return (await assetResponse(c.req, deps.storage, canvas.id, target.file, headers)) ?? missing();
  } catch (error) {
    if (error instanceof VersionHistoryError) return missing();
    throw error;
  }
}
