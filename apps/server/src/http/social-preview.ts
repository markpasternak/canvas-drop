import { createHash } from "node:crypto";
import { BRAND_TOKENS, type Config } from "@canvas-drop/shared";
import type { Canvas, Manifest } from "@canvas-drop/shared/db";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { isPreviewAsset } from "../auth/preview-session.js";
import { loginUrl, publicOrigin, requestReturnTo } from "../auth/return-to.js";
import { SESSION_COOKIE } from "../auth/session.js";
import { resolveAsset } from "../canvas/asset-resolver.js";
import {
  isAnonymouslyPublic,
  isAnonymouslyReachable,
  resolvePublicLinkEnabled,
} from "../canvas/authorization.js";
import {
  type LinkPreviewDefault,
  type LinkPreviewLevel,
  linkPreviewChoice,
  linkPreviewLevel,
} from "../canvas/link-preview.js";
import { liveManifest, manifestFiles, rootEntry } from "../canvas/manifest.js";
import { blobKey, screenshotKey } from "../canvas/storage-keys.js";
import { canvasUrl } from "../canvas/url.js";
import type { CanvasesRepository } from "../db/repositories/canvases.js";
import type { VersionsRepository } from "../db/repositories/versions.js";
import { resolveRequest } from "../routing/resolve-request.js";
import { type PreviewHintDeps, resolvePreviewIds } from "../screenshots/preview-ids.js";
import { PREVIEW_ASSET_PATH } from "../screenshots/serve.js";
import type { StorageDriver } from "../storage/driver.js";
import { escapeAttribute, escapeHtml } from "./error-pages.js";
import { baseSecurityHeaders } from "./security-headers.js";
import type { AppEnv } from "./types.js";

/**
 * Social-preview shell for signed-out link unfurls (OPEN: nice shares).
 *
 * Problem: in `oidc` mode the auth gateway bounces every unauthenticated request
 * to `/auth/login` → the IdP. A link unfurler (iMessage, Slack, Discord, …) never
 * carries the session cookie, so it follows that redirect and scrapes the IdP's
 * "Sign in" page — the shared link previews as *Google's* login, not canvas-drop.
 *
 * Two cards, both pointing at the branded `/og.png` image:
 *
 *  1. **Per-canvas card** for a `public_link` canvas. The carve-out resolver sets
 *     an `anonymous` principal for any reachable `public_link` canvas — INCLUDING
 *     password-protected ones (so they reach their gate, not org sign-in). The
 *     per-canvas card is therefore additionally guarded by `isAnonymouslyPublic`:
 *     only an UNGATED public link (no password, unexpired) surfaces its title/image
 *     here; a password-protected link falls through to its gate, never leaking the
 *     title or a per-canvas image to a crawler (§12.0, R5). Org-only/guest canvases
 *     never reach the anonymous branch at all. Served ONLY to crawler user-agents;
 *     a real human visitor falls through to the canvas (or its gate) itself.
 *  2. **Generic card** for any other signed-out top-level HTML navigation in `oidc`
 *     mode, leaking nothing about the target. On a canvas link it is titled with the
 *     slug read from the URL itself (never from a lookup, so it is the same for a
 *     canvas that does not exist): the sharer already pasted that text. Real humans
 *     are redirected straight on to `/auth/login` (parity with the gateway).
 *
 * A gated canvas can also unfurl with its title and a permitted cover when its link
 * preview resolves above `none`: the per-canvas choice, or for a whole-org canvas the
 * admin's instance default (see `canvas/link-preview.ts`).
 *
 * The generic signed-out card is only active in `oidc` mode. The per-canvas card
 * keys off an already-resolved `anonymous` principal, which the public-link
 * resolver now sets only after the effective public-link gates pass. In `proxy`
 * mode that resolver uses a fallback principal instead, so signed-out public-link
 * visitors reach the static canvas without socialPreview minting metadata first.
 */

export async function publishedSocialHtml(
  canvas: Canvas,
  versions: Pick<VersionsRepository, "findById">,
  storage: StorageDriver,
) {
  if (!canvas.currentVersionId) return null;
  const version = await versions.findById(canvas.currentVersionId);
  if (version?.status !== "ready" || !version.manifest) return null;
  const manifest = version.manifest as Manifest;
  const resolved = resolveAsset(manifest, "", canvas.spaFallback);
  if (!resolved || !/\.html?$/i.test(resolved.path)) return null;
  const file = manifest[resolved.path];
  if (!file) return null;
  const bytes = await storage.get(blobKey(canvas.id, file.hash));
  return bytes ? new TextDecoder().decode(bytes.subarray(0, 64 * 1024)) : null;
}

