import { accountAvatarCss, accountAvatarHue, BRAND, rampCssVars } from "@canvas-drop/shared";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { accountChooserUrl, loginUrl, requestReturnTo } from "../auth/return-to.js";
import { resolveRequest } from "../routing/resolve-request.js";
import { BRAND_FONTS, BRAND_MARK } from "./brand.js";
import { baseSecurityHeaders } from "./security-headers.js";
import type { AppEnv } from "./types.js";

export interface ErrorPageDetails {
  status: number;
  code: string;
  title?: string;
  message?: string;
  hint?: string;
  requestPath?: string;
  actionHref?: string;
  actionLabel?: string;
  /** Suppress the identity footer (Signed in as … / Sign in) on this page. Set for
   *  the public disabled-canvas page, which must look identical to every visitor
   *  (anyone-with-URL neutrality) rather than reveal who is signed in. */
  hideIdentity?: boolean;
}

/**
 * The recovery affordances an error page can offer, derived from the typed config +
 * the resolved request identity (never the client). Computed once per render so the
 * link to the dashboard is ABSOLUTE — on a canvas subdomain a relative `/` points at
 * the canvas, not the dashboard, which is the bug this fixes.
 */
interface RecoveryContext {
  /** Absolute app/dashboard base (no trailing slash), e.g. `https://canvas.example.com`. */
  appBase: string;
  /** Present when a session-owning mode (oidc/dev) has a signed-in org member. */
  identity?: { email: string };
  /** Absolute logout URL — present iff `identity` is. */
  logoutHref?: string;
  /** Absolute sign-in URL (oidc, signed out) carrying where the visitor was headed. */
  signInHref?: string;
  /** Absolute account-chooser URL (oidc, signed in) — multi-account switching. */
  switchHref?: string;
  /** Canvas 404 for a signed-in member (oidc): offer another account. `accessibleAs`
   *  is set only when one of the visitor's own other accounts may open the canvas;
   *  `hasOthers` when the browser holds any other account (the same for every canvas). */
  otherAccount?: { href: string; accessibleAs?: string; hasOthers: boolean };
}

/**
 * Build the recovery context from the request. Identity + auth mode come from the
 * server-side context (gateway-resolved `user`, configured mode) — NEVER the client,
 * and NEVER from the access decision, so a genuine 404 and an access-denied 404 (which
 * the §12.0 no-leak rule keeps byte-identical) render the same footer. Returns
 * `undefined` only when config isn't on the context (unit tests with a bare app),
 * in which case the renderer falls back to the legacy relative `/` link.
 */
function recoveryContext(c: Context<AppEnv>): RecoveryContext | undefined {
  const config = c.get("config");
  if (!config) return undefined;
  const appBase = config.baseUrl.replace(/\/$/, "");
  const mode = config.auth.mode;
  // `user` is set by the auth gateway on the way in; absent on pre-gateway public
  // pages and for anonymous/guest canvas visitors (guests set `principal`, not `user`).
  const user = c.get("user") as { email?: string } | undefined;

  // Identity footer + real logout only in session-owning modes, mirroring the
  // dashboard UserMenu's `canSignOut = authMode !== "proxy"`. In proxy mode the IAP
  // owns the session, so the app never offers sign-out.
  if (mode !== "proxy" && user?.email) {
    const signedIn = {
      appBase,
      identity: { email: user.email },
      logoutHref: `${appBase}/auth/logout`,
    };
    if (mode !== "oidc") return signedIn;
    // Multi-account (oidc): every signed-in error page can reach the account chooser,
    // carrying the visitor's destination so a switch lands them back here.
    const returnTo = requestReturnTo(config, c.req.header("host"), c.req.url);
    const notFound = c.get("canvasNotFound");
    return {
      ...signedIn,
      switchHref: accountChooserUrl(config, returnTo),
      ...(notFound
        ? {
            otherAccount: {
              href: accountChooserUrl(config, returnTo, notFound.accessibleAs?.id),
              accessibleAs: notFound.accessibleAs?.email,
              hasOthers: !!notFound.hasOtherAccounts,
            },
          }
        : {}),
    };
  }

  // Signed out + app-owned login (oidc only) → an absolute sign-in carrying the
  // visitor's intended destination, so a canvas-subdomain bounce returns them there.
  if (mode === "oidc" && !user) {
    const returnTo = requestReturnTo(config, c.req.header("host"), c.req.url);
    return { appBase, signInHref: `${appBase}${loginUrl(config, returnTo)}` };
  }

  return { appBase };
}

