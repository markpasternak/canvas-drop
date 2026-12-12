// Browser checks use temporary stores, loopback ports and synthetic identities.
// No developer .env is loaded. Run after pnpm build.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { launchChromiumWithChromeFallback } from "./playwright-launch.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = await mkdtemp(join(tmpdir(), "canvas-handoff-"));
const local = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    [
      "PATH",
      "HOME",
      "TMPDIR",
      "LANG",
      "PNPM_HOME",
      "SystemRoot",
      "USERPROFILE",
      "TEMP",
      "TMP",
    ].includes(key),
  ),
);
const ports = new Set();
export async function freshPort() {
  for (;;) {
    const sock = createServer();
    sock.listen(0, "127.0.0.1");
    await once(sock, "listening");
    const { port } = sock.address();
    await new Promise((resolve) => sock.close(resolve));
    if (!ports.has(port)) {
      ports.add(port);
      return port;
    }
  }
}

async function instance(kind, db, seed, check) {
  const port = await freshPort();
  const uiPort = kind === "dev" ? await freshPort() : port;
  const server = `http://localhost:${port}`;
  const dashboard = `http://localhost:${uiPort}`;
  const base = join(dir, db);
  const dev = kind === "dev";
  const child = spawn(
    process.execPath,
    dev ? ["scripts/dev.mjs", "--handoff"] : ["--conditions=node-dist", "dist/index.js"],
    {
      cwd: dev ? root : join(root, "apps/server"),
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...local,
        CANVAS_DROP_DEV_SEED: seed ? "1" : "0",
        CANVAS_DROP_PORT: String(port),
        CANVAS_DROP_DASHBOARD_PORT: String(uiPort),
        CANVAS_DROP_BASE_URL: server,
        CANVAS_DROP_STORAGE_PATH: `${base}-files`,
        CANVAS_DROP_SQLITE_PATH: `${base}.db`,
      },
    },
  );
  const closed = once(child, "exit");
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output = (output + chunk).slice(-18000);
    });
  try {
    const end = Date.now() + 90000;
    for (;;) {
      if (child.exitCode !== null || Date.now() > end)
        throw new Error(`Handoff startup failed: ${output}`);
      if (!dev || output.includes("Canvas Drop ready")) {
        const res = await fetch(`${server}/healthz`, { signal: AbortSignal.timeout(1500) }).catch(
          () => null,
        );
        if (res?.ok && (await res.json()).status === "ok") break;
      }
      await delay(200);
    }
    if (dev) {
      for (const url of [server, dashboard, `${server}/mcp`, `${server}/docs`])
        assert.ok(output.includes(url), url);
    }
    await check({ dashboard, server, output });
  } finally {
    const stop = (signal) => {
      try {
        if (process.platform === "win32") child.kill(signal);
        else process.kill(-child.pid, signal);
      } catch (err) {
        if (err.code !== "ESRCH") throw err;
      }
    };
    if (child.exitCode === null && child.signalCode === null) {
      stop("SIGTERM");
      const kill = setTimeout(() => stop("SIGKILL"), 6000);
      try {
        await closed;
      } finally {
        clearTimeout(kill);
      }
    }
  }
}

async function samples(page, { dashboard, server }) {
  const response = await page.goto(dashboard);
  assert.equal(response.status(), 200);
  await page.getByText("Pricing Calculator", { exact: true }).first().waitFor();
  assert.equal(await page.getByText("Example", { exact: true }).count(), 2);
  assert.equal(await page.getByRole("region", { name: "Finish this canvas" }).count(), 0);
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.fonts.ready);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `library overflow at ${width}`,
    );
  }
  await page.goto(`${dashboard}/shared`);
  await page.getByText("KPI Scorecard", { exact: true }).first().waitFor();
  for (const [path, type] of [
    ["/sdk/v1.js", "javascript"],
    ["/fonts/geist-latin-wght-normal.woff2", "font/woff2"],
    ["/privacy", "html"],
    ["/terms", "html"],
    ["/docs/quickstart", "html"],
  ]) {
    const res = await fetch(dashboard + path);
    assert.equal(res.status, 200, path);
    assert.ok(res.headers.get("content-type")?.includes(type), path);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (type === "font/woff2") assert.equal(bytes.subarray(0, 4).toString(), "wOF2");
    else if (type === "javascript") assert.match(bytes.toString(), /canvas/i);
    else assert.match(bytes.toString(), /Privacy Policy|Terms of Service|Quickstart/);
  }
  for (const slug of ["service-status", "kpi-scorecard", "pricing-calculator"]) {
    assert.equal((await page.goto(`${server}/c/${slug}-example/`)).status(), 200);
    await page.locator("h1").first().waitFor();
  }
  const estimate = page.locator("#amount");
  const original = await estimate.textContent();
  await page.locator("#seats").fill("45");
  assert.notEqual(await estimate.textContent(), original);
}

let browser;
try {
  browser = await launchChromiumWithChromeFallback(chromium);
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await instance("dev", "empty", false, async ({ dashboard }) => {
    await page.goto(dashboard);
    await page.getByText("Ship your first canvas").waitFor();
  });
  await instance("dev", "starter", true, async (run) => {
    assert.match(run.output, /Seeded 3 working examples/);
    await samples(page, run);
  });
  await instance("dev", "starter", true, async (run) => {
    assert.match(run.output, /already populated/);
    assert.equal((await (await fetch(`${run.server}/api/canvases`)).json()).total, 2);
  });
  await instance("built", "starter", false, async (run) => {
    await samples(page, run);
    const list = async () =>
      (await (await page.request.get(`${run.server}/api/canvases`)).json()).canvases;
    const example = (await list()).find((item) => item.slug === "pricing-calculator-example");
    assert.ok(example.starterExample);
    const save = await page.request.put(
      `${run.server}/api/canvases/${example.id}/draft/file?path=index.html`,
      {
        headers: { Origin: run.server },
        data: "<h1>My own calculator</h1>",
      },
    );
    assert.ok(save.ok(), "could not edit the starter");
    assert.ok(!(await list()).find((item) => item.id === example.id).starterExample);
  });
  console.log("handoff passed");
} finally {
  await browser?.close();
  await rm(dir, { recursive: true, force: true });
}
