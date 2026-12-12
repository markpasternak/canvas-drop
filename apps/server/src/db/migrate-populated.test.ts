import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@canvas-drop/shared";
import { PGlite } from "@electric-sql/pglite";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { migrate as migrateSqlite } from "drizzle-orm/better-sqlite3/migrator";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { makeDb } from "./factory.js";
import { runMigrations } from "./migrate.js";
import { resolveMigrationsDir } from "./migrations-dir.js";

/**
 * Regression for the production incident where the access-ladder migration (0011)
 * crash-looped the server: a SQLite table-recreation (`DROP TABLE canvases`) on a
 * POPULATED table fails when the connection has foreign_keys ON (our runtime), because
 * DROP does an implicit row-delete that violates child-table FKs. The fix is in
 * factory.ts's migrate() (toggle FK off around the migrator). The normal test harness
 * migrates EMPTY DBs, so it can't catch this — here we migrate a real, populated,
 * pre-0011 database through the actual factory path.
 */
import { beforePins, seedPrePinSqlite, subsetMigrationsBefore } from "./testing-upgrade.js";

const verifyPins = `SELECT d.id as draft,a.role as permission,s.slug as alias,u.handle_hash as handle,p.position as position
 FROM drafts d
 JOIN canvas_allowlist a ON a.canvas_id=d.canvas_id
 JOIN canvas_slug_aliases s ON s.canvas_id=d.canvas_id
 JOIN upload_sessions u ON u.canvas_id=d.canvas_id
 JOIN canvas_pins p ON p.canvas_id=d.canvas_id
 WHERE d.canvas_id='prior'`;
const insertPin =
  "INSERT INTO canvas_pins (canvas_id,user_id,position) VALUES ('prior','old2','rank')";
const saved = {
  draft: "prior-draft",
  permission: "editor",
  alias: "old-name",
  handle: "prior-handle",
  position: "rank",
};
describe("0050 adds personal pins on a populated install", () => {
  it("preserves drafts, grants, aliases and upload sessions on SQLite", () => {
    const raw = new Database(":memory:");
    try {
      seedPrePinSqlite(raw);
      expect(
        raw.prepare("SELECT name FROM sqlite_master WHERE name='canvas_pins'").get(),
      ).toBeUndefined();
      migrateSqlite(drizzleSqlite(raw), { migrationsFolder: resolveMigrationsDir("sqlite") });
      raw.exec(insertPin);
      expect(raw.prepare(verifyPins).get()).toMatchObject(saved);
      expect(() => raw.exec(insertPin)).toThrow();
      expect(raw.pragma("foreign_key_check")).toEqual([]);
    } finally {
      raw.close();
    }
  });
  it("preserves drafts, grants, aliases and upload sessions on Postgres", async () => {
    const pre = subsetMigrationsBefore("0050", "pg");
    const pg = new PGlite();
    try {
      const db = drizzlePglite(pg);
      await migratePglite(db, { migrationsFolder: pre });
      await pg.exec(beforePins);
      expect((await pg.query("SELECT to_regclass('canvas_pins') as pins")).rows).toEqual([
        { pins: null },
      ]);
      await migratePglite(db, { migrationsFolder: resolveMigrationsDir("pg") });
      await pg.exec(insertPin);
      expect((await pg.query(verifyPins)).rows[0]).toMatchObject(saved);
      await expect(pg.exec(insertPin)).rejects.toThrow();
    } finally {
      await pg.close();
      rmSync(pre, { recursive: true, force: true });
    }
  });
});

