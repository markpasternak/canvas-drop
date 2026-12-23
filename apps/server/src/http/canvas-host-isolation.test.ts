import { loadConfig } from "@canvas-drop/shared";
import { Hono } from "hono";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.js";
import { createAuditLog } from "../audit/audit-log.js";
import { SESSION_COOKIE, sessionBackedStrategy, sessionService } from "../auth/session.js";
import type { DbClient } from "../db/factory.js";
import { auditRepository } from "../db/repositories/audit.js";
import { canvasesRepository } from "../db/repositories/canvases.js";
import { draftsRepository } from "../db/repositories/drafts.js";
import { kvRepository } from "../db/repositories/kv.js";
import { sessionsRepository } from "../db/repositories/sessions.js";
import { usersRepository } from "../db/repositories/users.js";
import { versionsRepository } from "../db/repositories/versions.js";
import { DIALECTS, makeTestDb } from "../db/testing.js";
import { deployEngine } from "../deploy/engine.js";
import { memStorage } from "../storage/mem.js";
import type { AppEnv } from "./types.js";

/**
 * Security regressions (audit run-1, tier A): in subdomain mode a canvas author's
 * script runs on `{slug}.{base}`, where the parent-domain session cookie is sent and
 * the page's own fetches are same-origin. Session-authenticated platform routes must
 * not be usable from there, and editor-written draft HTML must not run with the
 * dashboard origin's authority.
 */

const silent = pino({ level: "silent" });
const BASE = "https://canvases.example.com";
const APEX = "canvases.example.com";
const ATTACKER_HOST = "attacker.canvases.example.com";

const config = loadConfig({
  CANVAS_DROP_AUTH_MODE: "oidc",
  CANVAS_DROP_URL_MODE: "subdomain",
  CANVAS_DROP_BASE_URL: BASE,
  CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
  CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
  CANVAS_DROP_OIDC_ISSUER: "https://idp.example.com",
  CANVAS_DROP_OIDC_CLIENT_ID: "id",
  CANVAS_DROP_OIDC_CLIENT_SECRET: "secret",
});

async function* folder(files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    yield { path, bytes: new TextEncoder().encode(content) };
  }
}

/**
 * Mallory publishes `attacker`. Victim owns a private canvas titled PRIVATE-VICTIM.
 * Carol owns `target` (whole_org, backend on) holding a shared KV secret the victim
 * may read. Mallory is an editor on the victim's `shared` canvas.
 */
