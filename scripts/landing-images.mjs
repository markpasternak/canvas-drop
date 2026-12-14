// Derive the responsive WebP candidates from checked-in full-size screenshots.
// Keep the original URL available for zoom and no-JavaScript browsers.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = new URL("../docs/site/assets/", import.meta.url);
const template = await readFile(
  new URL("../apps/server/src/http/landing-page.ts", import.meta.url),
  "utf8",
);
const sources = Array.from(template.matchAll(/^ {4}img: "([a-z0-9-]+)",/gm), (match) => match[1]);
if (!sources.length) throw new Error("Missing landing page slides");
for (const name of [...sources, "chat-calculator", "chat-feedback630"]) {
  const source = sharp(fileURLToPath(new URL(`${name}.webp`, root)));
  const { width } = await source.metadata();
  for (const candidate of name.startsWith("chat-") ? [720] : [880, 1440]) {
    if (width < candidate) throw new Error(`Full-size image too small for ${name}`);
    await source
      .clone()
      .resize({ width: candidate })
      .webp({ quality: 86, effort: 5 })
      .toFile(fileURLToPath(new URL(`${name}-${candidate}.webp`, root)));
  }
}
console.log("Prepared responsive assets for", sources.length, "slides and two chat examples.");
