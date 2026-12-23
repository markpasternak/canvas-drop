import { createHash } from "node:crypto";
import { type Config, loadConfig } from "@canvas-drop/shared";
import { unzipSync } from "fflate";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { createAuditLog } from "../audit/audit-log.js";
import { devStrategy } from "../auth/dev.js";
import { sessionService } from "../auth/session.js";
import { blobKey } from "../canvas/storage-keys.js";
import type { DbClient } from "../db/factory.js";
import { auditRepository } from "../db/repositories/audit.js";
import { canvasesRepository } from "../db/repositories/canvases.js";
import { draftsRepository } from "../db/repositories/drafts.js";
import { oauthRepository } from "../db/repositories/oauth.js";
import { sessionsRepository } from "../db/repositories/sessions.js";
import { usersRepository } from "../db/repositories/users.js";
import { versionsRepository } from "../db/repositories/versions.js";
import { makeTestDb } from "../db/testing.js";
import { deployEngine } from "../deploy/engine.js";
import { docsRoutes } from "../docs/routes.js";
import { memStorage } from "../storage/mem.js";

import { mcpBodySize } from "./routes.js";

it("accepts a single base64 import when the configured file and canvas limits coincide", () => {
  const max = 50 * 1024 * 1024;
  expect(mcpBodySize({ maxCanvasBytes: max, maxFileBytes: max })).toBeGreaterThan(
    4 * Math.ceil(max / 3),
  );
});
const silent = pino({ level: "silent" });

