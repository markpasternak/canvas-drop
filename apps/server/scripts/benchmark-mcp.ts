/** pnpm benchmark:mcp [--baseline] — in-process HTTP, no disk data, credentials or external I/O. */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { loadConfig } from "@canvas-drop/shared";
import { pino } from "pino";
import { buildApp } from "../src/app.js";
import { createAuditLog } from "../src/audit/audit-log.js";
import { devStrategy } from "../src/auth/dev.js";
import { sessionService } from "../src/auth/session.js";
import { auditRepository } from "../src/db/repositories/audit.js";
import { canvasesRepository } from "../src/db/repositories/canvases.js";
import { draftsRepository } from "../src/db/repositories/drafts.js";
import { oauthRepository } from "../src/db/repositories/oauth.js";
import { sessionsRepository } from "../src/db/repositories/sessions.js";
import { usersRepository } from "../src/db/repositories/users.js";
import { versionsRepository } from "../src/db/repositories/versions.js";
import { makeTestDb } from "../src/db/testing.js";
import { deployEngine } from "../src/deploy/engine.js";
import { memStorage } from "../src/storage/mem.js";

const baseline = process.argv.includes("--baseline");
const config = loadConfig({ CANVAS_DROP_AUTH_MODE: "dev" });
const db = await makeTestDb("sqlite");
const users = usersRepository(db);
const canvases = canvasesRepository(db);
const drafts = draftsRepository(db);
const versions = versionsRepository(db);
const storage = memStorage();
const log = pino({ level: "silent" });
const audit = createAuditLog(auditRepository(db), log);
const app = buildApp({
  config,
  db,
  rootLogger: log,
  strategy: devStrategy(config),
  users,
  canvases,
  versions,
  drafts,
  storage,
  engine: deployEngine({ config, canvases, versions, drafts, storage, log }),
  audit,
  sessionSvc: sessionService(config, sessionsRepository(db)),
  peerIp: () => "127.0.0.1",
});
const token = randomUUID();
let calls = 0,
  sent = 0,
  received = 0;
const measurements: { task: string; calls: number; sent: number; received: number }[] = [];
function record(task?: string) {
  if (task) measurements.push({ task, calls, sent, received });
  calls = sent = received = 0;
}
// Do not include an unexpected reply in an exception. Legacy create replies
// contain a one-time deployment secret, even in this disposable database.
function parseReply(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Unexpected non-JSON MCP response");
  }
}
async function rpc(method: string, params = {}) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: ++calls, method, params });
  const response = await app.request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body,
  });
  const reply = await response.text();
  assert.equal(response.status, 200);
  sent += Buffer.byteLength(body);
  received += Buffer.byteLength(reply);
  const event = reply.split("\n").find((line) => line.startsWith("data:"));
  const envelope = parseReply(event ? event.slice(5) : reply);
  assert(envelope.result && !envelope.result.isError, `Unexpected error in ${method}`);
  return envelope.result;
}
async function call(name: string, args: object) {
  const result = await rpc("tools/call", { name, arguments: args });
  return parseReply(result.content[0].text);
}

