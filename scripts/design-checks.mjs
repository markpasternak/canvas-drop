// Exercise rendered type after CSS generation. Checking class names alone misses
// bare headings, server templates and the cascade between utilities and skins.
import assert from "node:assert/strict";

const display = {
  editorial: "Newsreader Variable",
  studio: "Geist Variable",
  workshop: "Geist Variable",
  index: "Geist Variable",
  canvas: "Geist Variable",
};

async function hierarchy(page, path, selector) {
  await page.locator("h1").first().waitFor();
  await page.locator(selector).first().waitFor({ state: "attached" });
  for (const [skin, family] of Object.entries(display)) {
    const metrics = await page.evaluate(async (skin) => {
      const root = document.documentElement;
      root.dataset.skin = skin;
      const title = document.querySelector("h1");
      const primary = (el) => getComputedStyle(el).fontFamily.split(",")[0].replaceAll('"', "");
      const face = primary(title);
      const loaded = await Promise.all(
        [face, primary(document.body)].map(async (name) => {
          const faces = await document.fonts.load(`500 16px "${name}"`, "Aa");
          return faces.some((font) => font.status === "loaded");
        }),
      );
      await document.fonts.ready;
      const wrongFace = [
        ...document.querySelectorAll(
          "h2,h3,h4,.roadmap-body strong,.text-card,.font-display:not(h1)",
        ),
      ]
        .filter((el) => primary(el) !== "Geist Variable")
        .map((el) => el.textContent.trim().slice(0, 40));
      return { face, loaded, wrongFace, overflow: root.scrollWidth - innerWidth };
    }, skin);
    const where = `${path} in ${skin}`;
    assert.equal(metrics.face, family, where);
    assert.deepEqual(metrics.loaded, [true, true], where);
    assert.deepEqual(metrics.wrongFace, [], where);
    assert.ok(metrics.overflow <= 1, `${where} extends past the viewport by ${metrics.overflow}px`);
  }
}

async function phoneLibrary(page, server) {
  const action = (name) => page.getByRole("button", { name, exact: true });
  const row = page.locator("[data-canvas-item]").first();
  const all = page.getByRole("checkbox", { name: "Select all canvases on this page" });
  const list = action("List view");
  const grid = action("Grid view");
  const isLibrary = (url) => url.pathname === "/api/canvases";
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(isLibrary, async (route) => {
    await pending;
    await route.continue();
  });
  try {
    await page.goto(server, { waitUntil: "domcontentloaded" });
    await page.getByText("Loading canvases...", { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally {
    release();
  }
  await row.waitFor();
  await page.unroute(isLibrary);
  assert.equal(await grid.getAttribute("aria-pressed"), "true");
  await list.tap();
  await page.waitForURL(/view=list/);
  assert.equal(await list.getAttribute("aria-pressed"), "true");
  assert.equal(await row.getByRole("checkbox").count(), 0);
  await action("Select").tap();
  await all.tap();
  assert.ok(await row.getByRole("checkbox").isChecked());
  await grid.tap();
  await page.waitForURL(/view=grid/);
  assert.ok(await row.getByRole("checkbox").isChecked());
  await action("Done").tap();
  assert.equal(await all.count(), 0);
  assert.equal(await row.getByRole("checkbox").count(), 0);
  await page.goto(`${server}/?view=list&q=pricing`);
  await row.waitFor();
  await action("Clear all").tap();
  await page.waitForURL((url) => !url.searchParams.has("q"));
  await row.waitFor();
  assert.equal(await list.getAttribute("aria-pressed"), "true");
  await page.setViewportSize({ width: 320, height: 844 });
  const sort = page.getByRole("combobox", { name: "Sort your canvases" });
  await sort.press("Enter");
  const rect = await page.getByRole("listbox").boundingBox();
  assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 320, JSON.stringify(rect));
  await page.keyboard.press("Escape");
  await row.getByRole("button", { name: /Show details/ }).press("Enter");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.setViewportSize({ width: 390, height: 200 });
  const more = row.getByRole("button", { name: /More actions/ });
  await more.press("Enter");
  const menu = page.getByRole("menu");
  await menu.waitFor();
  await page.keyboard.press("End");
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.ok(
    await menu
      .getByRole("menuitem")
      .last()
      .evaluate((el) => el === document.activeElement),
  );
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.ok(await more.evaluate((el) => el === document.activeElement));
  await page.goto(server);
  await row.waitFor();
  assert.equal(await grid.getAttribute("aria-pressed"), "true");
  await page.setViewportSize({ width: 390, height: 844 });
}

async function checkLongOwner(page) {
  await page.getByRole("button", { name: "List view" }).click();
  await page.locator("[data-row-meta]").first().waitFor();
  await page.setViewportSize({ width: 320, height: 844 });
  const row = page.locator("[data-canvas-item]").first();
  await row.waitFor();
  const overflow = await row.evaluate((el) => {
    const meta = el.querySelector("[data-row-meta]");
    const owner = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT).nextNode();
    owner.textContent = "LongOwner".repeat(12);
    return document.documentElement.scrollWidth - innerWidth;
  });
  assert.ok(overflow <= 1, "The owner name extends past the screen");
  await page.setViewportSize({ width: 390, height: 844 });
}

async function phoneSharing(page) {
  const action = (name) => page.getByRole("button", { name, exact: true });
  const more = action("More");
  const jump = action("Access settings");
  const link = (name) => page.getByRole("link", { name, exact: true });
  await action("Copy link").waitFor();
  for (const control of [
    page.getByLabel("Person's email"),
    page.getByLabel("Role for the person to add"),
    action("Add person"),
  ]) {
    const box = await control.boundingBox();
    assert.ok(
      box && box.y > 0 && box.y + box.height <= 844 && box.height >= 44,
      JSON.stringify(box),
    );
  }
  await more.press("Enter");
  await page.keyboard.press("Tab");
  assert.ok(await link("Backend").evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Escape");
  assert.ok(await more.evaluate((el) => el === document.activeElement));
  await jump.tap();
  await link("Protection").tap();
  const atProtection = () =>
    page.waitForFunction(() => {
      const section = document.getElementById("locks");
      const top = section?.getBoundingClientRect().top;
      return (
        location.hash === "#locks" && document.activeElement === section && top >= 60 && top < 125
      );
    });
  await atProtection();
  await page.reload();
  await atProtection();
  await more.tap();
  await link("Settings").tap();
  await page.waitForURL(/\/settings$/);
  const nav = page.getByRole("navigation", { name: "Canvas sections" });
  await nav.locator('[aria-current="page"]').filter({ hasText: "Settings" }).waitFor();
  assert.equal(
    await nav.getByRole("link", { name: "Settings", exact: true }).getAttribute("aria-current"),
    "page",
  );
  await page.goBack();
  await atProtection();
  const password = page.getByLabel("Password", { exact: true });
  await password.fill("unsaved local draft");
  await more.tap();
  await link("Usage").tap();
  const confirm = page.getByRole("dialog", { name: "Leave with unsaved changes?" });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await password.inputValue(), "unsaved local draft");
  await password.fill("");
  await page.setViewportSize({ width: 320, height: 844 });
  await jump.tap();
  const bounds = await link("General access").boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320);
  await page.keyboard.press("Escape");
  assert.ok(await jump.evaluate((el) => el === document.activeElement));
  await page.setViewportSize({ width: 390, height: 844 });
}