function cardText(canvas: Canvas) {
  const title = canvas.title?.trim() || PREVIEW_TITLE;
  const description =
    canvas.description?.replace(/\s+/g, " ").trim() ||
    `${canvas.title?.trim() ? `“${title}” — ` : ""}a canvas shared on canvas-drop.`;
  return { title, description };
}

/** Manager-only projection. Never return the raw HTML, external image URLs,
 * credentials, or image bytes. */
type CardDeps = PreviewHintDeps & {
  config: Config;
  canvases: CanvasesRepository;
  publicLinksEnabled?: () => Promise<boolean>;
  linkPreviewDefault?: () => Promise<LinkPreviewDefault>;
  versions: VersionsRepository;
  storage: StorageDriver;
};
/** Existing dashboard hints can refer to an older publication. A shared
 * screenshot must belong to this version, including during a queued refresh. */
export async function automaticCoverRevision(
  canvas: Canvas,
  deps: PreviewHintDeps & { storage: Pick<StorageDriver, "exists"> },
  verifyFile = true,
): Promise<string | null> {
  if (
    canvas.previewMode !== "auto" ||
    canvas.access !== "whole_org" ||
    canvas.passwordHash ||
    !canvas.currentVersionId
  )
    return null;
  try {
    if (!(await deps.screenshotsEnabled?.())) return null;
    const job = await deps.screenshots?.findByCanvas?.(canvas.id);
    if (job?.status !== "done" || job.versionId !== canvas.currentVersionId) return null;
    // The image handler reads the object itself. Avoid extra object-store HEADs there.
    if (verifyFile && !(await deps.storage.exists(screenshotKey(canvas.id, "og")))) return null;
    // Do not publish internal IDs. A recapture of the same version also changes the URL.
    return (
      "a-" +
      createHash("sha256")
        .update(JSON.stringify([canvas.id, job.versionId, job.updatedAt]))
        .digest("hex")
        .slice(0, 24)
    );
  } catch {
    return null;
  }
}

type AutomaticRevision = (canvas: Canvas, verifyFile: boolean) => Promise<string | null>;
async function gatedImage(
  canvas: Canvas,
  level: LinkPreviewLevel,
  revision?: AutomaticRevision,
  verifyFile = true,
) {
  if (level !== "cover" && level !== "automatic") return null;
  if (canvas.previewMode === "custom")
    return { kind: "custom", revision: String(canvas.updatedAt) } as const;
  if (level !== "automatic" || canvas.previewMode !== "auto") return null;
  const current = await revision?.(canvas, verifyFile).catch(() => null);
  return current ? ({ kind: "cover", revision: current } as const) : null;
}

