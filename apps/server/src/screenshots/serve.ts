import type { Config } from "@canvas-drop/shared";
import type { Canvas } from "@canvas-drop/shared/db";
import { createMiddleware } from "hono/factory";
import { assetPathFor } from "../canvas/asset-resolver.js";
import { isAnonymouslyPublic } from "../canvas/authorization.js";
import {
  SCREENSHOT_RENDITIONS,
  type ScreenshotRendition,
  screenshotKey,
} from "../canvas/storage-keys.js";
import { canvasUrl } from "../canvas/url.js";
import type { AppEnv } from "../http/types.js";
import type { StorageDriver } from "../storage/driver.js";

/**
 * Access-gated preview serving (plan 004 / U7, R5). A reserved path on the canvas
 * content surface, mounted AFTER `canvasAccess` + `passwordGate` — so the access
 * decision (`decideCanvasAccess`) and the password rung have already run. By the time
 * this handler sees a request, the requester is authorized to view the canvas:
 *   - owner / allowed member / retained legacy guest → served (incl. private/gated covers);
 *   - public_link anonymous → served (the cover is public, like the content);
 *   - anyone else → `canvasAccess` already 404'd, never reaching here.
 *
 * So a **private canvas's preview is never fetchable by an unauthorized requester**
 * (R5) — the same gate as the canvas content itself, no separate access logic.
 *
 * Reads the canvas-stable key (KTD-6 — one preview per canvas, overwritten). When the
 * feature is effective-disabled OR no preview exists yet, returns a clean 404 so the
 * client falls back to `GenerativeCover` (standard mode behaves exactly like today).
 * The cover URL is cache-busted by the caller (`?v=<versionId>`); the key is stable so
 * the response is cacheable-but-revalidating.
 */
export const PREVIEW_ASSET_PATH = "__canvasdrop_preview";

// `card`/`thumb` are served to authenticated sessions on possibly-private canvases →
// always `private`. The `og` rendition MAY be shared-cached (CDN), but only for a
// public_link canvas — the public directive must be gated on the canvas's actual
// access rung, not the rendition alone (review server-canvas-8): an authorized member
// requesting ?rendition=og on a whole_org/private canvas would otherwise hand an
// intermediary cache a `public` screenshot of non-public content. The URL is
// version-cache-busted, so a public_link og is safe to shared-cache — unless it is
// password-gated or expired, which only some requesters may see (same rule as the
// canvas assets' CDN scope).
const cacheControl = (rendition: ScreenshotRendition, canvas: Canvas, enabled: boolean): string => {
  const shareable =
    enabled &&
    rendition === "og" &&
    isAnonymouslyPublic(
      canvas.access,
      canvas.passwordHash !== null,
      canvas.sharedExpiresAt,
      Date.now(),
    );
  return `${shareable ? "public" : "private"}, max-age=300, must-revalidate`;
};

function parseRendition(raw: string | undefined): ScreenshotRendition {
  return (SCREENSHOT_RENDITIONS as readonly string[]).includes(raw ?? "")
    ? (raw as ScreenshotRendition)
    : "card";
}

export interface ServePreviewDeps {
  config: Config;
  storage: Pick<StorageDriver, "get">;
  /** Effective enablement (env-available AND admin-enabled). */
  enabled: () => Promise<boolean>;
}

export function servePreview(deps: ServePreviewDeps) {
  const dashboardOrigin = new URL(deps.config.baseUrl).origin;
  return createMiddleware<AppEnv>(async (c, next) => {
    const canvas = c.get("canvas") as Canvas | undefined;
    if (!canvas) return next();
    // Only the reserved preview path; everything else is real canvas content.
    if (assetPathFor(deps.config, canvas.slug, c.req.path) !== PREVIEW_ASSET_PATH) return next();

    // Per-canvas preview policy:
    //  - `off`    → no preview; 404 so the client shows GenerativeCover.
    //  - `custom` → owner-uploaded; serve it regardless of the global pipeline switch
    //               (a custom upload doesn't depend on the auto-capture pipeline).
    //  - `auto`   → only when the pipeline is effective-enabled (env-available + admin).
    if (canvas.previewMode === "off") return c.notFound();
    if (canvas.previewMode !== "custom" && !(await deps.enabled())) return c.notFound();

    const rendition = parseRendition(c.req.query("rendition"));
    const bytes = await deps.storage.get(screenshotKey(canvas.id, rendition));
    if (!bytes) return c.notFound(); // not captured yet → placeholder on the client

    const headers: Record<string, string> = {
      "Content-Type": "image/webp",
      "Cache-Control": cacheControl(rendition, canvas, c.get("publicLinkEnabled") === true),
    };
    // The dashboard loads covers from each canvas host with `crossorigin=use-credentials`
    // so a restricted canvas can refuse plain cross-origin embeds (resource-policy.ts)
    // and still show its cover there. Only the dashboard's own origin is allowed: another
    // canvas cannot forge `Origin`.
    if (deps.config.urlMode === "subdomain") {
      headers.Vary = "Origin";
      if (c.req.header("origin") === dashboardOrigin) {
        headers["Access-Control-Allow-Origin"] = dashboardOrigin;
        headers["Access-Control-Allow-Credentials"] = "true";
      }
    }
    // Copy the small thumbnail into a plain ArrayBuffer view.
    return new Response(new Uint8Array(bytes), { status: 200, headers });
  });
}

/**
 * The per-canvas og:image URL for a public_link unfurl (plan 004 / U9), or null for
 * the branded `/og.png`. Only advertises a URL that {@link servePreview} will answer
 * with bytes: never when the owner turned the preview off (that path 404s, and a
 * link unfurler shows a broken image), and only once a capture has finished. The
 * captured version cache-busts the URL.
 */
export async function previewOgImageUrl(
  canvas: Pick<Canvas, "id" | "slug" | "previewMode" | "updatedAt">,
  deps: {
    config: Config;
    enabled: () => Promise<boolean>;
    findJob: (canvasId: string) => Promise<{ status: string; versionId: string } | null>;
  },
): Promise<string | null> {
  if (canvas.previewMode === "off") return null;
  if (canvas.previewMode === "custom")
    return `${canvasUrl(deps.config, canvas.slug)}${PREVIEW_ASSET_PATH}?rendition=og&v=${canvas.updatedAt}`;
  if (!(await deps.enabled())) return null;
  const job = await deps.findJob(canvas.id);
  if (job?.status !== "done") return null;
  return `${canvasUrl(deps.config, canvas.slug)}${PREVIEW_ASSET_PATH}?rendition=og&v=${encodeURIComponent(job.versionId)}`;
}
