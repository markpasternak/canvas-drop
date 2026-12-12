// Run via pnpm test:journey after building. Everything, including identities,
// storage, email and agent transports, is local and disposable.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { strFromU8, unzipSync } from "fflate";
import { chromium } from "playwright";
import { launchChromiumWithChromeFallback } from "../../../scripts/playwright-launch.mjs";
import { makeTestDb } from "../src/db/testing.ts";
import { seedPrePinSqlite } from "../src/db/testing-upgrade.ts";
import { workshopFiles } from "../src/http/workshop.ts";
import {
  connectMcp,
  makeHarness,
  mcpIsError,
  mcpPayload,
  scenarioConfig,
} from "../src/integration/scenario-harness.ts";

async function freePort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}
const workshop = "Workshop planner";
const path = "index.html";
const call = async (client, name, args = {}) => {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!mcpIsError(result), `MCP call failed: ${name}`);
  return mcpPayload(result);
};
async function references({ page, agent: client }, viewer, base) {
  const get = async (path) => {
    const url = new URL(path, base);
    assert.equal(url.origin, base);
    const res = await page.request.get(url.href, { maxRedirects: 0 });
    assert.ok(res.ok(), `${path} HTTP ${res.status()}`);
    return res;
  };
  const index = await (await get("/docs/search-index.json")).text();
  const llms = await (await get("/llms.txt")).text();
  const skillFiles = unzipSync(await (await get("/skill.zip")).body());
  const skill = strFromU8(skillFiles["canvas-drop/SKILL.md"]);
  const examples = Object.keys(skillFiles).filter((s) => s.startsWith("canvas-drop/examples/"));
  assert.ok(examples.length > 0);
  const names = new Set((await client.listTools()).tools.map((t) => t.name));
  const table = skill.split("| Group | Tools | Notes |")[1]?.split("\n\n")[0];
  assert.ok(table);
  const documented = table
    .split("\n")
    .flatMap((row) =>
      [...(row.split("|")[2] ?? "").matchAll(/\x60([a-z_]+)\x60/g)].map(([, tool]) => tool),
    );
  assert.deepEqual(documented.sort(), [...names].sort());
  assert.ok(
    skill.includes(`exposes ${names.size} tools`),
    "Packaged skill tool count must match tools/list",
  );
  for (const name of [
    "whoami",
    "search_canvases",
    "import_draft",
    "get_draft",
    "publish_changes",
    "inspect_version",
    "restore_draft_file",
    "list_pins",
    "update_pin",
    "explain_access",
    "get_link_card",
  ]) {
    assert.ok(names.has(name), name);
    for (const [doc, source] of Object.entries({ index, llms, skill })) {
      assert.ok(source.includes(name), `${doc} missing ${name}`);
    }
  }
  const readme = await readFile(new URL("../../../README.md", import.meta.url), "utf8");
  const links = new Set(
    [...readme.matchAll(/\]\(https:\/\/canvas-drop\.com(\/docs[^)]*)\)/g)].map((m) => m[1]),
  );
  assert.ok(links.size >= 5);
  for (const link of links) await get(link);
  await page.goto(`${base}/docs`);
  await page.locator("#docs-search").fill("restore_draft_file");
  const hit = page.locator('#docs-search-results a[href*="/docs/agents/mcp"]').first();
  await hit.click();
  await page.waitForURL(/\/docs\/agents\/mcp/);
  const sample = unzipSync(await (await get("/examples/workshop-planner.zip")).body());
  assert.deepEqual(Object.keys(sample).sort(), Object.keys(workshopFiles).sort());
  for (const [key, value] of Object.entries(workshopFiles))
    assert.equal(strFromU8(sample[key]), value);
  // Run the two published SDK snippets byte-for-byte, with no external requests.
  const html = (doc) => {
    const match = doc.match(/\x60{3}html\n([\s\S]*?)\n\x60{3}/);
    assert.ok(match);
    return match[1];
  };
  const publish = async (title, source) => {
    const canvas = await call(client, "create_canvas", { title, includeDeployKey: false });
    assert.equal("apiKey" in canvas || "deploy" in canvas, false);
    const { id, url } = canvas;
    assert.equal(new URL(url).origin, base);
    await call(client, "set_capabilities", { id, backendEnabled: true, kv: true });
    await call(client, "deploy_canvas", {
      id,
      files: [{ path: "index.html", content: html(source) }],
    });
    await call(client, "grant_access", { id, email: viewer.email, role: "viewer" });
    return url;
  };
  const demo = await publish("README votes", readme);
  const visitor = viewer.page;
  await visitor.goto(demo);
  await visitor.getByText(/your blue vote is saved/).waitFor();
  const poll = await publish("SDK example", strFromU8(skillFiles["canvas-drop/examples/poll.md"]));
  await visitor.goto(poll);
  await visitor.getByRole("button", { name: "Ramen" }).click();
  await visitor.getByText(/Your vote is saved/).waitFor();
  assert.equal(await visitor.getByRole("button", { name: "Publish totals" }).count(), 0);
  await page.goto(poll);
  await page.getByRole("button", { name: "Publish totals" }).click();
  await page
    .locator("#results")
    .getByText(/"ramen": 1/)
    .waitFor();
  await visitor.getByRole("button", { name: "Refresh results" }).click();
  await visitor
    .locator("#results")
    .getByText(/"ramen": 1/)
    .waitFor();
  await visitor.getByRole("button", { name: "Withdraw vote" }).click();
  await visitor.getByText(/Vote withdrawn/).waitFor();
  console.log(
    "Checked",
    names.size,
    "registered tools,",
    links.size,
    "README links and",
    examples.length,
    "packaged SDK example(s)",
  );
}
async function journey(browser, upgrade) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const db = await makeTestDb("sqlite", upgrade ? seedPrePinSqlite : undefined);
  const h = makeHarness(db, {
    config: scenarioConfig({ CANVAS_DROP_BASE_URL: base, CANVAS_DROP_PORT: String(port) }),
  });
  const server = await h.listen(port);
  const contexts = [],
    agents = [];
  async function member(name) {
    const email = `${name}@example.com`;
    const context = await browser.newContext({
      extraHTTPHeaders: { "x-test-user": email },
      viewport: { width: 1280, height: 840 },
      reducedMotion: "reduce",
    });
    contexts.push(context);
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const me = await (await page.request.get(`${base}/api/me`)).json();
    assert.equal(me.email, email);
    const agent = await connectMcp(h, { userId: me.id });
    agents.push(agent);
    const who = await call(agent, "whoami");
    assert.equal(who.id, me.id);
    assert.equal(who.mcpEndpoint, `${base}/mcp`);
    return { page, me, agent, email };
  }
  try {
    const owner = await member("morgan"),
      viewer = await member("alex"),
      other = await member("riley");
    const { agent, page } = owner;
    if (!upgrade) await references(owner, viewer, base);
    await page.goto(`${base}/onboarding`);
    await page.getByRole("button", { name: "Check route" }).click();
    await page.getByText(/instance advertises this endpoint/).waitFor();
    await page.getByRole("button", { name: "try the workshop planner" }).click();
    await page.getByRole("button", { name: "Load workshop files" }).click();
    await page.getByRole("button", { name: "Create draft", exact: true }).click();
    await page.getByRole("heading", { name: "Your draft is ready" }).waitFor();
    const search = async (account) => call(account.agent, "search_canvases", { q: workshop });
    const found = await search(owner);
    assert.equal(found.total, 1);
    const { id } = found.canvases[0];
    const canvas = await call(agent, "get_canvas", { id });
    const url = canvas.url;
    assert.equal(new URL(url).origin, base);
    assert.equal(canvas.access, "private");
    assert.equal(canvas.currentVersionId, null);
    const draft = async () => call(agent, "read_draft_file", { id, path });
    assert.equal((await draft()).content, workshopFiles[path]);
    if (upgrade) {
      const published = await call(agent, "publish_draft", { id });
      assert.equal(published.version, 1);
    } else {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Run preview" }).click();
      await page.frameLocator('iframe[title="Draft preview"]').getByText("28 seats left").waitFor();
      await page.getByRole("button", { name: "Review and publish" }).click();
      await page.getByRole("button", { name: "Publish canvas" }).click();
      const open = page.getByRole("link", { name: /Open live canvas/ });
      assert.equal(new URL(await open.getAttribute("href"), base).href, url);
    }
    const v1 = (await call(agent, "list_versions", { id })).versions.find((v) => v.current);
    assert.equal(v1.number, 1);
    const unavailable = async (account) => {
      assert.equal((await search(account)).total, 0);
      const response = await account.page.goto(url);
      assert.equal(response.status(), 404);
      assert.ok(!(await account.page.locator("body").textContent()).includes(workshop));
      const recovery = account.page.getByRole("link", { name: /dashboard/i }).first();
      assert.equal(new URL(await recovery.getAttribute("href"), base).href, `${base}/`);
      assert.ok((await account.page.request.get(`${base}/`)).ok());
    };
    await unavailable(other);
    await unavailable(viewer);
    if (upgrade) await call(agent, "grant_access", { id, email: viewer.email, role: "viewer" });
    else {
      const [share] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("link", { name: /Add a teammate/ }).click(),
      ]);
      try {
        await share.getByLabel("Person's email").fill(viewer.email);
        const saved = share.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            new URL(r.url()).pathname === `/api/canvases/${id}/allowlist`,
        );
        await share.getByRole("button", { name: "Add person", exact: true }).click();
        assert.ok((await saved).ok());
      } finally {
        await share.close();
      }
    }
    const grants = await call(agent, "list_access", { id });
    const entry = grants.entries.find((e) => e.userId === viewer.me.id);
    assert.ok(entry);
    assert.equal((await search(viewer)).canvases[0].manage, false);
    await viewer.page.goto(`${base}/shared`);
    await viewer.page.getByText(workshop, { exact: true }).first().waitFor();
    await call(viewer.agent, "update_pin", { id, action: "pin" });
    assert.ok(
      mcpIsError(await viewer.agent.callTool({ name: "read_draft_file", arguments: { id, path } })),
    );
    const live = async (value) => {
      const response = await viewer.page.goto(url);
      assert.equal(response.status(), 200);
      assert.equal(await viewer.page.locator("#capacity").textContent(), String(value));
      await viewer.page.getByLabel("Expected guests").fill(String(value - 2));
      await viewer.page.getByText("2 seats left").waitFor();
    };
    await live(124);
    const change = async () => {
      const before = await draft();
      await call(agent, "write_draft_file", {
        id,
        path,
        content: before.content.replace(">124<", ">140<"),
        expectedHash: before.hash,
      });
    };
    await change();
    await live(124);
    const changed = await draft();
    const prior = { id, path, version: v1.number, versionId: v1.id };
    const old = await call(agent, "inspect_version", prior);
    assert.equal(old.text, workshopFiles[path]);
    assert.equal(old.text.replace(">124<", ">140<"), changed.content);
    await call(agent, "publish_draft", { id });
    await live(140);
    await call(agent, "restore_draft_file", { ...prior, expectedHash: changed.hash });
    assert.equal((await draft()).content, old.text);
    await live(140);
    await call(agent, "publish_draft", { id });
    await live(124);
    await call(agent, "revoke_access", { id, entryId: entry.id });
    await unavailable(viewer);
    assert.equal((await call(viewer.agent, "list_pins")).canvases.length, 0);
    await unavailable(other);
    console.log(
      "Restricted browser and MCP handoff passed on",
      upgrade ? "upgraded SQLite" : "fresh SQLite",
    );
  } finally {
    await Promise.allSettled(agents.map((client) => client.close()));
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await server.close();
    await h.audit.flush();
    await db.close();
  }
}
const browser = await launchChromiumWithChromeFallback(chromium);
try {
  await journey(browser, false);
  await journey(browser, true);
} finally {
  await browser.close();
}