describe("migrating a populated database (FK-on table-recreation regression)", () => {
  let dbFile: string;
  afterEach(() => {
    // temp files live under the OS temp dir; nothing else to tear down
  });

  it("applies the access-ladder migrations on a populated DB with foreign_keys ON", async () => {
    const workdir = mkdtempSync(join(tmpdir(), "cd-mig-"));
    dbFile = join(workdir, "canvasdrop.db");

    // --- Phase 1: build the pre-0011 schema with real rows (a canvas + a child KV row,
    //     so the 0011 DROP TABLE would do an FK-violating implicit delete). ---
    const pre = subsetMigrationsBefore("0011");
    const seed = new Database(dbFile);
    const seedDb = drizzleSqlite(seed);
    migrateSqlite(seedDb, { migrationsFolder: pre });
    seed.exec(`
      INSERT INTO users (id, provider_sub, email, name, created_at)
        VALUES ('u1','sub-1','u@example.com','U',0);
      INSERT INTO canvases (id, slug, owner_id, api_key_hash, shared, created_at, updated_at)
        VALUES ('c1','slug-1','u1','h1',1,0,0);
      INSERT INTO canvases (id, slug, owner_id, api_key_hash, shared, gallery_listed, created_at, updated_at)
        VALUES ('c-gallery','slug-gallery','u1','h-gallery',1,1,0,0);
      INSERT INTO kv_entries (canvas_id, scope, key, value, updated_by, updated_at)
        VALUES ('c1','shared','k','"v"','u1',0);
    `);
    seed.close();

    // --- Phase 2: the unit under test — the real factory migrate() (FK ON connection)
    //     applies the remaining migrations (0011–) on the populated DB. ---
    const config = loadConfig({ CANVAS_DROP_DB: "sqlite", CANVAS_DROP_SQLITE_PATH: dbFile });
    const client = makeDb(config);
    if (client.dialect !== "sqlite") throw new Error("expected a sqlite client");
    await expect(runMigrations(client)).resolves.toEqual({ repairedPublicationTokens: 0 });

    // Data preserved + shared→access mapped; new table present; integrity intact.
    const access = client.db.all<{ access: string }>(
      sql`SELECT access FROM canvases WHERE id = 'c1'`,
    );
    expect(access[0]?.access).toBe("whole_org"); // shared=1 → whole_org
    const kv = client.db.all(sql`SELECT key FROM kv_entries WHERE canvas_id = 'c1'`);
    expect(kv).toHaveLength(1); // child row survived the canvases rebuild
    client.db.all(sql`SELECT 1 FROM allowed_emails`); // 0016 table exists (no throw)

    // 0026 tenancy (plan 002 U1): the canvases recreate added a nullable org_id that
    // must be NULL for pre-existing rows (the broken drizzle SELECT pulled org_id from
    // the OLD table — this asserts the hand-fix), the org tables exist, and the access
    // CHECK now reserves 'team' while still rejecting bogus rungs.
    const orgScoped = client.db.all<{ org_id: string | null }>(
      sql`SELECT org_id FROM canvases WHERE id = 'c1'`,
    );
    expect(orgScoped[0]?.org_id).toBeNull();
    const discovery = client.db.all<{ discoverability: string }>(
      sql`SELECT discoverability FROM canvases WHERE id = 'c1'`,
    );
    expect(discovery[0]?.discoverability).toBe("link_only");
    const listedDiscovery = client.db.all<{ discoverability: string }>(
      sql`SELECT discoverability FROM canvases WHERE id = 'c-gallery'`,
    );
    expect(listedDiscovery[0]?.discoverability).toBe("listed");
    client.db.all(sql`SELECT 1 FROM orgs`); // table exists (no throw)
    client.db.all(sql`SELECT 1 FROM org_domains`); // table exists (no throw)
    // reserved 'team' value passes the CHECK (decideCanvasAccess rejects it at runtime in P1).
    expect(() =>
      client.db.run(
        sql`INSERT INTO canvases (id, slug, owner_id, api_key_hash, access, created_at, updated_at)
            VALUES ('c2','slug-2','u1','h2','team',0,0)`,
      ),
    ).not.toThrow();
    // a bogus access value is still rejected by the CHECK.
    expect(() =>
      client.db.run(
        sql`INSERT INTO canvases (id, slug, owner_id, api_key_hash, access, created_at, updated_at)
            VALUES ('c3','slug-3','u1','h3','nope',0,0)`,
      ),
    ).toThrow();
    // 0032 discoverability: populated rows are backfilled, and invalid enum values
    // are rejected by the new CHECK constraint.
    expect(() =>
      client.db.run(
        sql`INSERT INTO canvases (id, slug, owner_id, api_key_hash, access, discoverability, created_at, updated_at)
            VALUES ('c4','slug-4','u1','h4','whole_org','broadcast',0,0)`,
      ),
    ).toThrow();

    const violations = client.db.all(sql`PRAGMA foreign_key_check`);
    expect(violations).toHaveLength(0);
    await client.close();
  });
});

