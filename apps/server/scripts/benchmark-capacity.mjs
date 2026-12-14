// A bounded, synthetic, loopback-only run. No host argument, real identities,
// external services or environment-supplied database. See docs/ops.md.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { zipSync } from "fflate";
import { Hono } from "hono";
import WebSocket from "ws";
import { SESSION_COOKIE, sessionBackedStrategy, sessionService } from "../src/auth/session.ts";
import { makeDb } from "../src/db/factory.ts";
import { runMigrations } from "../src/db/migrate.ts";
import { sessionsRepository } from "../src/db/repositories/sessions.ts";
import { usersRepository } from "../src/db/repositories/users.ts";
import { makeHarness, scenarioConfig } from "../src/integration/scenario-harness.ts";
import { LocalDriver } from "../src/storage/local.ts";

const users = 150,
  perRoom = 25,
  rate = 50,
  seconds = 30;
const channel = "participants:poll";
const root = await mkdtemp(join(tmpdir(), "canvas-capacity-"));
const config = scenarioConfig({
  CANVAS_DROP_DB: "sqlite",
  CANVAS_DROP_SQLITE_PATH: join(root, "capacity.db"),
  CANVAS_DROP_AUTH_MODE: "oidc",
  CANVAS_DROP_BASE_URL: "https://canvases.example.com",
  // Only the self-contained fixture on loopback uses path routing.
  CANVAS_DROP_URL_MODE: "path",
  CANVAS_DROP_ALLOW_MULTI_USER_PATH_MODE: "true",
  CANVAS_DROP_SESSION_SECRET: randomBytes(32).toString("hex"),
  CANVAS_DROP_OIDC_ISSUER: "https://issuer.example.com",
  CANVAS_DROP_OIDC_CLIENT_ID: "capacity",
  CANVAS_DROP_OIDC_CLIENT_SECRET: "fixture",
});
const db = makeDb(config);
const sessions = sessionService(config, sessionsRepository(db));
const harness = makeHarness(db, {
  config,
  storage: new LocalDriver(join(root, "files")),
  strategy: sessionBackedStrategy(sessions, usersRepository(db)),
});
const { canvases } = harness.repos;
const frames = new Set(),
  clients = [],
  rooms = [],
  failures = [];
const assets = [],
  api = [],
  delivery = [],
  startup = [],
  scheduleLag = [];