function app(client: DbClient, config: Config, storage = memStorage()) {
  const canvases = canvasesRepository(client);
  const versions = versionsRepository(client);
  const drafts = draftsRepository(client);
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

const onConfig = loadConfig({
  CANVAS_DROP_AUTH_MODE: "dev",
  CANVAS_DROP_ADMIN_EMAILS: "a@example.com",
});
const offConfig = loadConfig({
  CANVAS_DROP_AUTH_MODE: "dev",
  CANVAS_DROP_ADMIN_EMAILS: "a@example.com",
  CANVAS_DROP_MCP: "off",
});

describe("MCP routes (config-gated mount)", () => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  it("serves OAuth authorization-server + protected-resource metadata when MCP is on (AE4)", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client, onConfig);

    const as = await a.request("/.well-known/oauth-authorization-server");
    expect(as.status).toBe(200);
    const meta = (await as.json()) as Record<string, string>;
    expect(meta.issuer).toBeTruthy();
    expect(meta.authorization_endpoint).toContain("/authorize");
    expect(meta.token_endpoint).toContain("/token");
    expect(meta.registration_endpoint).toContain("/register");

    const prm = await a.request("/.well-known/oauth-protected-resource");
    expect(prm.status).toBe(200);
  });

  it("supports Dynamic Client Registration when MCP is on (AE4)", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client, onConfig);
    const res = await a.request("/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Test Agent",
        redirect_uris: ["https://client.example/callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(res.status).toBe(201);
    const reg = (await res.json()) as Record<string, unknown>;
    expect(reg.client_id).toBeTruthy();
  });

  it("does NOT serve the OAuth surface when MCP is disabled (AE3)", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client, offConfig);
    // The MCP router is not mounted, so the metadata document is absent — the SPA
    // catch-all may answer the path, but it is never the OAuth metadata JSON.
    const meta = await a.request("/.well-known/oauth-authorization-server");
    expect(await meta.text()).not.toContain("authorization_endpoint");
    // DCR cannot succeed when the surface is off.
    const reg = await a.request("/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://c.example/cb"] }),
    });
    expect(reg.status).not.toBe(201);
    // /mcp is not mounted either — never a successful tool surface.
    expect((await a.request("/mcp", { method: "POST" })).status).not.toBe(200);
  });

  it("rejects an unauthenticated /mcp call with a 401 carrying the resource_metadata hint", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client, onConfig);
    const res = await a.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
    // The resource_metadata URL is built from the configured base URL (with its
    // port/scheme), not the request origin — so it's correct behind a TLS proxy.
    expect(res.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("explains the endpoint to browsers while preserving the original OAuth challenge for MCP clients", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client, onConfig);
    const html = await a.request("/mcp", {
      headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
    });
    expect(html.status).toBe(401);
    const page = await html.text();
    expect(page).toContain("Connect Canvas Drop to your assistant");
    expect(page).toContain("http://localhost:3000/mcp");
    expect(page).toContain("/docs/agents/mcp#connect");
    const program = await a.request("/mcp", {
      headers: { accept: "application/json, text/event-stream" },
    });
    expect(program.status).toBe(401);
    expect(await program.json()).toEqual({ error: "unauthorized" });
    expect(html.headers.get("www-authenticate")).toBe(program.headers.get("www-authenticate"));
    expect(html.headers.get("www-authenticate")).toContain("resource_metadata");
  });
  it("advertises public PKCE clients (`none`) for the token and revocation endpoints", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client, onConfig);
    const meta = (await (await a.request("/.well-known/oauth-authorization-server")).json()) as {
      token_endpoint_auth_methods_supported: string[];
      revocation_endpoint_auth_methods_supported: string[];
      code_challenge_methods_supported: string[];
    };
    expect(meta.token_endpoint_auth_methods_supported).toEqual(["none", "client_secret_post"]);
    expect(meta.revocation_endpoint_auth_methods_supported).toEqual(["none", "client_secret_post"]);
    expect(meta.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("serves the /mcp protected-resource document and keeps the root one", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client, onConfig);
    const mcp = await a.request("/.well-known/oauth-protected-resource/mcp");
    expect(mcp.status).toBe(200);
    expect(await mcp.json()).toEqual({
      resource: "http://localhost:3000/mcp",
      authorization_servers: ["http://localhost:3000/"],
      scopes_supported: ["canvas-drop"],
      resource_name: "canvas-drop",
    });
    const root = (await (await a.request("/.well-known/oauth-protected-resource")).json()) as {
      resource: string;
    };
    expect(root.resource).toBe("http://localhost:3000/");
  });

  async function wire(modern = false, uploads = false) {
    client = await makeTestDb("sqlite");
    const a = app(client, onConfig);
    const user = await usersRepository(client).upsert({
      providerSub: "wire",
      email: "wire@example.com",
      name: "Wire",
      isAdmin: false,
    });
    const reg = await a.request("/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Wire",
        redirect_uris: ["http://127.0.0.1:2345/callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    const { client_id } = (await reg.json()) as { client_id: string };
    await oauthRepository(client).tokens.create({
      token: "wire-token",
      kind: "access",
      clientId: client_id,
      userId: user.id,
      scopes: ["canvas-drop"],
      expiresAt: Date.now() + 60_000,
    });
    if (uploads) {
      const other = await usersRepository(client).upsert({
        providerSub: "other",
        email: "other@example.com",
        name: "Other",
        isAdmin: false,
      });
      await oauthRepository(client).tokens.create({
        token: "other-token",
        kind: "access",
        clientId: client_id,
        userId: other.id,
        scopes: ["canvas-drop"],
        expiresAt: Date.now() + 60_000,
      });
    }
    return async (
      method: string,
      params: Record<string, unknown> = {},
      error?: number | "mismatch",
    ) => {
      if (method === "fixture/put")
        return a.request(`/mcp${params.path}`, {
          method: "PUT",
          body: String(params.bytes),
          headers: { authorization: params.other ? "Bearer other-token" : "Bearer wire-token" },
        });
      const version = "2026-07-28";
      const name = method === "resources/read" ? params.uri : params.name;
      if (modern)
        params = {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientInfo": { name: "Wire", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {
              extensions: {
                "io.modelcontextprotocol/skills": {},
                ...(uploads ? { "io.modelcontextprotocol/files": { upload: {} } } : {}),
              },
            },
          },
        };
      const response = await a.request("/mcp", {
        method: "POST",
        headers: {
          ...(modern
            ? {
                "mcp-protocol-version": version,
                "mcp-method": error === "mismatch" ? "tools/list" : method,
                ...(name ? { "mcp-name": String(name) } : {}),
              }
            : {}),
          authorization: "Bearer wire-token",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const raw = await response.text();
      if (error === "mismatch") {
        expect(response.status).toBe(400);
        return;
      }
      if (!error) expect(response.status, raw.slice(0, 350)).toBe(200);
      const body = JSON.parse(
        raw
          .split("\n")
          .findLast((line) => line.startsWith("data:"))
          ?.slice(5) ?? raw,
      );
      if (error) {
        expect(body.error?.code).toBe(error);
        return;
      }
      expect(body.error).toBeUndefined();
      return body.result;
    };
  }
  it("negotiates out-of-band uploads, verifies bytes and accepts only a matching retry", async () => {
    const rpc = await wire(true, true);
    const capabilities = await rpc("server/discover");
    expect(capabilities.capabilities.extensions["io.modelcontextprotocol/files"]).toMatchObject({
      upload: {},
    });
    const { id } = JSON.parse(
      (
        await rpc("tools/call", {
          name: "create_canvas",
          arguments: { title: "File test", includeDeployKey: false },
        })
      ).content[0].text,
    );
    const args = {
      id,
      path: "report.txt",
      portable: {
        id: "file-1",
        mimeType: "text/plain",
        size: 5,
        digest: {
          algorithm: "sha-256",
          value: createHash("sha256").update("hello").digest("base64url"),
        },
      },
    };
    const params = { name: "transfer_file", arguments: args };
    const first = await rpc("tools/call", params);
    expect(first).toMatchObject({
      resultType: "upload_required",
      uploads: [{ fileId: "file-1", credentials: "include" }],
    });
    const path = first.uploads[0].path;
    for (const location of [path, path.replace(id, "absent")]) {
      const denied = await rpc("fixture/put", { path: location, bytes: "hello", other: true });
      expect(denied.status).toBe(404);
      expect(await denied.json()).toEqual({ error: "not_found" });
    }
    const empty = await rpc("tools/call", {
      name: "transfer_file",
      arguments: {
        id,
        path: "empty.txt",
        portable: { id: "empty", size: 0, mimeType: "text/plain" },
      },
    });
    expect(empty.resultType).toBe("complete");
    expect(empty.uploads).toBeUndefined();
    expect(JSON.parse(empty.content[0].text).state).toBe("ready");
    expect((await rpc("fixture/put", { path, bytes: "other" })).status).toBe(400);
    expect((await rpc("fixture/put", { path, bytes: "hello" })).status).toBe(204);
    const retry = { ...params, requestState: first.requestState };
    const done = await rpc("tools/call", retry);
    expect(done.resultType).toBe("complete");
    expect(JSON.parse(done.content[0].text).state).toBe("ready");
    expect(await rpc("tools/call", retry)).toEqual(done);
    expect(
      (await rpc("tools/call", { ...retry, arguments: { ...args, path: "different.txt" } }))
        .isError,
    ).toBe(true);
  });
  it("keeps the configured outer body limit ahead of transport parsing", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client, onConfig);
    const r = await a.request("/mcp", {
      method: "POST",
      headers: {
        "content-length": String(mcpBodySize(onConfig.deployLimits) + 1),
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(r.status).toBe(413);
  });
  it("accepts a legacy request larger than the transport default within the application limit", async () => {
    const rpc = await wire();
    const res = await rpc("tools/call", {
      name: "whoami",
      arguments: {},
      _meta: { padding: "x".repeat(4 * 1024 * 1024) },
    });
    expect(JSON.parse(res.content[0].text).catalog.revision).toHaveLength(16);
  });
  it("rejects a modern header mismatch before dispatch", async () => {
    const rpc = await wire(true);
    await rpc("tools/call", { name: "whoami", arguments: {} }, "mismatch");
  });
  it("delivers the exact packaged skills over modern HTTP with no previous handshake", async () => {
    const rpc = await wire(true);
    const discovery = await rpc("server/discover");
    expect(discovery.capabilities.extensions["io.modelcontextprotocol/skills"]).toBeDefined();
    const catalog = await rpc("tools/list");
    expect(catalog).toMatchObject({ resultType: "complete", ttlMs: 300000, cacheScope: "public" });
    const who = await rpc("tools/call", { name: "whoami", arguments: {} });
    const info = JSON.parse(who.content[0].text);
    expect(info.catalog.tools).toEqual(catalog.tools.length);
    const list = await rpc("skills/list");
    for (const entry of list.skills)
      expect(entry.resources).toContainEqual(
        expect.objectContaining({ uri: entry.uri.replace("SKILL.md", "examples/poll.md") }),
      );
    expect(list.skills).toHaveLength(4);
    expect(list).toMatchObject({ resultType: "complete", ttlMs: 300000, cacheScope: "public" });
    const docs = docsRoutes(onConfig);
    const unzip = async (path: string) =>
      unzipSync(new Uint8Array(await (await docs.request(path)).arrayBuffer()));
    const bundled = await unzip("/skill.zip");
    const plugin = await unzip("/canvas-drop-plugin.zip");
    expect(JSON.parse(new TextDecoder().decode(plugin["plugin.json"])).name).toBe("canvas-drop");
    for (const entry of list.skills) {
      const one = await rpc("skills/get", { uri: entry.uri });
      expect(one.skill).toEqual(entry);
      for (const row of entry.resources) {
        const r = await rpc("resources/read", { uri: row.uri });
        const bytes = Buffer.from(r.contents[0].text);
        expect(r).toMatchObject({ resultType: "complete", cacheScope: "public", ttlMs: 300000 });
        expect(bytes.length).toBe(row.size);
        expect(`sha256:${createHash("sha256").update(bytes).digest("hex")}`).toBe(row.digest);
        const path = row.uri.slice("skill://".length);
        expect(bytes.equals(bundled[path] ?? new Uint8Array())).toBe(true);
        expect(bytes.equals(plugin[`skills/${path}`] ?? new Uint8Array())).toBe(true);
      }
    }
    await rpc("skills/get", { uri: "skill://malicious/SKILL.md" }, -32602);
  });
  it("discovers and invokes the app over authenticated stateless HTTP", async () => {
    const rpc = await wire();
    const { resources } = await rpc("resources/list");
    const uri = resources[0].uri;
    const tools = await rpc("tools/list");
    for (const name of ["choose_canvas", "review_canvas", "open_canvas_view"]) {
      expect(tools.tools).toContainEqual(
        expect.objectContaining({
          name,
          _meta: expect.objectContaining({
            ui: { resourceUri: uri },
            "ui/resourceUri": uri,
            "openai/outputTemplate": uri,
          }),
        }),
      );
    }
    const r = await rpc("resources/read", { uri });
    expect(r.contents[0].text).toContain("<!doctype html>");
    const previous = "ui://canvas-drop/workspace-v7.html";
    expect(uri).not.toEqual(previous);
    const cached = await rpc("resources/read", { uri: previous });
    expect(cached.contents[0]).toEqual({ ...r.contents[0], uri: previous });
    const chosen = await rpc("tools/call", { name: "choose_canvas", arguments: {} });
    expect(chosen.structuredContent).toEqual(JSON.parse(chosen.content[0].text));
    expect(chosen.structuredContent.canvases).toEqual([]);
  });

  it("revokes a public client's token from an RFC 7009 form body, and only its own", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client, onConfig);
    const register = async () => {
      const res = await a.request("/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Native client",
          redirect_uris: ["http://127.0.0.1:33418/callback"],
          token_endpoint_auth_method: "none",
        }),
      });
      return ((await res.json()) as { client_id: string }).client_id;
    };
    const mine = await register();
    const theirs = await register();
    const owner = await usersRepository(client).upsert({
      providerSub: "revoke-owner",
      email: "revoke-owner@example.com",
      name: "Owner",
      isAdmin: false,
    });
    const oauth = oauthRepository(client);
    const mint = (token: string, clientId: string) =>
      oauth.tokens.create({
        token,
        kind: "access",
        clientId,
        userId: owner.id,
        scopes: ["canvas-drop"],
        expiresAt: Date.now() + 60_000,
      });
    await mint("my-token", mine);
    await mint("their-token", theirs);
    const revoke = (clientId: string, token: string) =>
      a.request("/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: clientId, token }).toString(),
      });

    // Another client's token: 200 (RFC 7009 reveals nothing) but it stays live.
    expect((await revoke(mine, "their-token")).status).toBe(200);
    expect(await oauth.tokens.findLive("their-token", "access")).not.toBeNull();
    // Its own token: revoked.
    expect((await revoke(mine, "my-token")).status).toBe(200);
    expect(await oauth.tokens.findLive("my-token", "access")).toBeNull();
    // An unknown token is a no-op, not an error.
    expect((await revoke(mine, "no-such-token")).status).toBe(200);
  });

  it("rejects an invalid bearer token on /mcp", async () => {
    client = await makeTestDb("sqlite");
    const a = app(client, onConfig);
    const res = await a.request("/mcp", {
      method: "POST",
      headers: { authorization: "Bearer not-a-real-token", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });

  it("streams an owned version ZIP through the MCP bearer export route", async () => {
    const { unzipSync } = await import("fflate");
    client = await makeTestDb("sqlite");
    const storage = memStorage();
    const a = app(client, onConfig, storage);
    const users = usersRepository(client);
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const owner = await users.upsert({
      providerSub: "export-owner",
      email: "export-owner@example.com",
      name: "Export owner",
      isAdmin: false,
    });
    const canvas = await canvases.create({
      ownerId: owner.id,
      slug: "export-me",
      apiKeyHash: "export-key",
    });
    const pending = await versions.createPending({
      canvasId: canvas.id,
      number: 1,
      createdBy: owner.id,
      source: "api",
    });
    const bytes = new TextEncoder().encode("<h1>export</h1>");
    const hash = "export-hash";
    await storage.put(blobKey(canvas.id, hash), bytes);
    await versions.markReady(pending.id, {
      fileCount: 1,
      totalBytes: bytes.byteLength,
      manifest: {
        "index.html": { size: bytes.byteLength, hash, mime: "text/html" },
        "old.mp4": { size: bytes.byteLength, hash, mime: "text/plain" },
      },
    });
    await canvases.setCurrentVersion(canvas.id, pending.id);
    const token = "mcp-export-access-token";
    await oauthRepository(client).tokens.create({
      token,
      kind: "access",
      clientId: "test-client",
      userId: owner.id,
      scopes: ["canvas-drop"],
      expiresAt: Date.now() + 60_000,
    });

    const res = await a.request(`/mcp/canvases/${canvas.id}/versions/1/download`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toContain("export-me-v1.zip");
    const entries = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(new TextDecoder().decode(entries["index.html"])).toBe("<h1>export</h1>");

    const pageUrl = `/mcp/canvases/${canvas.id}/versions/1/preview/${pending.id}/site/`;
    expect((await a.request(pageUrl)).status).toBe(401);
    const page = await a.request(pageUrl, { headers: { authorization: `Bearer ${token}` } });
    expect(page.headers.get("content-security-policy")).toContain("script-src 'none'");
    expect(await page.text()).toBe("<h1>export</h1>");
    const recording = `/mcp/canvases/${canvas.id}/versions/1/preview/${pending.id}/media/old.mp4`;
    expect((await a.request(recording)).status).toBe(401);
    expect((await a.request(`${recording}?access_token=${token}`)).status).toBe(401);
    const media = await a.request(recording, {
      headers: { authorization: `Bearer ${token}`, Range: "bytes=4-9" },
    });
    expect(media.status).toBe(206);
    expect(await media.text()).toBe("export");
    const noToken = await a.request(`/mcp/canvases/${canvas.id}/versions/1/download`);
    expect(noToken.status).toBe(401);

    const queryToken = await a.request(
      `/mcp/canvases/${canvas.id}/versions/1/download?access_token=${token}`,
    );
    expect(queryToken.status).toBe(401);

    const other = await users.upsert({
      providerSub: "export-other",
      email: "export-other@example.com",
      name: "Export other",
      isAdmin: false,
    });
    const otherToken = "mcp-export-other-token";
    await oauthRepository(client).tokens.create({
      token: otherToken,
      kind: "access",
      clientId: "test-client",
      userId: other.id,
      scopes: ["canvas-drop"],
      expiresAt: Date.now() + 60_000,
    });
    expect(
      (await a.request(recording, { headers: { authorization: `Bearer ${otherToken}` } })).status,
    ).toBe(404);
    const denied = await a.request(`/mcp/canvases/${canvas.id}/versions/1/download`, {
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(denied.status).toBe(404);
  });
});

describe("mcp bearer export route — editor role (editor-roles plan U3)", () => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  it("an editor downloads a version (200); a member with no role is 404", async () => {
    client = await makeTestDb("sqlite");
    const storage = memStorage();
    const a = app(client, onConfig, storage);
    const users = usersRepository(client);
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const mk = (sub: string) =>
      users.upsert({ providerSub: sub, email: `${sub}@example.com`, name: sub, isAdmin: false });
    const owner = await mk("dl-owner");
    const editor = await mk("dl-editor");
    const nobody = await mk("dl-nobody");
    const canvas = await canvases.create({ ownerId: owner.id, slug: "dl", apiKeyHash: "dl-key" });
    await canvases.addAllowlistEntry({
      canvasId: canvas.id,
      principalKind: "member",
      userId: editor.id,
      role: "editor",
    });
    const pending = await versions.createPending({
      canvasId: canvas.id,
      number: 1,
      createdBy: owner.id,
      source: "api",
    });
    const bytes = new TextEncoder().encode("<h1>dl</h1>");
    await storage.put(blobKey(canvas.id, "dl-hash"), bytes);
    await versions.markReady(pending.id, {
      fileCount: 1,
      totalBytes: bytes.byteLength,
      manifest: { "index.html": { size: bytes.byteLength, hash: "dl-hash", mime: "text/html" } },
    });
    await canvases.setCurrentVersion(canvas.id, pending.id);
    const tokenFor = async (userId: string, token: string) => {
      await oauthRepository(client).tokens.create({
        token,
        kind: "access",
        clientId: "test-client",
        userId,
        scopes: ["canvas-drop"],
        expiresAt: Date.now() + 60_000,
      });
      return { headers: { authorization: `Bearer ${token}` } };
    };
    const asEditor = await a.request(
      `/mcp/canvases/${canvas.id}/versions/1/download`,
      await tokenFor(editor.id, "dl-editor-token"),
    );
    expect(asEditor.status).toBe(200);
    expect(asEditor.headers.get("content-type")).toBe("application/zip");
    const asNobody = await a.request(
      `/mcp/canvases/${canvas.id}/versions/1/download`,
      await tokenFor(nobody.id, "dl-nobody-token"),
    );
    expect(asNobody.status).toBe(404);
  });
});