async function setup(client: DbClient) {
  const users = usersRepository(client);
  const mk = (who: string) =>
    users.upsert({
      providerSub: `oidc:${who}`,
      email: `${who}@example.com`,
      name: who,
      isAdmin: false,
    });
  const mallory = await mk("mallory");
  const victim = await mk("victim");
  const carol = await mk("carol");

  const canvases = canvasesRepository(client);
  const versions = versionsRepository(client);
  const drafts = draftsRepository(client);
  const storage = memStorage();
  const engine = deployEngine({ config, canvases, versions, drafts, storage, log: silent });

  const attacker = await canvases.create({
    ownerId: mallory.id,
    slug: "attacker",
    apiKeyHash: "h-attacker",
  });
  await engine.deploy(
    attacker,
    "api",
    folder({ "index.html": "<h1>hi</h1>", "api/lib.js": "shared()" }),
    mallory.id,
  );
  await canvases.setAccess(attacker.id, "whole_org");

  const privateCv = await canvases.create({
    ownerId: victim.id,
    slug: "victim-private",
    apiKeyHash: "h-victim-private",
    title: "PRIVATE-VICTIM",
  });
  await engine.deploy(privateCv, "api", folder({ "index.html": "<h1>mine</h1>" }), victim.id);
  await canvases.setAccess(privateCv.id, "private");

  const shared = await canvases.create({
    ownerId: victim.id,
    slug: "shared",
    apiKeyHash: "h-shared",
  });
  await engine.deploy(
    shared,
    "api",
    folder({ "index.html": "<h1>shared</h1>", "style.css": "body{}", "clip.mp4": "film" }),
    victim.id,
  );
  await canvases.addAllowlistEntry({
    canvasId: shared.id,
    principalKind: "member",
    userId: mallory.id,
    role: "editor",
  });

  const target = await canvases.create({
    ownerId: carol.id,
    slug: "target",
    apiKeyHash: "h-target",
    backendEnabled: true,
  });
  await engine.deploy(target, "api", folder({ "index.html": "<h1>target</h1>" }), carol.id);
  await canvases.setAccess(target.id, "whole_org");
  await kvRepository(client).set(target.id, "shared", "secret", "CAROL-SECRET", carol.id);

  const sessionSvc = sessionService(config, sessionsRepository(client));
  const app = buildApp({
    config,
    db: client,
    rootLogger: silent,
    strategy: sessionBackedStrategy(sessionSvc, users),
    sessionSvc,
    users,
    canvases,
    versions,
    drafts,
    storage,
    engine,
    audit: createAuditLog(auditRepository(client), silent),
    peerIp: () => "8.8.8.8",
  });

  const issuer = new Hono<AppEnv>();
  issuer.get("/:uid", async (c) => {
    await sessionSvc.issue(c, c.req.param("uid"));
    return c.text("ok");
  });
  const cookieFor = async (uid: string) => {
    const res = await issuer.request(`/${uid}`);
    for (const sc of res.headers.getSetCookie()) {
      const m = new RegExp(`^${SESSION_COOKIE}=([^;]*)`).exec(sc);
      if (m) return `${SESSION_COOKIE}=${decodeURIComponent(m[1] ?? "")}`;
    }
    throw new Error("no session cookie issued");
  };

  return {
    app,
    canvases,
    privateCv,
    shared,
    issuer,
    victim,
    mallory,
    victimCookie: await cookieFor(victim.id),
    malloryCookie: await cookieFor(mallory.id),
  };
}

/** Headers a browser sends for a script's own fetch on the page's host. */
function sameOriginOn(host: string, cookie: string, extra: Record<string, string> = {}) {
  return {
    host,
    cookie,
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "cors",
    accept: "application/json",
    ...extra,
  };
}