async function dailyTasks(page, server, canvas) {
  await page.goto(`${server}/new?method=api`);
  const methods = page.getByRole("region", { name: "Creation method" });
  const workspace = page.getByRole("combobox", { name: /^Workspace/ });
  await workspace.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const positions = await methods
    .getByRole("button", { pressed: false })
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top));
  const current = await methods.getByRole("button", { pressed: true }).boundingBox();
  assert.equal(positions.length, 2);
  assert.ok(current && positions.every((y) => Math.abs(y - current.y) < 2));
  const field = await workspace.boundingBox();
  const submit = await page
    .getByRole("button", { name: "Create canvas", exact: true })
    .boundingBox();
  assert.ok(field && submit && field.y + field.height < submit.y && submit.y < 844);

  await page.goto(`${server}${canvas}/settings`);
  await page.getByRole("link", { name: "Edit title and description" }).press("Enter");
  const details = page.locator("#basics");
  await page.waitForFunction(() => {
    const section = document.getElementById("basics");
    return section?.open && document.activeElement === section;
  });
  const title = await details.getByLabel("Title", { exact: true }).boundingBox();
  assert.ok(title && title.y >= 64 && title.y + title.height <= 844);
  await details.locator("summary").press("Enter");
  assert.equal(await details.getAttribute("open"), null);

  // The keyboard hold must be cancellable, with a legible cue even without
  // the progress animation. No destructive request may reach the fixture.
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(`${server}${canvas}/settings`);
  const remove = page.getByRole("button", { name: "Delete canvas", exact: true });
  await remove.click();
  const dialog = page.getByRole("dialog", { name: "Delete this canvas?" });
  const hold = dialog.getByRole("button", { name: "Hold to delete" });
  const before = await hold.boundingBox();
  let attempted = false;
  const guarded = `${server}/api${canvas}`;
  await page.route(guarded, (route) => {
    if (route.request().method() === "GET") return route.continue();
    attempted = true;
    return route.abort();
  });
  await hold.focus();
  await page.keyboard.down("Space");
  try {
    const cue = dialog.locator(".cd-hold-cue");
    const result = await cue.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        visible:
          style.clipPath === "none" && el.clientWidth > 50 && el.scrollWidth <= el.clientWidth,
        width: el.parentElement.offsetWidth,
      };
    });
    assert.ok(result.visible && Math.abs(result.width - before.width) < 2);
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  } finally {
    await page.keyboard.up("Space");
  }
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal(attempted, false);
  await page.unroute(guarded);

  for (const path of ["/admin/canvases", "/admin/users"]) {
    await page.goto(server + path);
    const table = page.getByRole("table").first();
    const row = table.locator("tbody tr").first();
    const actions = row.getByRole("button", { name: /^Actions for / });
    await actions.waitFor();
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const layout = await table.evaluate(async (table) => {
        await document.fonts.ready;
        const row = table.tBodies[0].rows[0];
        const bounds = table.parentElement.getBoundingClientRect();
        return {
          overflow: table.parentElement.scrollWidth - table.parentElement.clientWidth,
          cells: row.cells.length,
          headers: table.tHead.rows[0].cells.length,
          within: [...row.querySelectorAll("button,a,input")].every((el) => {
            const rect = el.getBoundingClientRect();
            return !rect.width || (rect.left >= bounds.left && rect.right <= bounds.right);
          }),
          stacked: row.querySelector(".cd-directory-label").getClientRects().length > 0,
        };
      });
      assert.equal(layout.cells, layout.headers);
      assert.ok(
        layout.overflow <= 1 && layout.within,
        `${path} at ${width}px ${JSON.stringify(layout)}`,
      );
      assert.equal(layout.stacked, width < 1000);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    if (path === "/admin/canvases") {
      await page.getByText("Table display", { exact: true }).click();
      const density = page.getByRole("checkbox", { name: "Compact rows" });
      await density.check();
      const compact = await row.boundingBox();
      await density.press("Space");
      await page.waitForFunction(({ row, height }) => row.getBoundingClientRect().height > height, {
        row: await row.elementHandle(),
        height: compact.height,
      });
      assert.equal(await density.isChecked(), false);
      await density.check();
    }
    await actions.press("Enter");
    await page.getByRole("menu").waitFor();
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      (el) => el === document.activeElement,
      await actions.elementHandle(),
    );
  }
}

