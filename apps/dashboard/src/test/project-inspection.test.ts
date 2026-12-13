import { describe, expect, it } from "vitest";
import {
  checkLocalReferences,
  checkPaths,
  inspectProject,
  scanProject,
} from "../lib/project-inspection.js";

describe("static project preflight", () => {
  const file = (path: string) => ({ path, body: new Blob(["xx"]) });
  it("keeps a standalone movie as the primary file beside its chat view", () => {
    expect(inspectProject([file("canvas-view.json"), file("demo.mp4")], "").media?.path).toBe(
      "demo.mp4",
    );
    expect(inspectProject([file("notes.json"), file("demo.mp4")], "").media).toBeUndefined();
  });
  const limits = { maxFileBytes: 3, maxCanvasBytes: 5, maxFiles: 3 };
  it("catches duplicate normalized paths and instance limits before creating", () => {
    expect(() => checkPaths([file("a/./b"), file("a\\b")], limits)).toThrow(/resolve/);
    expect(() => checkPaths([file("a")], { ...limits, maxFileBytes: 1 })).toThrow(/file limit/);
    expect(() => checkPaths([file("a"), file("b")], { ...limits, maxFiles: 1 })).toThrow(/at most/);
    expect(() => checkPaths([file("a"), file("b"), file("c")], limits)).toThrow(/exceeds/);
    expect(() => checkPaths([file("../a")], limits)).toThrow(/leaves/);
  });
  it("offers a built folder explicitly and never guesses between two pages", () => {
    const files = ["package.json", "src/a.ts", "dist/index.html", "dist/app.js", "demo.htm"].map(
      file,
    );
    expect(inspectProject(files, "")).toMatchObject({
      source: true,
      entry: undefined,
      choices: ["dist/"],
    });
    expect(inspectProject(files, "dist/")).toMatchObject({
      source: false,
      entry: "index.html",
      total: 4,
    });
    expect(inspectProject([file("a.png")], "").entry).toBeUndefined();
  });
  it("resolves relative links in a sole nested home page from the served root", async () => {
    const files = [
      { path: "dist/index.html", body: new Blob(['<script src="bundle.js"></script>']) },
      file("dist/bundle.js"),
    ];
    expect((await scanProject(files, true)).join(" ")).toContain("bundle.js");
    expect(await scanProject(inspectProject(files, "dist/").files, true)).toEqual([]);
  });
  it("checks paths without running code, including relative URLs, case and path mode", () => {
    const issues = checkLocalReferences(
      "pages/index.html",
      '<script src="../a.js"></script><img src="b.svg?x"><a href="/abc"><link href="https://invalid"><img src="data:x"><style>p{background:url(../missing.png)}</style>',
      new Set(["a.js", "pages/B.svg"]),
      true,
    );
    expect(issues).toHaveLength(3);
    expect(issues.join(" ")).toMatch(/B.svg.*host root.*missing.png/);
  });
});
