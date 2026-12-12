import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it } from "vitest";

// This is a local SQLite-only launcher fixture. Do not inherit shell or .env
// credentials, paths, or database settings from a developer running the suite.
it("seeds working examples just once, without changing settings or scheduling screenshots", () => {
  const dir = mkdtempSync(join(tmpdir(), "canvas-examples-"));
  const dbPath = join(dir, "test.db");
  const storage = join(dir, "storage");
  const seed = (limits: Record<string, string> = {}) =>
    execFileSync(
      process.execPath,
      ["--import", "tsx", "scripts/seed-demo-apps.ts", "--first-run"],
      {
        cwd: new URL("../../", import.meta.url),
        env: { ...limits, CANVAS_DROP_SQLITE_PATH: dbPath, CANVAS_DROP_STORAGE_PATH: storage },
        encoding: "utf8",
      },
    );
  try {
    expect(seed({ CANVAS_DROP_MAX_FILE_BYTES: "1024" })).toContain("exceed configured limits");
    expect(seed()).toContain("Seeded 3 working examples");
    expect(seed()).toContain("already populated");
    const db = new Database(dbPath, { readonly: true });
    try {
      const versions = db
        .prepare(
          "SELECT c.id, v.manifest FROM canvases c JOIN versions v ON v.id = c.current_version_id WHERE v.status = 'ready'",
        )
        .all() as Array<{ id: string; manifest: string }>;
      expect(versions).toHaveLength(3);
      for (const { id, manifest } of versions) {
        const hash = JSON.parse(manifest)["index.html"].hash;
        const body = readFileSync(join(storage, "canvases", id, "blobs", hash), "utf8");
        expect(body).toContain("<h1");
      }
      expect(db.prepare("SELECT * FROM settings").all()).toHaveLength(0);
      expect(db.prepare("SELECT * FROM screenshot_jobs").all()).toHaveLength(0);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
