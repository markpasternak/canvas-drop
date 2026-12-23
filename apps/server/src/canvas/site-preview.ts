import type { Config } from "@canvas-drop/shared";
import type { Canvas, Manifest } from "@canvas-drop/shared/db";
import type { HonoRequest } from "hono";
import { publicOrigin } from "../auth/return-to.js";
import { injectOnPageEditor } from "../draft/onpage.js";
import { baseSecurityHeaders, canvasFrameAncestors } from "../http/security-headers.js";
import type { StorageDriver } from "../storage/driver.js";
import { decodeAssetPath, resolveAsset } from "./asset-resolver.js";
import { assetResponse } from "./asset-response.js";
import { mimeFor } from "./mime.js";
import { blobKey } from "./storage-keys.js";

type Source = { kind: "draft" } | { kind: "history"; scripts: boolean };

// Keep the CSP on the response as well as the frame. A standalone document
// must never share the dashboard's origin, even after an explicit script run.
function policy(config: Config, req: HonoRequest, source: Source, prefix: string) {
  const ancestors = canvasFrameAncestors(config);
  if (source.kind === "draft")
    return `${ancestors}; sandbox allow-scripts allow-forms allow-modals allow-popups`;
  // The configured scheme survives TLS termination. The dev proxy can use
  // a different port, so include the dashboard host in the asset prefix.
  const origin = new URL(publicOrigin(config, req.header("host"))).origin;
  const assets = `${origin}${prefix}/`;
  return [
    ancestors,
    source.scripts
      ? "sandbox allow-scripts allow-same-site-none-cookies"
      : "sandbox allow-same-site-none-cookies",
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "connect-src 'none'",
    `style-src 'unsafe-inline' ${assets}`,
    `img-src data: blob: ${assets}`,
    `media-src data: blob: ${assets}`,
    source.scripts ? `script-src 'unsafe-inline' ${assets}` : "script-src 'none'",
  ].join("; ");
}

/** The caller authorizes this request and selects one manifest. The prefix
 * (without trailing slash) pins relative requests to the same revision. */
export async function sitePreviewResponse(
  req: HonoRequest,
  deps: { config: Config; storage: StorageDriver },
  canvas: Canvas,
  manifest: Manifest,
  prefix: string,
  source: Source,
) {
  const raw = new URL(req.url).pathname;
  if (raw !== prefix && !raw.startsWith(`${prefix}/`)) return null;
  const path = decodeAssetPath(raw.slice(prefix.length).replace(/^\/+/, ""));
  if (path === null) return null;
  const resolved = resolveAsset(manifest, path, canvas.spaFallback);
  if (!resolved) return null;
  const entry = manifest[resolved.path];
  if (!entry) return null;
  const contentType = mimeFor(resolved.path).contentType;
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": source.kind === "draft" ? "no-store" : "private, no-store",
    "Content-Security-Policy": policy(deps.config, req, source, prefix),
  });
  baseSecurityHeaders(headers);
  if (source.kind === "history") headers.set("Referrer-Policy", "no-referrer");
  // Only the editable draft may change bytes or accept the editing bridge.
  if (source.kind === "draft" && req.query("edit") === "1" && contentType.startsWith("text/html")) {
    const bytes = await deps.storage.get(blobKey(canvas.id, entry.hash));
    return bytes
      ? new Response(injectOnPageEditor(new TextDecoder().decode(bytes)), { headers })
      : null;
  }
  return assetResponse(req, deps.storage, canvas.id, entry, headers);
}