try {
  const owner = await users.upsert({
    providerSub: "bench",
    name: "Example Baker",
    email: "example@example.com",
    isAdmin: false,
  });
  await oauthRepository(db).tokens.create({
    token,
    kind: "access",
    clientId: "bench",
    userId: owner.id,
    scopes: ["canvas-drop"],
    expiresAt: Date.now() + 60_000,
  });
  for (let i = 0; i < 23; i++) {
    await canvases.create({
      ownerId: owner.id,
      title: `Campaign ${i}`,
      slug: `campaign-${i}`,
      apiKeyHash: `fake-${i}`,
    });
  }
  await rpc("tools/list");
  record("Discover tools");
  const { id } = await call("create_canvas", {
    title: "Roadmap",
    slug: "roadmap",
    ...(baseline ? {} : { includeDeployKey: false }),
  });
  assert.equal(typeof id, "string");
  record("Create restricted project");
  const files = Array.from({ length: 48 }, (_, i) => ({
    path: i === 0 ? "index.html" : `charts/chart-${i}.js`,
    content:
      i === 0
        ? "<h1>Roadmap</h1>"
        : `const chart${i}=${JSON.stringify(Array.from({ length: 256 }, (_, j) => j + i))}`,
  }));
  await call("deploy_canvas", { id, files });
  record();
  const list = await call("list_canvases", { limit: 24, ...(baseline ? {} : { view: "brief" }) });
  assert.equal(list.canvases.length, 24);
  record("Find 24 managed canvases");
  const path = "charts/chart-17.js";
  const old = baseline && (await call("get_canvas", { id }));
  const result = await call("get_canvas_file", {
    id,
    ...(baseline ? {} : { path, metadataOnly: true }),
  });
  const expectedPublicationToken = baseline ? old.publicationToken : result.publicationToken;
  assert.equal(
    (baseline ? result.files.find((f: { path: string }) => f.path === path) : result).path,
    path,
  );
  assert.equal(typeof expectedPublicationToken, "string");
  record("Check one file and publication");
  const change = { path, content: "const chart17=[1,2,3]" };
  if (baseline) {
    const manifest = files
      .map((f) => (f.path === path ? change : f))
      .map((f) => ({
        path: f.path,
        hash: createHash("sha256").update(f.content).digest("hex"),
        size: Buffer.byteLength(f.content),
      }));
    const { uploadId } = await call("begin_deploy", { id, manifest, expectedPublicationToken });
    await call("add_files", { id, uploadId, files: [change] });
    await call("finalize_deploy", { id, uploadId });
  } else {
    const updated = await call("publish_changes", {
      id,
      files: [change],
      expectedPublicationToken,
    });
    assert.equal(updated.fileCount, 48);
  }
  record("Publish one changed file");
  const additions = Array.from({ length: 3 }, (_, i) => ({
    path: `notes-${i}.txt`,
    content: "Ready for review",
  }));
  if (baseline) {
    for (const file of additions) await call("write_draft_file", { id, ...file, create: true });
  } else {
    const imported = await call("import_draft", {
      id,
      operation: { action: "inline", files: additions },
    });
    assert.equal(imported.added, 3);
  }
  record("Append three draft files");
  // Independent search from a project ID. The older server needed one call per
  // file to find all occurrences. Include no source, excerpts or keys in output.
  const query = "const chart17=";
  if (baseline) {
    const manifest = await call("get_draft", { id });
    const matches = [];
    for (const file of manifest.files) {
      const current = await call("read_draft_file", { id, path: file.path });
      if (current.content.includes(query)) matches.push(file.path);
    }
    assert.deepEqual(matches, [path]);
  } else {
    const result = await call("get_draft", { id, search: { query } });
    assert.equal(result.nextOffset, null);
    assert.equal(result.failed, 0);
    assert.equal(result.limited, false);
    assert.equal(result.hits.length, 1);
    assert.equal(result.hits[0].path, path);
  }
  record("Find text in 51 draft files");
  // Check that both workflows really wrote the requested bytes. These fixture
  // checks and the initial deployment are excluded from the recorded tasks.
  const published = await call("get_canvas_file", { id, path });
  assert.equal(published.content, change.content);
  const draft = await call("get_draft", { id });
  assert.equal(draft.files.length, files.length + additions.length);
  console.table(measurements);
  // One stateless transport and verified OAuth identity per call, as in production.
  const timings = [];
  for (let i = 0; i < 36; i++) {
    const start = performance.now();
    const me = await call("whoami", {});
    assert.equal(me.id, owner.id);
    if (i >= 5) timings.push(performance.now() - start);
  }
  console.log(
    "Median in-process whoami (31 warm requests, ms)",
    timings.sort((a, b) => a - b)[15]?.toFixed(2),
  );
} finally {
  await audit.flush();
  await db.close();
}
