import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { migrate as migrateSqlite } from "drizzle-orm/better-sqlite3/migrator";
import { resolveMigrationsDir } from "./migrations-dir.js";

interface JournalEntry {
  idx: number;
  tag: string;
}

/** Build a temp migrations folder containing only the migrations BEFORE `cutoffTag`. */
export function subsetMigrationsBefore(
  cutoffPrefix: string,
  dialect: "sqlite" | "pg" = "sqlite",
): string {
  const src = resolveMigrationsDir(dialect);
  const journal = JSON.parse(readFileSync(join(src, "meta", "_journal.json"), "utf8")) as {
    version: string;
    dialect: string;
    entries: JournalEntry[];
  };
  // Keep only entries strictly BEFORE the cutoff (by journal order), so phase 1 lands
  // exactly on the pre-cutoff schema and phase 2 applies the cutoff migration onward.
  const cut = journal.entries.findIndex((e) => e.tag.startsWith(cutoffPrefix));
  const kept = cut === -1 ? journal.entries : journal.entries.slice(0, cut);
  const dest = mkdtempSync(join(tmpdir(), "cd-premig-"));
  mkdirSync(join(dest, "meta"), { recursive: true });
  for (const e of kept) copyFileSync(join(src, `${e.tag}.sql`), join(dest, `${e.tag}.sql`));
  writeFileSync(join(dest, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: kept }));
  return dest;
}

/** Synthetic data from the release before private pins. Never run on an instance. */
export const beforePins = `
INSERT INTO users (id,provider_sub,email,name,created_at) VALUES ('old1','old-sub1','one@prior.test','One',1),('old2','old-sub2','two@prior.test','Two',2);
INSERT INTO canvases (id,slug,owner_id,api_key_hash,created_at,updated_at,publication_token) VALUES ('prior','prior-canvas','old1','example-hash',3,4,'12345678901234567890123456789012');
INSERT INTO drafts (id,canvas_id,manifest,created_at,updated_at) VALUES ('prior-draft','prior','{}',5,6);
INSERT INTO canvas_allowlist (id,canvas_id,principal_kind,user_id,role,created_at) VALUES ('prior-grant','prior','member','old2','editor',7);
INSERT INTO canvas_slug_aliases (id,canvas_id,slug,created_by,created_at) VALUES ('prior-alias','prior','old-name','old1',8);
INSERT INTO upload_sessions (id,canvas_id,owner_id,handle_hash,manifest,staged_hashes,expires_at,created_at) VALUES ('prior-upload','prior','old1','prior-handle','{}','[]',4102444800000,9);
`;

export function seedPrePinSqlite(raw: Database.Database) {
  const pre = subsetMigrationsBefore("0050");
  try {
    raw.pragma("foreign_keys = ON");
    migrateSqlite(drizzleSqlite(raw), { migrationsFolder: pre });
    raw.exec(beforePins);
  } finally {
    rmSync(pre, { recursive: true, force: true });
  }
}
