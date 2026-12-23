import type { Canvas } from "@canvas-drop/shared/db";
import type { Context } from "hono";
import { baseSecurityHeaders } from "../http/security-headers.js";
import type { AppEnv } from "../http/types.js";
import type { StorageDriver } from "../storage/driver.js";
import { decodeAssetPath } from "./asset-resolver.js";
import { assetResponse } from "./asset-response.js";
import { mimeFor } from "./mime.js";
import { blobKey } from "./storage-keys.js";
import { VersionHistoryError, type VersionHistoryService } from "./version-history.js";

type Deps = { versionHistory: VersionHistoryService; storage: StorageDriver };

export const previewRoute = "/:id/versions/:number/preview/:versionId/media/*";

function prefix(id: string, number: number, versionId: string) {
  return `/canvases/${id}/versions/${number}/preview/${versionId}/media/`;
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
    throw new VersionHistoryError("BLOB_MISSING", "This recording is unavailable.");
  const asset =
    prefix(id, number, versionId) + target.path.split("/").map(encodeURIComponent).join("/");
  return { versionId, kind: target.kind, path: target.path, asset };
}

/** The dashboard and OAuth transports supply their own freshly checked management grant. */
export async function serveVersionPreview(
  c: Context<AppEnv>,
  deps: Deps,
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
  const root = `/${transport}${prefix(canvas.id, number, versionId)}`;
  const raw = new URL(c.req.url).pathname;
  const path = raw.startsWith(root) ? decodeAssetPath(raw.slice(root.length)) : null;
  if (!path) return missing();
  try {
    const target = await deps.versionHistory.preview(canvas.id, number, versionId, path);
    headers.set("Content-Type", mimeFor(target.path).contentType);
    return (await assetResponse(c.req, deps.storage, canvas.id, target.file, headers)) ?? missing();
  } catch (error) {
    if (error instanceof VersionHistoryError) return missing();
    throw error;
  }
}