const lag = monitorEventLoopDelay({ resolution: 10 });
const stats = (values) => {
  assert.ok(values.length);
  const sorted = values.toSorted((a, b) => a - b);
  const p = (q) => Number(sorted[Math.ceil(values.length * q) - 1].toFixed(2));
  return { count: values.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(1) };
};
const html = Buffer.from("<h1>Capacity</h1>");
const media = randomBytes(512 * 1024);
const etag = `"${createHash("sha256").update(media).digest("hex")}"`;
const bundle = Buffer.from(
  zipSync({ "index.html": html, "large.mp4": randomBytes(10 * 1024 * 1024) }, { level: 0 }),
);
let server;
try {
  await runMigrations(db);
  server = await harness.listen();
  const base = `http://127.0.0.1:${server.port}`;
  const signer = new Hono();
  signer.get("/:id", async (c) => {
    await sessions.issue(c, c.req.param("id"));
    return c.text("ok");
  });
  const signIn = async (i) => {
    const actor = await harness.repos.users.upsert({
      providerSub: `oidc:fixture-${i}`,
      email: `fixture-${i}@example.com`,
      name: `Fixture ${i}`,
      isAdmin: false,
    });
    const cookie = (await signer.request(`/${actor.id}`)).headers
      .getSetCookie()
      .find((s) => s.startsWith(`${SESSION_COOKIE}=`))
      .split(";")[0];
    const room = Math.floor(i / perRoom);
    if (i % perRoom === 0) {
      const canvas = await canvases.create({
        ownerId: actor.id,
        slug: `bench-${room}`,
        apiKeyHash: randomBytes(32).toString("hex"),
        backendEnabled: true,
      });
      await harness.engine.deploy(
        canvas,
        "folder",
        [
          { path: "index.html", bytes: html },
          { path: "media.mp4", bytes: media },
        ],
        actor.id,
      );
      rooms.push(canvas);
    } else {
      await canvases.addAllowlistEntry({
        canvasId: rooms[room].id,
        principalKind: "member",
        userId: actor.id,
        role: "viewer",
      });
    }
    const slug = rooms[room].slug;
    const begin = performance.now();
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/v1/c/${slug}/realtime`, {
      headers: { cookie },
    });
    clients.push({ ws, cookie, slug });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Subscription timed out")), 5000);
      ws.on("error", (err) => {
        clearTimeout(timer);
        failures.push(err.message);
        reject(err);
      });
      ws.on("open", () => ws.send(JSON.stringify({ type: "subscribe", channel })));
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "subscribed") {
          clearTimeout(timer);
          startup.push(performance.now() - begin);
          resolve();
        }
        if (msg.type === "error") {
          clearTimeout(timer);
          failures.push(msg.code);
          reject(new Error(msg.code));
        }
        if (msg.type === "message") {
          const key = `${i}/${msg.data.round}`;
          if (frames.has(key) || msg.data.room !== room)
            failures.push("duplicate or misrouted frame");
          frames.add(key);
          delivery.push(performance.now() - msg.data.sent);
        }
      });
    });
  };
  for (let i = 0; i < users; i++) await signIn(i);
  // Include missed dispatch deadlines. The server and load generator share one event loop.
  const request = async (i, start) => {
    const { slug, cookie } = clients[i % users];
    const kind = (i + Math.floor(i / users)) % 5;
    const path = [
      `/c/${slug}/`,
      `/c/${slug}/media.mp4`,
      `/c/${slug}/media.mp4`,
      `/v1/c/${slug}/me`,
      `/v1/c/${slug}/kv?limit=5`,
    ][kind];
    const headers = { cookie };
    if (kind === 1) headers["If-None-Match"] = etag;
    if (kind === 2) headers.Range = "bytes=65536-131071";
    const res = await fetch(base + path, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    const first = performance.now() - start;
    const data = Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, [200, 304, 206, 200, 200][kind], `${path} got ${res.status}`);
    if (kind === 2) assert.ok(data.equals(media.subarray(65536, 131072)));
    if (kind === 1) assert.equal(data.length, 0);
    (kind < 3 ? assets : api).push(kind < 3 ? first : performance.now() - start);
  };
  const publish = async () => {
    const headers = { cookie: clients[0].cookie, "Sec-Fetch-Site": "same-origin" };
    const start = performance.now();
    const paste = await fetch(`${base}/api/canvases/paste`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ html: "<h1>Sample</h1>" }),
    });
    assert.ok(paste.ok, `paste ${paste.status}`);
    const created = await paste.json();
    const view = async () => {
      const res = await fetch(`${base}/c/${created.slug}/`, { headers });
      assert.equal(res.status, 200);
      return res.text();
    };
    assert.match(await view(), /Sample/);
    const split = performance.now();
    const large = await fetch(`${base}/api/canvases/${created.id}/deploy/zip`, {
      method: "POST",
      headers,
      body: bundle,
    });
    assert.ok(large.ok, `zip ${large.status}`);
    assert.equal((await large.json()).version, 2);
    assert.match(await view(), /Capacity/);
    return { pasteMs: Math.round(split - start), zipMs: Math.round(performance.now() - split) };
  };
  console.log("Connected", clients.length, "sessions in", rooms.length, "rooms");
  lag.enable();
  const work = [];
  const start = performance.now();
  let publishes;
  for (let i = 0; i < seconds * rate; i++) {
    const due = start + (i * 1000) / rate;
    if (due > performance.now()) await delay(due - performance.now());
    scheduleLag.push(Math.max(0, performance.now() - due));
    if (i % rate === 0) {
      for (const [room] of rooms.entries()) {
        clients[room * perRoom].ws.send(
          JSON.stringify({
            type: "publish",
            channel,
            event: "vote",
            data: { sent: due, room, round: i / rate },
          }),
        );
      }
    }
    if (i === 5 * rate)
      work.push(
        publish()
          .then((v) => {
            publishes = v;
          })
          .catch((err) => failures.push(err.message)),
      );
    work.push(request(i, due).catch((e) => failures.push(e.message + String(e.cause?.code || ""))));
  }
  await Promise.all(work);
  const measured = performance.now() - start;
  for (let i = 0; i < 100 && delivery.length < users * seconds; i++) await delay(20);
  lag.disable();
  const report = {
    users,
    seconds,
    requestsPerSec: Number((((assets.length + api.length) * 1000) / measured).toFixed(1)),
    errors: failures.length,
    failures: failures.slice(0, 3),
    deliveries: delivery.length,
    publishes,
    loopP95Ms: Math.round(lag.percentile(95) / 1e4) / 100,
    peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
  };
  for (const [name, series] of Object.entries({
    assetTtfb: assets,
    api,
    realtime: delivery,
    subscription: startup,
    scheduleLag,
  })) {
    if (series.length) report[name] = stats(series);
  }
  console.log(JSON.stringify(report, null, 2));
  assert.equal(failures.length, 0);
  assert.equal(frames.size, users * seconds);
  assert.equal(assets.length + api.length, rate * seconds);
  assert.ok(clients.every((c) => c.ws.readyState === WebSocket.OPEN));
  assert.ok(report.requestsPerSec >= rate * 0.98);
  assert.ok(report.assetTtfb.p95 < 150 && report.api.p95 < 200 && report.realtime.p95 < 50);
  assert.ok(publishes.zipMs < 10000 && publishes.pasteMs < 2000);
} finally {
  lag.disable();
  for (const { ws } of clients) ws.terminate();
  await server?.close();
  await harness.audit.flush();
  await db.close();
  await rm(root, { recursive: true, force: true });
}
