import { expect, it } from "vitest";
import { isStandaloneAsset } from "../../../../packages/shared/src/canvas/draft-text.js";
import { centered } from "../components/ImageCopy.js";
import { embedHtml } from "../lib/embed.js";

it("keeps centered crops inside the original", () => {
  expect(centered(640, 320, 1)).toEqual({ left: 160, top: 0, width: 320, height: 320 });
  expect(centered(300, 600, 0)).toEqual({ left: 0, top: 0, width: 300, height: 600 });
  expect(centered(300, 600, 4 / 5)).toEqual({ left: 0, top: 112, width: 300, height: 375 });
});
it("offers safe standalone links only for supported file types", () => {
  for (const path of ["Folder/A.Jpg", "report.pdf", "font.woff2", "items.tsv", "notes.md"])
    expect(isStandaloneAsset(path)).toBe(true);
  for (const path of ["bundle.js", "file.php", "index.html", "a.jpg.exe"])
    expect(isStandaloneAsset(path)).toBe(false);
});
it("escapes file URLs and gives active and unknown documents a link", () => {
  const file = {
    path: "a.png",
    mime: "image/png",
    size: 2,
    url: 'https://example.test/a%20b?x="&y=<1>',
  };
  expect(embedHtml(file)).toContain("<a href=");
  expect(embedHtml(file, true)).toEqual(
    '<img src="https://example.test/a%20b?x=&quot;&amp;y=&lt;1&gt;" alt="" loading="lazy">',
  );
  expect(embedHtml({ ...file, path: "test.svg", mime: "image/svg+xml" }, true)).toContain(
    "<a href=",
  );
  expect(embedHtml({ ...file, path: "sample.mp4", mime: "video/mp4" }, true)).toContain(
    'controls preload="metadata" playsinline',
  );
  expect(embedHtml({ ...file, path: "a.mp3", mime: "audio/mpeg" }, true)).toContain(
    "<audio controls",
  );
});
