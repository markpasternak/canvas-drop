// Exercise rendered type after CSS generation. Checking class names alone misses
// bare headings, server templates and the cascade between utilities and skins.
import assert from "node:assert/strict";

const display = {
  editorial: "Newsreader Variable",
  studio: "Newsreader Variable",
  workshop: "Geist Mono Variable",
  canvas: "Geist Variable",
};

async function hierarchy(page, path, selector) {
  await page.locator("h1").first().waitFor();
  await page.locator(selector).first().waitFor({ state: "attached" });
  for (const [skin, family] of Object.entries(display)) {
    const metrics = await page.evaluate(async (skin) => {
      const root = document.documentElement;
      if (skin === "editorial") delete root.dataset.skin;
      else root.dataset.skin = skin;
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
        ...document.querySelectorAll("h2,h3,h4,.capacity b,.text-card,.font-display:not(h1)"),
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

export async function verifyDesign(browser, { server }, example) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    hasTouch: true,
  });
  try {
    const canvas = `/canvases/${example.id}`;
    for (const [path, selector] of [
      ["/?view=list", "[data-canvas-item]"],
      ["/?view=grid", "[data-canvas-item]"],
      ["/shared", "[data-canvas-item]"],
      ["/onboarding", '[aria-label="Member quickstart"]'],
      ["/new?method=workshop", "h2"],
      [`${canvas}/share`, "#people h3"],
      [`${canvas}/versions`, 'nav[aria-label="Canvas sections"]'],
      ["/admin/settings", "h2"],
      ["/welcome", ".capacity b"],
      ["/docs/quickstart", ".doc h2"],
      ["/privacy", ".legal-content h2"],
    ]) {
      await page.goto(server + path);
      await hierarchy(page, path, selector);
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
        const figures = await page
          .locator(selector)
          .first()
          .evaluate((el) => getComputedStyle(el).fontVariantNumeric);
        assert.match(figures, /tabular-nums/);
      }
    }
    console.log("Page titles and UI typography passed on four skins");
  } finally {
    await page.close();
  }
}
