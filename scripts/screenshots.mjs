// Capture optimized screenshots of the dashboard, driving headless Chromium
// (Playwright) against a RUNNING dev dashboard in dev auth mode (auto-login),
// then re-encoding to WebP with sharp into docs/site/assets/. A 1280x800 CSS
// viewport at 2x density keeps controls readable and text sharp at display size.
//
// Two modes (the only differences are settle time, populated-vs-empty data, and
// which screens map to which asset names — both capture in LIGHT theme):
//
//   pnpm docs:screenshots       # docs shots: org-agnostic EMPTY screens
//   pnpm landing:screenshots    # after pnpm build, capture comparison and populated product tour
// The comparison runs in a disposable server, separate from the seeded dashboard.
// To refresh only that frame after building, run:
//   pnpm landing:compare && pnpm landing:images && pnpm landing:gif
//
// The landing shots are the light, populated product imagery the marketing page
// (apps/server/src/http/landing-page.ts) embeds — hero + the product-tour
// carousel (dashboard, editor, Shared, gallery, sharing, capabilities, admin, usage).
// Seed generic demo data first so they aren't empty: `pnpm seed:canvases`, then
// `pnpm seed:demo-apps` (real covers) and `pnpm seed:collaborators` (editors, a viewer,
// an editor team, and a pending invite on the tour canvas — the people-list shot)
// For the admin filter, publish one extra synthetic guide locally with Public link
// and no password on the isolated dev instance. Use only synthetic accounts
// (neutral tool names, @example.com owners — no real org data, so the shots stay
// org-agnostic, R11). The landing capture DISCOVERS a canvas id from the
// dashboard so the canvas-scoped tour screens (editor/sharing/…) work without a
// hard-coded slug. The docs shots stay deliberately empty/light.
//
// NOT part of the CI matrix — it needs a browser + a live server. The optimized
// .webp outputs are committed so the docs + landing render without running this.

import { mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromiumWithChromeFallback } from "./playwright-launch.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(root, "docs/site/assets");
const MAX_WIDTH = 2560;

// Where the dev dashboard is reachable. Override for a non-default port pair.
const BASE = process.env.CANVAS_DROP_DASHBOARD_URL ?? "http://localhost:5173";

const LANDING = process.argv.includes("--landing");
// Both docs and landing shots capture in LIGHT theme — the marketing/landing
// imagery reads soft + editorial in light mode (owner preference, 2026-06-19).
const COLOR_SCHEME = "light";
const WEBP_QUALITY = 88;
// The canvas list / gallery / admin views load data after first paint; networkidle
// can fire before rows render, so the landing (populated) shots wait a beat.
const SETTLE_MS = LANDING ? 1800 : 0;

/** Find a canvas id linked from the dashboard, for the canvas-scoped tour screens.
 *  Prefers a canvas by visible title (so the editor slide showcases a clean,
 *  code-rich demo app) and falls back to the first one. Returns null if none is
 *  seeded (the tour capture then fails). */
async function discoverCanvasId(page, preferTitle) {
  // Volume fixtures can share the demo title but have no files. Match the same
  // showcase set used in the tour's library shot so the editor has real content.
  await page.goto(`${BASE}/?tag=showcase`, { waitUntil: "networkidle", timeout: 20000 });
  await page.waitForTimeout(SETTLE_MS || 1200);
  return page.evaluate((title) => {
    const links = Array.from(document.querySelectorAll("a[href]")).filter((a) =>
      /^\/canvases\/[0-9a-f-]+$/.test(a.getAttribute("href") ?? ""),
    );
    const pick =
      (title && links.find((a) => (a.textContent || "").trim().includes(title))) || links[0];
    const href = pick?.getAttribute("href");
    return href ? href.split("/")[2] : null;
  }, preferTitle ?? null);
}