export async function signedOutCard(canvas: Canvas, deps: CardDeps) {
  const live = await liveManifest(deps.versions, canvas.currentVersionId);
  if (canvas.currentVersionId && !live) throw new Error("Published version unavailable");
  const url = canvasUrl(deps.config, canvas.slug);
  // A standalone document opens at root but its exact path is stable even if
  // a second file is added later. Keep it selectable in the Share dialog.
  const entry = live && rootEntry(live.manifest);
  const files =
    live && entry && (!entry.path || entry.reason === "file")
      ? manifestFiles(live.manifest, url).map(({ path, url }) => ({ path, url }))
      : undefined;
  const publicLinkEnabled = await resolvePublicLinkEnabled(
    deps.canvases,
    canvas,
    deps.publicLinksEnabled,
  );
  const defaultPolicy = (await deps.linkPreviewDefault?.().catch(() => "off" as const)) ?? "off";
  return {
    linkPreview: linkPreviewChoice(canvas),
    linkPreviewDefault: defaultPolicy,
    previewMode: canvas.previewMode,
    versionId: canvas.currentVersionId,
    url,
    files,
    updatedAt: canvas.updatedAt,
    access: canvas.access,
    hasPassword: !!canvas.passwordHash,
    sharedExpiresAt: canvas.sharedExpiresAt,
    publicLinkEnabled,
    status: canvas.status,
    ...(await cardContents(canvas, deps, publicLinkEnabled, defaultPolicy)),
  };
}
async function cardContents(
  canvas: Canvas,
  deps: CardDeps,
  publicLinkEnabled: boolean,
  defaultPolicy: LinkPreviewDefault,
) {
  if (deps.config.auth.mode === "proxy") return { source: "gateway", image: "none" };
  const now = Date.now();
  const reachable =
    canvas.status === "active" &&
    !!canvas.currentVersionId &&
    isAnonymouslyReachable(canvas.access, canvas.sharedExpiresAt, now) &&
    publicLinkEnabled;
  if (
    reachable &&
    isAnonymouslyPublic(canvas.access, !!canvas.passwordHash, canvas.sharedExpiresAt, now)
  ) {
    const home = await publishedSocialHtml(canvas, deps.versions, deps.storage).catch(() => null);
    if (home && htmlDeclaresSocialTags(home)) return { source: "document", image: "none" };
    const ids = await resolvePreviewIds(deps, [canvas.id]);
    return {
      ...cardText(canvas),
      source: "public",
      image:
        canvas.previewMode === "custom" || (canvas.previewMode === "auto" && ids.has(canvas.id))
          ? "cover"
          : "brand",
    };
  }
  if (!reachable && deps.config.auth.mode !== "oidc") return { source: "gateway", image: "none" };
  const level = linkPreviewLevel(canvas, defaultPolicy, now);
  if (level === "none")
    return reachable
      ? { source: "password", image: "none" }
      : { source: "generic", title: canvas.slug, description: PRIVATE_CANVAS_DESC, image: "brand" };
  const image = await gatedImage(canvas, level, (cv) => automaticCoverRevision(cv, deps));
  return {
    ...cardText(canvas),
    source: "gated",
    image: image?.kind ?? "brand",
    ...(image && { imageRevision: image.revision }),
  };
}
const PREVIEW_TITLE = "canvas-drop";
const PREVIEW_DESC =
  "A shared canvas on canvas-drop. Sign in with your organization account to open it.";
const PRIVATE_CANVAS_DESC =
  "A private canvas on canvas-drop. Sign in with your organization account to open it.";

// Crawlers that send a wildcard Accept (not text/html) but a recognizable UA.
const CRAWLER_UA =
  /bot|crawler|spider|facebookexternalhit|facebot|slack|twitter|discord|whatsapp|telegram|linkedinbot|pinterest|redditbot|embedly|skype|applebot|vkshare|preview|what-?app/i;

// A `<meta>` whose property/name asserts an Open Graph (`og:`) or Twitter-card
// (`twitter:`) value. When the canvas's own home document already declares these,
// the author is managing their own unfurl — we must NOT shadow it with a generated
// card (a public_link's static HTML is what a real visitor gets anyway).
//
// Scanned tag by tag rather than with one regex over the whole document: the
// author controls this HTML and it is checked on anonymous requests, so the cost
// must stay linear (a single `<meta\b[^>]*…` pattern backtracks quadratically over
// many unclosed `<meta` openers).
const SOCIAL_META_ATTR = /\b(?:property|name)\s*=\s*["'](?:og:|twitter:)[^"']*["']/i;

/** True when an HTML document already declares its own Open Graph / Twitter tags. */
export function htmlDeclaresSocialTags(html: string): boolean {
  const lower = html.toLowerCase();
  let from = 0;
  for (;;) {
    const start = lower.indexOf("<meta", from);
    if (start < 0) return false;
    const after = lower.charCodeAt(start + 5);
    // `\b` after "meta": the next char must not be a word character (`<metadata>`).
    if ((after >= 48 && after <= 57) || (after >= 97 && after <= 122) || after === 95) {
      from = start + 5;
      continue;
    }
    const end = lower.indexOf(">", start);
    if (end < 0) return false; // no closing `>` — no complete tag left to inspect
    // Any later `<meta` before this `>` shares the same attribute text, which the
    // unanchored test below already searches — so resume past the tag (each char once).
    if (SOCIAL_META_ATTR.test(html.slice(start + 5, end))) return true;
    from = end + 1;
  }
}

