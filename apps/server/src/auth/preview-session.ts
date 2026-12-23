import { createHmac } from "node:crypto";
import type { Config } from "@canvas-drop/shared";
import type { Context } from "hono";
import { generateCookie, getCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import type { AppEnv } from "../http/types.js";

// Sandboxed documents don't send the primary Lax cookie for relative
// requests. The preview cookie references the live session row, never its
// login token. A separate name per version avoids races between open tabs.
const prefix = "__Host-canvasdrop_history_";
const options = { path: "/", secure: true, httpOnly: true, sameSite: "None" as const };
const ttl = 15 * 60;
const route =
  /^\/api\/canvases\/([a-f0-9-]{36})\/versions\/([1-9]\d*)\/preview\/([a-f0-9-]{36})\/(?:site|run)-([a-f0-9]{32})\//;
export function isPreviewAsset(path: string) {
  return route.test(path);
}

export function previewCookies(c: Context<AppEnv>) {
  return Object.keys(getCookie(c)).filter(
    (name) => name.startsWith(prefix) && /^[a-f0-9]{32}$/.test(name.slice(prefix.length)),
  );
}
export const expiredPreviewCookie = { ...options, maxAge: 0 };
const key = (config: Config, scope: string) => `version-preview:${scope}:${config.sessionSecret}`;

export async function grantSitePreview(
  c: Context<AppEnv>,
  config: Config,
  canvasId: string,
  number: number,
  versionId: string,
) {
  const session = c.get("activeSessionId");
  if (!session || config.auth.mode !== "oidc" || c.req.header("sec-fetch-site") !== "same-origin")
    return "";
  const scope = `${canvasId}/${number}/${versionId}`;
  // A known version URL alone must not select a browser's cross-site
  // cookie. This session-specific namespace grants no access by itself.
  const name = createHmac("sha256", config.sessionSecret)
    .update(`history-name:${session}:${scope}`)
    .digest("hex")
    .slice(0, 32);
  const cookie = prefix + name;
  for (const old of previewCookies(c)
    .filter((n) => n !== cookie)
    .slice(7)) {
    c.header("Set-Cookie", generateCookie(old, "", expiredPreviewCookie), { append: true });
  }
  await setSignedCookie(
    c,
    cookie,
    `${session}:${Date.now() + ttl * 1000}`,
    key(config, `${scope}/${name}`),
    { ...options, maxAge: ttl },
  );
  return `-${name}`;
}

/** Never renew a session or promote a held account via a preview. */
export async function previewSessionId(c: Context<AppEnv>, config: Config) {
  if (config.auth.mode !== "oidc" || !["GET", "HEAD"].includes(c.req.method)) return null;
  const match = route.exec(new URL(c.req.url).pathname);
  if (!match) return null;
  const value = await getSignedCookie(c, key(config, match.slice(1).join("/")), prefix + match[4]);
  if (!value) return null;
  const [session, expires] = value.split(":");
  return session && Number(expires) > Date.now() ? session : null;
}