export async function verifyDesign(browser, { server }, example) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    hasTouch: true,
  });
  try {
    await phoneLibrary(page, server);
    const canvas = `/canvases/${example.id}`;
    for (const [path, selector] of [
      ["/?view=list", "[data-canvas-item]"],
      ["/?view=grid", "[data-canvas-item]"],
      ["/shared", "[data-canvas-item]"],
      ["/onboarding", '[aria-label="Member quickstart"]'],
      ["/new?method=workshop", "h2"],
      [`${canvas}/share`, "#people h3"],
      [`${canvas}/versions`, 'nav[aria-label="Canvas sections"]'],
      ["/admin/settings#cfg-auth", "#cfg-auth"],
      ["/welcome", ".roadmap-body strong"],
      ["/docs/quickstart", ".doc h2"],
      ["/privacy", ".legal-content h2"],
    ]) {
      await page.goto(server + path);
      await hierarchy(page, path, selector);
      if (path.endsWith("/share")) {
        await page.evaluate(() => {
          document.documentElement.dataset.skin = "canvas";
        });
        await page.evaluate(() => document.fonts.ready);
        await phoneSharing(page);
      }
      if (path === "/admin/settings#cfg-auth") {
        await page.waitForFunction(() => document.activeElement?.id === "cfg-auth");
        const search = page.getByRole("searchbox", { name: "Search configuration settings" });
        await search.fill("no-such-group");
        await page.locator("#cfg-auth").waitFor({ state: "detached" });
        await search.fill("");
        await page.locator("#cfg-auth").waitFor();
        await page.evaluate(
          () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
        );
        assert.ok(await search.evaluate((el) => el === document.activeElement));
      }
      if (path === "/shared") {
        await checkLongOwner(page);
      }
      if (path.startsWith("/?view=")) {
        const link = page
          .getByRole("link", { name: /View details for Pricing Calculator/ })
          .first();
        assert.equal(await link.evaluate((el) => getComputedStyle(el).fontSize), "16px");
      }
      if (path.endsWith("/versions")) {
        assert.equal(
          await page.locator("h1").evaluate((el) => getComputedStyle(el).fontSize),
          "20px",
        );
      }
      if (path === "/welcome") {
        const caption = page.locator(selector);
        assert.equal(await caption.textContent(), "Roadmap · H2");
        assert.ok(await caption.evaluate((el) => Number(getComputedStyle(el).fontWeight) >= 550));
        assert.equal(await page.locator(".roadmap-stream").count(), 5);
        await page.getByRole("link", { name: "Compare all five styles" }).click();
        await page.waitForURL("**/docs/self-hosting/configuration#design-skins");
        const previews = page.locator('a[href^="/docs/assets/skin-"]');
        assert.equal(await previews.count(), 5);
        for (const link of await previews.all()) {
          const box = await link.boundingBox();
          assert.ok(
            box && box.x >= 0 && box.x + box.width <= page.viewportSize().width,
            "Theme previews must be reachable without sideways scrolling on a phone",
          );
        }
      }
    }
    await dailyTasks(page, server, canvas);
    console.log("Page titles, UI typography and daily controls passed");
  } finally {
    await page.close();
  }
}
