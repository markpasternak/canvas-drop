import { type Config, LOGO_PATHS, LOGO_VIEWBOX, loadConfig } from "@canvas-drop/shared";
import type { User } from "@canvas-drop/shared/db";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { errorPageMiddleware, errorResponse, wantsHtmlError } from "./error-pages.js";
import { securityHeadersMiddleware } from "./security-headers.js";
import type { AppEnv } from "./types.js";

const HTML = { Accept: "text/html", Host: "art.canvases.example.com" } as const;

function subdomainConfig(mode: "oidc" | "dev" | "proxy"): Config {
  return loadConfig({
    CANVAS_DROP_AUTH_MODE: mode,
    CANVAS_DROP_URL_MODE: "subdomain",
    CANVAS_DROP_BASE_URL: "https://canvases.example.com",
    CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
    CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
    ...(mode === "oidc"
      ? {
          CANVAS_DROP_OIDC_ISSUER: "https://idp.example.com",
          CANVAS_DROP_OIDC_CLIENT_ID: "client",
          CANVAS_DROP_OIDC_CLIENT_SECRET: "secret",
        }
      : {}),
    ...(mode === "proxy" ? { CANVAS_DROP_TRUSTED_PROXY_IPS: "127.0.0.1" } : {}),
  });
}

/** App that mirrors prod wiring: config on the context, an optional signed-in user,
 *  then the error-page middleware — so a canvas-subdomain request renders the branded
 *  page with config-derived recovery affordances. */
function recoveryApp(config: Config, user?: Pick<User, "email">) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("config", config);
    if (user) c.set("user", user as User);
    await next();
  });
  app.use("*", securityHeadersMiddleware());
  app.use("*", errorPageMiddleware());
  // A non-existent canvas and an existing-but-forbidden canvas both surface this exact
  // JSON 404 (canvasAccess collapses them, §12.0 no-leak) → rewritten to HTML here.
  app.get("/denied", (c) => c.json({ error: "not_found" }, 404));
  app.get("/missing", (c) => c.json({ error: "not_found" }, 404));
  // canvasAccess's multi-account markers on a signed-in member's canvas 404.
  app.get("/canvas-none", (c) => {
    c.set("canvasNotFound", {});
    return c.json({ error: "not_found" }, 404);
  });
  app.get("/canvas-none-others", (c) => {
    c.set("canvasNotFound", { hasOtherAccounts: true });
    return c.json({ error: "not_found" }, 404);
  });
  app.get("/canvas-other", (c) => {
    c.set("canvasNotFound", {
      accessibleAs: { id: "u-bob", email: "bob@other.example" },
      hasOtherAccounts: true,
    });
    return c.json({ error: "not_found" }, 404);
  });
  app.get("/disabled", (c) =>
    errorResponse(
      c,
      { status: 403, code: "disabled", title: "This canvas is disabled", hideIdentity: true },
      { error: "disabled" },
    ),
  );
  return app;
}

/** Request a path and return the rendered HTML body (awaits Hono's sync-or-async request). */
async function htmlOf(app: Hono<AppEnv>, path: string): Promise<string> {
  const res = await app.request(path, { headers: HTML });
  return res.text();
}

function appFor() {
  const app = new Hono<AppEnv>();
  app.use("*", securityHeadersMiddleware());
  app.use("*", errorPageMiddleware());
  app.get("/missing", (c) => c.json({ error: "not_found", message: "No <page> & no stack" }, 404));
  app.get("/limited", (c) => {
    c.header("Retry-After", "12");
    c.header("X-RateLimit-Limit", "1");
    return c.json({ error: "rate_limited" }, 429);
  });
  app.get("/boom", () => {
    throw new Error("secret stack details");
  });
  app.notFound((c) =>
    errorResponse(
      c,
      {
        status: 404,
        code: "not_found",
        title: "Page not found",
        message: "There is no page at this address.",
      },
      { error: "not_found" },
    ),
  );
  app.onError((_, c) =>
    errorResponse(
      c,
      {
        status: 500,
        code: "internal_server_error",
        title: "Internal server error",
        message: "The server hit an unexpected problem. Please try again.",
      },
      { error: "internal_server_error" },
    ),
  );
  return app;
}

describe("wantsHtmlError", () => {
  it("only treats explicit text/html preference as a browser error-page request", () => {
    expect(wantsHtmlError(null)).toBe(false);
    expect(wantsHtmlError("*/*")).toBe(false);
    expect(wantsHtmlError("application/json")).toBe(false);
    expect(wantsHtmlError("application/json, text/html")).toBe(false);
    expect(wantsHtmlError("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")).toBe(
      true,
    );
  });
});

