import { type Config, loadConfig } from "@canvas-drop/shared";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { createAuditLog } from "./audit/audit-log.js";
import { devStrategy } from "./auth/dev.js";
import { SESSION_COOKIE, sessionBackedStrategy, sessionService } from "./auth/session.js";
import { createSecretCipher } from "./connections/secret-cipher.js";
import { connectionService } from "./connections/service.js";
import type { DbClient } from "./db/factory.js";
import { auditRepository } from "./db/repositories/audit.js";
import { canvasesRepository } from "./db/repositories/canvases.js";
import { connectionsRepository } from "./db/repositories/connections.js";
import { draftsRepository } from "./db/repositories/drafts.js";
import { orgsRepository } from "./db/repositories/orgs.js";
import { screenshotsRepository } from "./db/repositories/screenshots.js";
import { sessionsRepository } from "./db/repositories/sessions.js";
import { settingsRepository } from "./db/repositories/settings.js";
import { usersRepository } from "./db/repositories/users.js";
import { versionsRepository } from "./db/repositories/versions.js";
import { makeTestDb } from "./db/testing.js";
import { deployEngine } from "./deploy/engine.js";
import { memStorage } from "./storage/mem.js";

const silent = pino({ level: "silent" });
const devConfig = loadConfig({
  CANVAS_DROP_AUTH_MODE: "dev",
  CANVAS_DROP_DEV_USER_EMAIL: "mark@example.com",
  CANVAS_DROP_ADMIN_EMAILS: "mark@example.com",
});

async function jsonOf<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function* folder(files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    yield { path, bytes: new TextEncoder().encode(text) };
  }
}

function app(client: DbClient, config: Config = devConfig) {
  const canvases = canvasesRepository(client);
  const versions = versionsRepository(client);
  const drafts = draftsRepository(client);
  const storage = memStorage();
  return buildApp({
    config,
    db: client,
    rootLogger: silent,
    strategy: devStrategy(config),
    users: usersRepository(client),
    canvases,
    versions,
    drafts,
    storage,
    engine: deployEngine({ config, canvases, versions, drafts, storage, log: silent }),
    audit: createAuditLog(auditRepository(client), silent),
    sessionSvc: sessionService(config, sessionsRepository(client)),
    peerIp: () => "127.0.0.1",
  });
}

