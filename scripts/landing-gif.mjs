// Build the animated product-tour loop (animated WebP) from the committed light
// landing/tour screenshots in docs/site/assets/. Output: docs/site/assets/tour.webp
// embedded near the top of the README. Animated WebP (not GIF): GitHub renders it
// inline, it loops, and it stays true-colour and sharp (a GIF's 256-colour palette
// wrecks UI screenshots).
//
// sharp assembles the animation from equal-sized frames via `join: { animated }`
// (no GIF/ffmpeg intermediate, so no palette loss). Run standalone (`pnpm landing:gif`)
// or as the tail of `pnpm landing:screenshots` (which calls buildTourLoop after
// recapturing the frames, so the loop refreshes whenever the preview images do).

import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS_DIR = join(root, "docs/site/assets");
const OUT = join(ASSETS_DIR, "tour.webp");

// Tour order: open on the dashboard, then walk the workflow.
const FRAMES = [
  "landing-dashboard.webp",
  "tour-editor.webp",
  "tour-compare.webp",
  "tour-images.webp",
  "tour-media.webp",
  "tour-sharing.webp",
  "tour-people.webp",
  "tour-capabilities.webp",
  "tour-shared.webp",
  "landing-gallery.webp",
  "tour-usage.webp",
  "tour-teams.webp",
  "tour-admin.webp",
  "tour-preview.webp",
];

// Preserve the 2x captures (1280x800 CSS pixels) for sharp README display.
const W = 2560;
const H = 1600;
const DELAY_MS = 3000;
const QUALITY = 86;

export async function buildTourLoop() {
  const sharp = (await import("sharp")).default;
  mkdirSync(ASSETS_DIR, { recursive: true });

  const paths = FRAMES.map((f) => join(ASSETS_DIR, f));
  const missing = paths.filter((p) => !existsSync(p));
  if (missing.length) {
    throw new Error(`Missing tour frames: ${missing.join(", ")}. Run pnpm landing:screenshots.`);
  }
  for (const path of paths) {
    const { width, height } = await sharp(path).metadata();
    if (width !== W || height !== H) {
      throw new Error(`Tour frame must be ${W}x${H}: ${path} is ${width}x${height}`);
    }
  }

  // Equal-sized true-colour frames; sharp joins them into one animated WebP.
  const frames = await Promise.all(paths.map((p) => sharp(p).png().toBuffer()));

  await sharp(frames, { join: { animated: true } })
    .webp({ quality: QUALITY, effort: 6, loop: 0, delay: frames.map(() => DELAY_MS) })
    .toFile(OUT);

  const kb = (statSync(OUT).size / 1024).toFixed(0);
  console.log(`+ tour loop - ${frames.length} frames -> docs/site/assets/tour.webp (${kb} KB)`);
}

// Run directly (not when imported by screenshots.mjs).
if (import.meta.url === `file://${process.argv[1]}`) {
  buildTourLoop();
}
