import type { Manifest } from "@canvas-drop/shared/db";
import { describe, expect, it } from "vitest";
import { manifestFiles, rootEntry, soleHtmlEntry } from "./manifest.js";

const html = (): { size: number; hash: string; mime: string } => ({
  size: 1,
  hash: "h",
  mime: "text/html; charset=utf-8",
});
const asset = (mime: string) => ({ size: 1, hash: "h", mime });

describe("manifestFiles", () => {
  it("projects old media metadata using the same type as the byte response", () => {
    const legacy = { "film.mov": asset("text/plain") };
    expect(manifestFiles(legacy, "/c/demo/")[0]).toMatchObject({
      mime: "video/quicktime",
      url: "/c/demo/film.mov",
    });
    expect(legacy["film.mov"].mime).toBe("text/plain");
    expect(rootEntry({ "film.mp4": html() })).toEqual({ path: "film.mp4", reason: "media" });
  });
  it("encodes each segment while preserving nested paths and base routing", () => {
    const path = "pages/Q3 #1%?.html";
    for (const base of ["https://sample.canvas-drop.com/", "https://example.com/c/sample"]) {
      expect(manifestFiles({ [path]: html() }, base)).toEqual([
        {
          path,
          url: `${base.replace(/\/$/, "")}/pages/Q3%20%231%25%3F.html`,
          ...html(),
        },
      ]);
    }
  });
});

describe("soleHtmlEntry", () => {
  it("returns the path when exactly one HTML file exists, ignoring non-HTML", () => {
    const m: Manifest = { "page.html": html(), "style.css": asset("text/css") };
    expect(soleHtmlEntry(m)).toBe("page.html");
  });
  it("returns null for zero or several HTML files", () => {
    expect(soleHtmlEntry({ "a.css": asset("text/css") })).toBeNull();
    expect(soleHtmlEntry({ "a.html": html(), "b.html": html() })).toBeNull();
  });
});

describe("rootEntry", () => {
  it.each(["launch.mp4", "recording.m4a", "brochure.pdf", "photo.jpg", "data.csv"])(
    "keeps the existing root URL when %s gains a chat view",
    (path) => {
      const files = { [path]: asset("application/octet-stream") };
      expect(rootEntry({ ...files, "canvas-view.json": asset("application/json") })).toEqual(
        rootEntry(files),
      );
    },
  );
  it("prefers index.html", () => {
    expect(rootEntry({ "index.html": html(), "other.html": html() })).toEqual({
      path: "index.html",
      reason: "index",
    });
  });
  it("falls back to a single HTML file", () => {
    expect(rootEntry({ "POST-S~3 (1).HTM": html(), "a.css": asset("text/css") })).toEqual({
      path: "POST-S~3 (1).HTM",
      reason: "single",
    });
  });
  it("is ambiguous with several HTML files and no index", () => {
    expect(rootEntry({ "a.html": html(), "b.html": html() })).toEqual({
      path: null,
      reason: "ambiguous",
    });
  });
  it.each([
    "image.jpg",
    "poster.PNG",
    "files/test #1.pdf",
    "a.json",
    "sheet.csv",
    "stuff.zip",
    "brand.woff2",
    "guide.md",
  ])("offers a direct file at the root for %s", (path) => {
    const only = { [path]: asset("text/plain") };
    expect(rootEntry(only)).toEqual({ path, reason: "file" });
    expect(rootEntry({ ...only, "other.jpg": asset("image/jpeg") })).toEqual({
      path: null,
      reason: "none",
    });
  });
  it("is none with no HTML at all", () => {
    expect(rootEntry({ "app.js": asset("text/javascript") })).toEqual({
      path: null,
      reason: "none",
    });
  });
});