describe("0036 canvas_access_roles on a populated database", () => {
  it("existing allowlist rows and team grants read back as viewer after migration", async () => {
    const workdir = mkdtempSync(join(tmpdir(), "cd-mig-roles-"));
    const dbFile = join(workdir, "canvasdrop.db");

    // Phase 1: the pre-0036 schema with a real people-list row and a real team grant.
    const pre = subsetMigrationsBefore("0036");
    const seed = new Database(dbFile);
    migrateSqlite(drizzleSqlite(seed), { migrationsFolder: pre });
    seed.exec(`
      INSERT INTO users (id, provider_sub, email, name, created_at)
        VALUES ('u1','sub-1','u@example.com','U',0), ('u2','sub-2','v@example.com','V',0);
      INSERT INTO canvases (id, slug, owner_id, api_key_hash, created_at, updated_at)
        VALUES ('c1','slug-1','u1','h1',0,0);
      INSERT INTO canvas_allowlist (id, canvas_id, principal_kind, user_id, email, created_at)
        VALUES ('a1','c1','member','u2',NULL,0), ('a2','c1','guest',NULL,'g@partner.com',0);
      INSERT INTO teams (id, org_id, name, slug, created_by, created_at)
        VALUES ('t1',NULL,'Friends','friends','u1',0);
      INSERT INTO canvas_teams (canvas_id, team_id, created_at) VALUES ('c1','t1',0);
    `);
    seed.close();

    // Phase 2: the real factory migrate() applies 0036 onward.
    const config = loadConfig({ CANVAS_DROP_DB: "sqlite", CANVAS_DROP_SQLITE_PATH: dbFile });
    const client = makeDb(config);
    if (client.dialect !== "sqlite") throw new Error("expected a sqlite client");
    await expect(runMigrations(client)).resolves.toEqual({ repairedPublicationTokens: 0 });

    const allowlist = client.db.all<{ id: string; role: string }>(
      sql`SELECT id, role FROM canvas_allowlist ORDER BY id`,
    );
    expect(allowlist).toEqual([
      { id: "a1", role: "viewer" },
      { id: "a2", role: "viewer" },
    ]);
    const grants = client.db.all<{ team_id: string; role: string }>(
      sql`SELECT team_id, role FROM canvas_teams`,
    );
    expect(grants).toEqual([{ team_id: "t1", role: "viewer" }]);
    // The columns are unchecked text (KTD3): 'editor' is writable without a table rebuild.
    expect(() =>
      client.db.run(sql`UPDATE canvas_allowlist SET role = 'editor' WHERE id = 'a1'`),
    ).not.toThrow();
    const violations = client.db.all(sql`PRAGMA foreign_key_check`);
    expect(violations).toHaveLength(0);
    await client.close();
  });
});