// An image the crawler is fetching (the og:image it just scraped, or a direct link
// to a picture): it must get the bytes, never another HTML card. The reserved preview
// path carries no extension, so it is matched by name.
const IMAGE_PATH = new RegExp(
  `(?:\\.(?:png|jpe?g|gif|webp|avif|svg|ico)|/${PREVIEW_ASSET_PATH})$`,
  "i",
);

const isPreviewPath = (path: string): boolean => path.endsWith(`/${PREVIEW_ASSET_PATH}`);

/** Does this request look like a top-level document fetch (vs an asset/API call)? */
function looksLikeDocument(accept: string, secFetchDest: string | undefined, ua: string): boolean {
  if (accept.includes("text/html")) return true;
  if (secFetchDest === "document") return true;
  return CRAWLER_UA.test(ua);
}

export function socialPreview(
  config: Config,
  canvases?: CanvasesRepository,
  /** Per-canvas OG image resolver (plan 004 / U9). Returns the canvas's preview OG
   *  URL when the pipeline is enabled AND a preview exists, else null → branded
   *  `/og.png`. Only consulted for the public_link card, so a gated canvas never
   *  emits a per-canvas image (R5). */
  previewImage?: (canvas: Canvas) => Promise<string | null>,
  /** Reads the canvas's published home document (decoded, bounded prefix), or null
   *  when there's no published HTML home / the read fails. Only consulted for the
   *  ungated public_link card: when that document already declares its own social
   *  tags we serve it verbatim instead of a generated card, so an author who ships
   *  their own OG/Twitter metadata is never overridden. */
  homeHtml?: (canvas: Canvas) => Promise<string | null>,
  /** Recheck disclosure under the same lock as the cover writer. */
  coverBytes?: (
    canvas: Canvas,
    authorize: (current: Canvas) => Promise<boolean>,
  ) => Promise<Uint8Array | null>,
  /** The admin's link-preview default for whole-org canvases (`off` when absent).
   *  Read only for a crawler or cover request on a gated canvas. */
  linkPreviewDefault?: () => Promise<LinkPreviewDefault>,
  automaticRevision?: AutomaticRevision,
) {
  // The branded card image lives on the instance origin only. On a canvas subdomain
  // `/og.png` is the canvas's own (gated) path, so an unfurler fetching it there got
  // this HTML card back instead of an image and showed an empty preview.
  const brandImage = `${config.baseUrl.replace(/\/$/, "")}/og.png`;

  /** The canvas slug as written in the request URL (an alias stays the alias). */
  function requestSlug(host: string, path: string): string | null {
    return resolveRequest({ host, pathname: path }, config).canvasSlug ?? null;
  }

  /** The canvas this request targets, or null (apex, unknown slug, lookup failure). */
  async function targetCanvas(host: string, path: string): Promise<Canvas | null> {
    if (!canvases) return null;
    const canvasSlug = requestSlug(host, path);
    if (!canvasSlug) return null;
    try {
      // An alias unfurls as its canvas (plan 2026-10-30-1815); the same gating applies.
      return (await canvases.findBySlug(canvasSlug)) ?? (await canvases.findByAlias(canvasSlug));
    } catch {
      return null;
    }
  }

  /** The unfurl card: the canvas's own title and description, or generic wording. */
  function canvasCard(origin: string, path: string, canvas: Canvas, image: string): Response {
    const { title, description } = cardText(canvas);
    return htmlResponse(
      renderPreviewShell(origin, path, { title, description, redirect: false, image }),
    );
  }

  /** The canvas's effective link-preview level. Best-effort: a settings read failure
   *  falls back to the instance default `off`, so it can only ever reveal less. */
  async function previewLevel(canvas: Canvas): Promise<LinkPreviewLevel> {
    let instanceDefault: LinkPreviewDefault = "off";
    try {
      instanceDefault = (await linkPreviewDefault?.()) ?? "off";
    } catch {
      instanceDefault = "off";
    }
    return linkPreviewLevel(canvas, instanceDefault, Date.now());
  }

  // Resolve the card and the subsequent image independently. Sharing or
  // publication may change between the two requests. No user agent grants access.
  async function gatedPreview(
    path: string,
    host: string,
    ua: string,
    canvas: Canvas,
    query: Record<string, string>,
  ): Promise<Response | null> {
    const fetchingImage = isPreviewPath(path);
    if (!fetchingImage && (IMAGE_PATH.test(path) || !CRAWLER_UA.test(ua))) return null;
    const level = await previewLevel(canvas);
    if (level === "none") return null;
    const cover = await gatedImage(canvas, level, automaticRevision, !fetchingImage);
    if (fetchingImage) {
      if (!cover || !coverBytes) return null;
      if (cover.kind === "cover" && (query.rendition !== "og" || query.v !== cover.revision))
        return null;
      // Preserve unversioned custom cover URLs, never reuse an automatic URL.
      if (cover.kind === "custom" && query.v !== undefined && query.v !== cover.revision)
        return null;
      try {
        const bytes = await coverBytes(canvas, async (current) => {
          const allowed = await gatedImage(
            current,
            await previewLevel(current),
            automaticRevision,
            false,
          );
          return allowed?.kind === cover.kind && allowed.revision === cover.revision;
        });
        return bytes ? imageResponse(bytes) : null;
      } catch {
        return null;
      }
    }
    const image = cover
      ? `${canvasUrl(config, canvas.slug)}${PREVIEW_ASSET_PATH}?rendition=og&v=${cover.revision}`
      : brandImage;
    return canvasCard(publicOrigin(config, host), path, canvas, image);
  }

  return createMiddleware<AppEnv>(async (c, next) => {
    const principal = c.get("principal");
    const method = c.req.method;
    const isGetDoc = method === "GET" || method === "HEAD";
    const ua = c.req.header("user-agent") ?? "";
    const host = c.req.header("host") ?? "";
    const path = c.req.path;

    // (1) A public_link canvas (anonymous principal) shared to a CRAWLER → a
    //     per-canvas card with the canvas's already-public title. A real visitor
    //     (non-crawler UA) falls through and gets the canvas itself.
    if (principal?.kind === "anonymous") {
      if (!canvases || !isGetDoc) return next();
      const preview = isPreviewPath(path);
      const crawlerPage = CRAWLER_UA.test(ua) && !IMAGE_PATH.test(path);
      if (!preview && !crawlerPage) return next();
      const canvas = await targetCanvas(host, path);
      if (!canvas) return next();
      // Only an UNGATED public link surfaces its title/image by default. A
      // password-protected link is reachable-anonymous (so it reaches its gate) but must
      // NOT emit a per-canvas card unless its owner opted in to link previews (R5).
      if (
        isAnonymouslyPublic(
          canvas.access,
          canvas.passwordHash !== null,
          canvas.sharedExpiresAt,
          Date.now(),
        )
      ) {
        // The preview route serves an ungated public link's cover itself.
        if (preview) return next();
        // Never shadow a canvas that ships its own social metadata: if its home
        // document already declares OG/Twitter tags, fall through so the crawler
        // scrapes the real file (the author's title/description/image win). The
        // file is already what every real visitor of this ungated public link
        // gets, so serving it to a crawler leaks nothing new (R5). Best-effort:
        // a read failure falls back to the generated card, never 500s the unfurl.
        if (homeHtml) {
          let html: string | null = null;
          try {
            html = await homeHtml(canvas);
          } catch {
            html = null;
          }
          if (html && htmlDeclaresSocialTags(html)) return next();
        }
        // Per-canvas preview image when the pipeline is on + captured; else /og.png.
        // Best-effort: a resolver error (e.g. a DB blip on the settings/job lookup)
        // must fall back to the branded card, never 500 the unfurl (review #6).
        let image: string | undefined;
        try {
          image = (await previewImage?.(canvas)) ?? undefined;
        } catch {
          image = undefined;
        }
        return canvasCard(publicOrigin(config, host), path, canvas, image ?? brandImage);
      }
      const res = await gatedPreview(path, host, ua, canvas, c.req.query());
      return res ?? next();
    }

    // (2) A guest/org principal is a real visitor → serve the real content.
    if (principal) return next();

    // (3) Signed-out navigation: generic card + redirect to login (oidc only).
    if (config.auth.mode !== "oidc") return next();
    if (!isGetDoc) return next();
    // A session cookie means a (possibly signed-in) human — let the gateway decide.
    // Relative navigation in a historical sandbox needs the normal
    // gateway and role checks even when the Lax login cookie is absent.
    if (getCookie(c, SESSION_COOKIE) || isPreviewAsset(path)) return next();
    // A gated canvas whose link preview is on (its own choice, or the admin default
    // for a whole-org canvas) can show its own card. Only look up crawler and image requests.
    if (isPreviewPath(path) || CRAWLER_UA.test(ua)) {
      const canvas = await targetCanvas(host, path);
      if (canvas) {
        const res = await gatedPreview(path, host, ua, canvas, c.req.query());
        if (res) return res;
      }
    }
    if (
      !looksLikeDocument(
        c.req.header("accept") ?? "",
        c.req.header("sec-fetch-dest") ?? undefined,
        ua,
      )
    ) {
      return next();
    }
    const origin = publicOrigin(config, host);
    // Forward where the visitor was headed so they return to the shared canvas after
    // sign-in, not the apex welcome page.
    const loginHref = loginUrl(config, requestReturnTo(config, host, c.req.url));
    // On a canvas link, name the card after the slug in the URL: text the sharer already
    // pasted, read without a lookup so an unknown slug gets the same card (no oracle).
    const slug = requestSlug(host, path);
    return htmlResponse(
      renderPreviewShell(origin, path, {
        loginHref,
        image: brandImage,
        ...(slug ? { title: slug, description: PRIVATE_CANVAS_DESC } : {}),
      }),
    );
  });
}

