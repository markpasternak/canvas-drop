import { createHmac, timingSafeEqual } from "node:crypto";
import type { Config } from "@canvas-drop/shared";
import type { Canvas } from "@canvas-drop/shared/db";
import { getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { AuditLog } from "../audit/audit-log.js";
import {
  CANVAS_HOST_STYLES,
  escapeHtml,
  SYSTEM_PAGE_BRAND,
  SYSTEM_PAGE_STYLES,
  SYSTEM_THEME_INIT,
} from "../http/error-pages.js";
import { type RateLimitStore, takeToken } from "../http/rate-limit.js";
import type { AppEnv } from "../http/types.js";
import { principalAttributionId, requestPrincipal } from "./authorization.js";
import { PasswordCheckBusy, verifyPassword } from "./password.js";

const GATE_COOKIE = "__canvasdrop_gate";

/**
 * HMAC-sign a gate grant bound to the canvas id + its current passwordVersion.
 * Rotating the password bumps passwordVersion (U14), so outstanding cookies stop
 * validating — revocation invalidates gate cookies (D23).
 *
 * Code scanning reports `js/insufficient-password-hash` against this line purely
 * because of the name `passwordVersion`. It is not a password hash: both inputs
 * are non-secret (a canvas id and a monotonic counter), and the unforgeability
 * comes from the HMAC key — `config.sessionSecret` — not from the cost of the
 * digest, which is exactly what an HMAC is for. The real password check is argon2
 * via {@link verifyPassword} in the gate POST below.
 *
 * The alert is dismissed in the Security tab ("won't fix"); CodeQL honours no
 * in-source suppression comment, so this note is the only durable record of why.
 */
function signGrant(secret: string, canvasId: string, passwordVersion: number): string {
  const mac = createHmac("sha256", secret).update(`${canvasId}.${passwordVersion}`).digest("hex");
  return `${passwordVersion}.${mac}`;
}

function verifyGrant(secret: string, canvas: Canvas, cookieValue: string | undefined): boolean {
  if (!cookieValue) return false;
  const dot = cookieValue.indexOf(".");
  if (dot < 0) return false;
  const version = Number(cookieValue.slice(0, dot));
  if (version !== canvas.passwordVersion) return false; // rotated → invalid
  const expected = signGrant(secret, canvas.id, canvas.passwordVersion);
  const a = Buffer.from(cookieValue);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Check a gate submission. The exact input is tried first, so a password whose owner
 * set it with surrounding spaces keeps working. If that fails and the input carries
 * leading or trailing whitespace (a copy from chat or email often adds a space), the
 * trimmed input gets one more try. Passwords are trimmed when set, so for new passwords
 * this only ever forgives whitespace the visitor added by accident.
 */
async function verifyGatePassword(
  storedHash: string,
  password: string,
  log: Parameters<typeof verifyPassword>[2],
): Promise<boolean> {
  if (await verifyPassword(storedHash, password, log)) return true;
  const trimmed = password.trim();
  return trimmed !== password && trimmed !== "" && verifyPassword(storedHash, trimmed, log);
}

/**
 * Cookie scope. Subdomain mode: each canvas is its own origin, so the grant is
 * host-only (no Domain) and never sent to sibling canvas subdomains. Path mode:
 * all canvases share one host, so the grant is scoped to the canvas path prefix.
 */
function gateCookieOptions(config: Config, slug: string) {
  return {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: "Lax" as const,
    // No trailing slash: a cookie path of `/c/<slug>/` is not sent for `/c/<slug>`, so a
    // visitor who opened the link without the slash was redirected back to a gate that
    // could never see the grant it had just minted. `/c/<slug>` still never matches a
    // sibling like `/c/<slug>-2` (RFC 6265 §5.1.4 requires a `/` after the prefix).
    path: config.urlMode === "subdomain" ? "/" : `/c/${slug}`,
  };
}

export interface PasswordGateDeps {
  config: Config;
  audit: AuditLog;
  /** Shared rate-limit store (M7) — throttles gate attempts (§12.3 5/min/user). */
  rateLimitStore?: RateLimitStore;
}

/**
 * Password gate (§6.3.7, §12.1.3). Runs after canvasAccess (U15) only when
 * `needsPasswordGate` is set. A valid grant cookie proceeds to serving; a POST
 * with the right password mints the cookie; otherwise the gate page is shown.
 */
export function passwordGate(deps: PasswordGateDeps) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!c.get("needsPasswordGate")) return next();
    const canvas = c.get("canvas") as Canvas;
    const secret = deps.config.sessionSecret;

    if (verifyGrant(secret, canvas, getCookie(c, GATE_COOKIE))) {
      return next();
    }

    const showGate = (state?: PasswordGateState) =>
      gatePage(canvas.title, state, deps.config.urlMode);

    // Gate submission: a POST carrying the password.
    if (c.req.method === "POST") {
      // Throttle password-gate attempts (§12.3 5/min/user/canvas) — slows brute
      // force of a protected canvas's password (§12.0 #3).
      if (deps.rateLimitStore && deps.config.rateLimit.enabled) {
        // Key by the member's id, or by client IP for an anonymous public visitor
        // (no org user on a public_link canvas, U11).
        const principal = requestPrincipal(c);
        const bucket =
          principal.kind === "member" ? principal.id : `anon:${c.get("clientIp") ?? "unknown"}`;
        const r = takeToken(
          deps.rateLimitStore,
          `pwgate:${bucket}:${canvas.id}`,
          deps.config.rateLimit.passwordGatePerMin,
        );
        if (!r.allowed) {
          c.header("Retry-After", String(r.retryAfterSec));
          return c.html(showGate({ kind: "rate_limited", retryAfterSec: r.retryAfterSec }), 429);
        }
      }
      const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
      const password = typeof form.password === "string" ? form.password : "";
      let ok = false;
      try {
        ok = canvas.passwordHash
          ? await verifyGatePassword(canvas.passwordHash, password, c.get("log"))
          : false;
      } catch (err) {
        if (!(err instanceof PasswordCheckBusy)) throw err;
        // Too many checks in flight instance-wide: ask the visitor to retry shortly.
        c.header("Retry-After", "2");
        return c.html(showGate({ kind: "busy", retryAfterSec: 2 }), 503);
      }
      deps.audit.recordAudit({
        action: "password_attempt",
        actorId: principalAttributionId(c),
        targetId: canvas.id,
        meta: { success: ok },
        ip: c.get("clientIp"),
      });
      if (ok) {
        setCookie(
          c,
          GATE_COOKIE,
          signGrant(secret, canvas.id, canvas.passwordVersion),
          gateCookieOptions(deps.config, canvas.slug),
        );
        return c.redirect(c.req.path, 303); // re-GET, now past the gate
      }
      return c.html(showGate({ kind: "incorrect" }), 401);
    }

    return c.html(showGate(), 401);
  });
}