describe("0043 deployment coordination on a populated database (AE14)", () => {
  const HEX32 = /^[0-9a-f]{32}$/;

  it("sqlite: existing canvases get distinct publication tokens, versions read back with a null release id, and the boot repair is idempotent", async () => {
    const workdir = mkdtempSync(join(tmpdir(), "cd-mig-0043-"));
    const dbFile = join(workdir, "canvasdrop.db");
    const pre = subsetMigrationsBefore("0043");
    const seed = new Database(dbFile);
    migrateSqlite(drizzleSqlite(seed), { migrationsFolder: pre });
    seed.exec(`
      INSERT INTO users (id, provider_sub, email, name, created_at)
        VALUES ('u1','sub-1','u@example.com','U',0);
      INSERT INTO canvases (id, slug, owner_id, api_key_hash, created_at, updated_at)
        VALUES ('c1','slug-1','u1','h1',0,0), ('c2','slug-2','u1','h2',0,0);
      INSERT INTO versions (id, canvas_id, number, created_by, source, status, created_at)
        VALUES ('v1','c1',1,'u1','api','ready',0);
      UPDATE canvases SET current_version_id = 'v1' WHERE id = 'c1';
    `);
    seed.close();

    const config = loadConfig({ CANVAS_DROP_DB: "sqlite", CANVAS_DROP_SQLITE_PATH: dbFile });
    const client = makeDb(config);
    if (client.dialect !== "sqlite") throw new Error("expected a sqlite client");
    await expect(runMigrations(client)).resolves.toEqual({ repairedPublicationTokens: 0 });

    const tokens = client.db.all<{ id: string; publication_token: string }>(
      sql`SELECT id, publication_token FROM canvases ORDER BY id`,
    );
    expect(tokens).toHaveLength(2);
    for (const row of tokens) expect(row.publication_token).toMatch(HEX32);
    expect(new Set(tokens.map((r) => r.publication_token)).size).toBe(2);
    const rel = client.db.all<{ release_id: string | null }>(
      sql`SELECT release_id FROM versions WHERE id = 'v1'`,
    );
    expect(rel[0]?.release_id).toBeNull();

    // Rows written by any other path (a restored older backup) hold the empty default
    // until the next boot; runMigrations repairs them and is a no-op otherwise.
    client.db.run(sql`UPDATE canvases SET publication_token = '' WHERE id = 'c2'`);
    await runMigrations(client);
    const repaired = client.db.all<{ publication_token: string }>(
      sql`SELECT publication_token FROM canvases WHERE id = 'c2'`,
    );
    expect(repaired[0]?.publication_token).toMatch(HEX32);
    expect(repaired[0]?.publication_token).not.toBe(tokens[1]?.publication_token);
    expect(client.db.all(sql`PRAGMA foreign_key_check`)).toHaveLength(0);
    await client.close();
  });

  it("postgres (pglite): the same backfill on a database first migrated to 0042", async () => {
    const pre = subsetMigrationsBefore("0043", "pg");
    const pglite = new PGlite();
    const db = drizzlePglite(pglite);
    await migratePglite(db, { migrationsFolder: pre });
    await db.execute(
      sql`INSERT INTO users (id, provider_sub, email, name, created_at) VALUES ('u1','sub-1','u@example.com','U',0)`,
    );
    await db.execute(
      sql`INSERT INTO canvases (id, slug, owner_id, api_key_hash, created_at, updated_at)
          VALUES ('c1','slug-1','u1','h1',0,0), ('c2','slug-2','u1','h2',0,0)`,
    );
    await db.execute(
      sql`INSERT INTO versions (id, canvas_id, number, created_by, source, status, created_at)
          VALUES ('v1','c1',1,'u1','api','ready',0)`,
    );
    await migratePglite(db, { migrationsFolder: resolveMigrationsDir("pg") });

    const tokens = (await db.execute(sql`SELECT id, publication_token FROM canvases ORDER BY id`))
      .rows as Array<{ id: string; publication_token: string }>;
    expect(tokens).toHaveLength(2);
    for (const row of tokens) expect(row.publication_token).toMatch(HEX32);
    expect(new Set(tokens.map((r) => r.publication_token)).size).toBe(2);
    const rel = (await db.execute(sql`SELECT release_id FROM versions WHERE id = 'v1'`))
      .rows as Array<{ release_id: string | null }>;
    expect(rel[0]?.release_id).toBeNull();
    await pglite.close();
  });
});
