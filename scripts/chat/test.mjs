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
const textOnly = (response) => ({ content: response.content });
async function mount(width, initial, context = true, responses = {}) {
  const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width, height: 720 } });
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
                ...(context
                  ? {
                      ...([
                        "calculator",
                        "report",
                        "dashboard",
                        "scenario",
                        "comparison",
                        "gallery",
                        "table",
                        "viewport",
                      ].includes(initial.structuredContent?.view)
                        ? { openLinks: {} }
                        : {}),
                      updateModelContext: { text: {} },
                    }
                  : {}),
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
              params.name === "choose_canvas" && params.arguments.path && responses.fresh
                ? responses.fresh
                : Array.isArray(responses[params.name])
                  ? responses[params.name].shift()
                  : responses[params.name],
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
      if (process.env.CHAT_REFRESH === "1" || process.env.CHAT_REFRESH === name) {
        const { default: sharp } = await import("sharp");
        const height = Math.ceil(await main.evaluate((e) => e.getBoundingClientRect().height)) + 20;
        await page.setViewportSize({ width, height: Math.max(height + 40, 720) });
        await page.locator("iframe").evaluate((e, h) => {
          e.style.height = `${h}px`;
        }, height);
        await main.evaluate(() => window.scrollTo(0, 0));
        const filename = name.startsWith("chat-") ? name : `chat-${name}`;
        await sharp(await main.screenshot())
          .webp({ quality: 92, smartSubsample: true })
          .toFile(`docs/site/assets/${filename}.webp`);
      }
      if (process.env.CHAT_SHOTS)
        await main.screenshot({ path: `${process.env.CHAT_SHOTS}/${name}.png` });
    },
  };
}
try {
  {
    const fallback = "https://site.test/canvases/coast/share";
    const exact = textOnly(
      result({ ...choices.structuredContent, exact: true, canvases: [{ ...canvas, fallback }] }),
    );
    for (const caps of [true, null]) {
      const { page, frame } = await mount(350, exact, caps);
      await frame.getByText(fallback).waitFor();
      assert.equal(await frame.getByText("Copy link").count(), Number(!!caps));
      await page.close();
    }
    const { page, frame } = await mount(360, choices);
    await frame.getByRole("searchbox").fill("coast");
    await frame.getByRole("searchbox").press("Enter");
    await frame.getByText("cover.webp").first().waitFor();
    assert.equal(
      await page.evaluate(
        () => window.calls.find((c) => c.method === "tools/call").params.arguments.q,
      ),
      "coast",
    );
    await page.close();
  }
  {
    const { page, frame } = await mount(360, files, true, {
      fresh: textOnly(
        result({
          ...files.structuredContent,
          exact: true,
          files: [{ ...file, hash: "c".repeat(64) }],
        }),
      ),
    });
    await frame.getByText(file.path).first().click();
    await frame.getByText(/Version or access changed/).waitFor();
    assert.equal(
      await page.evaluate(() => window.calls.some((c) => c.method === "ui/update-model-context")),
      false,
    );
    await frame.getByText(file.path).first().click();
    await frame.getByText("Selected for your next message.").waitFor();
    await page.close();
  }
  {
    const org = { ...canvas, access: "whole_org", dashboard: "https://site.test/canvases/coast" };
    const exact = result({
      ...choices.structuredContent,
      intent: "share",
      exact: true,
      canvases: [org],
    });
    const card = {
      versionId: "v3",
      status: "active",
      source: "gated",
      access: "whole_org",
      linkPreview: null,
      linkPreviewDefault: "automatic",
      previewMode: "auto",
      image: "cover",
      hasPassword: false,
    };
    for (const [previewMode, image, message] of [
      ["off", "brand", /Turn on screenshots/],
      ["custom", "custom", /Removing it will share future screenshots/],
    ]) {
      const session = await mount(360, exact, true, {
        list_access: result({ entries: [] }),
        list_teams: result({ teams: [] }),
        get_link_card: result({ ...card, previewMode, image }),
      });
      await session.frame.getByText(message).waitFor();
      await session.page.close();
    }
    {
      const member = { id: "member:one", kind: "member", email: "one@example.com", role: "viewer" };
      const silent = result({ ok: true, emailDelivery: { status: "skipped", reason: "silent" } });
      const { page, frame, click } = await mount(360, exact, true, {
        choose_canvas: exact,
        list_access: result({ entries: [member] }),
        list_teams: result({ teams: [] }),
        get_link_card: result(card),
        grant_access: silent,
        set_access_role: silent,
      });
      const checkbox = frame.getByRole("checkbox", { name: "Skicka e-postavisering" });
      await frame.getByLabel("Person to add").fill("two@example.com");
      await click("Add");
      await frame.getByText(/first verified sign-in with this email/).waitFor();
      assert.ok(await checkbox.isChecked());
      await checkbox.uncheck();
      await click("Grant access");
      await frame.getByText(/No email sent/).waitFor();
      await frame.getByLabel("one@example.com role").selectOption("editor");
      assert.ok(await checkbox.isChecked());
      await checkbox.uncheck();
      await click("Save role");
      await frame.getByText(/No email sent/).waitFor();
      assert.deepEqual(
        await page.evaluate(() =>
          window.calls
            .filter((c) => ["grant_access", "set_access_role"].includes(c.params?.name))
            .map((c) => c.params.arguments),
        ),
        [
          { id: org.id, email: "two@example.com", role: "viewer", notify: false },
          { id: org.id, entryId: member.id, role: "editor", notify: false },
        ],
      );
      await page.close();
    }
    const hidden = { ...card, source: "generic", image: "brand", linkPreview: false };
    const { page, frame, click } = await mount(360, exact, true, {
      choose_canvas: exact,
      list_access: result({ entries: [] }),
      list_teams: result({ teams: [] }),
      get_link_card: [
        result(card, {
          cover: "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA4AAAAvAAAAAAfQ//73v/+BiOh/AAA=",
        }),
        result(card),
        result(hidden),
        result({ ...hidden, linkPreview: "title" }),
      ],
      update_canvas: textOnly(result({ id: org.id, access: org.access, linkPreview: false })),
    });
    const picker = frame.getByLabel("Link preview", { exact: true });
    await picker.waitFor();
    assert.equal(await picker.inputValue(), "inherit");
    await click("Recipient preview");
    await frame.getByAltText("Shared cover").waitFor();
    await picker.selectOption("off");
    await click("Cancel");
    await picker.selectOption("off");
    await click("Save link preview");
    await frame.getByText("Sharing updated.").waitFor();
    assert.equal(await picker.inputValue(), "off");
    await click("Recipient preview");
    await frame.getByText("Canvas Drop logo").waitFor();
    assert.equal(await frame.getByAltText("Shared cover").count(), 0);
    await picker.selectOption("automatic");
    await click("Save link preview");
    await frame.getByText(/Sharing changed/).waitFor();
    assert.deepEqual(
      await page.evaluate(() =>
        window.calls
          .filter((x) => x.params?.name === "update_canvas")
          .map((x) => x.params.arguments),
      ),
      [{ id: org.id, linkPreview: false }],
    );
    await page.close();
  }
  {
    const exact = result({
      ...choices.structuredContent,
      exact: true,
      intent: "share",
      canvases: [{ ...canvas, dashboard: "https://site.test/canvases/coast" }],
    });
    const { page, frame, click, capture } = await mount(390, exact, true, {
      list_access: result({
        entries: [
          { id: "owner", kind: "owner", role: "owner", name: "Jordan Lee" },
          {
            id: "member:maya",
            kind: "member",
            role: "editor",
            name: "Maya Chen",
            email: "maya@example.com",
          },
          { id: "team:d", kind: "team", role: "viewer", teamId: "d", name: "Design team" },
        ],
      }),
      get_link_card: [
        result({
          versionId: "v3",
          status: "active",
          source: "generic",
          hasPassword: true,
          linkPreview: null,
          linkPreviewDefault: "automatic",
          access: "private",
          previewMode: "auto",
        }),
        result({
          versionId: "v3",
          status: "active",
          source: "generic",
          hasPassword: true,
          linkPreview: null,
          linkPreviewDefault: "automatic",
          access: "private",
          previewMode: "auto",
        }),
        result({ versionId: "v3", status: "active", source: "generic", hasPassword: false }),
      ],
      list_teams: result({ teams: [{ id: "d", name: "Design team", mine: true }] }),
      list_team_members: result({
        members: [{ userId: "m", email: "maya@example.com", name: "Maya Chen" }],
        pending: [],
      }),
      explain_access: [
        result({
          access: "allowed",
          role: "editor",
          paths: ["Direct grant", "Team · Design team"],
          afterRemoval: "allowed",
          afterRole: "viewer",
        }),
        result({
          access: "allowed",
          role: "editor",
          paths: ["Direct grant"],
          afterRemoval: "denied",
        }),
        result({
          access: "allowed",
          role: "viewer",
          paths: ["Team · Design team"],
          afterRemoval: "denied",
        }),
      ],
    });
    await frame.getByText("Recipient preview").waitFor();
    await click("Recipient preview");
    await frame.getByText(/Sign-in required/).waitFor();
    await frame.getByLabel("Maya Chen role").selectOption("remove");
    await frame.getByText(/After removal — allowed · viewer/).waitFor();
    await capture("share");
    await click("Remove access");
    await frame.getByText(/Sharing changed/).waitFor();
    await frame.getByLabel("General access").selectOption("public_link");
    await frame.getByText("Make public?").waitFor();
    await click("Make public");
    await frame.getByText(/Sharing changed/).waitFor();
    await click("Members");
    await click("Check access");
    await frame.getByText(/Team · Design team/).waitFor();
    assert.equal(
      await page.evaluate(() =>
        window.calls.some((c) =>
          ["revoke_access", "update_canvas", "grant_access"].includes(c.params?.name),
        ),
      ),
      false,
    );
    await page.close();
  }
  {
    const entry = result({
      ...choices.structuredContent,
      canvases: [{ ...canvas, dashboard: "https://site.test/canvases/coast" }],
      exact: true,
      intent: "assets",
    });
    const { page, frame, click, capture } = await mount(364, entry, true, {
      fresh: files,
      choose_canvas: result(files.structuredContent, {
        samples: {
          [file.hash]: `data:image/webp;base64,${await readFile("examples/chat-gallery/morning.webp", "base64")}`,
        },
      }),
      review_canvas: result({
        view: "review",
        id: canvas.id,
        path: file.path,
        comparison: { after: { hash: "d".repeat(64) } },
      }),
      transfer_file: [
        result({
          url: "https://site.test/upload",
          reference: "handoff",
          state: "waiting",
          path: file.path,
        }),
        result({ state: "saved", reference: "handoff", path: file.path, files: [file] }),
      ],
    });
    await frame.getByLabel("Select cover.webp").check();
    await click("Use selection");
    await frame.getByText("Selected for your next message.").waitFor();
    const selected = await page.evaluate(() =>
      window.calls.find((c) => c.method === "ui/update-model-context"),
    );
    assert.equal(
      JSON.parse(selected.params.content[0].text).canvasDropSelection.files[0].path,
      file.path,
    );
    await capture("assets");
    await click(file.path);
    await frame.getByText(/download=1/).waitFor();
    await click("Replace file");
    await click("Check upload");
    await frame.getByText(/File changed after upload/).waitFor();
    await page.close();
  }
  {
    const { page, frame } = await mount(
      364,
      result({ ...files.structuredContent, intent: "assets", filter: "cover", exact: false }),
    );
    await frame.getByLabel("Select cover.webp").waitFor();
    assert.equal(await frame.getByRole("searchbox").inputValue(), "cover");
    await page.close();
  }
  {
    const d = {
      view: "viewport",
      id: canvas.id,
      title: canvas.title,
      versionId: "v3",
      version: 3,
      revision: "revision",
      options: { device: "desktop", source: "live", theme: "light", full: false },
      width: 1280,
      height: 800,
      checks: { issues: ["Missing logo"], inspected: 1, total: 2 },
      audience: { access: "restricted" },
      url: canvas.url,
      editor: "https://site.test/editor",
    };
    const { page, frame, click, capture } = await mount(365, result(d), true, {
      review_canvas: result({
        ...d,
        width: 390,
        height: 844,
        options: { ...d.options, device: "phone" },
      }),
    });
    await frame.getByLabel("Device").selectOption("phone");
    await frame.getByText(/390 × 844/).waitFor();
    await click("Open live on your phone");
    await frame.getByRole("img", { name: "Scan to open the live page" }).waitFor();
    await frame.getByText("Missing logo").waitFor();
    await capture("preview-checks");
    await page.close();
    const draft = await mount(
      364,
      result({
        ...d,
        audience: { access: "public_link", publicLink: false },
        options: { ...d.options, source: "draft" },
      }),
      true,
      { review_canvas: result({ view: "review", id: d.id, revision: "changed" }) },
    );
    await draft.frame.getByText(/Public link paused/).waitFor();
    await draft.click("Review draft");
    await draft.frame.getByText(/The draft changed/).waitFor();
    await draft.page.close();
  }
  {
    const site = await browser.newPage({ viewport: { width: 820, height: 610 } });
    await site.route("https://offline.test/**", (r) =>
      r.fulfill({
        path: `examples/chat-report/${r.request().url().endsWith(".json") ? "canvas-view.json" : "index.html"}`,
      }),
    );
    await site.goto("https://offline.test/");
    await site.getByText("Revenue").waitFor();
    const { default: sharp } = await import("sharp");
    const image = `data:image/webp;base64,${(
      await sharp(await site.screenshot())
        .webp()
        .toBuffer()
    ).toString("base64")}`;
    await site.close();
    const v = {
      view: "viewport",
      id: canvas.id,
      title: "Store performance",
      versionId: "v3",
      version: 3,
      revision: "a".repeat(64),
      options: { device: "tablet", source: "draft", theme: "light", full: false },
      width: 820,
      height: 610,
      checks: { issues: [], inspected: 1, total: 1 },
      audience: { access: "restricted" },
      url: canvas.url,
      editor: "https://site.test/editor",
    };
    for (const width of [357, 630]) {
      const check = { view: "verified", id: v.id, revision: v.revision, versionId: v.versionId };
      const { page, frame, click, capture } = await mount(
        width,
        result(v, { image }),
        width === 630,
        { review_canvas: [result({ ...check, versionId: "stale" }), result(check)] },
      );
      const img = frame.locator(".image-frame img");
      await img.waitFor();
      await click("Point to a change");
      await img.click({ position: { x: 50, y: 28 } });
      await click("Cancel");
      await frame.getByText("Compare with live").waitFor();
      await click("Point to a change");
      await frame.getByLabel("Width %").fill("99");
      await frame.getByText(/Keep the selection/).waitFor();
      for (const [field, n] of [
        ["Left", 8],
        ["Top", 53],
        ["Width", 82],
        ["Height", 14],
      ])
        await frame.getByLabel(`${field} %`).fill(String(n));
      await frame.getByLabel("Feedback").fill("Show last month’s revenue alongside this figure.");
      assert.ok(await frame.getByLabel("Device").isDisabled());
      await click("Scroll image");
      assert.equal(await img.evaluate((e) => getComputedStyle(e).touchAction), "auto");
      await click("Mark image");
      await capture(`feedback${width}`);
      await click("Use in chat");
      await frame.getByText(/Selection or project changed/).waitFor();
      assert.equal(
        await page.evaluate(() => window.calls.some((c) => c.method === "ui/update-model-context")),
        false,
      );
      await click("Use in chat");
      await frame.getByText("Copy feedback", { exact: true }).waitFor();
      if (width === 630) {
        await frame.getByText(/Selected for your next message/).waitFor();
        const call = await page.evaluate(() =>
          window.calls.find((c) => c.method === "ui/update-model-context"),
        );
        const value = JSON.parse(call.params.content[0].text).canvasDropSelection;
        assert.deepEqual(value.regionPercent, [8, 53, 82, 14]);
        assert.equal(value.revision, v.revision);
        assert.equal(value.preview.device, "tablet");
      } else await frame.getByText(/Include this reference/).waitFor();
      assert.ok(await frame.getByLabel("Feedback").isDisabled());
      await click("Revise feedback");
      await frame.getByText(/choose Use in chat again/).waitFor();
      if (width === 630)
        assert.deepEqual(
          await page.evaluate(
            () =>
              window.calls.filter((c) => c.method === "ui/update-model-context").at(-1).params
                .content,
          ),
          [],
        );
      await frame.getByLabel("Feedback").fill("Revised");
      await click("Cancel");
      assert.ok(await frame.getByLabel("Device").isEnabled());
      await page.close();
    }
  }
  {
    const release = (n) => ({
      id: `v${n}`,
      current: n === 3,
      number: n,
      status: "ready",
      createdAt: 1731452800000 + n * 16000000,
      source: "editor",
      createdByName: "Morgan",
      fileCount: 1,
      totalBytes: 3421,
    });
    const guard = { label: "Restricted · 2 teams", token: "token", audience: "a".repeat(64) };
    const versions = [release(3), release(2)];
    const history = result({ versions, guard });
    const entry = { path: "cover.webp", size: 15220, mime: "image/webp", hash: "b".repeat(64) };
    const before = { ...entry, hash: "c".repeat(64) };
    const initial = result({
      view: "choose",
      exact: true,
      intent: "versions",
      canvases: [{ ...canvas, dashboard: "https://site.test/home" }],
      total: 1,
    });
    for (const action of ["restore", "rollback", "changed", "lost"]) {
      const updated = result({
        versions: [
          { ...release(3), current: false },
          { ...release(2), current: true },
        ],
        guard: { ...guard, token: "other" },
      });
      const project = await mount(364, initial, true, {
        list_versions: [history, action === "changed" ? updated : history, updated, updated],
        inspect_version: [
          result({ versionId: "v2", files: [entry] }),
          result({ versionId: "v3", files: [before] }),
          result({ versionId: "v3", path: entry.path, preview: "binary" }),
          result({ versionId: "v2", path: entry.path, preview: "binary" }),
        ],
        get_draft: result({
          files: [{ ...before, updatedByName: "Morgan" }],
          changes: [{ path: entry.path, kind: "modified" }],
        }),
        choose_canvas: result({
          ...initial.structuredContent,
          canvases: [{ ...initial.structuredContent.canvases[0], versionId: "v2" }],
        }),
        restore_draft_file: result({ files: [entry] }),
        review_canvas: result({
          view: "review",
          id: canvas.id,
          title: canvas.title,
          path: entry.path,
          version: 3,
          audience: { access: "restricted" },
          actions: {},
          changes: [],
          comparison: { after: entry, before },
          editor: canvas.url,
        }),
        rollback_canvas:
          action === "lost"
            ? { isError: true, content: [{ type: "text", text: "Response lost" }] }
            : result({ id: canvas.id, currentVersionId: "v2", version: 2 }),
      });
      const { frame, click, page } = project;
      await click("Compare");
      await frame.getByText(/1 file changes?/).waitFor();
      if (action === "restore") {
        await frame.getByText(/Modified/).click();
        await click("Restore to draft");
        await frame.getByText(/unpublished edit by Morgan/).waitFor();
        await click("Replace unpublished change");
        await frame.getByText("Restored to draft only.").waitFor();
        const calls = await page.evaluate(() => window.calls);
        assert.equal(
          calls.find((c) => c.params?.name === "restore_draft_file").params.arguments.expectedHash,
          before.hash,
        );
        assert.equal(
          calls.some((c) => c.params?.name === "rollback_canvas"),
          false,
        );
      } else {
        await click("Make v2 live");
        if (action === "changed") {
          await frame.getByText(/release or access changed/).waitFor();
          assert.equal(await frame.getByRole("button", { name: "Confirm publication" }).count(), 0);
        } else {
          await click("Confirm publication");
          if (action === "lost") {
            await frame.getByText("Response lost").waitFor();
            await click("Check current release");
          }
          await frame.getByText(/Live version verified/).waitFor();
          assert.equal(
            await page.evaluate(
              () => window.calls.filter((c) => c.params?.name === "rollback_canvas").length,
            ),
            1,
          );
          const rollback = await page.evaluate(() =>
            window.calls.find((c) => c.params?.name === "rollback_canvas"),
          );
          assert.deepEqual(rollback.params.arguments, {
            id: canvas.id,
            version: 2,
            versionId: "v2",
            expectedPublicationToken: guard.token,
            expectedAudience: guard.audience,
          });
        }
      }
      await page.close();
    }
  }
  {
    const row = {
      ...canvas,
      editor: "https://site.test/editor",
      dashboard: "https://site.test/canvas",
      pinned: false,
      progress: {
        changed: 1,
        updatedAt: 1750000000000,
        stale: true,
        recent: [{ path: "lookbook.html", kind: "modified", writer: "Mia", at: 1750000000000 }],
      },
    };
    const chosen = result({
      view: "choose",
      intent: "workspace",
      exact: true,
      offset: 0,
      total: 1,
      canvases: [row],
    });
    const start = Date.UTC(2026, 10, 1);
    const list = result({
      versions: [
        { id: "v3", status: "ready", current: true, number: 3, createdAt: start + 26 * 86400000 },
      ],
    });
    const stats = result({
      viewsByDay: Array.from({ length: 31 }, (_, i) => ({
        dayMs: start + 86400000 * i,
        count: i === 30 || i === 0 ? 999 : (i * 11) % 23,
      })),
      totalViews: 2360,
      lastViewedAt: start + 30 * 86400000 + 13000000,
      uniqueViewers: 156,
      kvOps: 124,
      fileOps: 6,
      fileCount: 3,
      fileBytes: 4000,
      aiCalls: 1,
      aiTokens: 1500,
      aiCostUsd: 0.0075,
      realtimeConnects: 10,
    });
    const pinned = result({ ...chosen.structuredContent, canvases: [{ ...row, pinned: true }] });
    const { frame, click, page, capture } = await mount(365, chosen, true, {
      list_versions: list,
      choose_canvas: [chosen, pinned, pinned],
      update_pin: result({ canvases: [{ id: row.id }] }),
      get_canvas_usage: stats,
    });
    await frame.getByText(/live version changed since/i).waitFor();
    await click("Pin");
    await frame.getByText("Unpin", { exact: true }).waitFor();
    await click("Usage");
    await frame.getByText("Usage totals").waitFor();
    await frame.getByText(/Anonymous visits share one identity/).waitFor();
    await frame.getByLabel("Full days").selectOption("14");
    assert.equal(await frame.locator(".day").count(), 14);
    assert.equal(await frame.locator(".release").count(), 1);
    assert.ok(
      (await frame.locator("h2").first().textContent()).includes(
        String(stats.structuredContent.viewsByDay.slice(16, 30).reduce((n, d) => n + d.count, 0)),
      ),
    );
    await frame.locator(".release").click();
    await capture("usage");
    await page.close();
  }
  {
    const { frame, page, click } = await mount(
      364,
      result({ ...choices.structuredContent, intent: "workspace" }),
      true,
      {
        choose_canvas: [
          result({ ...files.structuredContent, intent: "inspect" }),
          result({ ...files.structuredContent, intent: "inspect" }),
        ],
      },
    );
    await click("Files");
    await frame
      .getByText(/cover.webp/)
      .first()
      .click();
    await frame.getByText("Selected for your next message.").waitFor();
    const steps = await page.evaluate(() => window.calls);
    assert.equal(steps.find((c) => c.method === "tools/call").params.arguments.intent, "inspect");
    assert.equal(
      JSON.parse(steps.find((c) => c.method === "ui/update-model-context").params.content[0].text)
        .canvasDropSelection.path,
      "cover.webp",
    );
    await page.close();
  }
  {
    const { default: sharp } = await import("sharp");
    const image = `data:image/webp;base64,${(await sharp("examples/chat-gallery/morning.webp").resize(260).webp().toBuffer()).toString("base64")}`;
    const dark = `data:image/webp;base64,${(await sharp("examples/chat-gallery/dusk.webp").resize(260).webp().toBuffer()).toString("base64")}`;
    const examples = await Promise.all(
      ["table", "comparison", "dashboard", "scenario", "gallery"].map(async (kind) =>
        JSON.parse(await readFile(`examples/chat-${kind}/canvas-view.json`, "utf8")),
      ),
    );
    const [table, comparison, dashboard, scenario, gallery] = examples;
    const models = [
      {
        view: "table",
        title: table.title,
        selection: {
          sortBy: "Name",
          descending: false,
          filter: "",
          offset: 0,
          picks: ["Product page"],
        },
        result: { columns: ["Name", ...table.columns], rows: table.rows.slice(0, 1) },
        rows: table.rows,
        total: 3,
      },
      {
        view: "comparison",
        title: comparison.title,
        selection: {
          picks: comparison.options
            .slice(0, 2)
            .reverse()
            .map((x) => x.name),
        },
        names: comparison.options.map((x) => x.name),
        result: {
          features: comparison.features,
          options: comparison.options.slice(0, 2).reverse(),
        },
      },
      {
        view: "dashboard",
        title: dashboard.title,
        selection: { period: "November" },
        periods: dashboard.periods.map((p) => p.period),
        result: {
          metrics: dashboard.periods[0].metrics,
          previous: dashboard.periods[1],
          trend: dashboard.periods.map((p) => p.metrics.map((m) => m.value)).reverse(),
        },
      },
      {
        view: "scenario",
        title: scenario.title,
        selection: { units: 100, scenario: "Studio 12" },
        scenarios: scenario.scenarios.map((s) => s.name),
        result: {
          ...scenario.scenarios[0],
          currency: "USD",
          profitCents: 140000,
          revenueCents: 450000,
          costCents: 310000,
          breakEvenUnits: 54,
        },
      },
      {
        view: "gallery",
        title: gallery.title,
        selection: { picks: ["Morning"] },
        items: gallery.items,
        result: { items: [gallery.items[0]] },
      },
    ];
    for (const model of models) {
      const d = {
        id: "view-id",
        version: 2,
        versionId: "v2",
        slug: "launch",
        url: "https://site.test/launch/",
        ...model,
      };
      const initial = result(d, { images: [image, dark] });
      for (const [width, context] of [
        [354, false],
        [562, true],
        [340, null],
      ]) {
        const { page, frame, capture, click } = await mount(width, initial, context, {
          open_canvas_view: [initial, result({ ...d, versionId: "wrong" })],
        });
        await frame.getByRole("heading", { name: model.title }).waitFor();
        if (context !== null) {
          if (model.view === "comparison") await frame.getByText("Only differences").click();
          await capture(model.view + width);
          await click("Use selection in chat");
          await frame
            .getByText(context ? /Selected for your next message/ : /Include this reference/)
            .waitFor();
          if (context)
            assert.equal(
              await page.evaluate(
                () => window.calls.filter((c) => c.method === "ui/update-model-context").length,
              ),
              1,
            );
          await click("Use selection in chat");
          await frame.getByRole("heading", { name: "Reopen this view in chat" }).waitFor();
        } else {
          assert.equal(await frame.getByText("Use selection in chat").count(), 0);
          if (model.view === "table") assert.equal(await frame.locator("tbody tr").count(), 1);
          if (model.view === "gallery") assert.equal(await frame.getByText("Dusk").count(), 0);
          await capture(`${model.view}-read`);
        }
        await page.close();
      }
    }
  }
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
    const { page, frame, click } = await mount(390, textOnly(choices), true, {
      choose_canvas: textOnly(files),
    });
    await click("Files");
    await frame.getByText("cover.webp").first().click();
    await frame.getByText("Selected for your next message.").waitFor();
    await page.close();
  }
  for (const query of [{ pinned: true }, { q: "Summer" }]) {
    const { page, frame, click } = await mount(
      390,
      textOnly(result({ ...choices.structuredContent, query, total: 9 })),
    );
    await frame.getByText(query.pinned ? "All" : "Pinned", { exact: true }).waitFor();
    await click("Next");
    await frame.getByText("cover.webp").first().waitFor();
    const request = await page.evaluate(() => window.calls.find((c) => c.method === "tools/call"));
    assert.deepEqual(JSON.parse(JSON.stringify(request.params.arguments)), {
      ...query,
      intent: "update",
      offset: 8,
    });
    await page.close();
  }
  for (const [initial, message] of [
    [{ content: [{ type: "text", text: "not JSON" }] }, /Incomplete result/],
    [textOnly(result({ view: "review" })), /Incomplete result/],
    [{ content: [...choices.content, ...files.content] }, /Incomplete result/],
    [
      { ...choices, isError: true, content: [{ type: "text", text: "Access changed" }] },
      /Access changed/,
    ],
  ]) {
    const { page, frame } = await mount(390, initial);
    await frame.getByText(message).waitFor();
    assert.equal(await frame.getByRole("button").count(), 0);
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
    const choice = {
      scope: "file",
      path: "pricing.csv",
      id: canvas.id,
      stamp: "c".repeat(64),
      expiresAt: Date.now() + 60000,
    };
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
        after: { size: 151, hash: file.hash },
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
    const { page, frame, click, capture } = await mount(390, textOnly(review), true, {
      confirm_publication: textOnly(
        result({
          ...choice,
          view: "published",
          version: 4,
          versionId: "v4",
          audience,
          hash: file.hash,
          remaining: ["notes.md"],
          url: "https://site.test/pricing.csv",
        }),
      ),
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
    for (const mismatchData of [{ id: "another", hash: file.hash }, { hash: "e".repeat(64) }, {}]) {
      const mismatch = await mount(390, review, true, {
        confirm_publication: textOnly(
          result({
            ...choice,
            ...mismatchData,
            view: "published",
            version: 5,
            versionId: "v5",
            audience,
            remaining: [],
          }),
        ),
      });
      await mismatch.click("Publish this file");
      await mismatch.click("Confirm");
      await mismatch.frame.getByText("Refresh review").waitFor();
      assert.equal(await mismatch.frame.getByText(/Published v/).count(), 0);
      assert.equal(
        (await mismatch.page.evaluate(() => window.calls)).filter(
          (c) => c.method === "ui/update-model-context",
        ).length,
        0,
      );
      await mismatch.page.close();
    }
    for (const change of [
      { comparison: {} },
      { conflict: true },
      { actions: { file: { ...choice, scope: "draft" } } },
    ]) {
      const bad = await mount(390, textOnly(result({ ...review.structuredContent, ...change })));
      await bad.frame.getByText(/Incomplete result/).waitFor();
      assert.equal(await bad.frame.getByRole("button").count(), 0);
      await bad.page.close();
    }
    for (const state of ["valid", "empty", "wrong file", "wrong hash"]) {
      const restore = await mount(390, textOnly(review), true, {
        list_versions: textOnly(result({ versions: [{ status: "ready", number: 2, id: "v2" }] })),
        restore_draft_file: textOnly(
          result(
            state === "empty"
              ? {}
              : {
                  files: [
                    {
                      path: choice.path,
                      hash: state === "wrong hash" ? "d".repeat(64) : file.hash,
                    },
                  ],
                },
          ),
        ),
        review_canvas:
          state === "wrong file"
            ? textOnly(result({ ...review.structuredContent, path: "other.csv" }))
            : textOnly(review),
      });
      await restore.click("Restore a version");
      await restore.click("Restore from v2");
      await restore.frame
        .getByText(
          state === "valid"
            ? /Restored to draft only/
            : /Incomplete result|Check the draft|draft changed/,
        )
        .waitFor();
      assert.equal(
        await restore.frame.getByText("Restored to draft only.").count(),
        Number(state === "valid"),
      );
      await restore.page.close();
    }
  }
  {
    const info = {
      id: "calc",
      slug: "team-pricing",
      view: "calculator",
      url: "https://example.test/team-pricing",
      versionId: "v4",
      version: 4,
      title: "Team pricing",
      plans: ["Studio", "Business"],
    };
    const estimate = (seats) =>
      result({
        ...info,
        selection: { plan: "Studio", seats },
        result: {
          currency: "USD",
          perSeatCents: 1900,
          monthlyCents: seats * 1900,
          annualCents: seats * 22800,
        },
      });
    const { page, frame, click, capture } = await mount(482, estimate(12), true, {
      open_canvas_view: textOnly(estimate(24)),
    });
    await frame.getByText("$228", { exact: false }).first().waitFor();
    await frame.getByLabel("Seats").fill("24");
    assert.ok(await frame.getByText("Use estimate in chat").isDisabled());
    await click("Update");
    await frame.getByText("$456", { exact: false }).first().waitFor();
    await frame.locator(".view-fields button").evaluate((node) => node.blur());
    await frame.getByText("$456 per month.", { exact: true }).waitFor();
    await capture("chat-calculator");
    await click("Use estimate in chat");
    await frame.getByText("Selected for your next message.").waitFor();
    const calls = await page.evaluate(() => window.calls);
    const values = calls.filter((c) => c.method === "tools/call");
    assert.equal(values.length, 2);
    assert.deepEqual(values[0].params.arguments, {
      id: "calc",
      versionId: "v4",
      plan: "Studio",
      seats: 24,
    });
    assert.match(
      JSON.stringify(calls.find((c) => c.method === "ui/update-model-context")),
      /45600/,
    );
    await page.close();
    const simple = await mount(390, textOnly(estimate(24)), null);
    await simple.frame.getByText("$456", { exact: false }).first().waitFor();
    await simple.frame.getByText(info.url).waitFor();
    assert.equal(await simple.frame.getByRole("button").count(), 0);
    await simple.page.close();
    const partial = await mount(
      390,
      textOnly(result({ ...estimate(24).structuredContent, result: {} })),
    );
    await partial.frame.getByText(/Incomplete result/).waitFor();
    assert.equal(await partial.frame.getByText(/NaN/).count(), 0);
    await partial.page.close();
  }
  {
    const report = result({
      id: "report",
      slug: "store",
      title: "Store performance",
      view: "report",
      versionId: "v2",
      version: 2,
      url: "https://example.test/store",
      months: ["2026-11", "2026-10"],
      selection: { month: "2026-11" },
      result: {
        metrics: [
          { label: "Revenue", value: 68400, unit: "USD" },
          { label: "Orders", value: 912, unit: "count" },
          { label: "Return rate", value: 2.1, unit: "%" },
        ],
      },
    });
    const { page, frame, click, capture } = await mount(382, report, true, {
      open_canvas_view: { isError: true, content: [{ type: "text", text: "View unavailable." }] },
    });
    await frame.getByText("$68,400").waitFor();
    await capture("chat-report");
    await click("Use month in chat");
    await frame.getByText("View unavailable.").waitFor();
    assert.equal(await frame.getByText("$68,400").count(), 0);
    await page.close();
    const older = await mount(390, textOnly(report), true, {
      open_canvas_view: textOnly(result({ ...report.structuredContent, versionId: "v1" })),
    });
    await older.frame.getByText("$68,400").waitFor();
    await older.click("Use month in chat");
    await older.frame.getByText("Reopen this view in chat", { exact: true }).waitFor();
    assert.equal(await older.frame.getByText("$68,400").count(), 0);
    await older.page.close();
    for (const label of ["Update", "Use month in chat"]) {
      const partial = await mount(390, textOnly(report), true, {
        open_canvas_view: textOnly(result({ ...report.structuredContent, result: {} })),
      });
      await partial.click(label);
      await partial.frame.getByText("Reopen this view in chat", { exact: true }).waitFor();
      assert.equal(await partial.frame.getByText(/report updated/).count(), 0);
      assert.equal(
        await partial.page.evaluate(() =>
          window.calls.some((c) => c.method === "ui/update-model-context"),
        ),
        false,
      );
      await partial.page.close();
    }
  }
  for (const name of ["calculator", "report"]) {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
    await page.route("https://example.test/**", async (route) => {
      const json = route.request().url().endsWith("canvas-view.json");
      return route.fulfill({
        path: `examples/chat-${name}/${json ? "canvas-view.json" : "index.html"}`,
        contentType: json ? "application/json" : "text/html",
      });
    });
    await page.goto("https://example.test/preview/");
    await page
      .getByText(name === "calculator" ? "$228.00" : "$68,400", { exact: false })
      .first()
      .waitFor({ timeout: 3000 });
    await page.locator("select:enabled").waitFor();
    await page.locator("select").selectOption({ index: 1 });
    await page
      .getByText(name === "calculator" ? "$408.00" : "$57,525", { exact: false })
      .first()
      .waitFor({ timeout: 3000 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.close();
  }
  console.log("Sandboxed chat views passed");
} finally {
  await browser.close();
}
