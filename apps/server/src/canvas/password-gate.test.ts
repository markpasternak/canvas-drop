import { BRAND_TOKENS, type Config, LOGO_VIEWBOX, loadConfig } from "@canvas-drop/shared";
import type { Canvas } from "@canvas-drop/shared/db";
import { Hono } from "hono";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AuditLog, createAuditLog } from "../audit/audit-log.js";
import type { DbClient } from "../db/factory.js";
import { auditRepository } from "../db/repositories/audit.js";
import { makeTestDb } from "../db/testing.js";
import { inProcessRateLimitStore } from "../http/rate-limit.js";
import type { AppEnv } from "../http/types.js";
import * as passwords from "./password.js";
import { hashPassword } from "./password.js";
import { GATE_COOKIE, gatePage, passwordGate, signGrant, verifyGrant } from "./password-gate.js";

const silent = pino({ level: "silent" });
const config: Config = loadConfig({ CANVAS_DROP_AUTH_MODE: "dev" });

function canvas(overrides: Partial<Canvas> = {}): Canvas {
  return {
    id: "cvA",
    slug: "s",
    slugCustom: false,
    title: "Secret",
    description: null,
    ownerId: "owner",
    orgId: null,
    access: "whole_org",
    discoverability: "link_only",
    sharedExpiresAt: null,
    galleryListed: false,
    galleryTemplatable: false,
    tags: null,
    galleryFeatured: false,
    searchText: null,
    galleryPublishedAt: null,
    passwordHash: null,
    passwordVersion: 1,
    spaFallback: false,
    previewMode: "auto",
    linkPreview: false,
    linkPreviewMode: null,
    backendEnabled: false,
    capKv: true,
    capFiles: true,
    capAi: true,
    aiAudience: "editors",
    runtimePolicy: null,
    connectionsAudience: "editors",
    authoringAudience: "viewers",
    capRealtime: true,
    capAuthoring: true,
    revokedAt: null,
    metadata: null,
    guestAiEnabled: false,
    guestAiCap: 0,
    apiKeyHash: "h",
    status: "active",
    disabledReason: null,
    currentVersionId: "v1",
    publicationToken: "0123456789abcdef0123456789abcdef",
    clonedFromCanvasId: null,
    viewCount: 0,
    lastViewedAt: null,
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
    purgeStartedAt: null,
    purgedAt: null,
    ...overrides,
  };
}

function buildApp(cv: Canvas, audit: AuditLog, settings = config) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("user", { id: "viewer" } as never);
    c.set("clientIp", "127.0.0.1");
    c.set("canvas", cv);
    c.set("needsPasswordGate", cv.passwordHash !== null);
    await next();
  });
  app.use("*", passwordGate({ config: settings, audit }));
  app.all("/c/:slug/*", (c) => c.text("CANVAS CONTENT"));
  app.all("*", (c) => c.text("CANVAS CONTENT"));
  return app;
}

function gateCookieFrom(res: Response): string | undefined {
  for (const sc of res.headers.getSetCookie()) {
    const m = new RegExp(`${GATE_COOKIE}=([^;]+)`).exec(sc);
    if (m?.[1]) return decodeURIComponent(m[1]);
  }
  return undefined;
}

