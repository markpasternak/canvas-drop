import type { Config } from "@canvas-drop/shared";
import { createMiddleware } from "hono/factory";
import { hasPreviewKey } from "../auth/preview-session.js";
import type { AppEnv } from "./types.js";

/**
 * Other origins cannot load the session API as a script, image, frame or fetch
 * (§12.0 #4).
 *
 * In subdomain mode a canvas is same-site with the dashboard, so the visitor's Lax
 * cookie rides on a `<script src>` it points at `/api`. A draft or retained `.js` file
 * would then run in, and be readable by, the other canvas.
 *
 * Refusing `same-site` alone is not enough. A redirect through an outside host turns
 * the request into `cross-site` and Chrome still sends the cookie. Sandboxed previews
 * are also `cross-site`, and WebKit sends the cookie for them too. Tell the two apart
 * by the key in the preview URL. Only a page load from the account's own browser gets it.
 * A script in that draft can read it from the address, so draft keys expire.
 *
 * A person following a link still gets through: a page cannot read a top-level
 * document it navigates to. Clients without fetch metadata are not browsers another
 * page can drive. Mount after the gateway.
 */
export function apiEmbedGuard(config: Config) {
  return createMiddleware<AppEnv>(async (c, next) => {
    // Published files may live under /api/ on a canvas host. Their own access rules apply.
    if (c.get("role") === "canvas") return next();
    const site = c.req.header("sec-fetch-site");
    if (site !== "same-site" && site !== "cross-site") return next();
    const read = c.req.method === "GET" || c.req.method === "HEAD";
    if (
      read &&
      c.req.header("sec-fetch-mode") === "navigate" &&
      c.req.header("sec-fetch-dest") === "document"
    )
      return next();
    if (read && site === "cross-site" && (c.get("previewSession") || hasPreviewKey(c, config)))
      return next();
    return c.json({ error: "cross_origin_forbidden" }, 403);
  });
}