describe("buildApp", () => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  it("serves warm private assets without writes and checks block and revocation before 304 or 206", async () => {
    let countChanges = () => -1;
    client = await makeTestDb("sqlite", (db) => {
      const changes = db.prepare("select total_changes()").pluck();
      countChanges = () => Number(changes.get());
    });
    const config = loadConfig({
      CANVAS_DROP_AUTH_MODE: "oidc",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://site.example.com",
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      CANVAS_DROP_SESSION_SECRET: "s".repeat(40),
      CANVAS_DROP_OIDC_ISSUER: "https://login.example.com",
      CANVAS_DROP_OIDC_CLIENT_ID: "id",
      CANVAS_DROP_OIDC_CLIENT_SECRET: "test",
    });
    const users = usersRepository(client);
    const owner = await users.upsert({
      providerSub: "owner",
      email: "owner@example.com",
      name: "Owner",
      isAdmin: false,
    });
    const org = await orgsRepository(client).ensureOrg({
      name: "Org",
      slug: "org",
      domains: ["example.com"],
    });
    const canvases = canvasesRepository(client),
      versions = versionsRepository(client),
      drafts = draftsRepository(client);
    const storage = memStorage();
    const engine = deployEngine({ config, canvases, versions, drafts, storage, log: silent });
    const cv = await canvases.create({
      ownerId: owner.id,
      slug: "private-test",
      apiKeyHash: "h",
      orgId: org.id,
    });
    await engine.deploy(cv, "api", folder({ "app.js": "hello" }), owner.id);
    const sessions = sessionsRepository(client);
    let token = "y".repeat(43);
    await sessions.create({ userId: owner.id, token, expiresAt: Date.now() + 14 * 86400000 });
    const sessionSvc = sessionService(config, sessions);
    const audit = createAuditLog(auditRepository(client), silent);
    const instance = buildApp({
      config,
      db: client,
      rootLogger: silent,
      users,
      canvases,
      versions,
      drafts,
      storage,
      engine,
      audit,
      sessionSvc,
      strategy: sessionBackedStrategy(sessionSvc, users),
      peerIp: () => "127.0.0.1",
    });
    const read = (headers: Record<string, string> = {}) =>
      instance.request("/app.js", {
        headers: {
          host: "private-test.site.example.com",
          cookie: `${SESSION_COOKIE}=${token}`,
          ...headers,
        },
      });
    const first = await read();
    expect(await first.text()).toBe("hello");
    const conditional = { "If-None-Match": first.headers.get("etag") ?? "" };
    const range = { range: "bytes=1-2" };
    const before = countChanges();
    expect(before).toBeGreaterThan(0);
    expect((await read(conditional)).status).toBe(304);
    const part = await read(range);
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("el");
    expect(countChanges()).toBe(before);
    await users.setBlocked(owner.id, true);
    expect((await read(conditional)).status).toBe(403);
    await users.setBlocked(owner.id, false);
    await sessions.revokeByToken(token);
    expect((await read(range)).status).toBe(401);
    expect((await read(conditional)).status).toBe(401);
    await canvases.setAccess(cv.id, "public_link");
    expect((await read(range)).status).toBe(206);
    for (const [value, headers, status] of [
      ["a", {}, 200],
      ["b", conditional, 304],
    ] as const) {
      token = value.repeat(43);
      await sessions.create({ userId: owner.id, token, expiresAt: Date.now() + 60000 });
      const renewed = await read(headers);
      expect(renewed.status).toBe(status);
      expect(renewed.headers.getSetCookie()).toHaveLength(1);
      expect(renewed.headers.getSetCookie()[0]).toContain("Max-Age=1209600");
      expect(renewed.headers.get("cache-control")).toContain("private, no-store");
      expect(renewed.headers.has("content-security-policy")).toBe(true);
      const warm = await instance.request("/api/me", {
        headers: { host: "site.example.com", cookie: `${SESSION_COOKIE}=${token}` },
      });
      expect(warm.status).toBe(200);
      expect(warm.headers.has("set-cookie")).toBe(false);
    }
    await audit.flush();
  });

  it.each(["path", "subdomain"] as const)(
    "Astro assets recheck access before bytes or 304s (%s)",
    async (urlMode) => {
      client = await makeTestDb("sqlite");
      const config = loadConfig({
        CANVAS_DROP_AUTH_MODE: "dev",
        CANVAS_DROP_URL_MODE: urlMode,
        CANVAS_DROP_BASE_URL: "https://canvases.example.com",
        CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      });
      const users = usersRepository(client);
      const owner = await users.upsert({
        providerSub: "owner",
        email: "owner@example.com",
        name: "Owner",
        isAdmin: false,
      });
      const viewer = await users.upsert({
        providerSub: "viewer",
        email: "viewer@example.com",
        name: "Viewer",
        isAdmin: false,
      });
      const canvases = canvasesRepository(client);
      const versions = versionsRepository(client);
      const drafts = draftsRepository(client);
      const storage = memStorage();
      const engine = deployEngine({ config, canvases, versions, drafts, storage, log: silent });
      const cv = await canvases.create({
        ownerId: owner.id,
        slug: "asset-access",
        apiKeyHash: "h",
      });
      await engine.deploy(
        cv,
        "api",
        folder({ "index.html": "home", "_astro/sections.B3rvd3pb.js": "private bundle" }),
        owner.id,
      );
      const a = buildApp({
        config,
        db: client,
        rootLogger: silent,
        strategy: {
          async resolveIdentity(c) {
            const who = c.req.header("x-test-user");
            return who ? { sub: who, email: `${who}@example.com` } : null;
          },
        },
        users,
        canvases,
        versions,
        drafts,
        storage,
        engine,
        audit: createAuditLog(auditRepository(client), silent),
        peerIp: () => "127.0.0.1",
      });
      const host =
        urlMode === "subdomain" ? "asset-access.canvases.example.com" : "canvases.example.com";
      const prefix = urlMode === "path" ? "/c/asset-access" : "";
      const get = (who?: string, etag?: string) =>
        a.request(`${prefix}/_astro/sections.B3rvd3pb.js`, {
          headers: {
            host,
            ...(who ? { "x-test-user": who } : {}),
            ...(etag ? { "if-none-match": etag } : {}),
          },
        });
      for (const who of [undefined, "viewer"]) {
        const r = await get(who);
        expect(r.status).not.toBe(200);
        expect(await r.text()).not.toContain("private bundle");
      }
      const allowed = await get("owner");
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(await allowed.text()).toBe("private bundle");
      const etag = allowed.headers.get("etag") ?? "";
      expect(etag).not.toBe("");
      const grant = await canvases.addAllowlistEntry({
        canvasId: cv.id,
        principalKind: "member",
        userId: viewer.id,
      });
      const conditional = await get("viewer", etag);
      expect(conditional.status).toBe(304);
      expect(conditional.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      await conditional.text();
      await canvases.removeAllowlistEntry(cv.id, grant.id);
      for (const who of [undefined, "viewer"]) {
        const r = await get(who, etag);
        expect(r.status).not.toBe(200);
        expect(r.status).not.toBe(304);
        expect(await r.text()).not.toContain("private bundle");
      }
      await canvases.setAccess(cv.id, "public_link");
      const publicAsset = await get();
      expect(publicAsset.status).toBe(200);
      expect(publicAsset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      await publicAsset.text();
      const publicConditional = await get(undefined, etag);
      expect(publicConditional.status).toBe(304);
      expect(publicConditional.headers.get("cache-control")).toBe(
        "public, max-age=31536000, immutable",
      );
      await publicConditional.text();
      // A paused public link still admits an owner, an editor and directly
      // invited viewers, but none may fill a shared cache, even on a seek.
      await users.setPublishPublic(owner.id, false);
      expect((await get(undefined, etag)).status).not.toBe(304);
      for (const role of ["viewer", "editor"] as const) {
        const person = await canvases.addAllowlistEntry({
          canvasId: cv.id,
          principalKind: "member",
          userId: viewer.id,
          role,
        });
        for (const who of ["owner", "viewer"]) {
          for (const method of ["GET", "HEAD"]) {
            const r = await a.request(`${prefix}/_astro/sections.B3rvd3pb.js`, {
              method,
              headers: { host, "x-test-user": who, Range: "bytes=0-1" },
            });
            expect(r.status).toBe(method === "GET" ? 206 : 200);
            expect(r.headers.get("Cache-Control")).toMatch(/^private,/);
            await r.text();
          }
        }
        await canvases.removeAllowlistEntry(cv.id, person.id);
      }
      await users.setPublishPublic(owner.id, true);
      await canvases.setPassword(cv.id, "protected");
      const password = await get(undefined, etag);
      expect(password.status).not.toBe(304);
      expect(await password.text()).not.toContain("private bundle");
      await canvases.setPassword(cv.id, null);
      await canvases.updateSettings(cv.id, { sharedExpiresAt: Date.now() - 1000 });
      const expired = await get(undefined, etag);
      expect(expired.status).not.toBe(304);
      expect(await expired.text()).not.toContain("private bundle");
      await canvases.updateSettings(cv.id, { sharedExpiresAt: null });
      for (const status of ["archived", "disabled"] as const) {
        await canvases.setStatus(cv.id, status);
        const r = await get(undefined, etag);
        expect(r.status).not.toBe(304);
        expect(await r.text()).not.toContain("private bundle");
      }
    },
  );

  it("GET /healthz returns 200 with db: ok when the database is reachable", async () => {
    client = await makeTestDb("sqlite");
    const res = await app(client).request("/healthz");
    expect(res.status).toBe(200);
    expect(await jsonOf<{ status: string; db: string }>(res)).toMatchObject({
      status: "ok",
      db: "ok",
    });
  });

  it("GET /welcome serves the public landing page (always-on, pre-gateway)", async () => {
    client = await makeTestDb("sqlite");
    const res = await app(client).request("/welcome");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain('aria-label="Introducing canvas-drop"');
  });

  it("GET /healthz returns 503 when the DB ping fails", async () => {
    client = await makeTestDb("sqlite");
    await client.close(); // closing the underlying handle makes the ping throw
    const res = await app(client).request("/healthz");
    expect(res.status).toBe(503);
    expect((await jsonOf<{ db: string }>(res)).db).toBe("error");
    client = await makeTestDb("sqlite"); // replace so afterEach close() is safe
  });

  it("dev mode: the management API resolves as the logged-in dev user", async () => {
    client = await makeTestDb("sqlite");
    // /api/canvases is behind the gateway; a 200 list (not 401) proves the dev
    // user was authenticated and the management API is wired.
    const res = await app(client).request("/api/canvases", { headers: { host: "localhost:3000" } });
    expect(res.status).toBe(200);
    expect((await jsonOf<{ canvases: unknown[] }>(res)).canvases).toEqual([]);
    // §12.4 baseline now reaches JSON API responses (M7) — previously absent.
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
  });

  it("an unknown canvas slug 404s on both the content path and the runtime API (no existence leak)", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client);
    const canvas = await a.request("/c/abc/index.html", { headers: { host: "localhost:3000" } });
    expect(canvas.status).toBe(404); // canvasAccess → not_found (no existence leak)

    // Platform API (M6) is now wired: an unknown slug resolves through canvasAccess
    // and 404s with not_found — same no-existence-leak behavior as the content path.
    const platform = await a.request("/v1/c/abc/kv/x", { headers: { host: "localhost:3000" } });
    expect(platform.status).toBe(404);
    expect((await jsonOf<{ code: string }>(platform)).code).toBe("NOT_FOUND");
  });

  it("direct browser visits to API errors get the designed HTML page", async () => {
    client = await makeTestDb("sqlite");
    const res = await app(client).request("/api/canvases/missing", {
      headers: { host: "localhost:3000", accept: "text/html" },
    });

    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("vary")).toContain("Accept");
    const html = await res.text();
    expect(html).toContain("canvas-drop");
    expect(html).toContain("Page not found");
    expect(html).toContain("/api/canvases/missing");
  });

  it("end-to-end: create → deploy ZIP → the canvas is live at its URL", async () => {
    const { zipSync } = await import("fflate");
    const { Buffer } = await import("node:buffer");
    client = await makeTestDb("sqlite");
    const a = app(client);

    // create a canvas as the dev user
    const created = await jsonOf<{ id: string; slug: string }>(
      await a.request("/api/canvases", {
        method: "POST",
        headers: {
          host: "localhost:3000",
          "Sec-Fetch-Site": "same-origin",
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );

    // deploy a ZIP with an index.html via the management route
    const zip = Buffer.from(zipSync({ "index.html": new TextEncoder().encode("<h1>live</h1>") }));
    const deploy = await a.request(`/api/canvases/${created.id}/deploy/zip`, {
      method: "POST",
      headers: { host: "localhost:3000", "Sec-Fetch-Site": "same-origin" },
      body: zip,
    });
    expect(deploy.status).toBe(200);

    // the canvas is now live at its URL (owner = dev user, so authorized)
    const live = await a.request(`/c/${created.slug}/index.html`, {
      headers: { host: "localhost:3000" },
    });
    expect(live.status).toBe(200);
    expect(await live.text()).toContain("live");
    expect(live.headers.get("ETag")).toBeTruthy();
    expect(live.headers.get("X-Content-Type-Options")).toBe("nosniff");

    // root serves index.html too
    expect(
      (await a.request(`/c/${created.slug}/`, { headers: { host: "localhost:3000" } })).status,
    ).toBe(200);
  });

  it("the auth gateway rejects an unauthenticated request in non-dev mode", async () => {
    client = await makeTestDb("sqlite");
    // A proxy-mode app with no valid identity on the request → 401 at the gateway.
    const proxyConfig = loadConfig({
      CANVAS_DROP_AUTH_MODE: "proxy",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://canvases.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      CANVAS_DROP_TRUSTED_PROXY_IPS: "10.0.0.0/8",
    });
    const { proxyStrategy } = await import("./auth/proxy.js");
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const storage = memStorage();
    const a = buildApp({
      config: proxyConfig,
      db: client,
      rootLogger: silent,
      strategy: proxyStrategy(proxyConfig),
      users: usersRepository(client),
      canvases,
      versions,
      drafts,
      storage,
      engine: deployEngine({
        config: proxyConfig,
        canvases,
        versions,
        drafts,
        storage,
        log: silent,
      }),
      audit: createAuditLog(auditRepository(client), silent),
      peerIp: () => "8.8.8.8",
    });
    const res = await a.request("/api/canvases", { headers: { host: "canvases.example.com" } });
    expect(res.status).toBe(401);
  });

  it("runtime-API CORS preflight stays credentialed and is NOT hijacked by the MCP router's global cors() (subdomain mode)", async () => {
    client = await makeTestDb("sqlite");
    // Subdomain mode with MCP ON (default) — the @hono/mcp OAuth router mounts a global
    // `new Hono().use(cors())` (wildcard origin, no credentials) at `/`. This preflight
    // must be claimed by canvasApiPreflight, not that wildcard cors, or credentialed
    // PUT/DELETE (update/revoke, kv.set/delete, files.delete) fail in the browser.
    const subConfig = loadConfig({
      CANVAS_DROP_AUTH_MODE: "dev",
      CANVAS_DROP_DEV_USER_EMAIL: "mark@example.com",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://canvases.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
    });
    const a = app(client, subConfig);
    const origin = "https://roadmap.canvases.example.com";
    const res = await a.request("/v1/c/roadmap/authoring/some-id", {
      method: "OPTIONS",
      headers: {
        host: "canvases.example.com",
        origin,
        "access-control-request-method": "PUT",
        "access-control-request-headers": "content-type, x-market-tenant",
      },
    });
    expect(res.status).toBe(204);
    // Echoed canvas origin + credentials — NOT the MCP router's `*` / no-credentials.
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    // The methods list proves canvasApiPreflight answered (its set), not @hono/mcp's cors().
    expect(res.headers.get("Access-Control-Allow-Methods")).toBe(
      "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
    );
    expect(res.headers.get("Access-Control-Allow-Headers")).toBe("content-type, x-market-tenant");
  });

  it("browser unauthenticated requests in proxy mode get an HTML 401 page", async () => {
    client = await makeTestDb("sqlite");
    const proxyConfig = loadConfig({
      CANVAS_DROP_AUTH_MODE: "proxy",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://canvases.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      CANVAS_DROP_TRUSTED_PROXY_IPS: "10.0.0.0/8",
    });
    const { proxyStrategy } = await import("./auth/proxy.js");
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const storage = memStorage();
    const a = buildApp({
      config: proxyConfig,
      db: client,
      rootLogger: silent,
      strategy: proxyStrategy(proxyConfig),
      users: usersRepository(client),
      canvases,
      versions,
      drafts,
      storage,
      engine: deployEngine({
        config: proxyConfig,
        canvases,
        versions,
        drafts,
        storage,
        log: silent,
      }),
      audit: createAuditLog(auditRepository(client), silent),
      peerIp: () => "8.8.8.8",
    });

    const res = await a.request("/api/canvases", {
      headers: { host: "canvases.example.com", accept: "text/html" },
    });

    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("Sign in required");
  });

  it("proxy mode serves anonymous public_link static content while runtime APIs stay static-only", async () => {
    client = await makeTestDb("sqlite");
    const proxyConfig = loadConfig({
      CANVAS_DROP_AUTH_MODE: "proxy",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://canvases.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      CANVAS_DROP_TRUSTED_PROXY_IPS: "10.0.0.0/8",
    });
    const { proxyStrategy } = await import("./auth/proxy.js");
    const users = usersRepository(client);
    const owner = await users.upsert({
      providerSub: "owner",
      email: "owner@example.com",
      name: "Owner",
      isAdmin: false,
    });
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const storage = memStorage();
    const engine = deployEngine({
      config: proxyConfig,
      canvases,
      versions,
      drafts,
      storage,
      log: silent,
    });
    const cv = await canvases.create({
      ownerId: owner.id,
      slug: "public-demo",
      apiKeyHash: "h",
    });
    await engine.deploy(cv, "api", folder({ "index.html": "<h1>public</h1>" }), owner.id);
    await canvases.setAccess(cv.id, "public_link");
    const a = buildApp({
      config: proxyConfig,
      db: client,
      rootLogger: silent,
      strategy: proxyStrategy(proxyConfig),
      users,
      canvases,
      versions,
      drafts,
      storage,
      engine,
      audit: createAuditLog(auditRepository(client), silent),
      peerIp: () => "8.8.8.8",
    });

    const html = await a.request("/", { headers: { host: "public-demo.canvases.example.com" } });
    expect(html.status).toBe(200);
    expect(await html.text()).toContain("public");

    // The SDK calls the runtime API on the base host with the canvas's Origin.
    const api = await a.request("/v1/c/public-demo/me", {
      headers: { host: "canvases.example.com", origin: "https://public-demo.canvases.example.com" },
    });
    expect(api.status).toBe(403);
    expect((await jsonOf<{ code: string }>(api)).code).toBe("STATIC_ONLY");
    // The canvas host itself never serves the runtime API.
    const onCanvasHost = await a.request("/v1/c/public-demo/me", {
      headers: { host: "public-demo.canvases.example.com" },
    });
    expect(onCanvasHost.status).toBe(404);
    const service = connectionService({
      repository: connectionsRepository(client),
      canvases,
      cipher: createSecretCipher(undefined),
      audit: createAuditLog(auditRepository(client), silent),
    });
    const profile = await service.create(owner.id, {
      key: "public-api",
      label: "Public API",
      origin: "https://api.example.com",
      allowedMethods: ["POST"],
    });
    await service.attach(owner.id, profile.id, cv.id);
    await service.setPublicPolicy(owner.id, profile.id, cv.id, {
      paths: ["/analyze"],
      methods: ["POST"],
      requestsPerDay: 10,
    });
    await canvases.updateCapabilities(cv.id, {
      backendEnabled: true,
      connectionsAudience: "viewers",
    });
    const status = await a.request("/v1/c/public-demo/connection-status/public-api", {
      headers: { host: "canvases.example.com", origin: "https://public-demo.canvases.example.com" },
    });
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ invoke: true, methods: ["POST"], publicAccess: true });
    expect(status.headers.get("access-control-allow-origin")).toBe(
      "https://public-demo.canvases.example.com",
    );
    await canvases.setDisabled(cv.id, "test");
    expect(
      (
        await a.request("/v1/c/public-demo/connection-status/public-api", {
          headers: { host: "canvases.example.com" },
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
  });

  async function oidcPublishedPage() {
    client = await makeTestDb("sqlite");
    const oidcConfig = loadConfig({
      CANVAS_DROP_AUTH_MODE: "oidc",
      CANVAS_DROP_SCREENSHOTS: "on",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://canvases.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      CANVAS_DROP_OIDC_ISSUER: "https://idp.example.com",
      CANVAS_DROP_OIDC_CLIENT_ID: "id",
      CANVAS_DROP_OIDC_CLIENT_SECRET: "secret",
    });
    const users = usersRepository(client);
    const owner = await users.upsert({
      providerSub: "owner",
      email: "owner@example.com",
      name: "Owner",
      isAdmin: false,
    });
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const storage = memStorage();
    const engine = deployEngine({
      config: oidcConfig,
      canvases,
      versions,
      drafts,
      storage,
      log: silent,
    });
    const cv = await canvases.create({ ownerId: owner.id, slug: "secret-demo", apiKeyHash: "h" });
    await engine.deploy(
      cv,
      "api",
      folder({ "index.html": "<h1>protected content</h1>" }),
      owner.id,
    );
    const a = buildApp({
      config: oidcConfig,
      db: client,
      rootLogger: silent,
      strategy: sessionBackedStrategy(
        sessionService(oidcConfig, sessionsRepository(client)),
        users,
      ),
      users,
      canvases,
      versions,
      drafts,
      storage,
      engine,
      audit: createAuditLog(auditRepository(client), silent),
      peerIp: () => "8.8.8.8",
    });

    const host = "secret-demo.canvases.example.com";

    return { a, host, cv, storage, canvases };
  }

  it("oidc: Slack gets only the current, permitted whole-org screenshot and never the document", async () => {
    const { a, host, cv, storage, canvases } = await oidcPublishedPage();
    await canvases.setAccess(cv.id, "whole_org");
    await settingsRepository(client).set("config.screenshots.enabled", true);
    await settingsRepository(client).set("access.linkPreviewDefault", "automatic");
    const jobs = screenshotsRepository(client);
    const version = (await canvases.findById(cv.id))?.currentVersionId;
    if (!version) throw new Error("Missing version");
    await jobs.enqueue(cv.id, version);
    const job = await jobs.claimNext(Date.now(), 0);
    if (!job?.leasedAt) throw new Error("Missing lease");
    const bytes = new Uint8Array([5, 4, 3]);
    await storage.put(`screenshots/${cv.id}/og.webp`, bytes, { contentType: "image/webp" });
    await jobs.markDone(job.id, job.leasedAt);
    const headers = { host, "user-agent": "Slackbot-LinkExpanding 1.0", accept: "text/html" };
    const card = await (await a.request("/", { headers })).text();
    expect(card).not.toContain("protected content");
    expect(card).toContain("?rendition=og&amp;v=a-");
    const image = new URL(
      card.match(/property="og:image" content="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&") ?? "",
    );
    const read = () => a.request(image.pathname + image.search, { headers: { host } });
    const preview = await read();
    expect(preview.headers.get("content-type")).toContain("image/webp");
    expect(new Uint8Array(await preview.arrayBuffer())).toEqual(bytes);
    const visitor = await (await a.request("/", { headers: { host, accept: "text/html" } })).text();
    expect(visitor).toContain("/auth/login");
    expect(visitor).not.toContain("protected content");
    await canvases.updateSettings(cv.id, { linkPreview: false });
    expect((await read()).headers.get("content-type")).not.toContain("image/webp");
    expect(await (await a.request("/", { headers })).text()).not.toContain("?rendition=og");
    await canvases.updateSettings(cv.id, { linkPreview: null });
    expect((await read()).status).toBe(200);
    await canvases.setAccess(cv.id, "private");
    expect((await read()).headers.get("content-type")).not.toContain("image/webp");
  });

  it("oidc: a PASSWORD-PROTECTED public_link shows its password gate to an anonymous visitor (not an org sign-in redirect)", async () => {
    const { a, host, cv, canvases } = await oidcPublishedPage();
    const { hashPassword } = await import("./canvas/password.js");
    await canvases.setAccess(cv.id, "public_link");
    await canvases.setPassword(cv.id, await hashPassword("hunter2"));

    // Anonymous (no session cookie): the carve-out lets the request reach the gate.
    // Before this fix it 302'd to /auth/login and the password prompt was unreachable.
    const gated = await a.request("/", { headers: { host, accept: "text/html" } });
    expect(gated.status).toBe(401);
    expect(gated.headers.get("location")).toBeNull();
    const gateBody = await gated.text();
    expect(gateBody).toContain("is password-protected");
    expect(gateBody).not.toContain("protected content"); // content stays gated

    // A crawler must NOT get a per-canvas social card for a GATED link (no title/og leak,
    // R5) — it falls through to the same gate.
    const crawler = await a.request("/", {
      headers: { host, "user-agent": "Slackbot-LinkExpanding 1.0" },
    });
    expect(crawler.status).toBe(401);
    const crawlerBody = await crawler.text();
    expect(crawlerBody).toContain("is password-protected");
    expect(crawlerBody).not.toContain("og:title");
  });

  it("public legal pages are reachable WITHOUT auth in proxy mode (mounted before the gateway)", async () => {
    client = await makeTestDb("sqlite");
    // Same proxy config where /api/canvases 401s above — here the unauthenticated
    // request must succeed, proving /privacy + /terms sit ahead of the gateway so
    // Google's signed-out consent-screen reviewers can open them.
    const proxyConfig = loadConfig({
      CANVAS_DROP_AUTH_MODE: "proxy",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://canvases.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      CANVAS_DROP_TRUSTED_PROXY_IPS: "10.0.0.0/8",
    });
    const { proxyStrategy } = await import("./auth/proxy.js");
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const storage = memStorage();
    const a = buildApp({
      config: proxyConfig,
      db: client,
      rootLogger: silent,
      strategy: proxyStrategy(proxyConfig),
      users: usersRepository(client),
      canvases,
      versions,
      drafts,
      storage,
      engine: deployEngine({
        config: proxyConfig,
        canvases,
        versions,
        drafts,
        storage,
        log: silent,
      }),
      audit: createAuditLog(auditRepository(client), silent),
      peerIp: () => "8.8.8.8",
    });

    for (const path of ["/privacy", "/terms"]) {
      const res = await a.request(path, {
        headers: { host: "canvases.example.com", accept: "text/html" },
      });
      expect(res.status, `${path} should be public`).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
    }
  });

  it("public docs surface is reachable WITHOUT auth on the apex host; /sdk/v1.js stays private", async () => {
    client = await makeTestDb("sqlite");
    const proxyConfig = loadConfig({
      CANVAS_DROP_AUTH_MODE: "proxy",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://canvases.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      CANVAS_DROP_TRUSTED_PROXY_IPS: "10.0.0.0/8",
    });
    const { proxyStrategy } = await import("./auth/proxy.js");
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const storage = memStorage();
    const a = buildApp({
      config: proxyConfig,
      db: client,
      rootLogger: silent,
      strategy: proxyStrategy(proxyConfig),
      users: usersRepository(client),
      canvases,
      versions,
      drafts,
      storage,
      engine: deployEngine({
        config: proxyConfig,
        canvases,
        versions,
        drafts,
        storage,
        log: silent,
      }),
      audit: createAuditLog(auditRepository(client), silent),
      peerIp: () => "8.8.8.8",
    });

    // R10: docs answer before the gateway/classifier on the platform/apex host.
    for (const path of ["/docs", "/docs/sdk/kv", "/llms.txt"]) {
      const res = await a.request(path, { headers: { host: "canvases.example.com" } });
      expect(res.status, `${path} should be public`).toBe(200);
    }
    // R9: the SDK script is NOT public — it stays behind the gateway (§12.0 #1).
    const sdk = await a.request("/sdk/v1.js", { headers: { host: "canvases.example.com" } });
    expect(sdk.status).toBe(401);
  });

  it("canvas subdomain serves the CANVAS's own reserved paths, not the platform pages", async () => {
    // Regression: platform/marketing routes (docs, legal, og.png, llms.txt, skill.zip)
    // were mounted at "/" globally and won by registration order on EVERY host — so a
    // canvas that shipped its own `/docs` (etc.) was silently shadowed by canvas-drop's
    // own pages. They must now serve ONLY on the apex host; a canvas subdomain falls
    // through to the tenant canvas chain.
    client = await makeTestDb("sqlite");
    const cfg = loadConfig({
      CANVAS_DROP_AUTH_MODE: "proxy",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://canvases.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      CANVAS_DROP_TRUSTED_PROXY_IPS: "10.0.0.0/8",
    });
    const { proxyStrategy } = await import("./auth/proxy.js");
    const users = usersRepository(client);
    const owner = await users.upsert({
      providerSub: "owner",
      email: "owner@example.com",
      name: "Owner",
      isAdmin: false,
    });
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const storage = memStorage();
    const engine = deployEngine({ config: cfg, canvases, versions, drafts, storage, log: silent });
    const cv = await canvases.create({ ownerId: owner.id, slug: "sitecanvas", apiKeyHash: "h" });
    // A canvas whose static files collide with every reserved platform path.
    await engine.deploy(
      cv,
      "api",
      folder({
        "index.html": "<h1>canvas home</h1>",
        "docs/index.html": "<h1>CANVAS OWN DOCS</h1>",
        "privacy/index.html": "<h1>CANVAS OWN PRIVACY</h1>",
        "og.png": "CANVAS-OWN-OG-BYTES",
        "llms.txt": "CANVAS OWN LLMS",
        "skill.zip": "CANVAS OWN SKILL",
      }),
      owner.id,
    );
    await canvases.setAccess(cv.id, "public_link");
    const a = buildApp({
      config: cfg,
      db: client,
      rootLogger: silent,
      strategy: proxyStrategy(cfg),
      users,
      canvases,
      versions,
      drafts,
      storage,
      engine,
      audit: createAuditLog(auditRepository(client), silent),
      peerIp: () => "8.8.8.8",
    });

    const host = "sitecanvas.canvases.example.com";
    // On the canvas subdomain, every reserved path serves the CANVAS's OWN content.
    // The canvas markers never appear in any platform page, so a passing positive
    // assertion is itself proof the platform page did not shadow the canvas.
    const cases: Array<[string, string]> = [
      ["/docs", "CANVAS OWN DOCS"],
      ["/privacy", "CANVAS OWN PRIVACY"],
      ["/og.png", "CANVAS-OWN-OG-BYTES"],
      ["/llms.txt", "CANVAS OWN LLMS"],
      ["/skill.zip", "CANVAS OWN SKILL"],
    ];
    for (const [path, expected] of cases) {
      const res = await a.request(path, { headers: { host } });
      expect(res.status, `${path} on the canvas host should serve the canvas`).toBe(200);
      expect(await res.text(), `${path} should be the canvas's own content`).toContain(expected);
    }

    // Sanity: the SAME paths on the APEX host still serve the platform pages.
    for (const path of ["/docs", "/privacy", "/llms.txt"]) {
      const res = await a.request(path, { headers: { host: "canvases.example.com" } });
      expect(res.status, `${path} on the apex should serve the platform page`).toBe(200);
    }
  });

  it("public docs are also reachable un-authed in PATH url mode (not just subdomain)", async () => {
    client = await makeTestDb("sqlite");
    const proxyConfig = loadConfig({
      CANVAS_DROP_AUTH_MODE: "proxy",
      CANVAS_DROP_URL_MODE: "path",
      CANVAS_DROP_ALLOW_MULTI_USER_PATH_MODE: "true",
      CANVAS_DROP_BASE_URL: "https://app.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      CANVAS_DROP_TRUSTED_PROXY_IPS: "10.0.0.0/8",
    });
    const { proxyStrategy } = await import("./auth/proxy.js");
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const storage = memStorage();
    const a = buildApp({
      config: proxyConfig,
      db: client,
      rootLogger: silent,
      strategy: proxyStrategy(proxyConfig),
      users: usersRepository(client),
      canvases,
      versions,
      drafts,
      storage,
      engine: deployEngine({
        config: proxyConfig,
        canvases,
        versions,
        drafts,
        storage,
        log: silent,
      }),
      audit: createAuditLog(auditRepository(client), silent),
      peerIp: () => "8.8.8.8",
    });
    for (const path of ["/docs", "/llms.txt", "/skill.zip"]) {
      expect((await a.request(path, { headers: { host: "app.example.com" } })).status).toBe(200);
    }
  });

  // Login throttle keys on the RESOLVED client IP, so behind a trusted proxy it is
  // per-user (not one global bucket) — and an untrusted peer cannot evade it via XFF.
  function loginApp(cfg: Config, peer: string) {
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const storage = memStorage();
    return buildApp({
      config: cfg,
      db: client,
      rootLogger: silent,
      strategy: devStrategy(cfg),
      users: usersRepository(client),
      canvases,
      versions,
      drafts,
      storage,
      engine: deployEngine({ config: cfg, canvases, versions, drafts, storage, log: silent }),
      audit: createAuditLog(auditRepository(client), silent),
      sessionSvc: sessionService(cfg, sessionsRepository(client)),
      peerIp: () => peer,
    });
  }
  const loginCfg = (perMin: string) =>
    loadConfig({
      CANVAS_DROP_AUTH_MODE: "dev",
      CANVAS_DROP_DEV_USER_EMAIL: "mark@example.com",
      CANVAS_DROP_ADMIN_EMAILS: "mark@example.com",
      CANVAS_DROP_TRUSTED_PROXY_IPS: "10.0.0.0/8",
      CANVAS_DROP_RATELIMIT_LOGIN_PER_MIN: perMin,
    });

  it("login throttle buckets per real client IP behind a trusted proxy", async () => {
    client = await makeTestDb("sqlite");
    const a = loginApp(loginCfg("1"), "10.0.0.1"); // peer is a trusted proxy hop
    const hit = (xff: string) => a.request("/auth/login", { headers: { "x-forwarded-for": xff } });
    // Same client twice → second is throttled (429). (Passing the throttle yields a
    // 404 here: dev mode mounts no /auth/login route — what matters is "not 429".)
    expect((await hit("1.1.1.1")).status).not.toBe(429);
    expect((await hit("1.1.1.1")).status).toBe(429);
    // A different real client behind the same proxy gets its OWN bucket.
    expect((await hit("2.2.2.2")).status).not.toBe(429);
  });

  it("pre-sign-in form posts over the small-form cap are refused before parsing", async () => {
    client = await makeTestDb("sqlite");
    const a = loginApp(loginCfg("100"), "8.8.8.8");
    const big = "x".repeat(32 * 1024);
    const res = await a.request("/auth/switch", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `account=${big}`,
    });
    expect(res.status).toBe(413);
  });

  it("the OIDC callback is throttled per client IP, in its own bucket", async () => {
    client = await makeTestDb("sqlite");
    const a = loginApp(loginCfg("1"), "10.0.0.1");
    const at = (path: string, xff: string) =>
      a.request(path, { headers: { "x-forwarded-for": xff } });
    expect((await at("/auth/login", "1.1.1.1")).status).not.toBe(429);
    // The login just spent its own bucket; the callback still has one.
    expect((await at("/auth/callback", "1.1.1.1")).status).not.toBe(429);
    expect((await at("/auth/callback", "1.1.1.1")).status).toBe(429);
    expect((await at("/auth/callback", "2.2.2.2")).status).not.toBe(429);
  });

  it("login throttle ignores X-Forwarded-For from an untrusted peer (no evasion)", async () => {
    client = await makeTestDb("sqlite");
    const a = loginApp(loginCfg("1"), "8.8.8.8"); // untrusted peer → XFF is not trusted
    const hit = (xff: string) => a.request("/auth/login", { headers: { "x-forwarded-for": xff } });
    // Differing XFF does not create separate buckets — both share the peer's bucket.
    expect((await hit("1.1.1.1")).status).not.toBe(429);
    expect((await hit("2.2.2.2")).status).toBe(429);
  });
});