describe("passwordGate", () => {
  let client: DbClient;
  let audit: AuditLog;
  afterEach(async () => {
    vi.restoreAllMocks();
    await client?.close();
  });
  async function mkAudit() {
    client = await makeTestDb("sqlite");
    audit = createAuditLog(auditRepository(client), silent);
    return audit;
  }

  it("does not fetch platform fonts from a canvas subdomain", async () => {
    const app = buildApp(canvas({ passwordHash: "present" }), await mkAudit(), {
      ...config,
      urlMode: "subdomain",
    });
    const res = await app.request("https://s.example.com/");
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain("/fonts/");
    expect(gatePage("Secret")).toContain("/fonts/geist-latin-wght-normal.woff2");
  });

  it("wrong password → 401, no cookie, gate re-shown, failure audited", async () => {
    const cv = canvas({ passwordHash: await hashPassword("right") });
    const app = buildApp(cv, await mkAudit());
    const res = await app.request("/c/s/index.html", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=wrong",
    });
    expect(res.status).toBe(401);
    expect(gateCookieFrom(res)).toBeUndefined();
    expect(await res.text()).toContain("Incorrect password");
    await audit.flush();
    const rows = await auditRepository(client).recent();
    expect(rows[0]).toMatchObject({ action: "password_attempt" });
    expect(rows[0]?.meta).toMatchObject({ success: false });
  });

  it("correct password → sets gate cookie and redirects past the gate", async () => {
    const cv = canvas({ passwordHash: await hashPassword("right") });
    const app = buildApp(cv, await mkAudit());
    const res = await app.request("/c/s/index.html", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=right",
    });
    expect(res.status).toBe(303);
    const cookie = gateCookieFrom(res);
    expect(cookie).toBeTruthy();
    // a follow-up GET carrying the cookie passes the gate
    const ok = await app.request("/c/s/index.html", {
      headers: { Cookie: `${GATE_COOKIE}=${cookie}` },
    });
    expect(await ok.text()).toBe("CANVAS CONTENT");
  });

  it("no password set → gate is skipped entirely", async () => {
    const app = buildApp(canvas({ passwordHash: null }), await mkAudit());
    const res = await app.request("/c/s/index.html");
    expect(await res.text()).toBe("CANVAS CONTENT");
  });

  it("GET without a valid cookie → 401 gate page", async () => {
    const cv = canvas({ passwordHash: await hashPassword("right") });
    const res = await buildApp(cv, await mkAudit()).request("/c/s/index.html");
    expect(res.status).toBe(401);
    expect(await res.text()).toContain("password-protected");
  });

  it("gate page wears the shared branded system-page chrome (logo + tokens)", () => {
    const html = gatePage("My Canvas");
    // Same brand header and design tokens as the 4xx/5xx error pages — the gate
    // must not regress to a one-off look (§14.5).
    expect(html).toContain("canvas-drop");
    expect(html).toContain(`viewBox="${LOGO_VIEWBOX}"`);
    expect(html).toContain(`--accent: ${BRAND_TOKENS.light.accent}`);
    expect(html).toContain("My Canvas is password-protected");
    expect(html).not.toContain("#2563eb"); // the old blue accent is gone
    expect(html).not.toMatch(/oklch\([^)]*\b27[0-9]\)/); // no indigo-violet
  });

  it("escapes HTML in the canvas title on the gate page (no injection)", () => {
    const html = gatePage("<script>alert(1)</script> Canvas");
    // The title is interpolated through escapeHtml — the raw tag must never reach
    // the rendered page, only its escaped form.
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("a grant for canvas A does not satisfy canvas B's gate", async () => {
    const grantForA = signGrant(config.sessionSecret, "cvA", 1);
    const cvB = canvas({ id: "cvB", passwordHash: await hashPassword("x") });
    const res = await buildApp(cvB, await mkAudit()).request("/c/s/index.html", {
      headers: { Cookie: `${GATE_COOKIE}=${grantForA}` },
    });
    expect(res.status).toBe(401); // wrong canvas id in the HMAC → invalid
  });

  it("rotating the password (passwordVersion bump) invalidates an outstanding grant", () => {
    const secret = config.sessionSecret;
    const cv = canvas({ passwordVersion: 1, passwordHash: "h" });
    const grantV1 = signGrant(secret, cv.id, 1);
    expect(verifyGrant(secret, cv, grantV1)).toBe(true);
    const rotated = { ...cv, passwordVersion: 2 };
    expect(verifyGrant(secret, rotated, grantV1)).toBe(false); // old grant rejected
  });

  it("gate cookie is HttpOnly and SameSite=Lax", async () => {
    const cv = canvas({ passwordHash: await hashPassword("right") });
    const res = await buildApp(cv, await mkAudit()).request("/c/s/index.html", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=right",
    });
    const raw = res.headers.getSetCookie().find((c) => c.startsWith(GATE_COOKIE));
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Lax/i);
  });

  it("throttles gate attempts past the per-user/canvas limit → 429 (§12.3)", async () => {
    const cv = canvas({ passwordHash: await hashPassword("right") });
    const lowConfig = loadConfig({
      CANVAS_DROP_AUTH_MODE: "dev",
      CANVAS_DROP_RATELIMIT_PASSWORD_GATE_PER_MIN: "2",
    });
    const store = inProcessRateLimitStore();
    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      c.set("user", { id: "viewer" } as never);
      c.set("clientIp", "127.0.0.1");
      c.set("canvas", cv);
      c.set("needsPasswordGate", true);
      await next();
    });
    app.use(
      "*",
      passwordGate({ config: lowConfig, audit: await mkAudit(), rateLimitStore: store }),
    );
    app.all("*", (c) => c.text("CONTENT"));
    const attempt = () =>
      app.request("/c/s/index.html", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "password=wrong",
      });
    expect((await attempt()).status).toBe(401); // wrong password
    expect((await attempt()).status).toBe(401);
    const limited = await attempt(); // 3rd attempt exceeds the 2/min gate limit
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    const html = await limited.text();
    expect(html).toContain("Too many attempts");
    expect(html).toContain(`Try again in ${limited.headers.get("retry-after")} seconds`);
    expect(html).not.toContain("Incorrect password");
    expect(gateCookieFrom(limited)).toBeUndefined();
  });

  it("busy verification returns 503 with an honest retry message and no grant", async () => {
    vi.spyOn(passwords, "verifyPassword").mockRejectedValueOnce(new passwords.PasswordCheckBusy());
    const res = await buildApp(canvas({ passwordHash: "hash" }), await mkAudit()).request("/c/s/", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=right",
    });
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("2");
    const html = await res.text();
    expect(html).toContain("Password verification is busy. Try again in 2 seconds.");
    expect(html).not.toContain("Incorrect password");
    expect(gateCookieFrom(res)).toBeUndefined();
    await audit.flush();
    expect(await auditRepository(client).recent()).toEqual([]);
  });

  it("forgives whitespace a visitor pasted around the password, but not other differences", async () => {
    const cv = canvas({ passwordHash: await hashPassword("k7mp-x3qa-9hzt-4wce-rn2d") });
    const app = buildApp(cv, await mkAudit());
    const post = (pw: string) =>
      app.request("/c/s/", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: `password=${encodeURIComponent(pw)}`,
      });
    expect((await post(" k7mp-x3qa-9hzt-4wce-rn2d \t")).status).toBe(303);
    expect((await post("K7MP-X3QA-9HZT-4WCE-RN2D")).status).toBe(401);
    expect((await post("k7mp-x3qa-9hzt-4wce-rn2")).status).toBe(401);
    expect((await post("   ")).status).toBe(401);
  });

  it("a password set with surrounding spaces still matches its exact form", async () => {
    const cv = canvas({ passwordHash: await hashPassword(" spaced ") });
    const res = await buildApp(cv, await mkAudit()).request("/c/s/", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `password=${encodeURIComponent(" spaced ")}`,
    });
    expect(res.status).toBe(303);
  });

  it("path mode: the grant cookie covers the slash-less canvas URL it redirects back to", async () => {
    const cv = canvas({ passwordHash: await hashPassword("right") });
    const res = await buildApp(cv, await mkAudit()).request("/c/s", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=right",
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/c/s");
    const raw = res.headers.getSetCookie().find((c) => c.startsWith(GATE_COOKIE));
    // A browser sends a cookie only when its Path is a prefix of the request path, so
    // `Path=/c/s/` would never reach `/c/s` and the visitor would loop on the gate.
    expect(raw).toMatch(/Path=\/c\/s(;|$)/);
  });

  it("gate input does not let phones capitalize or autocorrect the password", () => {
    const html = gatePage("Secret");
    expect(html).toContain('autocapitalize="none"');
    expect(html).toContain('autocorrect="off"');
    expect(html).toContain('spellcheck="false"');
  });

  it("labels the password, associates errors, and progressively offers show password", () => {
    const html = gatePage("Secret", { kind: "incorrect" });
    expect(html).toContain('<label for="password">Password</label>');
    expect(html).toContain('aria-describedby="password-help password-error"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('id="password-error" role="alert"');
    expect(html).toContain('id="show-password" type="checkbox"');
    expect(gatePage("Secret", { kind: "busy", retryAfterSec: 2 })).not.toContain(
      'aria-invalid="true"',
    );
  });
});