describe("errorPageMiddleware", () => {
  it("converts JSON errors to escaped HTML for browser navigations", async () => {
    const res = await appFor().request("/missing", { headers: { Accept: "text/html" } });

    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("vary")).toContain("Accept");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const html = await res.text();
    expect(html).toContain("canvas-drop");
    expect(html).toContain(`viewBox="${LOGO_VIEWBOX}"`);
    expect(html).toContain(LOGO_PATHS.frame.d);
    expect(html).toContain("Page not found");
    expect(html).toContain("No &lt;page&gt; &amp; no stack");
    expect(html).toContain("/missing");
  });

  it("leaves JSON untouched for API clients and ambiguous accepts", async () => {
    const json = await appFor().request("/missing", {
      headers: { Accept: "application/json" },
    });
    expect(json.headers.get("content-type")).toContain("application/json");
    expect(await json.json()).toEqual({
      error: "not_found",
      message: "No <page> & no stack",
    });

    const ambiguous = await appFor().request("/missing", { headers: { Accept: "*/*" } });
    expect(ambiguous.headers.get("content-type")).toContain("application/json");
    expect(await ambiguous.json()).toMatchObject({ error: "not_found" });
  });

  it("preserves rate-limit headers when rendering HTML", async () => {
    const res = await appFor().request("/limited", { headers: { Accept: "text/html" } });

    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("12");
    expect(res.headers.get("x-ratelimit-limit")).toBe("1");
    expect(await res.text()).toContain("Too many requests");
  });

  it("renders generic 500 pages without leaking thrown error details", async () => {
    const res = await appFor().request("/boom", { headers: { Accept: "text/html" } });

    expect(res.status).toBe(500);
    const html = await res.text();
    expect(html).toContain("Internal server error");
    expect(html).not.toContain("secret stack details");
  });

  it("uses the shared page for Hono notFound fallbacks", async () => {
    const res = await appFor().request("/no-route", { headers: { Accept: "text/html" } });

    expect(res.status).toBe(404);
    expect(await res.text()).toContain("There is no page at this address.");
  });
});

