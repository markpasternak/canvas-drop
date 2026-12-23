// Browser checks use temporary stores, loopback ports and synthetic identities.
// No developer .env is loaded. Run after pnpm build.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { verifyDesign } from "./design-checks.mjs";
import { filePreviewChecks } from "./file-preview-checks.mjs";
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
        ...(db === "media"
          ? {
              CANVAS_DROP_MAX_FILE_BYTES: "1048576",
              CANVAS_DROP_MAX_RESUMABLE_FILE_BYTES: "26214400",
            }
          : {}),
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

async function landingStory(browser, run) {
  const path = `${run.server}/welcome`;
  for (const script of [false, true]) {
    const context = await browser.newContext({
      javaScriptEnabled: script,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      const writes = [];
      page.on("request", (r) => {
        if (r.method() !== "GET") writes.push(r.method());
      });
      await page.goto(path, { waitUntil: "networkidle" });
      const example = page.getByRole("img", { name: /Example canvas at \/c\/roadmap/ });
      const guide = page.getByRole("link", { name: "share a recording", exact: true });
      assert.equal(
        await page
          .locator("[data-workshop],.start-paths,.hero button,.hero video,.hero iframe")
          .count(),
        0,
      );
      assert.equal(
        await guide.getAttribute("href"),
        "/docs/authoring/create-and-publish#upload-a-recording",
      );
      assert.ok(await example.isVisible());
      assert.equal(await example.locator(".roadmap-track span").count(), 5);
      assert.equal(await example.locator("a,button,input,[tabindex]").count(), 0);
      assert.equal(await page.locator(".tour .slide").count(), 13);
      assert.equal(await page.locator("[data-embla-controls]").isVisible(), script);
      assert.ok(await guide.isVisible());
      for (const skin of ["canvas", "editorial", "studio", "workshop", "index"]) {
        await page.evaluate((s) => {
          document.documentElement.dataset.skin = s;
        }, skin);
        for (const width of [320, 390, 768, 1024, 1280, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await page.emulateMedia({ colorScheme: width % 3 === 0 ? "dark" : "light" });
          await page.evaluate(() => document.fonts.ready);
          const layout = await example.evaluate((el) => {
            const heading = document.querySelector(".hero h1");
            const tracks = [...el.querySelectorAll(".roadmap-track span")];
            return {
              fits:
                el.scrollWidth <= el.clientWidth + 1 &&
                document.documentElement.scrollWidth <= innerWidth,
              lines: Math.round(
                heading.clientHeight / parseFloat(getComputedStyle(heading).lineHeight),
              ),
              bars: tracks.every((bar) => bar.offsetWidth > 0 && bar.offsetHeight > 0),
            };
          });
          assert.deepEqual(
            layout,
            { fits: true, lines: 2, bars: true },
            `landing layout at ${skin} ${width}`,
          );
        }
      }
      await page.setViewportSize({ width: 390, height: 844 });
      const features = page.locator(".capabilities summary");
      await features.focus();
      await page.keyboard.press("Enter");
      assert.ok(await page.locator(".capabilities .prims").isVisible());
      await guide.focus();
      await page.keyboard.press("Enter");
      await page.waitForURL(/create-and-publish#upload-a-recording$/);
      await page.locator("#upload-a-recording").waitFor();
      assert.deepEqual(writes, []);
      console.log(
        "Team roadmap, walkthrough and recording guide work across 5 skins and 6 widths with script",
        script,
      );
    } finally {
      await context.close();
    }
  }
}
async function importExample(page, run) {
  const list = async () => await (await page.request.get(`${run.server}/api/canvases`)).json();
  const initial = (await list()).total;
  const zip = await page.request.get(`${run.server}/examples/workshop-planner.zip`);
  assert.ok(zip.ok());
  assert.equal(zip.headers()["content-type"], "application/zip");
  await page.goto(`${run.dashboard}/welcome`);
  await page.getByRole("link", { name: /Open the example in Create/ }).click();
  const load = page.getByRole("button", { name: "Load workshop files" });
  const title = page.getByRole("textbox", { name: /^Title/ });
  await title.fill("Our room");
  await load.click();
  await page.getByRole("button", { name: "Clear selection" }).click();
  await load.click();
  assert.equal(await title.inputValue(), "Our room");
  const create = page.getByRole("button", { name: "Create draft", exact: true });
  await create.waitFor();
  assert.equal((await list()).total, initial);
  const upload = "**/draft/import";
  await page.route(upload, (request) => request.abort(), { times: 1 });
  await create.click();
  await page.getByRole("button", { name: "Retry draft upload" }).waitFor();
  await page.reload();
  await page.getByText(/If you started with this example/).waitFor();
  await load.click();
  await page.getByRole("button", { name: "Resume draft import" }).click();
  await page.getByRole("heading", { name: "Your draft is ready" }).waitFor();
  const canvas = (await list()).canvases.find((c) => c.title === "Our room");
  assert.ok(canvas);
  const base = `${run.server}/api/canvases/${canvas.id}`;
  const saved = await (await page.request.get(base)).json();
  assert.equal(saved.access, "private");
  assert.equal(saved.currentVersionId, null);
  const draft = await (await page.request.get(`${base}/draft`)).json();
  assert.deepEqual(draft.files.map((f) => f.path).sort(), [
    "index.html",
    "planner.js",
    "workshop.css",
  ]);
  await page.getByRole("button", { name: "Run preview" }).click();
  const preview = page.frameLocator('iframe[title="Draft preview"]');
  await preview.getByLabel("Expected guests").fill("128");
  await preview.getByText("4 over capacity").waitFor();
  assert.equal((await list()).total, initial + 1);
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

async function editorWidths(page, run, example) {
  const source = [
    "<!doctype html>",
    '<html lang="en">',
    "<title>Workshop planner</title>",
    "<h1>Workshop</h1>",
    "<p>Capacity 124</p>",
    "</html>",
  ].join("\n");
  const save = await page.request.put(
    `${run.server}/api/canvases/${example.id}/draft/file?path=index.html`,
    { headers: { Origin: run.server }, data: source },
  );
  assert.ok(save.ok());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${run.dashboard}/canvases/${example.id}/editor`);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Review and publish").waitFor();
  await page.waitForFunction(() => document.querySelector(".cm-scroller")?.clientHeight > 250);
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1),
    "scroll inside the editor, keeping the toolbar visible",
  );
  const lines = page.locator(".cm-content .cm-line");
  await lines.nth(4).waitFor();
  await page.evaluate(() => document.fonts.ready);
  const pos = await lines.evaluateAll((items) =>
    items.slice(0, 5).map((line) => {
      const { top, bottom } = line.getBoundingClientRect();
      return [Math.round(top), Math.round(bottom)];
    }),
  );
  assert.equal(pos.length, 5);
  assert.ok(pos[0][0] < 240, "Editor chrome should leave room for the source on a phone");
  await page.keyboard.press("Control+Shift+f");
  const query = page.getByRole("searchbox", { name: "Search draft" });
  await query.fill("Capacity 124");
  await query.press("Enter");
  await page.getByRole("button", { name: /index.html · Line 5/ }).click();
  await page.locator(".cm-focused").waitFor();
  await page.keyboard.press("Control+p");
  await query.waitFor();
  await page.keyboard.press("Escape");
  assert.ok(
    pos.every(([top, bottom]) => top >= 0 && bottom <= 844 && bottom > top),
    JSON.stringify(pos),
  );
  // Phones keep the filename in the pane header and hide its duplicate in PublishBar.
  assert.equal(await page.locator('span[title="index.html"]:visible').count(), 1);
  console.log("Editor at 390 px, first five lines", pos);
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({
      colorScheme: width % 3 === 0 ? "dark" : "light",
      reducedMotion: "reduce",
    });
    if (width < 640) {
      await button("Details").focus();
      await page.keyboard.press("Enter");
      await page.getByRole("navigation", { name: "Canvas sections" }).waitFor();
      await page.keyboard.press("Enter");
      assert.ok(await page.getByRole("link", { name: "Exit editor" }).isVisible());
      await page
        .getByRole("group", { name: "Editor panes" })
        .getByRole("button", { name: "Files", exact: true })
        .click();
      await button("Code").click();
    }
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `editor overflow at ${width}`,
    );
    assert.ok(await button("Review and publish").isVisible());
  }
}
async function previewCheck(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("group", { name: "Editor panes" })
    .getByRole("button", { name: "Site" })
    .click();
  const frame = page.locator('iframe[title="Draft preview"]:visible');
  await frame.waitFor();
  assert.equal(await frame.getAttribute("sandbox"), "");
  await button("Check links").click();
  await page.getByText("No missing local references found.").waitFor();
  await button("Close checks").click();
  const control = page.getByRole("combobox", { name: "Preview width" });
  for (const width of [390, 1280]) {
    await control.selectOption(String(width));
    await page.waitForFunction(
      (size) => document.querySelector('iframe[title="Draft preview"]')?.clientWidth === size,
      width,
    );
    assert.equal(await frame.evaluate((f) => f.clientWidth), width);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "preview overflow",
    );
  }
  await button("Run scripts").click();
  await button("Stop scripts").waitFor();
  assert.equal(await frame.getAttribute("sandbox"), "allow-scripts allow-forms");
  await frame.evaluate((f) => {
    f.dataset.previewIdentity = "same";
  });
  await button("Full screen preview").click();
  await button("Exit full screen preview").waitFor();
  assert.equal(await page.locator('iframe[title="Draft preview"]').count(), 1);
  assert.equal(await control.inputValue(), "1280");
  assert.equal(await frame.getAttribute("data-preview-identity"), "same");
  assert.equal(await frame.getAttribute("sandbox"), "allow-scripts allow-forms");
  assert.ok(
    await page
      .getByRole("dialog", { name: "Draft preview (full screen)" })
      .evaluate((el) => el.clientHeight === innerHeight && el.clientWidth === innerWidth),
  );
  await button("Stop scripts").click();
  await button("Run scripts").waitFor();
  assert.equal(await frame.getAttribute("sandbox"), "");
  await page.keyboard.press("Escape");
  await button("Full screen preview").waitFor();
  assert.equal(await frame.getAttribute("sandbox"), "");
}

async function historyCheck(page, run, example) {
  const base = `${run.server}/api/canvases/${example.id}`,
    live = `${run.server}/c/${example.slug}/`;
  const headers = { Origin: run.server };
  const put = async (path, data) => {
    const res = await page.request.put(`${base}/draft/file?path=${encodeURIComponent(path)}`, {
      headers,
      data,
    });
    assert.ok(res.ok(), await res.text());
  };
  const checkLive = async (seats) => {
    const res = await page.request.get(live);
    assert.equal(res.status(), 200);
    assert.ok((await res.text()).includes(`Capacity ${seats}`));
  };
  const publish = async (seats) => {
    const res = await page.request.post(`${base}/publish`, { headers, data: {} });
    assert.ok(res.ok(), await res.text());
    await checkLive(seats);
  };
  const source = await (await page.request.get(`${base}/draft/file?path=index.html`)).text();
  assert.ok(source.includes("Capacity 124"));
  await put("other.bin", Buffer.alloc(1024 * 1024, 23));
  await publish(124);
  await put("index.html", source.replace("Capacity 124", "Capacity 140"));
  await publish(140);
  await put("notes.txt", "Not published yet");
  const seen = [];
  const observe = (request) => {
    const url = new URL(request.url());
    if (url.pathname.includes("/versions/") || url.pathname.includes("other.bin")) seen.push(url);
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${run.dashboard}/canvases/${example.id}/versions`);
  page.on("request", observe);
  const button = (name) => page.getByRole("button", { name, exact: true });
  try {
    await page
      .getByRole("listitem")
      .filter({ has: page.getByLabel("Select version 2", { exact: true }) })
      .getByRole("button", { name: "Preview", exact: true })
      .click();
    const view = page.getByRole("dialog", { name: "Version 2", exact: true });
    await page.setViewportSize({ width: 320, height: 844 });
    await view.getByRole("button", { name: /^Files/ }).click();
    await button("Compare with current v3").click();
    const comparison = page.getByRole("dialog", { name: "Compare versions" });
    await comparison.waitFor();
    // The list is redrawn when the comparison arrives.
    const row = comparison.getByRole("button", { name: /^index\.html.*Changed$/ });
    await row.waitFor();
    const fileBox = await row.boundingBox();
    assert.ok(fileBox && fileBox.width > 190, "A file row should fill the phone");
    await row.click();
    await page.getByRole("heading", { name: "Changed lines" }).waitFor();
    await page.getByText("Plain text changes", { exact: true }).click();
    const changes = await page.locator("details[open] pre").first().textContent();
    assert.match(changes, /Removed line .*Capacity 124/);
    assert.match(changes, /Added line .*Capacity 140/);
    for (const width of [320, 390, 768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(
        await comparison.evaluate((el) => el.scrollWidth <= innerWidth),
        `history overflow at ${width}`,
      );
    }
    await comparison.getByRole("button", { name: "Split", exact: true }).click();
    await comparison.locator(".cm-mergeView .cm-editor").nth(1).waitFor();
    assert.ok(seen.length >= 4);
    assert.ok(
      seen.every(
        (url) =>
          (url.pathname.endsWith("/inspect") &&
            [null, "index.html"].includes(url.searchParams.get("path"))) ||
          /\/versions\/2\/preview\/[^/]+\/site/.test(url.pathname),
      ),
      seen.join(", "),
    );
    console.log("Compare", seen.length, "requests, no ZIP or unrelated assets");
  } finally {
    page.off("request", observe);
  }
  await button("Restore v2 file to draft").click();
  await page.getByText("Changes to the saved draft").waitFor();
  await button("Restore file").click();
  await page
    .getByText("File restored to draft. Live version unchanged.", { exact: true })
    .first()
    .waitFor();
  await button("Restore v2 file to draft").click();
  await page.getByText("The draft already has this file.").waitFor();
  assert.ok(await button("Restore file").isDisabled());
  await button("Cancel").click();
  await checkLive(140);
  assert.equal(
    await (await page.request.get(`${base}/draft/file?path=notes.txt`)).text(),
    "Not published yet",
  );
  await publish(124);
}
async function sharePublished(page) {
  const review = page.getByRole("button", { name: "Review and publish" });
  await review.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Review before publishing" });
  const publish = dialog.getByRole("button", { name: "Publish canvas" });
  await publish.waitFor();
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: width % 3 === 0 ? "dark" : "light" });
    assert.ok(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      `review overflow at ${width}`,
    );
  }
  await publish.click();
  const next = page.getByRole("link", { name: /Add a teammate/ });
  await next.waitFor();
  const url = await page.getByRole("link", { name: /Open live canvas/ }).getAttribute("href");
  assert.ok(url);
  assert.ok((await (await page.request.get(url)).text()).includes("Workshop"));
  const [share] = await Promise.all([page.waitForEvent("popup"), next.click()]);
  try {
    await share.getByRole("button", { name: "Prepare a handoff" }).click();
    const message = share.getByLabel("Message to copy");
    assert.ok((await message.inputValue()).startsWith(url));
    await message.fill("Please check the room capacity.");
    for (const width of [320, 390, 768, 1024, 1280, 1440]) {
      await share.setViewportSize({ width, height: 844 });
      await share.emulateMedia({ colorScheme: width % 3 === 0 ? "dark" : "light" });
      await share.keyboard.press("Tab");
      assert.ok(
        await share.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `sharing overflow at ${width}`,
      );
    }
    await share.getByRole("button", { name: "Reset message" }).click();
    assert.ok((await message.inputValue()).startsWith(url));
  } finally {
    await share.close();
  }
}
async function importProjects(page, { dashboard, server }) {
  page.setDefaultTimeout(60000);
  const input = "input[type=file]:not([webkitdirectory])";
  let actions = [];
  let created = [];
  let transferBytes = 0;
  const observe = (request) => {
    if (request.url().endsWith("/draft/import")) {
      actions.push(request.postDataJSON().action);
      transferBytes += request.postDataBuffer()?.length ?? 0;
    }
  };
  const creation = async (response) => {
    if (
      response.url().endsWith("/api/canvases") &&
      response.request().method() === "POST" &&
      response.ok()
    )
      created.push((await response.json()).id);
  };
  page.on("request", observe);
  page.on("response", creation);
  const fill = async (files) => {
    await page.locator(input).first().setInputFiles(files);
    await page
      .getByText(/Opens index.html/)
      .first()
      .waitFor();
  };
  const ready = () => page.getByRole("heading", { name: "Your draft is ready" }).waitFor();
  const start = () => page.getByRole("button", { name: "Create draft" }).click();
  const generate = (n) =>
    Array.from({ length: n }, (_, i) => ({
      name: i ? `item-${i}.txt` : "index.html",
      mimeType: i ? "text/plain" : "text/html",
      buffer: Buffer.from(
        (i ? String(i) : "<h1>Workshop · 124</h1>".replace("·", "-")).padEnd(1024, " "),
      ),
    }));
  try {
    for (const n of [125, 2000]) {
      await page.goto(`${dashboard}/new?method=upload`);
      await fill(generate(n));
      if (n === 125)
        for (const width of [320, 390, 768, 1024, 1280, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await page.emulateMedia({ colorScheme: width % 3 === 0 ? "dark" : "light" });
          await page.keyboard.press("Tab");
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            `import overflow at ${width}`,
          );
        }
      actions = [];
      created = [];
      transferBytes = 0;
      const before = Date.now();
      await start();
      await ready();
      console.log(
        `Draft import: ${n} files, ${n * 1024} source bytes, ${transferBytes} JSON bytes, ${actions.length} requests, ${Date.now() - before} ms`,
      );
      assert.equal(created.length, 1);
      assert.equal(actions[0], "begin");
      assert.equal(actions.at(-1), "commit");
      assert.ok(actions.length <= (n === 125 ? 10 : 120));
      const url = `${server}/api/canvases/${created[0]}`;
      assert.equal((await (await page.request.get(url)).json()).currentVersionId, null);
      assert.equal((await (await page.request.get(`${url}/draft`)).json()).files.length, n);
    }
    // Deliver commit to the server but lose the response, then reload.
    await page.goto(`${dashboard}/new?method=upload`);
    actions = [];
    created = [];
    const files = generate(3);
    await fill(files);
    const route = "**/draft/import";
    await page.route(route, async (intercepted) => {
      if (intercepted.request().postDataJSON().action !== "commit") return intercepted.continue();
      const committed = await intercepted.fetch();
      assert.ok(committed.ok());
      await intercepted.abort();
    });
    await start();
    await page.getByRole("button", { name: "Retry draft upload" }).waitFor();
    await page.unroute(route);
    const changed = `**/api/canvases/${created[0]}`;
    await page.route(changed, async (intercepted) => {
      const response = await intercepted.fetch();
      await intercepted.fulfill({ response, json: { ...(await response.json()), role: "editor" } });
    });
    await page.getByRole("button", { name: "Retry draft upload" }).click();
    await page
      .getByText(/The canvas changed/)
      .first()
      .waitFor();
    await page.unroute(changed);
    assert.deepEqual(actions, ["begin", "batch", "commit"]);
    const storage = await page.evaluate(() => JSON.stringify(sessionStorage));
    assert.ok(
      !storage.includes("di_") && !storage.includes("index.html") && !storage.includes("uploadId"),
    );
    assert.ok(!page.url().includes("di_"));
    await page.reload();
    await fill(generate(4));
    const resume = () => page.getByRole("button", { name: "Resume draft import" }).click();
    await resume();
    await page
      .getByText(/files don’t match/)
      .first()
      .waitFor();
    await fill(files);
    await page.route(changed, (r) =>
      r.fulfill({ status: 429, headers: { "Retry-After": "60" }, json: { code: "rate_limited" } }),
    );
    await resume();
    await page.getByText(/Upload resumes at/).waitFor();
    await page.getByRole("button", { name: "Pause upload" }).click();
    await page
      .getByText(/Upload paused/)
      .first()
      .waitFor();
    await page.unroute(changed);
    await resume();
    await ready();
    assert.equal(created.length, 1);
    assert.deepEqual(actions, ["begin", "batch", "commit", "begin"]);
    assert.ok(
      !(await page.evaluate(() => JSON.stringify(sessionStorage))).includes("canvas-drop:import:"),
    );
  } finally {
    page.off("request", observe);
    page.off("response", creation);
    page.setDefaultTimeout(15000);
  }
}

async function discovery(page, run, browser) {
  const home = `${run.dashboard}/?view=list`;
  // Numeric words also match random slug suffixes. Use a unique multiword result.
  const title = (i) =>
    i === 0 ? "Greenhouse volunteers timetable" : `Search lab ${String(i).padStart(2, "0")}`;
  const button = (name) => page.getByRole("button", { name, exact: true });
  const first = "Search lab 31",
    second = "Search lab 30";
  for (let i = 0; i < 32; i++) {
    const created = await page.request.post(`${run.server}/api/canvases`, {
      headers: { Origin: run.server },
      data: { title: title(i) },
    });
    assert.ok(created.ok(), `seeding search results ${created.status()}`);
  }
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(home);
  await button(`More actions for ${first}`).waitFor();
  assert.equal(await page.getByRole("link", { name: `View details for ${title(0)}` }).count(), 0);
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Command palette" }).fill(title(0));
  await page.getByRole("option", { name: /Greenhouse volunteers timetable.*Owner/ }).waitFor();
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/canvases\//);
  // The URL changes before the lazy detail route commits. Let the
  // destination and its focus management finish before asking to go back.
  await page.getByRole("heading", { name: title(0), exact: true }).waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "Your canvases", exact: true }).waitFor();
  for (const name of [first, second]) {
    const trigger = button(`More actions for ${name}`);
    await trigger.press("Enter");
    const pin = page.getByRole("menuitem", { name: "Pin for me" });
    await pin.waitFor();
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute("role") === "menuitem" &&
        Array.from(document.querySelectorAll('[role="menuitem"]')).some(
          (el) => el.textContent.includes("Pin for me") && !el.disabled,
        ),
    );
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    assert.ok(await pin.evaluate((el) => document.activeElement === el));
    await page.keyboard.press("Enter");
    await pin.waitFor({ state: "detached" });
    assert.ok(await trigger.evaluate((el) => document.activeElement === el));
    await page
      .getByRole("region", { name: "Private pins" })
      .getByText(name, { exact: true })
      .waitFor();
  }
  const other = await browser.newPage({
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
  });
  try {
    await other.goto(home);
    await other.getByRole("button", { name: "Organize pins" }).press("Enter");
    const pins = other.getByRole("region", { name: "Private pins" });
    await pins.getByRole("button", { name: `Move ${second} up` }).press("Enter");
    await pins.getByRole("listitem").first().getByText(second, { exact: true }).waitFor();
    // The new order can be visible while the server refresh is
    // pending. Keyboard press, unlike click, doesn't wait for an enabled button.
    const unpin = pins.getByRole("button", { name: `Unpin ${first}` });
    await unpin.and(other.locator('[aria-disabled="false"]')).waitFor();
    await unpin.press("Enter");
    await pins.getByText(first, { exact: true }).waitFor({ state: "detached" });
  } finally {
    await other.close();
  }
  await page.reload();
  const pins = page.getByRole("region", { name: "Private pins" });
  await pins.getByText(second, { exact: true }).waitFor();
  assert.equal(await pins.getByText(first, { exact: true }).count(), 0);
  const box = page.getByRole("checkbox", { name: `Select ${first}`, exact: true });
  await box.check();
  const count = page.getByText("1 canvas selected", { exact: true });
  await count.waitFor();
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({
      colorScheme: width === 390 || width === 1024 || width === 1440 ? "dark" : "light",
    });
    await page.getByRole("link", { name: `View details for ${title(6)}` }).scrollIntoViewIfNeeded();
    const rect = await count.boundingBox();
    assert.ok(rect && rect.y >= 0 && rect.y + rect.height < 844, JSON.stringify({ width, rect }));
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Library overflow at ${width}`,
    );
  }
  await button("Clear").click();
  const row = page.getByRole("link", { name: `View details for ${title(9)}` });
  await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForFunction(() => window.scrollY > 500);
  await delay(200);
  const y = await page.evaluate(() => window.scrollY);
  await row.click();
  await page.waitForURL(/\/canvases\//);
  await page.goBack();
  await row.waitFor();
  await page.waitForFunction((pos) => Math.abs(window.scrollY - pos) < 40, y);
  let resume;
  const waiting = new Promise((resolve) => {
    resume = resolve;
  });
  const next = (url) => url.pathname === "/api/canvases" && url.searchParams.get("offset") === "30";
  await page.route(next, async (route) => {
    await waiting;
    await route.continue();
  });
  try {
    await button("Next").click();
    await page.getByText("Loading canvases...", { exact: true }).waitFor();
    assert.equal(await page.getByRole("checkbox", { name: /Select / }).count(), 0);
  } finally {
    resume();
  }
  await page.getByRole("link", { name: `View details for ${title(0)}` }).waitFor();
  await page.unroute(next);
  console.log("search beyond the first page, two-device pins, visible selection and Back passed");
}

let browser;
try {
  browser = await launchChromiumWithChromeFallback(chromium);
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await instance("dev", "empty", false, async ({ dashboard }) => {
    await page.goto(dashboard);
    await page.getByText("Ship your first canvas").waitFor();
    const resource = await page.request.get(
      `${dashboard}/.well-known/oauth-protected-resource/mcp`,
    );
    assert.ok(resource.ok());
    assert.match((await resource.json()).resource, /\/mcp$/);
    await page.goto(`${dashboard}/onboarding`);
    await page.getByRole("button", { name: "Check route" }).waitFor();
    for (const width of [320, 390, 768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => document.fonts.ready);
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `Quickstart overflow at ${width}`,
      );
    }
    await page.getByRole("button", { name: "Check route" }).click();
    await page.getByText(/instance advertises this endpoint/).waitFor();
    assert.equal(
      (await page.request.get(`${dashboard}/examples/workshop-planner.zip`)).headers()[
        "content-type"
      ],
      "application/zip",
    );
  });
  await instance("dev", "starter", true, async (run) => {
    assert.match(run.output, /Seeded 3 working examples/);
    await samples(page, run);
  });
  await instance("dev", "starter", true, async (run) => {
    assert.match(run.output, /already populated/);
    assert.equal((await (await fetch(`${run.server}/api/canvases`)).json()).total, 2);
  });
  await instance("built", "preview", false, (run) => filePreviewChecks(page, run));
  await instance("built", "public", false, async (run) => {
    await landingStory(browser, run);
    await importExample(page, run);
  });
  // A separate process keeps the layout sweep out of the management request
  // window used by import, publication and selective recovery below.
  await instance("built", "starter", false, async (run) => {
    const { canvases } = await (await fetch(`${run.server}/api/canvases`)).json();
    const example = canvases.find((item) => item.slug === "pricing-calculator-example");
    assert.ok(example?.starterExample);
    await verifyDesign(browser, run, example);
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
    await importProjects(page, run);
    await sharePublished(page);
    await editorWidths(page, run, example);
    await previewCheck(page);
    await historyCheck(page, run, example);
  });
  // Give file-only publication its own request window. The preceding bulk
  // import and version checks can exhaust the local management quota.
  await instance("built", "file-only", false, async (run) => {
    await page.goto(`${run.dashboard}/new?method=upload`);
    const file = "estimate #1 + 20%.csv";
    await page
      .locator("input[type=file]:not([webkitdirectory])")
      .first()
      .setInputFiles([
        { name: file, mimeType: "text/csv", buffer: Buffer.from("capacity,124") },
        { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Exact link") },
      ]);
    await page.getByLabel(/Link directly to a file/).selectOption(file);
    await page.getByRole("button", { name: "Create draft" }).click();
    await page.getByRole("button", { name: "Review and publish" }).click();
    await page.getByRole("button", { name: "Publish canvas" }).click();
    const fileLink = await page
      .getByRole("link", { name: /Open live canvas/ })
      .getAttribute("href");
    assert.equal(await (await page.request.get(fileLink)).text(), "capacity,124");
    const [chooser] = await Promise.all([
      page.waitForEvent("popup"),
      page.getByRole("link", { name: /Add a teammate/ }).click(),
    ]);
    try {
      const input = chooser.getByLabel("Message to copy");
      const copy = chooser.getByRole("button", { name: "Copy message" });
      await copy.waitFor();
      assert.ok((await input.inputValue()).startsWith(fileLink));
      const lookup = "**/published-files";
      await chooser.route(lookup, (route) =>
        route.fulfill({ status: 429, json: { error: "rate_limited" } }),
      );
      await chooser.reload();
      const retry = chooser.getByRole("button", { name: "Retry link check" });
      await retry.waitFor();
      const email = chooser.getByLabel("Person's email");
      const add = chooser.getByRole("button", { name: "Add person" });
      await email.fill("reviewer@example.com");
      assert.equal(await copy.count(), 0);
      assert.ok(await add.isDisabled());
      await chooser.unroute(lookup);
      await retry.click();
      await copy.waitFor();
      assert.equal(await email.inputValue(), "reviewer@example.com");
      assert.ok(await add.isEnabled());
      assert.ok((await input.inputValue()).startsWith(fileLink));
    } finally {
      await chooser.close();
    }
  });
  // Three seconds of synthetic VP9 in MP4. Recreate scripts/fixtures/media.mp4 with
  // ffmpeg -f lavfi -i testsrc2=size=160x90:rate=5 -t 3 -c:v libvpx-vp9 -b:v 45k -movflags +faststart -an media.mp4
  await instance("built", "media", false, async ({ dashboard, server }) => {
    const file = `film #1 + 20% ${"a".repeat(64)}.mp4`;
    // A legal MP4 padding box spans two 8 MiB parts and a short tail.
    const padding = Buffer.alloc(16 * 1024 * 1024);
    padding.writeUInt32BE(padding.length);
    padding.write("free", 4);
    const bytes = Buffer.concat([
      await readFile(join(root, "scripts/fixtures/media.mp4")),
      padding,
    ]);
    const player = page.locator("video");
    const button = (name) => page.getByRole("button", { name, exact: true });
    const ready = async () => {
      await page.waitForFunction(() => {
        const video = document.querySelector("video");
        return video && (video.error || video.readyState >= 1);
      });
      assert.equal(await player.count(), 1);
      const info = await player.evaluate((v) => [
        v.error?.message ?? null,
        v.videoWidth,
        v.videoHeight,
        v.paused,
        v.controls,
        v.playsInline,
      ]);
      assert.deepEqual(info, [null, 160, 90, true, true, true]);
    };
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${dashboard}/new?method=upload`);
    await page
      .locator("input[type=file]:not([webkitdirectory])")
      .first()
      .setInputFiles([{ name: file, mimeType: "video/mp4", buffer: bytes }]);
    await ready();
    assert.match(await player.getAttribute("src"), /^blob:/);
    const indexes = [];
    let transient = true;
    let interrupt = true;
    const intercept = "**/draft/import/part";
    await page.route(intercept, async (route) => {
      const req = route.request();
      const index = Number(req.headers()["upload-index"]);
      assert.equal(req.headers()["content-type"], "application/octet-stream");
      if (interrupt && index === 1) {
        interrupt = false;
        return route.fulfill({ status: 400, json: { code: "INTERRUPTED", message: "Try again" } });
      }
      if (index === 2 && transient) {
        transient = false;
        return route.fulfill({ status: 503, json: { code: "BUSY", message: "Try again" } });
      }
      indexes.push(index);
      return route.continue();
    });
    await button("Create draft").click();
    await button("Retry draft upload").waitFor();
    assert.deepEqual(indexes, [0]);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "Interrupted upload overflow",
    );
    await page.reload();
    await page
      .locator("input[type=file]:not([webkitdirectory])")
      .first()
      .setInputFiles([{ name: file, mimeType: "video/mp4", buffer: bytes }]);
    await button("Resume draft import").click();
    await page.getByRole("heading", { name: "Your draft is ready" }).waitFor();
    await page.unroute(intercept);
    assert.deepEqual(indexes, [0, 1, 2], "The first part must not be replayed after reload");
    await ready();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "Draft summary overflow",
    );
    assert.match(await player.getAttribute("src"), /\/draft\/file\?.*&hash=[a-f0-9]{64}/);
    await page.getByText("Continue editing", { exact: true }).click();
    await page.waitForURL(/\/editor/);
    await ready();
    assert.equal(await page.locator('iframe[title="Draft preview"]').count(), 0);
    // Replace at the same path. The new bytes must not publish implicitly.
    bytes[bytes.length - 1] = 42;
    await page
      .locator("input[type=file].hidden:not([multiple])")
      .last()
      .setInputFiles([{ name: "replacement.mp4", mimeType: "video/mp4", buffer: bytes }]);
    await page.getByText("File replaced", { exact: true }).waitFor();
    await ready();
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(
        await player.evaluate(
          (v) =>
            v.getBoundingClientRect().right <= innerWidth &&
            document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    await player.evaluate(async (v) => {
      v.muted = true;
      await v.play();
    });
    await page.waitForFunction(() => document.querySelector("video").currentTime > 0.05);
    await player.evaluate((v) => {
      v.pause();
      v.currentTime = 2;
    });
    await page.waitForFunction(() => {
      const video = document.querySelector("video");
      return !video.seeking && video.currentTime >= 2 && video.readyState >= 2;
    });
    await page.getByRole("button", { name: "Use frame as cover" }).click();
    await page.getByText(/anyone with the link can see this frame/).waitFor();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    const panes = page.getByRole("group", { name: "Editor panes" });
    await player.evaluate((v) => {
      v.loop = true;
      v.currentTime = 0;
      return v.play();
    });
    await panes.getByRole("button", { name: "Files", exact: true }).click();
    await page.waitForFunction(() => {
      const v = document.querySelector("video");
      return v.paused && !v.ended;
    });
    await panes.getByRole("button", { name: "Preview", exact: true }).click();
    await player.evaluate((v) => {
      v.currentTime = 0;
      return v.play();
    });
    const id = new URL(page.url()).pathname.split("/")[2];
    await button("Review and publish").click();
    await button("Publish canvas").waitFor();
    assert.ok(await player.evaluate((v) => v.paused && !v.ended), "Dialog must pause media");
    await button("Publish canvas").click();
    await page.getByText("All changes published", { exact: true }).waitFor();
    const canvas = await (await page.request.get(`${server}/api/canvases/${id}`)).json();
    const rootUrl = canvas.url.replace(/\/?$/, "/");
    const exactUrl = rootUrl + encodeURIComponent(file);
    const head = await page.request.head(rootUrl);
    assert.equal(head.status(), 200);
    assert.equal(head.headers()["content-type"], "video/mp4");
    assert.equal(head.headers()["content-length"], String(bytes.length));
    assert.equal(head.headers()["accept-ranges"], "bytes");
    assert.equal((await head.body()).length, 0);
    for (const url of [rootUrl, exactUrl]) {
      const res = await page.request.get(url, { headers: { Range: "bytes=0-1" } });
      assert.equal(res.status(), 206);
      assert.equal(res.headers()["content-length"], "2");
      assert.equal(res.headers()["content-range"], `bytes 0-1/${bytes.length}`);
      assert.match(res.headers()["cache-control"], /private/);
      assert.deepEqual(await res.body(), bytes.subarray(0, 2));
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${dashboard}/canvases/${id}`);
    await page.getByText("Media file", { exact: true }).waitFor();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "Media overview overflow",
    );
    await page.goto(`${dashboard}/canvases/${id}/share`);
    await button("Copy link").waitFor();
    assert.equal(
      await page.getByRole("link", { name: exactUrl, exact: true }).getAttribute("href"),
      exactUrl,
    );
    const last = await page.request.get(exactUrl, { headers: { Range: "bytes=-1" } });
    assert.deepEqual(await last.body(), Buffer.from([42]));
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto(`${dashboard}/canvases/${id}`);
    await button("Upload new version").click();
    await button("Files or folder").click();
    bytes[bytes.length - 1] = 93;
    await page
      .getByRole("dialog")
      .locator("input[type=file]:not([webkitdirectory])")
      .first()
      .setInputFiles([
        { name: file, mimeType: "video/mp4", buffer: bytes },
        { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("note") },
      ]);
    await page.getByRole("heading", { name: "Published version 2", exact: true }).waitFor();
    const updated = await page.request.get(exactUrl, { headers: { Range: "bytes=-1" } });
    assert.deepEqual(await updated.body(), Buffer.from([93]));
    console.log(
      "MP4 resume, replacement, playback, seek, publish, range, file link and mixed new version passed",
    );
  });
  await instance("built", "film-history", false, async ({ dashboard, server }) => {
    const headers = { Origin: server };
    const created = await page.request.post(`${server}/api/canvases`, {
      headers,
      data: { title: "Rough cuts" },
    });
    const { id, slug } = await created.json();
    const base = `${server}/api/canvases/${id}`;
    const path = "cuts/film #1 + 20%.mp4";
    const original = await readFile(join(root, "scripts/fixtures/media.mp4"));
    const replacement = await readFile(join(root, "scripts/fixtures/Sundown.mp4"));
    const put = async (name, data) => {
      const res = await page.request.put(`${base}/draft/file?path=${encodeURIComponent(name)}`, {
        headers,
        data,
      });
      assert.ok(res.ok(), await res.text());
    };
    const publish = async () => {
      const res = await page.request.post(`${base}/publish`, { headers, data: {} });
      assert.ok(res.ok(), await res.text());
    };
    await put(path, original);
    await publish();
    await put(path, replacement);
    await put("other.mp4", original);
    await publish();
    await put(path, Buffer.from("third cut"));
    const draft = async () => (await (await page.request.get(`${base}/draft`)).json()).files;
    const before = await draft();
    const requests = [];
    const watch = (req) => {
      if (req.url().startsWith(base)) requests.push([req.method(), req.url()]);
    };
    page.on("request", watch);
    await page.goto(`${dashboard}/canvases/${id}/versions`);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const open = (version) =>
      page
        .getByRole("listitem")
        .filter({ has: page.getByText(version, { exact: true }) })
        .getByRole("button", { name: "Preview", exact: true })
        .click();
    await open("v1");
    const player = page.locator("video");
    const ready = async (width) => {
      await page.waitForFunction((w) => document.querySelector("video")?.videoWidth === w, width);
      assert.equal(await player.count(), 1);
      assert.ok(await player.evaluate((v) => v.paused));
    };
    await ready(160);
    const src = await player.evaluate((v) => v.src);
    assert.ok(src.includes("/versions/1/preview/"));
    const range = await page.request.get(src, { headers: { Range: "bytes=50-65" } });
    assert.equal(range.status(), 206);
    assert.deepEqual(await range.body(), original.subarray(50, 66));
    await button("Restore this file to draft").focus();
    await page.keyboard.press("Tab");
    assert.ok(await player.evaluate((v) => v === document.activeElement));
    await player.evaluate((v) => v.play());
    await player.evaluate((v) => {
      v.currentTime = 2;
    });
    await page.waitForFunction(() => {
      const v = document.querySelector("video");
      return !v.seeking && v.currentTime >= 2 && v.readyState >= 2;
    });
    await player.evaluate((v) => v.requestFullscreen());
    await page.evaluate(() => document.exitFullscreen());
    await button("Close preview").click();
    await player.waitFor({ state: "detached" });
    await page.setViewportSize({ width: 390, height: 844 });
    // Two recordings and no home page: nothing plays until a file is chosen.
    await open("v2");
    await page.getByRole("button", { name: /^Files/ }).click();
    assert.equal(await player.count(), 0);
    await page.getByRole("button", { name: /^film #1/ }).click();
    await ready(2000);
    // Choosing files adds no history, so Back returns to the list.
    await page.goBack();
    await player.waitFor({ state: "detached" });
    assert.equal(await page.getByRole("dialog").count(), 0);
    page.off("request", watch);
    assert.ok(
      requests.every(([method, url]) => method === "GET" && !/draft|download|other\.mp4/.test(url)),
      JSON.stringify(requests),
    );
    assert.deepEqual(await draft(), before);
    const live = await page.request.get(
      `${server}/c/${slug}/cuts/${encodeURIComponent(path.slice(5))}`,
    );
    assert.deepEqual(await live.body(), replacement);
    await page.setViewportSize({ width: 1280, height: 840 });
    console.log(
      "Historical playback, seek, fullscreen, per-file playback and draft preservation passed",
    );
  });
  // A separate instance keeps the synthetic page of 32 canvases within the standard rate limits.
  await instance("built", "library", false, async (run) => {
    const library = await browser.newPage();
    try {
      await discovery(library, run, browser);
    } finally {
      await library.close();
    }
  });
  console.log("handoff passed");
} finally {
  await browser?.close();
  await rm(dir, { recursive: true, force: true });
}