/**
 * The password-gate page. Shares the branded system-page chrome (tokens + logo
 * header) with the 4xx/5xx error pages so a recipient opening a protected share
 * link sees the same design language, not a one-off (§14.5). Only the form is
 * gate-specific.
 */
export type PasswordGateState =
  | { kind: "incorrect" }
  | { kind: "rate_limited" | "busy"; retryAfterSec: number };

export function gatePage(
  title: string,
  state?: PasswordGateState,
  mode: Config["urlMode"] = "path",
): string {
  const name = title ? escapeHtml(title) : "This canvas";
  const wait = state && "retryAfterSec" in state ? Math.max(1, Math.ceil(state.retryAfterSec)) : 0;
  const error =
    state?.kind === "incorrect"
      ? "Incorrect password. Try again."
      : state?.kind === "rate_limited"
        ? `Too many attempts. Try again in ${wait} second${wait === 1 ? "" : "s"}.`
        : state?.kind === "busy"
          ? `Password verification is busy. Try again in ${wait} second${wait === 1 ? "" : "s"}.`
          : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="robots" content="noindex">
<title>Password required</title>
${SYSTEM_THEME_INIT}
<style>
${mode === "subdomain" ? CANVAS_HOST_STYLES : SYSTEM_PAGE_STYLES}
  main { width: min(100%, 27rem); }
  .content { padding: clamp(1.5rem, 4vw, 2rem); }
  h1 { overflow-wrap: anywhere; margin: 0; color: var(--fg); font-family: var(--font-serif); font-optical-sizing: auto; font-weight: 500; font-size: 1.6rem; line-height: 1.2; letter-spacing: -.015em; }
  .lede { margin: .5rem 0 1.25rem; color: var(--muted); font-size: .9rem; }
  .err {
    margin: 0 0 .85rem;
    padding: .6rem .75rem;
    border: 1px solid color-mix(in srgb, var(--accent) 25%, var(--border));
    border-radius: .6rem;
    background: var(--accent-subtle);
    color: var(--accent);
    font-size: .85rem;
  }
  input {
    width: 100%;
    min-height: 2.75rem;
    box-sizing: border-box;
    padding: .6rem .75rem;
    margin: 0 0 .85rem;
    border: 1px solid var(--border-strong);
    border-radius: .5rem;
    background: var(--surface-raised);
    color: var(--fg);
    font: inherit;
  }
  input[name="password"] { font-size: 1rem; }
  input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-color: var(--accent); }
  label { display: block; margin-bottom: .4rem; font-size: .9rem; font-weight: 600; }
  .show { min-height: 2.75rem; display: flex; align-items: center; gap: .5rem; margin-bottom: 1rem; font-weight: 400; }
  .show[hidden] { display: none; }
  .show input { min-height: auto; width: auto; margin: 0; accent-color: var(--accent); }
  .help { color: var(--muted); font-size: .875rem; line-height: 1.5; }
  button {
    width: 100%;
    min-height: 2.75rem;
    padding: .6rem;
    border: 0;
    border-radius: .5rem;
    background: var(--accent);
    color: var(--accent-fg);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
    transition: transform .1s cubic-bezier(.16, 1, .3, 1), background-color .1s cubic-bezier(.16, 1, .3, 1);
  }
  button:hover { background: var(--accent-hover); }
  button:active { transform: translateY(1px); }
  button:focus-visible { outline: 2px solid var(--accent-hover); outline-offset: 2px; }
</style>
</head>
<body>
  <main>
${SYSTEM_PAGE_BRAND}
    <section class="content">
      <h1>${name} is password-protected</h1>
      <p class="lede">Enter the password to continue.</p>
      ${error ? `<div class="err" id="password-error" role="alert">${error}</div>` : ""}
      <form method="POST">
        <label for="password">Password</label>
        <input id="password" type="password" name="password" autofocus autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" required aria-describedby="password-help${error ? " password-error" : ""}"${state?.kind === "incorrect" ? ' aria-invalid="true"' : ""}/>
        <label class="show" hidden id="show-password-label"><input id="show-password" type="checkbox"/>Show password</label>
        <button type="submit">Unlock</button>
      </form>
      <p class="help" id="password-help">Ask the person who shared this canvas for its password.</p>
    </section>
  </main>
<script>document.getElementById("show-password-label").hidden=false;document.getElementById("show-password").addEventListener("change",function(){document.getElementById("password").type=this.checked?"text":"password";});</script>
</body>
</html>`;
}

export { GATE_COOKIE, signGrant, verifyGrant };