describe("error-page recovery actions", () => {
  it("uses local fallbacks on canvas hosts and loads brand fonts at the apex", async () => {
    const app = recoveryApp(subdomainConfig("dev"));
    for (const path of ["/missing", "/denied"]) {
      expect(await htmlOf(app, path)).not.toContain("/fonts/");
      const apex = await app.request(path, { headers: { ...HTML, Host: "canvases.example.com" } });
      expect(await apex.text()).toContain("/fonts/geist-latin-wght-normal.woff2");
    }
  });
  it("puts diagnostics in a disclosure after safe recovery without identifying the unavailable canvas", async () => {
    const html = await htmlOf(recoveryApp(subdomainConfig("dev")), "/missing");
    expect(html).toContain(
      "This link isn&#39;t available. Check the address or ask the person who shared it.",
    );
    expect(html).toContain('<details class="technical"><summary>Technical details</summary>');
    expect(html.indexOf('class="actions"')).toBeLessThan(
      html.indexOf('<details class="technical">'),
    );
    expect(html).not.toContain('<p class="kicker">');
  });
  it("links the dashboard ABSOLUTELY (not relative `/`) so it escapes a canvas subdomain", async () => {
    const html = await htmlOf(
      recoveryApp(subdomainConfig("oidc"), { email: "a@example.com" }),
      "/missing",
    );
    // The primary action points at the apex dashboard, never the canvas subdomain root.
    expect(html).toContain('href="https://canvases.example.com/"');
    expect(html).toContain("Open dashboard");
    // A bare `<a href="/">` (the old bug) would loop back to the canvas — must be gone.
    expect(html).not.toContain('<a href="/">');
  });

  it("shows a signed-in member's identity + a real absolute logout (oidc)", async () => {
    const html = await htmlOf(
      recoveryApp(subdomainConfig("oidc"), { email: "mark@example.com" }),
      "/missing",
    );
    expect(html).toContain("Signed in as");
    expect(html).toContain("mark@example.com");
    expect(html).toContain('href="https://canvases.example.com/auth/logout"');
  });

  it("shows logout in dev mode too (app owns the session)", async () => {
    const html = await htmlOf(
      recoveryApp(subdomainConfig("dev"), { email: "dev@example.com" }),
      "/missing",
    );
    expect(html).toContain("dev@example.com");
    expect(html).toContain("/auth/logout");
  });

  it("offers no sign-out in proxy mode (the IAP owns the session)", async () => {
    const html = await htmlOf(
      recoveryApp(subdomainConfig("proxy"), { email: "p@example.com" }),
      "/missing",
    );
    expect(html).not.toContain("Signed in as");
    expect(html).not.toContain("/auth/logout");
    // The absolute dashboard link is still there — that's the universal fix.
    expect(html).toContain('href="https://canvases.example.com/"');
  });

  it("offers an absolute sign-in carrying returnTo when signed out (oidc)", async () => {
    const html = await htmlOf(recoveryApp(subdomainConfig("oidc")), "/missing");
    expect(html).toContain("Sign in");
    expect(html).toContain("https://canvases.example.com/auth/login?returnTo=");
    // The intended canvas URL is carried so login returns the visitor there.
    expect(html).toContain(encodeURIComponent("https://art.canvases.example.com/missing"));
    expect(html).not.toContain("Signed in as");
  });

  it("keeps access-denied and genuine-404 pages identical apart from the path (no §12.0 leak)", async () => {
    // Both an existing-but-forbidden canvas and a non-existent one return the same JSON
    // 404; the rendered page must not key on the access decision. The only legitimate
    // difference is the echoed request path, so normalize it out and require the rest —
    // identity footer, actions, code, title, message — to be byte-identical.
    const app = recoveryApp(subdomainConfig("oidc"), { email: "a@example.com" });
    const [denied, missing] = await Promise.all([htmlOf(app, "/denied"), htmlOf(app, "/missing")]);
    // The path is echoed raw and (in the Switch account link's returnTo) URL-encoded.
    const norm = (html: string, path: string) =>
      html.replaceAll(encodeURIComponent(path), "PATH").replaceAll(path, "PATH");
    expect(norm(denied, "/denied")).toBe(norm(missing, "/missing"));
  });

  it("links the account chooser from a signed-in oidc page, carrying the destination", async () => {
    const html = await htmlOf(
      recoveryApp(subdomainConfig("oidc"), { email: "a@example.com" }),
      "/missing",
    );
    expect(html).toContain(">Switch account</a>");
    expect(html).toContain(
      `https://canvases.example.com/auth/accounts?returnTo=${encodeURIComponent("https://art.canvases.example.com/missing")}`,
    );
  });

  it("offers no account switching in dev or proxy mode", async () => {
    for (const mode of ["dev", "proxy"] as const) {
      const html = await htmlOf(
        recoveryApp(subdomainConfig(mode), { email: "a@example.com" }),
        "/canvas-none",
      );
      expect(html).not.toContain("/auth/accounts");
      expect(html).not.toContain("Use another account");
    }
  });

  it("words a canvas 404 as 'Can't open this canvas', the same for missing and forbidden", async () => {
    const html = await htmlOf(
      recoveryApp(subdomainConfig("oidc"), { email: "a@example.com" }),
      "/canvas-none",
    );
    expect(html).toContain("<title>Can't open this canvas</title>");
    expect(html).toContain(
      "This canvas doesn't exist, or <strong>a@example.com</strong> doesn't have access to it.",
    );
    // An account question, not an HTTP error: no status kicker or code/path details.
    expect(html).not.toContain("HTTP 404");
    expect(html).not.toContain("<dt>Code</dt>");
    // Only one account on this browser: offer to sign in with another; plain Sign out.
    expect(html).toContain(">Sign in with another account</a>");
    expect(html).toContain(">Sign out</a>");
    expect(html).not.toContain("Switch to");
    expect(html).not.toContain("account=");
  });

  it("offers 'Use another account' and 'Sign out of all accounts' when the browser holds others", async () => {
    const html = await htmlOf(
      recoveryApp(subdomainConfig("oidc"), { email: "a@example.com" }),
      "/canvas-none-others",
    );
    expect(html).toContain(">Use another account</a>");
    expect(html).toContain(">Sign out of all accounts</a>");
    expect(html).not.toContain("account=");
  });

  it("makes 'Switch to …' the primary action when another signed-in account can open the canvas", async () => {
    const html = await htmlOf(
      recoveryApp(subdomainConfig("oidc"), { email: "a@example.com" }),
      "/canvas-other",
    );
    expect(html).toContain("<title>Switch account to open this canvas</title>");
    expect(html).toContain(">Switch to bob@other.example</a>");
    expect(html).toContain("account=u-bob");
    // The account that can open it, as a card with its own avatar tint.
    expect(html).toContain('class="account-card"');
    expect(html).toContain("Can open this canvas");
    expect(html).toMatch(/style="--avatar-hue: \d+"/);
    // The dashboard link steps down to a secondary action, and the footer drops its
    // own "Switch account" link (the primary action already is one).
    expect(html).toContain(
      '<a class="ghost" href="https://canvases.example.com/">Open dashboard</a>',
    );
    expect(html).not.toContain(">Switch account</a>");
    expect(html).toContain(">Sign out of all accounts</a>");
  });

  it("suppresses the identity footer on the public disabled page (hideIdentity)", async () => {
    const html = await htmlOf(
      recoveryApp(subdomainConfig("oidc"), { email: "a@example.com" }),
      "/disabled",
    );
    expect(html).toContain("This canvas is disabled");
    // Neutral for every visitor: no "Signed in as …", but the dashboard link still works.
    expect(html).not.toContain("Signed in as");
    expect(html).toContain('href="https://canvases.example.com/"');
  });
});
