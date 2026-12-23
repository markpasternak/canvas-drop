// Run after pnpm build with pnpm --filter @canvas-drop/server exec tsx scripts/capture-comparison.mjs
// Uses a disposable local database and synthetic pages.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { launchChromiumWithChromeFallback } from "../../../scripts/playwright-launch.mjs";
import { SESSION_COOKIE, sessionBackedStrategy, sessionService } from "../src/auth/session.ts";
import { generateSessionToken, sessionsRepository } from "../src/db/repositories/sessions.ts";
import { usersRepository } from "../src/db/repositories/users.ts";
import { makeTestDb } from "../src/db/testing.ts";
import { makeHarness, scenarioConfig } from "../src/integration/scenario-harness.ts";

async function freePort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}
async function historicalSite(browser) {
  const port = await freePort();
  const server = `http://127.0.0.1:${port}`;
  const dashboard = server;
  const db = await makeTestDb("sqlite");
  const config = scenarioConfig({
    CANVAS_DROP_BASE_URL: server,
    CANVAS_DROP_PORT: String(port),
    CANVAS_DROP_AUTH_MODE: "oidc",
    CANVAS_DROP_ALLOW_MULTI_USER_PATH_MODE: "true",
    CANVAS_DROP_SESSION_SECRET: randomBytes(32).toString("hex"),
    CANVAS_DROP_OIDC_ISSUER: "https://identity.example.com",
    CANVAS_DROP_OIDC_CLIENT_ID: "test",
    CANVAS_DROP_OIDC_CLIENT_SECRET: "test",
  });
  const users = usersRepository(db),
    sessions = sessionsRepository(db);
  const h = makeHarness(db, {
    config,
    strategy: sessionBackedStrategy(sessionService(config, sessions), users),
  });
  const listening = await h.listen(port);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  try {
    const owner = await users.upsert({
      providerSub: "history",
      name: "Alex Rivera",
      email: "film@example.com",
      isAdmin: false,
    });
    const token = generateSessionToken();
    await sessions.create({ token, userId: owner.id, expiresAt: Date.now() + 600000 });
    await context.addCookies([
      { name: SESSION_COOKIE, value: token, url: server, httpOnly: true, sameSite: "Lax" },
    ]);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const headers = { Origin: server };
    const created = await page.request.post(`${server}/api/canvases`, {
      headers,
      data: { title: "Spring launch" },
    });
    const { id } = await created.json();
    const base = `${server}/api/canvases/${id}`;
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
    for (const updated of [false, true]) {
      const date = updated ? "May 21" : "May 14";
      await put(
        "index.html",
        `<!doctype html><link rel="stylesheet" href="theme.css">
<header>FIELDWORK <span>SPRING / 03</span></header>
<main><small>PRODUCT ROADMAP</small><h1>Spring launch</h1>
<section>Public release<strong>${date}</strong>
<div class="timeline"><i></i><b></b><em></em></div>
<footer><span>Apr 30</span><span>May 7</span><span>May 14</span><span>May 21</span></footer></section>
<article>01 &nbsp; Design review <span>Apr 30</span></article>
<article>02 &nbsp; Team pilot <span>May 7</span></article>
<article>03 &nbsp; Public release <span>${date}</span></article></main>`,
      );
      await put(
        "theme.css",
        `body{margin:0;color:#172e31;background:#faf9f5;font:16px Arial}
header,article,footer{display:flex;justify-content:space-between}
header,small,footer{font:bold 12px monospace;letter-spacing:1px}
header{background:#173737;color:#fff;padding:18px 22px}
main{padding:25px 20px}h1{font:40px Georgia;letter-spacing:-1.6px;margin:6px 0 20px}
section{padding:22px;border-radius:12px;background:${updated ? "#abe7cf" : "#ffcf98"};margin-bottom:14px}
strong{display:block;font: bold 38px Arial;letter-spacing:-2px;margin:4px 0 24px}
.timeline{position:relative;background:#ffffff80;height:8px;margin:0 12px 12px;border-radius:8px}
i,b,em{position:absolute;background:#173737;border-radius:12px}
i{width:${updated ? 100 : 66}%;height:100%}b,em{width:16px;height:16px;top:-4px;left:32%}
em{left:${updated ? 97 : 64}%}footer{letter-spacing:0}
article{border-bottom:1px solid #d6dcda;padding:15px 3px}article span{font-weight:bold}`,
      );
      await publish();
    }
    await page.goto(`${dashboard}/canvases/${id}/versions`);
    await page.getByRole("button", { name: "Compare", exact: true }).click();
    const pair = page.getByRole("dialog", { name: "Compare versions" });
    const saved = (label) =>
      pair
        .frameLocator(`iframe[title="Page in ${label}"]`)
        .frameLocator('iframe[title="Version preview"]');
    await pair.getByLabel("From version").selectOption({ label: "v1" });

    await saved("v1").getByText("May 14").first().waitFor();
    await saved("v2 · Current").getByText("May 21").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    for (const [label, date] of [
      ["v1", "May 14"],
      ["v2 · Current", "May 21"],
    ]) {
      const release = saved(label).locator("strong");
      assert.equal(await release.textContent(), date);
      assert.equal(await release.evaluate((el) => getComputedStyle(el).fontSize), "38px");
    }
    const sharp = (await import("sharp")).default;
    await sharp(await page.screenshot({ animations: "disabled" }))
      .webp({ quality: 88 })
      .toFile(
        fileURLToPath(new URL("../../../docs/site/assets/tour-compare.webp", import.meta.url)),
      );
  } finally {
    await context.close();
    await listening.close();
    await h.audit.flush();
    await db.close();
  }
}
const browser = await launchChromiumWithChromeFallback(chromium);
try {
  await historicalSite(browser);
} finally {
  await browser.close();
}
