/**
 * The canvas-drop brand mark (drop-frame + download arrow + `</>` code), driven by
 * the `--logo-frame` / `--logo-drop` CSS vars so it adapts to light/dark. The mark
 * geometry lives once in `@canvas-drop/shared` (brand/logo.ts) — the dashboard
 * `<BrandMark>` mirrors the same paths — so a logo change is a single edit.
 */
import { brandMarkSvg } from "@canvas-drop/shared";

export const BRAND_MARK = brandMarkSvg({
  svgAttrs: 'class="mark"',
  frame: "var(--logo-frame)",
  drop: "var(--logo-drop)",
});

// The public site and system pages load the same self-hosted faces on demand.
export const BRAND_FONTS = `@font-face { font-family: "Newsreader Variable"; font-style: normal; font-display: swap; font-weight: 200 800; src: url(/fonts/newsreader-latin-wght-normal.woff2) format("woff2-variations"); }
@font-face { font-family: "Newsreader Variable"; font-style: italic; font-display: swap; font-weight: 200 800; src: url(/fonts/newsreader-latin-standard-italic.woff2) format("woff2-variations"); }
@font-face { font-family: "Geist Variable"; font-style: normal; font-display: swap; font-weight: 100 900; src: url(/fonts/geist-latin-wght-normal.woff2) format("woff2-variations"); }
@font-face { font-family: "Geist Mono Variable"; font-style: normal; font-display: swap; font-weight: 100 900; src: url(/fonts/geist-mono-latin-wght-normal.woff2) format("woff2-variations"); }`;