interface ErrorBody {
  code?: unknown;
  error?: unknown;
  message?: unknown;
  path?: unknown;
}

/** HTML is opt-in: real browser navigations prefer text/html; API clients do not. */
export function wantsHtmlError(accept: string | null | undefined): boolean {
  if (!accept) return false;
  const htmlQ = mediaQuality(accept, "text/html");
  if (htmlQ <= 0) return false;
  const jsonQ = mediaQuality(accept, "application/json");
  const wildcardQ = Math.max(mediaQuality(accept, "*/*"), mediaQuality(accept, "application/*"));
  return htmlQ > jsonQ && htmlQ >= wildcardQ;
}

export function errorPageMiddleware() {
  return createMiddleware<AppEnv>(async (c, next) => {
    await next();

    if (c.req.method === "HEAD" || !wantsHtmlError(c.req.header("accept"))) return;
    const res = c.res;
    if (res.status < 400) return;
    if (!isJsonResponse(res)) return;

    const text = await res
      .clone()
      .text()
      .catch(() => "");
    if (!text) return;

    const body = parseBody(text);
    const details = detailsFromBody(c, res.status, res.statusText, body);
    const headers = new Headers(res.headers);
    htmlHeaders(headers);
    c.res = new Response(renderErrorPage(c, details), {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  });
}

export function errorResponse(
  c: Context<AppEnv>,
  details: ErrorPageDetails,
  jsonBody: Record<string, unknown>,
  headersInit?: ConstructorParameters<typeof Headers>[0],
): Response {
  const headers = new Headers(headersInit);
  baseSecurityHeaders(headers);
  appendVary(headers, "Accept");

  if (wantsHtmlError(c.req.header("accept")) && c.req.method !== "HEAD") {
    htmlHeaders(headers);
    return new Response(renderErrorPage(c, withRequestPath(c, details)), {
      status: details.status,
      headers,
    });
  }

  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(jsonBody), {
    status: details.status,
    headers,
  });
}

/**
 * The light + dark token palettes, factored out so callers that support a manual
 * theme override (the docs site, via a `data-theme` attribute matching the
 * dashboard) can re-assert either palette without duplicating the values.
 */
// Derived from the canonical BRAND_TOKENS (single source — no drift, no parallel
// ramp). Shadows are the only system-page-specific addition.
export const LIGHT_TOKENS = `${rampCssVars("light", "    ")}
    --shadow-color: 45 12% 38%;
    --shadow-panel: 0 18px 60px hsl(var(--shadow-color) / 0.09);`;

export const DARK_TOKENS = `${rampCssVars("dark", "    ")}
    --shadow-color: 45 8% 2%;
    --shadow-panel: 0 18px 60px hsl(var(--shadow-color) / 0.5);`;

/**
 * Shared visual chrome for self-contained system pages (the branded 4xx/5xx
 * error pages AND the canvas password gate, §14.5). Both pages emit this token
 * block + brand header so they render in ONE design language and cannot drift
 * apart. Page-specific layout (error meta grid, gate form) is layered after.
 */
const SYSTEM_LAYOUT = `
  :root {
    color-scheme: light dark;
${LIGHT_TOKENS}
    --font-serif: ${BRAND.fontSerif};
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    min-height: 100dvh;
    display: grid;
    place-items: center;
    padding: clamp(1.5rem, 5vw, 4rem);
    background:
      radial-gradient(circle at 18% 12%, color-mix(in srgb, var(--accent-subtle), transparent 30%), transparent 32rem),
      linear-gradient(155deg, var(--canvas), var(--surface-sunken));
    color: var(--fg);
    font: .9375rem/1.55 ${BRAND.fontSans};
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  /* Flat + card-less: content sits on the page (brand mark + content), not boxed in
     a heavy card with a filled header bar — mirrors the dashboard's flat surfaces. */
  main { width: min(100%, 40rem); min-width: 0; overflow-wrap: anywhere; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  .brand {
    display: flex;
    align-items: center;
    gap: .6rem;
    margin: 0 0 clamp(2rem, 6vw, 3rem);
    font-weight: 650;
    letter-spacing: -.011em;
  }
  .mark {
    width: 1.9rem;
    height: 1.9rem;
    flex: 0 0 auto;
  }
  @media (prefers-color-scheme: dark) {
    :root {
${DARK_TOKENS}
    }
  }
  /* Manual theme override (data-theme), set pre-paint by SYSTEM_THEME_INIT from the
     dashboard's canvas-drop-theme choice. The attribute selectors outrank the media
     query, so an explicit light/dark choice wins over the OS — matching the docs. */
  :root[data-theme="dark"] {
${DARK_TOKENS}
  }
  :root[data-theme="light"] {
${LIGHT_TOKENS}
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: .01ms !important;
      transition-duration: .01ms !important;
    }
  }`;

// Canvas subdomains own every static path, including /fonts. On those hosts
// the same family stacks fall back locally, without requesting tenant files.
export const SYSTEM_PAGE_STYLES = BRAND_FONTS + SYSTEM_LAYOUT;
export const CANVAS_HOST_STYLES = SYSTEM_LAYOUT;

/**
 * Pre-paint theme sync for self-contained server pages. Mirrors the dashboard +
 * docs mechanism: an explicit `?theme=light|dark` wins for the initial paint, else
 * the persisted `canvas-drop-theme` choice, else the OS (no attribute → the
 * prefers-color-scheme media query). Inline + synchronous in <head> so there's no
 * flash. Static markup (no user input), so it needs no CSP relaxation beyond the
 * pages' existing policy (which sets no script-src).
 *
 * NOTE: localStorage is per-origin — this carries the dashboard's choice on
 * app-origin pages (and path-mode canvas pages), but NOT onto canvas subdomains
 * (different origin); those still follow the OS. See the brand-conventions learning.
 */
export const SYSTEM_THEME_INIT = `<script>
  (() => {
    try {
      const p = new URLSearchParams(location.search).get("theme");
      const s = localStorage.getItem("canvas-drop-theme");
      const c = p === "light" || p === "dark" ? p : (s === "light" || s === "dark" ? s : "system");
      if (c !== "system") document.documentElement.setAttribute("data-theme", c);
    } catch (_) {
      /* private mode / no storage — fall back to prefers-color-scheme */
    }
  })();
</script>`;

/** The canvas-drop logo + wordmark header, shared by every system page. */
export const SYSTEM_PAGE_BRAND = `    <div class="brand">
      ${BRAND_MARK}
      <span>canvas-drop</span>
    </div>`;

/** The brand mark in an inline (`<span>`) wrapper, for contexts that nest it
 * inside an anchor (the docs topbar). Computed once here so callers never do
 * string surgery on `SYSTEM_PAGE_BRAND`'s markup. */
export const SYSTEM_PAGE_BRAND_INLINE = SYSTEM_PAGE_BRAND.replace(
  '<div class="brand">',
  '<span class="brand">',
).replace("</div>", "</span>");

function renderErrorPage(c: Context<AppEnv>, input: ErrorPageDetails): string {
  const recovery = recoveryContext(c);
  const config = c.get("config");
  const servesFonts =
    !config ||
    resolveRequest({ host: c.req.header("host") ?? "", pathname: "/fonts/" }, config).role ===
      "dashboard";
  const details = normalizeDetails(input);
  const title = escapeHtml(details.title);
  const message = escapeHtml(details.message);
  const code = escapeHtml(details.code);
  const status = escapeHtml(String(details.status));
  const path = details.requestPath ? escapeHtml(details.requestPath) : "";
  const hint = details.hint ? escapeHtml(details.hint) : "";
  // The primary action: an explicit override (e.g. "Try signing in again"), else the
  // ABSOLUTE dashboard link from config (so it works off a canvas subdomain), else the
  // legacy relative `/` when config isn't on the context (bare unit-test apps). Read
  // from `input` (not `details`) — normalizeDetails defaults the href to `/`, which
  // would otherwise mask the recovery-aware fallback below.
  const dashboardHref = escapeAttribute(
    input.actionHref ?? (recovery ? `${recovery.appBase}/` : "/"),
  );
  const dashboardLabel = escapeHtml(details.actionLabel ?? "Open dashboard");

  // Identity affordances — suppressed when `hideIdentity` is set (the public disabled
  // page). A signed-out oidc visitor gets a secondary "Sign in"; a signed-in member
  // gets a "Signed in as … · Sign out" line. Both absolute (app origin).
  const showIdentity = recovery && !details.hideIdentity;
  const signInHref = showIdentity ? recovery.signInHref : undefined;
  const identity = showIdentity ? recovery.identity : undefined;
  const signIn = signInHref
    ? `<a class="ghost" href="${escapeAttribute(signInHref)}">Sign in</a>`
    : "";
  // Canvas 404 for a signed-in member (multi-account) gets its own page: it's about
  // which account you're using, not about an HTTP error, so the code/path details go.
  //  - another of your accounts can open it → "Switch account to open this canvas",
  //    with that account as a card and switching as the primary action;
  //  - none can → "Can't open this canvas", worded so a missing canvas and a forbidden
  //    one still read exactly the same (§12.0 no-leak), offering another account.
  const other = identity ? recovery?.otherAccount : undefined;
  const signOutLabel = other?.hasOthers ? "Sign out of all accounts" : "Sign out";
  const switchLink =
    identity && recovery?.switchHref && !other
      ? ` · <a class="textlink" href="${escapeAttribute(recovery.switchHref)}">Switch account</a>`
      : "";
  const identityLine =
    identity && recovery?.logoutHref
      ? `<p class="identity">Signed in as <strong>${escapeHtml(identity.email)}</strong>${switchLink} · <a class="textlink" href="${escapeAttribute(recovery.logoutHref)}">${signOutLabel}</a></p>`
      : "";

  const dashboard = `<a${other ? ' class="ghost"' : ""} href="${dashboardHref}">${dashboardLabel}</a>`;
  let pageTitle = title;
  let heading = title;
  let lede = `<p class="message">${message}</p>`;
  let meta = `<details class="technical"><summary>Technical details</summary><dl class="meta">
        <dt>Status</dt><dd>HTTP ${status}</dd>
        <dt>Code</dt><dd>${code}</dd>
        ${path ? `<dt>Path</dt><dd>${path}</dd>` : ""}
      </dl></details>`;
  let accountCard = "";
  let actions = `${dashboard}${signIn}`;
  if (identity && other) {
    const current = escapeHtml(identity.email);
    const href = escapeAttribute(other.href);
    meta = "";
    if (other.accessibleAs) {
      const email = escapeHtml(other.accessibleAs);
      const hue = accountAvatarHue(other.accessibleAs);
      pageTitle = "Switch account to open this canvas";
      heading = pageTitle;
      lede = `<p class="message">You're signed in as <strong>${current}</strong>, which can't open this canvas. Your other account can.</p>`;
      accountCard = `<div class="account-card">
        <span class="avatar avatar-h" style="--avatar-hue: ${hue}" aria-hidden="true">${escapeHtml(initialOf(other.accessibleAs))}</span>
        <span class="who"><strong>${email}</strong><span>Can open this canvas</span></span>
      </div>`;
      actions = `<a href="${href}">Switch to ${email}</a>${dashboard}`;
    } else {
      pageTitle = "Can't open this canvas";
      heading = pageTitle;
      lede = `<p class="message">This canvas doesn't exist, or <strong>${current}</strong> doesn't have access to it.</p>`;
      const label = other.hasOthers ? "Use another account" : "Sign in with another account";
      actions = `<a href="${href}">${label}</a>${dashboard}`;
    }
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${pageTitle === title ? `${status} ${title}` : pageTitle}</title>
${SYSTEM_THEME_INIT}
<style>
${servesFonts ? SYSTEM_PAGE_STYLES : CANVAS_HOST_STYLES}
  .technical { margin-top: 1.5rem; color: var(--muted); font-size: .875rem; }
  .technical summary { cursor: pointer; }
  .technical summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  h1 {
    margin: 0;
    max-width: 14ch;
    color: var(--fg);
    font-family: var(--font-serif);
    font-optical-sizing: auto;
    font-weight: 500;
    font-size: clamp(2.25rem, 7vw, 3.75rem);
    line-height: 1.02;
    letter-spacing: -.02em;
  }
  .message {
    margin: 1.25rem 0 0;
    max-width: 54ch;
    color: var(--muted);
    font-size: 1.0625rem;
    line-height: 1.6;
  }
  /* Flat spec list — hairline-divided rows, not a sunken boxed panel. */
  .meta {
    display: grid;
    grid-template-columns: minmax(5rem, auto) 1fr;
    margin: .75rem 0 0;
    border-top: 1px solid var(--border);
  }
  dt {
    align-self: center;
    padding: .7rem 1rem .7rem 0;
    border-bottom: 1px solid var(--border);
    color: var(--subtle);
    font-size: .75rem;
    font-weight: 600;
  }
  dd {
    min-width: 0;
    margin: 0;
    padding: .7rem 0;
    border-bottom: 1px solid var(--border);
    overflow-wrap: anywhere;
    color: var(--fg);
    font: .8125rem/1.45 ui-monospace, "SF Mono", Menlo, monospace;
  }
  /* A quiet accent note (callout), not a bordered box. */
  .hint {
    margin: 1.25rem 0 0;
    padding: .8rem 1rem;
    border-radius: .625rem;
    background: var(--accent-subtle);
    color: var(--accent);
    font-size: .9rem;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: .75rem;
    margin-top: 1.75rem;
  }
  a {
    display: inline-flex;
    min-height: 2.5rem;
    align-items: center;
    justify-content: center;
    border-radius: .5rem;
    background: var(--accent);
    color: var(--accent-fg);
    padding: .6rem .95rem;
    font-size: .875rem;
    font-weight: 650;
    text-decoration: none;
    transition: transform .1s cubic-bezier(.16, 1, .3, 1), background-color .1s cubic-bezier(.16, 1, .3, 1);
  }
  a:hover { background: var(--accent-hover); }
  a:active { transform: translateY(1px); }
  a:focus-visible { outline: 2px solid var(--accent-hover); outline-offset: 2px; }
  /* Secondary (outline) action — e.g. "Sign in" alongside the primary dashboard button. */
  a.ghost { background: transparent; color: var(--fg); border: 1px solid var(--border); }
  a.ghost:hover { background: var(--surface-sunken); }
  /* Quiet identity line beneath the actions, with an inline (not buttoned) Sign out link. */
  .identity { margin: 1.25rem 0 0; color: var(--subtle); font-size: .8125rem; }
  .identity strong { color: var(--fg); font-weight: 600; }
  .identity a.textlink {
    display: inline;
    min-height: 0;
    padding: 0;
    border-radius: 0;
    background: none;
    color: var(--accent);
    font-weight: 600;
    text-decoration: underline;
  }
  .identity a.textlink:hover { background: none; color: var(--accent-hover); }
  .message strong { color: var(--fg); font-weight: 600; }
  /* The wrong-account headings are sentences, not two-word error titles. */
  h1.account { max-width: 20ch; font-size: clamp(2rem, 5.5vw, 2.75rem); line-height: 1.1; }
  /* The account that can open the canvas (multi-account wrong-account page). */
  .account-card {
    display: flex; align-items: center; gap: .75rem;
    margin: 1.5rem 0 0; padding: .85rem 1rem;
    border: 1px solid var(--border); border-radius: .75rem; background: var(--surface);
  }
  .avatar {
    display: inline-grid; place-items: center; flex: none; width: 2.25rem; height: 2.25rem;
    border-radius: 999px; font-weight: 650; font-size: .9rem;
  }
${accountAvatarCss(".avatar-h")}
  .who { display: flex; min-width: 0; flex-direction: column; font-size: .875rem; }
  .who strong { overflow-wrap: anywhere; color: var(--fg); font-weight: 600; }
  .who span { color: var(--accent); font-size: .8125rem; font-weight: 600; }
</style>
</head>
<body>
  <main>
${SYSTEM_PAGE_BRAND}
    <section class="content" aria-labelledby="error-title">
      <h1 id="error-title"${accountCard || (identity && other) ? ' class="account"' : ""}>${heading}</h1>
      ${lede}
      ${hint ? `<p class="hint">${hint}</p>` : ""}
      ${accountCard}
      <div class="actions">${actions}</div>
      ${identityLine}
      ${meta}
    </section>
  </main>
</body>
</html>`;
}

/** First letter of an email, for an avatar disc. */
function initialOf(email: string): string {
  return (email.trim()[0] ?? "?").toUpperCase();
}

function detailsFromBody(
  c: Context<AppEnv>,
  status: number,
  statusText: string,
  body: ErrorBody,
): ErrorPageDetails {
  const code = stringField(body.code) ?? stringField(body.error) ?? `http_${status}`;
  const path = stringField(body.path) ?? requestPath(c);
  return {
    status,
    code,
    title: titleFor(status, code, statusText),
    message: stringField(body.message) ?? fallbackMessage(status, code, statusText),
    requestPath: path,
  };
}

function withRequestPath(c: Context<AppEnv>, details: ErrorPageDetails): ErrorPageDetails {
  return { ...details, requestPath: details.requestPath ?? requestPath(c) };
}

function normalizeDetails(
  input: ErrorPageDetails,
): Required<Omit<ErrorPageDetails, "hint" | "hideIdentity">> &
  Pick<ErrorPageDetails, "hint" | "hideIdentity"> {
  const code = input.code || `http_${input.status}`;
  return {
    status: input.status,
    code,
    title: input.title ?? titleFor(input.status, code, ""),
    message: input.message ?? fallbackMessage(input.status, code, ""),
    requestPath: input.requestPath ?? "",
    actionHref: input.actionHref ?? "/",
    actionLabel: input.actionLabel ?? "Open dashboard",
    hint: input.hint,
    hideIdentity: input.hideIdentity,
  };
}

function titleFor(status: number, code: string, statusText: string): string {
  switch (code) {
    case "dashboard_not_built":
      return "Dashboard not built";
    case "disabled":
      return "This canvas is disabled";
    case "not_implemented":
      return "Not implemented";
    case "rate_limited":
    case "RATE_LIMITED":
      return "Too many requests";
    default:
      break;
  }

  if (status === 401) return "Sign in required";
  if (status === 403) return "Access denied";
  if (status === 404) return "Page not found";
  if (status === 429) return "Too many requests";
  if (status === 500) return "Internal server error";
  if (status === 503) return "Service unavailable";
  return statusText || "Request failed";
}

function fallbackMessage(status: number, code: string, statusText: string): string {
  if (status === 500) return "The server hit an unexpected problem. Please try again.";
  if (status === 404)
    return "This link isn't available. Check the address or ask the person who shared it.";
  if (status === 503) return "This service is temporarily unavailable. Please try again shortly.";
  const human = humanizeCode(code);
  if (human) return `${human}.`;
  return statusText || "Request failed.";
}

function humanizeCode(code: string): string {
  return code
    .replace(/^http_\d+$/i, "")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());
}

function isJsonResponse(res: Response): boolean {
  return (res.headers.get("content-type") ?? "").toLowerCase().includes("application/json");
}

function parseBody(text: string): ErrorBody {
  try {
    const parsed = JSON.parse(text) as ErrorBody;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function requestPath(c: Context<AppEnv>): string {
  try {
    return new URL(c.req.url).pathname;
  } catch {
    return c.req.path;
  }
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function htmlHeaders(headers: Headers): void {
  baseSecurityHeaders(headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  if (!headers.has("Content-Security-Policy")) {
    headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  }
  headers.delete("Content-Length");
  appendVary(headers, "Accept");
}

function appendVary(headers: Headers, value: string): void {
  const current = headers.get("Vary");
  if (!current) {
    headers.set("Vary", value);
    return;
  }
  const parts = current.split(",").map((part) => part.trim().toLowerCase());
  if (!parts.includes(value.toLowerCase())) headers.set("Vary", `${current}, ${value}`);
}

function mediaQuality(accept: string, mediaType: string): number {
  let best = 0;
  for (const part of accept.split(",")) {
    const [rawType, ...params] = part.trim().split(";");
    if (!rawType) continue;
    if (rawType.trim().toLowerCase() !== mediaType) continue;
    const q = params
      .map((param) => param.trim())
      .find((param) => param.toLowerCase().startsWith("q="));
    const parsed = q ? Number(q.slice(2)) : 1;
    if (Number.isFinite(parsed)) best = Math.max(best, Math.max(0, Math.min(1, parsed)));
  }
  return best;
}

/** Escape a string for safe interpolation into HTML text or attribute context.
 * Shared by every self-rendered server page (error, legal, password gate, docs). */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

export function escapeAttribute(value: string): string {
  return escapeHtml(value);
}