/** Third-party copies cannot be recalled. Avoid caching gated bytes at our edge. */
function imageResponse(bytes: Uint8Array): Response {
  const headers = new Headers();
  baseSecurityHeaders(headers);
  headers.set("Content-Type", "image/webp");
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Robots-Tag", "noindex");
  return new Response(new Uint8Array(bytes), { status: 200, headers });
}

function htmlResponse(html: string): Response {
  const headers = new Headers();
  baseSecurityHeaders(headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  // Don't cache (a later sign-in must reach real content) and keep the gated app
  // out of search indexes. A public_link's card is also kept out of search — a
  // public link is "anyone with the URL", not "search-discoverable".
  headers.set("Cache-Control", "no-store");
  headers.set("X-Robots-Tag", "noindex");
  return new Response(html, { status: 200, headers });
}

/**
 * The signed-out preview page: OG/Twitter card + (for the generic gated card) an
 * immediate redirect to login. The per-canvas public card passes `redirect:false`
 * — it is served only to crawlers, so there is no human to forward.
 */
export function renderPreviewShell(
  origin: string,
  path: string,
  opts: {
    title?: string;
    description?: string;
    redirect?: boolean;
    loginHref?: string;
    image?: string;
  } = {},
): string {
  const base = origin.replace(/\/$/, "");
  const image = escapeHtml(opts.image ?? `${base}/og.png`);
  const url = escapeHtml(`${base}${path}`);
  const title = escapeHtml(opts.title ?? PREVIEW_TITLE);
  const desc = escapeHtml(opts.description ?? PREVIEW_DESC);
  const redirect = opts.redirect ?? true;
  // The href is built from validated input (loginUrl → safeReturnTo) and the query
  // value is percent-encoded, so it carries no HTML/JS metacharacters; escape it for
  // the attribute and JS-string contexts anyway as defense in depth.
  const loginHref = opts.loginHref ?? "/auth/login";
  const loginAttr = escapeAttribute(loginHref);
  const loginJs = escapeHtml(loginHref);
  // The server never sees the `#fragment`, and static canvases often route on it
  // (`#/board/42`). The script carries it into the returnTo (always the last query
  // parameter) so sign-in lands on that view, not the canvas's home page.
  const carryHash = loginHref.includes("?returnTo=") ? `+encodeURIComponent(location.hash)` : "";
  const redirectHead = redirect
    ? `<meta http-equiv="refresh" content="0; url=${loginAttr}">
<script>location.replace("${loginJs}"${carryHash});</script>`
    : "";
  const body = redirect
    ? `<p>Sign in to open this shared canvas… <a href="${loginAttr}">Continue</a></p>`
    : `<p>${title}</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="robots" content="noindex">
<meta name="description" content="${desc}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="canvas-drop">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${desc}">
<meta name="twitter:image" content="${image}">
${redirectHead}
<style>
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center;
    font: 15px/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    background: ${BRAND_TOKENS.dark.canvas}; color: ${BRAND_TOKENS.dark.muted}; }
  a { color: ${BRAND_TOKENS.dark.accent}; text-decoration: none; }
</style>
</head>
<body>
  ${body}
</body>
</html>`;
}