/** Resolve the list of {path, name} shots for the active mode. */
async function resolveShots(page) {
  if (!LANDING) {
    // Keep to screens without seeded data (org-agnostic, R11).
    return [
      {
        path: "/",
        name: "dashboard-home.webp",
        async prepare(page) {
          await page
            .getByRole("heading", { name: "Ship your first canvas", exact: true })
            .waitFor();
        },
      },
      {
        path: "/new?method=workshop",
        name: "new-canvas.webp",
        async prepare(page) {
          await page.getByRole("button", { name: "Load workshop files" }).click();
          await page.getByRole("button", { name: "Create draft", exact: true }).waitFor();
        },
      },
      {
        path: "/gallery",
        name: "gallery.webp",
        async prepare(page) {
          await page.getByText("No canvases in the gallery yet", { exact: true }).waitFor();
        },
      },
    ];
  }
  const shots = [
    // Filter BOTH the dashboard and the gallery to the demo apps' unique "showcase"
    // tag (seed-demo-apps) so the hero shots are exactly the 12 real-cover demo apps —
    // no generic seed canvases (generative covers) in frame.
    {
      path: "/?tag=showcase",
      name: "landing-dashboard.webp",
      async prepare(page) {
        const filters = page.getByRole("button", { name: /^Filters/ });
        if ((await filters.getAttribute("aria-expanded")) === "true") await filters.click();
      },
    },
    {
      path: "/shared?sort=owner",
      name: "tour-shared.webp",
      async prepare(page) {
        await page.getByRole("button", { name: "List view", exact: true }).click();
      },
    },
    {
      path: "/gallery?tag=showcase",
      name: "landing-gallery.webp",
      async prepare(page) {
        const filters = page.getByRole("button", { name: /^Filters/ });
        if ((await filters.getAttribute("aria-expanded")) === "true") await filters.click();
      },
    },
    {
      path: "/admin/canvases?public=true&password=false",
      name: "tour-admin.webp",
      async prepare(page) {
        const inspect = page.getByRole("button", { name: /^Inspect / }).first();
        await inspect.click();
        await page.getByRole("region", { name: "Canvas metadata", exact: true }).waitFor();
      },
    },
    // Teams & invites (plan 003): expand the personal "Family" team's roster so the shot
    // tells the invite story — a member plus a not-yet-signed-in Pending row. Seed a team
    // first (seed-canvases creates a personal + org team with a pending invite).
    {
      path: "/teams",
      name: "tour-teams.webp",
      async prepare(page) {
        const members = page
          .locator("li", { hasText: "Family" })
          .getByRole("button", { name: /^Members(?:\s|$)/ })
          .first();
        if (await members.count()) {
          await members.click();
          await page.waitForTimeout(400);
        }
      },
    },
  ];
  // Showcase the code-rich Pricing Calculator on the canvas-scoped tour slides.
  // Optionally capture an isolated demo project containing coast.jpg plus
  // other stills from the same licensed Sundown fixture. Never seed a remote app.
  const art = process.env.CANVAS_DROP_TOUR_IMAGE_ID;
  if (art && /^[a-zA-Z0-9_-]+$/.test(art)) {
    shots.push({
      path: `/canvases/${art}/editor`,
      name: "tour-images.webp",
      async prepare(page) {
        await page.getByRole("button", { name: /^Images \(/ }).click();
        await page.getByRole("button", { name: "coast.jpg", exact: true }).click();
        await page.getByRole("button", { name: "Dark background" }).click();
        await page.getByRole("img", { name: "coast.jpg" }).evaluate((el) => el.decode());
        await page.getByRole("button", { name: "Edit image", exact: true }).waitFor();
        await page.mouse.click(815, 361);
      },
    });
  }
  const id = await discoverCanvasId(page, "Pricing Calculator");
  if (id) {
    shots.push(
      {
        path: `/canvases/${id}/editor`,
        name: "tour-editor.webp",
        async prepare(page) {
          await page
            .getByRole("textbox", { name: "Source code for index.html", exact: true })
            .waitFor();
          await page.getByRole("button", { name: "Split", exact: true }).click();
          // Opt in only on the synthetic seeded instance. A single HTML file
          // with inline JavaScript starts in the static, sandboxed preview.
          if (process.argv.includes("--run-demo")) {
            await page.getByRole("button", { name: /^Run (preview|scripts)$/ }).click();
            await page.getByRole("button", { name: "Stop scripts", exact: true }).waitFor();
            await page.frameLocator('iframe[title="Draft preview"]').locator("body").waitFor();
          }
        },
      },
      // General access (Restricted / Whole org / Public link), followed by Protection.
      { path: `/canvases/${id}/share`, name: "tour-sharing.webp", scrollTo: "#access" },
      // Direct access: add-mode tabs, owner row, direct editor, viewer, editor team, and
      // pending editor invite — seeded by `pnpm seed:collaborators`.
      { path: `/canvases/${id}/share`, name: "tour-people.webp", scrollTo: "#people" },
      {
        path: `/canvases/${id}/capabilities`,
        name: "tour-capabilities.webp",
        async prepare(page) {
          const saved = page.getByText("Review saved configuration", { exact: true });
          if (await saved.count()) await saved.click();
        },
      },
      { path: `/canvases/${id}/usage`, name: "tour-usage.webp" },
      // The per-canvas preview control (auto/off + custom cover). Scroll the Preview
      // section into view so the framed shot shows the control, not the page top.
      { path: `/canvases/${id}/settings`, name: "tour-preview.webp", scrollTo: "#preview" },
      // Leave local, unsaved media until last. This never uploads the example.
      {
        path: "/new?method=upload",
        name: "tour-media.webp",
        async prepare(page) {
          await page
            .locator('input[type="file"]:not([webkitdirectory])')
            .first()
            .setInputFiles(join(root, "scripts/fixtures/Sundown.mp4"));
          await page.locator('video[aria-label="Preview Sundown.mp4"]').evaluate(async (player) => {
            if (player.error) throw new Error(player.error.message);
            player.currentTime = 3;
          });
          await page.waitForFunction(() => {
            const player = document.querySelector("video");
            return (
              player?.videoWidth === 2000 &&
              player.readyState >= 2 &&
              !player.seeking &&
              player.currentTime >= 3 &&
              player.currentSrc.startsWith("blob:")
            );
          });
          // Let the browser's native seeking indicator fade out.
          await page.waitForTimeout(1400);
        },
      },
    );
  } else {
    throw new Error("No seeded canvas found. Seed demo data before capturing the tour.");
  }
  return shots;
}

async function main() {
  let chromium;
  let sharp;
  try {
    ({ chromium } = await import("playwright"));
    sharp = (await import("sharp")).default;
  } catch {
    console.error(
      "Missing deps. Install them first:\n" +
        "  pnpm add -Dw playwright sharp\n" +
        "  pnpm exec playwright install chromium",
    );
    process.exit(1);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const browser = await launchChromiumWithChromeFallback(chromium);
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      colorScheme: COLOR_SCHEME,
    });

    // `--only <substr>` captures just the shots whose asset name matches (e.g. `--only teams`)
    // so a single asset can be refreshed without re-shooting — and overwriting — the others.
    const onlyIdx = process.argv.indexOf("--only");
    const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;
    const shots = (await resolveShots(page)).filter(
      (s) => !only || only.split(",").some((name) => s.name.includes(name)),
    );
    if (!shots.length) {
      throw new Error("No screenshots match the requested filter.");
    }
    const failures = [];
    for (const shot of shots) {
      const url = BASE + shot.path;
      try {
        await page.goto(url, { waitUntil: "networkidle", timeout: 20000 });
        if (SETTLE_MS) await page.waitForTimeout(SETTLE_MS);
        if (shot.path.endsWith("/editor"))
          await page.getByRole("link", { name: "Exit editor", exact: true }).waitFor();
        else await page.locator("main h1").first().waitFor({ state: "visible" });
        await page.evaluate(() => document.fonts.ready);
        const expandSidebar = page.getByRole("button", { name: "Expand sidebar", exact: true });
        if (await expandSidebar.count()) await expandSidebar.click();
        // Optionally run a per-shot prep step (expand a roster, open a section) before framing.
        if (shot.prepare) await shot.prepare(page);
        // Optionally scroll a specific section into view (e.g. the Preview control, which
        // sits below the fold on the settings page) before framing the shot.
        if (shot.scrollTo) {
          await page.evaluate((sel) => {
            const section = document.querySelector(sel);
            if (section) {
              // Frame the section itself, without a clipped row or heading from
              // the preceding section above the app's navigation scroll margin.
              window.scrollTo({
                top: section.getBoundingClientRect().top + window.scrollY - 24,
                behavior: "instant",
              });
            }
          }, shot.scrollTo);
          await page.waitForTimeout(500);
        }
        await page.mouse.move(0, 0);
        const png = await page.screenshot({ fullPage: false });
        const out = join(OUT_DIR, shot.name);
        await sharp(png)
          .resize({ width: MAX_WIDTH, withoutEnlargement: true })
          .webp({ quality: WEBP_QUALITY })
          .toFile(out);
        const kb = (statSync(out).size / 1024).toFixed(1);
        console.log(`✓ ${shot.path} → docs/site/assets/${shot.name} (${kb} KB)`);
      } catch (err) {
        failures.push(shot.name);
        console.error(`✗ ${shot.path}: ${err.message}`);
      }
    }

    if (failures.length) {
      console.error(
        "Some files may have been refreshed; the animation was not rebuilt. Re-run the capture successfully before committing assets.",
      );
      throw new Error(`Screenshots failed: ${failures.join(", ")}`);
    }
  } finally {
    await browser.close();
  }

  // Landing mode: rebuild the animated product-tour loop from the fresh frames, so
  // the README's tour.webp refreshes whenever the preview images do.
  if (LANDING) {
    const { buildTourLoop } = await import("./landing-gif.mjs");
    await buildTourLoop();
  }
}

main();