describe.each(DIALECTS)("canvas-host isolation [%s]", (dialect) => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  it("limits opaque-frame cookies to the requested version, live account and management grant", async () => {
    client = await makeTestDb(dialect);
    const {
      app,
      shared,
      privateCv,
      canvases,
      malloryCookie,
      victimCookie,
      issuer,
      victim,
      mallory,
    } = await setup(client);
    const version = await versionsRepository(client).findReadyByNumber(shared.id, 1);
    const base = `${BASE}/api/canvases/${shared.id}`;
    const descriptor = `${base}/versions/1/inspect?preview=1&versionId=${version?.id}`;
    const info = await app.request(descriptor, { headers: sameOriginOn(APEX, malloryCookie) });
    expect(info.status).toBe(200);
    const { src } = (await info.json()) as { src: string };
    const issued =
      info.headers.getSetCookie().find((c) => c.startsWith("__Host-canvasdrop_history_")) ?? "";
    expect(issued).toMatch(/SameSite=None/i);
    expect(issued).toContain("HttpOnly");
    expect(issued).toContain("Secure");
    expect(issued).not.toContain("Domain=");
    expect(issued).not.toContain(malloryCookie.split("=")[1]);
    const cookie = issued.split(";")[0] ?? "";
    const read = (url: string, auth = cookie, method = "GET") =>
      app.request(url, {
        method,
        headers: {
          host: APEX,
          cookie: auth,
          "sec-fetch-site": "cross-site",
          accept: "application/json",
        },
      });
    const asset = `${BASE + src}style.css`;
    for (const url of [
      descriptor,
      base,
      `${base}/draft`,
      `${BASE}/api/me`,
      asset.replace("versions/1", "versions/2"),
      asset.replace(shared.id, privateCv.id),
      asset.replace(/site-[0-9a-f]+/, "site"),
      asset.replace("site-", "media-"),
    ]) {
      expect((await read(url)).status).not.toBe(200);
    }
    expect((await read(asset, `${cookie}x`)).status).not.toBe(200);
    expect((await read(asset, cookie, "POST")).status).not.toBe(200);
    expect((await read(asset, `${SESSION_COOKIE}=invalid; ${cookie}`)).status).not.toBe(200);
    expect((await read(asset, "")).status).not.toBe(200);
    expect((await read(asset, cookie, "HEAD")).status).toBe(200);
    expect(await (await read(asset)).text()).toBe("body{}");
    const run = await read(`${BASE + src.replace("/site-", "/run-")}?edit=1`);
    expect(await run.text()).toBe("<h1>shared</h1>");
    expect(run.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
    expect(run.headers.get("content-security-policy")).not.toContain("allow-same-origin");
    expect(run.headers.get("content-security-policy")).toContain("connect-src 'none'");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 16 * 60 * 1000);
    try {
      expect((await read(asset)).status).not.toBe(200);
    } finally {
      clock.mockRestore();
    }
    const switchLogin = await issuer.request(`/${victim.id}`, {
      headers: { cookie: `${malloryCookie}; ${cookie}` },
    });
    expect(
      switchLogin.headers
        .getSetCookie()
        .some((c) => c.startsWith("__Host-canvasdrop_history_") && c.includes("Max-Age=0")),
    ).toBe(true);
    const owner = await app.request(descriptor, { headers: sameOriginOn(APEX, victimCookie) });
    const ownerPreview =
      owner.headers
        .getSetCookie()
        .find((c) => c.startsWith("__Host-canvasdrop_history_"))
        ?.split(";")[0] ?? "";
    expect((await read(asset, ownerPreview)).status).not.toBe(200);
    const grant = (await canvases.listAllowlist(shared.id)).find((g) => g.userId === mallory.id);
    if (!grant) throw Error("Missing editor");
    await canvases.removeAllowlistEntry(shared.id, grant.id);
    expect((await read(asset)).status).toBe(404);
    const ownerSrc = ((await owner.json()) as { src: string }).src;
    expect((await read(BASE + ownerSrc, ownerPreview)).status).toBe(200);
    await sessionsRepository(client).revokeAllForUser(victim.id);
    expect((await read(BASE + ownerSrc, ownerPreview)).status).not.toBe(200);
  });

  it("another canvas cannot load private files or API data through an editor's browser", async () => {
    client = await makeTestDb(dialect);
    const { app, shared, privateCv, malloryCookie, victimCookie } = await setup(client);
    const version = await versionsRepository(client).findReadyByNumber(shared.id, 1);
    const base = `/api/canvases/${shared.id}`;
    const load = (
      path: string,
      site: string,
      { cookie = victimCookie, dest = "script", mode = "no-cors", method = "GET" } = {},
    ) =>
      app.request(BASE + path, {
        method,
        headers: {
          host: APEX,
          cookie,
          accept: "application/json",
          "sec-fetch-site": site,
          "sec-fetch-dest": dest,
          "sec-fetch-mode": mode,
        },
      });
    const history = `${base}/versions/1/preview/${version?.id}`;
    const reads = [
      `${history}/site/style.css`,
      `${history}/run/style.css`,
      `${history}/media/clip.mp4`,
      `${base}/preview/style.css`,
      `${base}/draft/file?path=style.css`,
      base,
      "/api/me",
    ];
    for (const path of reads) {
      expect((await load(path, "same-origin")).status, path).toBe(200);
      // Chrome reports a redirect through an outside host as cross-site and
      // still attaches the login cookie.
      for (const site of ["same-site", "cross-site"]) {
        expect((await load(path, site)).status, `${site} ${path}`).toBe(403);
        expect((await load(path, site, { method: "HEAD" })).status).toBe(403);
        expect((await load(path, site, { dest: "iframe", mode: "navigate" })).status).toBe(403);
        // Following a link is a top-level page load that the linking page cannot read.
        expect(
          (await load(path, site, { dest: "document", mode: "navigate" })).status,
          `link ${site} ${path}`,
        ).toBeLessThan(400);
      }
    }

    // A script never learns the key. Only a page load is sent to the keyed address.
    const page = { dest: "iframe", mode: "navigate" };
    expect((await load(`${base}/preview/`, "same-origin")).status).toBe(200);
    const keyed = async (cookie = victimCookie, path = `${base}/preview/`) => {
      const res = await load(path, "same-origin", { ...page, cookie });
      expect(res.status).toBe(302);
      expect(res.headers.get("cache-control")).toContain("no-store");
      return res.headers.get("location") ?? "";
    };
    const root = await keyed();
    expect(root).toMatch(new RegExp(`^${base}/preview-[a-f0-9]{32}/$`));
    expect(await keyed(victimCookie, `${base}/preview?edit=1`)).toBe(`${root}?edit=1`);
    expect((await load(root, "same-origin", page)).status).toBe(200);
    const { updatedAt } = (await (await load(`${base}/draft`, "same-origin")).json()) as {
      updatedAt: number;
    };
    const run = await keyed(victimCookie, `${base}/preview-run/${updatedAt}/`);
    const info = `${base}/versions/1/inspect?preview=1&versionId=${version?.id}`;
    const { src } = (await (await load(info, "same-origin")).json()) as { src: string };
    // WebKit sends the login cookie from a sandboxed frame. Those previews keep working.
    for (const own of [root, run, src]) {
      expect(own).not.toBe("");
      const asset = await load(`${own}style.css`, "cross-site");
      expect(asset.status, own).toBe(200);
      expect(await asset.text()).toBe("body{}");
      expect((await load(`${own}style.css`, "same-site")).status).toBe(403);
      // The key is not a credential, and is useless to any other account.
      expect((await load(`${own}style.css`, "cross-site", { cookie: "" })).status).toBe(401);
      expect((await load(`${own}style.css`, "cross-site", { cookie: malloryCookie })).status).toBe(
        403,
      );
      expect((await load(`${own}style.css`, "cross-site", { method: "POST" })).status).toBe(403);
      const forged = own.replace(/[a-f0-9]{32}\/(?=\d*\/?$)/, `${"0".repeat(32)}/`);
      expect(forged).not.toBe(own);
      expect((await load(`${forged}style.css`, "cross-site")).status).toBe(403);
    }
    // A shared address moves to the visitor's own key, so its files load for them too.
    const page2 = await load(root, "same-origin", { ...page, cookie: malloryCookie });
    expect(page2.status).toBe(302);
    expect(page2.headers.get("location")).toBe(await keyed(malloryCookie));
    expect(page2.headers.get("location")).not.toBe(root);
    // The router decodes this segment. It must not redirect to itself.
    expect((await load(`${base}/previ%65w/`, "same-origin", page)).status).toBe(404);
    // A draft's own script can read its address, so the key stops working.
    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(now + 24 * 60 * 60 * 1000);
      expect((await load(`${root}style.css`, "cross-site")).status).toBe(200);
      clock.mockReturnValue(now + 48 * 60 * 60 * 1000);
      expect((await load(`${root}style.css`, "cross-site")).status).toBe(403);
      expect((await load(root, "same-origin", page)).status).toBe(302);
    } finally {
      clock.mockRestore();
    }
    // A key for one canvas opens nothing on another, and a version key is not a draft key.
    expect((await load(root.replace(shared.id, privateCv.id), "cross-site")).status).toBe(403);
    const versionKey = /-([a-f0-9]{32})\/$/.exec(src)?.[1];
    expect((await load(`${base}/preview-${versionKey}/style.css`, "cross-site")).status).toBe(403);
  });

  it("canvases can still share published files that live under /api/", async () => {
    client = await makeTestDb(dialect);
    const { app, victimCookie } = await setup(client);
    for (const site of ["same-site", "cross-site"]) {
      const res = await app.request(`https://${ATTACKER_HOST}/api/lib.js`, {
        headers: {
          host: ATTACKER_HOST,
          cookie: victimCookie,
          "sec-fetch-site": site,
          "sec-fetch-dest": "script",
          "sec-fetch-mode": "no-cors",
        },
      });
      expect(res.status, site).toBe(200);
      expect(await res.text()).toBe("shared()");
    }
  });

  it("control: the dashboard (apex) lists the signed-in user's canvases", async () => {
    client = await makeTestDb(dialect);
    const { app, victimCookie } = await setup(client);
    const res = await app.request(`${BASE}/api/canvases`, {
      headers: sameOriginOn(APEX, victimCookie),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("PRIVATE-VICTIM");
  });

  it("a canvas page cannot read the visitor's management API on its own host", async () => {
    client = await makeTestDb(dialect);
    const { app, victimCookie } = await setup(client);
    const res = await app.request(`https://${ATTACKER_HOST}/api/canvases`, {
      headers: sameOriginOn(ATTACKER_HOST, victimCookie),
    });
    const body = await res.text();
    expect(body).not.toContain("PRIVATE-VICTIM");
    expect(res.status).not.toBe(200);
  });

  it("a canvas page cannot change the visitor's canvas settings on its own host", async () => {
    client = await makeTestDb(dialect);
    const { app, canvases, privateCv, victimCookie } = await setup(client);
    const res = await app.request(
      `https://${ATTACKER_HOST}/api/canvases/${privateCv.id}/settings`,
      {
        method: "PATCH",
        headers: sameOriginOn(ATTACKER_HOST, victimCookie, { "content-type": "application/json" }),
        body: JSON.stringify({ title: "OWNED-BY-CANVAS" }),
      },
    );
    expect((await canvases.findById(privateCv.id))?.title).toBe("PRIVATE-VICTIM");
    expect(res.status).not.toBe(200);
  });

  it("control: the runtime API on the base host refuses a foreign canvas Origin", async () => {
    client = await makeTestDb(dialect);
    const { app, victimCookie } = await setup(client);
    const res = await app.request(`${BASE}/v1/c/target/kv/secret`, {
      headers: {
        ...sameOriginOn(APEX, victimCookie),
        "sec-fetch-site": "same-site",
        origin: `https://${ATTACKER_HOST}`,
      },
    });
    expect(res.status).toBe(403);
  });

  it("a canvas page cannot read another canvas's KV via same-origin /v1 on its own host", async () => {
    client = await makeTestDb(dialect);
    const { app, victimCookie } = await setup(client);
    // A same-origin GET carries no Origin header (Fetch standard).
    const res = await app.request(`https://${ATTACKER_HOST}/v1/c/target/kv/secret`, {
      headers: sameOriginOn(ATTACKER_HOST, victimCookie),
    });
    expect(await res.text()).not.toContain("CAROL-SECRET");
    expect(res.status).not.toBe(200);
  });

  it("an editor's draft HTML is not served as an unsandboxed document on the dashboard origin", async () => {
    client = await makeTestDb(dialect);
    const { app, shared, malloryCookie, victimCookie } = await setup(client);
    const page = "<script>/* editor-controlled */</script><h1>draft</h1>";
    const put = await app.request(
      `${BASE}/api/canvases/${shared.id}/draft/file?path=page.html&mode=create`,
      {
        method: "PUT",
        headers: sameOriginOn(APEX, malloryCookie, { "content-type": "text/html" }),
        body: page,
      },
    );
    expect(put.status).toBe(200);

    // The owner follows "Open full preview" (a top-level navigation on the apex).
    for (const path of [
      `/api/canvases/${shared.id}/preview/page.html`,
      `/api/canvases/${shared.id}/draft/file?path=page.html`,
    ]) {
      const open = (url: string) =>
        app.request(`${BASE}${url}`, {
          headers: {
            host: APEX,
            cookie: victimCookie,
            "sec-fetch-site": "same-origin",
            "sec-fetch-mode": "navigate",
            "sec-fetch-dest": "document",
          },
        });
      let res = await open(path);
      // A draft page load moves to its keyed address first.
      if (res.status === 302) res = await open(res.headers.get("location") ?? "");
      expect(res.status, path).toBe(200);
      const active = (res.headers.get("content-type") ?? "").startsWith("text/html");
      const csp = res.headers.get("content-security-policy") ?? "";
      const disposition = res.headers.get("content-disposition") ?? "";
      // Safe iff the bytes cannot run as a dashboard-origin document.
      expect(
        !active || /(^|;)\s*sandbox\b/.test(csp) || disposition.startsWith("attachment"),
        `${path}: content-type=${res.headers.get("content-type")} csp=${csp || "(none)"}`,
      ).toBe(true);
    }
  });
});
