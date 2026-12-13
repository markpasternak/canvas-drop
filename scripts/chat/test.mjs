import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { launchChromiumWithChromeFallback } from "../playwright-launch.mjs";

const html = JSON.parse(
  (await readFile("apps/server/src/mcp/generated-app.ts", "utf8"))
    .split("export const html = ")[1]
    .trim()
    .slice(0, -1),
);
const browser = await launchChromiumWithChromeFallback(chromium);
const canvas = {
  id: "coast",
  title: "Summer lookbook",
  slug: "summer",
  workspace: "Design",
  manage: true,
  role: "editor",
  access: "restricted",
  versionId: "v3",
  updatedAt: 1750000000000,
  url: "https://site.test/summer/",
};
const file = {
  path: "cover.webp",
  size: 41248,
  hash: "a".repeat(64),
  mime: "image/webp",
  url: `${canvas.url}cover.webp`,
};
function result(data, meta = {}) {
  return {
    structuredContent: data,
    content: [{ type: "text", text: JSON.stringify(data) }],
    _meta: meta,
  };
}
const choices = result({
  view: "choose",
  intent: "update",
  total: 2,
  offset: 0,
  canvases: [
    canvas,
    { ...canvas, id: "second", slug: "summer-archive", workspace: "Archive", role: "owner" },
  ],
});
const files = result({
  ...choices.structuredContent,
  total: 1,
  canvases: [canvas],
  version: 3,
  fileTotal: 1,
  files: [file],
});
async function mount(width, initial, context = true, responses = {}) {
  const page = await browser.newPage({ viewport: { width, height: 720 } });
  page.setDefaultTimeout(4500);
  page.on("pageerror", (err) => console.error(err.message));
  await page.setContent(
    '<iframe title="Canvas Drop" style="border:0;width:100%;height:672px" sandbox="allow-scripts"></iframe>',
  );
  await page.evaluate(
    ({ html, initial, context, responses }) => {
      const frame = document.querySelector("iframe");
      window.calls = [];
      window.addEventListener("message", (e) => {
        if (e.source !== frame.contentWindow) return;
        const { id, method, params } = e.data;
        const send = (v) => e.source.postMessage({ jsonrpc: "2.0", ...v }, "*");
        window.calls.push({ method, params });
        if (method === "ui/initialize")
          send({
            id,
            result: {
              protocolVersion: params.protocolVersion,
              hostInfo: { name: "Test host", version: "1" },
              hostCapabilities: {
                ...(context !== null ? { serverTools: {} } : {}),
                ...(context ? { updateModelContext: { text: {} } } : {}),
              },
              hostContext: { theme: context ? "light" : "dark" },
            },
          });
        else if (method === "ui/notifications/initialized")
          send({ method: "ui/notifications/tool-result", params: initial });
        else if (method === "tools/call")
          send({
            id,
            result:
              params.arguments.path && responses.fresh ? responses.fresh : responses[params.name],
          });
        else if (id != null) send({ id, result: {} });
      });
      frame.srcdoc = html;
    },
    { html, initial, context, responses: { choose_canvas: files, ...responses } },
  );
  const frame = page.frameLocator("iframe");
  return {
    page,
    frame,
    click: (s) => frame.getByText(s, { exact: true }).first().click(),
    capture: async (name) => {
      const main = frame.locator("body");
      assert.ok(await main.evaluate((e) => e.scrollWidth <= e.clientWidth));
      if (process.env.CHAT_SHOTS)
        await main.screenshot({ path: `${process.env.CHAT_SHOTS}/${name}.png` });
    },
  };
}
try {
  for (const [w, context] of [
    [396, true],
    [640, false],
  ]) {
    const { page, frame, click, capture } = await mount(w, choices, context);
    await frame.getByText("Summer lookbook").first().waitFor();
    await capture(`chooser${w}`);
    await click("Files");
    await frame.getByText("cover.webp").first().click();
    await frame.getByText(context ? /Selected for your next/ : /Include this reference/).waitFor();
    const sent = (await page.evaluate(() => window.calls)).filter(
      (c) => c.method === "ui/update-model-context",
    );
    assert.equal(sent.length, Number(context));
    if (context)
      assert.equal(JSON.parse(sent[0].params.content[0].text).canvasDropSelection.path, file.path);
    await page.close();
  }
  {
    const { page, frame } = await mount(348, files, null);
    await frame.getByText(file.url).waitFor();
    assert.equal(await frame.getByRole("button").count(), 0);
    await page.close();
  }
  {
    const url = "https://site.test/renamed/cover.webp";
    const { page, frame } = await mount(360, files, false, {
      fresh: result({ ...files.structuredContent, files: [{ ...file, url }] }),
    });
    await frame.getByText("cover.webp").first().click();
    await frame.getByText(/Include this reference/).waitFor();
    assert.ok((await frame.locator("#status").textContent()).includes(url));
    await page.close();
  }
  {
    const { page, frame } = await mount(360, { ...files, _meta: { exact: true } });
    await frame.getByText("Selected for your next message.").waitFor();
    assert.equal(await frame.getByRole("searchbox").count(), 0);
    await frame.getByText(file.url).waitFor();
    await page.close();
  }
  {
    const audience = { access: "restricted" };
    const choice = { scope: "file", path: "pricing.csv", id: canvas.id };
    const review = result({
      ...canvas,
      view: "review",
      audience,
      version: 3,
      path: choice.path,
      actions: { file: choice },
      changes: [{ path: "notes.md", kind: "modified" }],
      editor: "https://site.test/editor",
      comparison: {
        before: { size: 123 },
        after: { size: 151 },
        lines: [
          { value: "Oslo,30", symbol: "-", number: 2 },
          { value: "Oslo,45", symbol: "+", number: 2 },
        ],
        table: {
          before: { rows: 1 },
          after: {
            rows: 1,
            sample: [
              ["City", "Price"],
              ["Oslo", "45"],
            ],
          },
          changed: ["Price"],
        },
      },
    });
    const { page, frame, click, capture } = await mount(390, review, true, {
      confirm_publication: result({
        ...choice,
        view: "published",
        version: 4,
        audience,
        remaining: ["notes.md"],
        url: "https://site.test/pricing.csv",
      }),
    });
    await frame.getByText("Oslo,45", { exact: false }).waitFor();
    await capture("file-review");
    await click("Publish this file");
    await click("Cancel");
    assert.equal(
      (await page.evaluate(() => window.calls)).filter((c) => c.method === "tools/call").length,
      0,
    );
    await click("Publish this file");
    await click("Confirm");
    await frame.getByText("Published v4").waitFor();
    await frame.getByText(/notes.md/).waitFor();
    const writes = (await page.evaluate(() => window.calls)).filter(
      (c) => c.method === "tools/call",
    );
    assert.deepEqual(
      writes.map((r) => r.params.arguments),
      [choice],
    );
    await page.close();
  }
  console.log("Sandboxed chat views passed");
} finally {
  await browser.close();
}
