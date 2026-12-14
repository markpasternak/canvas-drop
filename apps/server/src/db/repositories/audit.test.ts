import { afterEach, describe, expect, it } from "vitest";
import type { DbClient } from "../factory.js";
import { DIALECTS, makeTestDb } from "../testing.js";
import { auditRepository } from "./audit.js";

describe.each(DIALECTS)("auditRepository [%s]", (dialect) => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  it("append persists all fields and recent returns them", async () => {
    client = await makeTestDb(dialect);
    const repo = auditRepository(client);
    await repo.append({
      actorId: "actor-1",
      action: "canvas.publish",
      targetType: "canvas",
      targetId: "canvas-1",
      meta: { from: "draft" },
      ip: "203.0.113.7",
    });
    const rows = await repo.recent();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: "actor-1",
      action: "canvas.publish",
      targetType: "canvas",
      targetId: "canvas-1",
      meta: { from: "draft" },
      ip: "203.0.113.7",
    });
    expect(typeof rows[0]?.createdAt).toBe("number");
  });

  it("keeps denied sign-ins queryable and counts filtered rows without display joins", async () => {
    client = await makeTestDb(dialect);
    const repo = auditRepository(client);
    await repo.append({ action: "auth_denied" });
    await repo.append({ action: "deploy", actorId: "gone", targetId: "old", targetType: "canvas" });
    const query = { actions: ["deploy"], offset: 0, limit: 1 };
    expect((await repo.listFiltered(query)).total).toBe(1);
    expect((await repo.listFiltered({ ...query, actor: "gone" })).total).toBe(1);
    expect((await repo.listFiltered({ ...query, q: "old" })).total).toBe(1);
    expect((await repo.listFiltered({ ...query, actions: ["deploy", "auth_denied"] })).total).toBe(
      2,
    );
    expect((await repo.listFiltered({ ...query, actions: ["auth_denied"] })).items[0]?.action).toBe(
      "auth_denied",
    );
  });

  it("append tolerates omitted optional fields (nulls persisted)", async () => {
    client = await makeTestDb(dialect);
    const repo = auditRepository(client);
    await repo.append({ action: "system.boot" });
    const rows = await repo.recent();
    expect(rows[0]).toMatchObject({
      action: "system.boot",
      actorId: null,
      targetType: null,
      targetId: null,
      meta: null,
      ip: null,
    });
  });

  it("recent returns newest-first and respects the limit", async () => {
    client = await makeTestDb(dialect);
    const repo = auditRepository(client);
    for (let i = 0; i < 5; i++) await repo.append({ action: `action.${i}` });

    const all = await repo.recent();
    expect(all).toHaveLength(5);
    // createdAt is non-increasing (newest-first). Same-millisecond ties are
    // allowed, so we assert monotonicity rather than a strict permutation.
    const createdAts = all.map((r) => r.createdAt);
    for (let i = 1; i < createdAts.length; i++) {
      expect(createdAts[i] ?? 0).toBeLessThanOrEqual(createdAts[i - 1] ?? 0);
    }

    const limited = await repo.recent(2);
    expect(limited).toHaveLength(2);
    // The limited window is the two with the largest createdAt.
    const maxCreated = Math.max(...createdAts);
    expect(limited[0]?.createdAt).toBe(maxCreated);
  });

  it("pruneBefore deletes only rows older than the cutoff", async () => {
    client = await makeTestDb(dialect);
    const repo = auditRepository(client);
    await repo.append({ action: "old.event" });
    // Cutoff just ahead of the first append; a second append lands after it.
    const cutoff = Date.now() + 1;
    // Busy-wait a hair so the second row's createdAt is strictly >= cutoff.
    while (Date.now() < cutoff) {
      /* spin to advance the clock past the cutoff */
    }
    await repo.append({ action: "new.event" });

    const removed = await repo.pruneBefore(cutoff);
    expect(removed).toBe(1);
    const rows = await repo.recent();
    expect(rows.map((r) => r.action)).toEqual(["new.event"]);
  });

  it("limits connection history to exact profiles and their grants before pagination", async () => {
    client = await makeTestDb(dialect);
    const repo = auditRepository(client);
    for (const id of ["one", "one-more"]) {
      await repo.append({
        action: "connection_profile_update",
        targetType: "connection_profile",
        targetId: id,
      });
      await repo.append({
        action: "connection_grant_attach",
        targetType: "canvas",
        targetId: "board",
        meta: { connectionId: id },
      });
    }
    await repo.append({
      action: "deploy",
      targetType: "canvas",
      targetId: "one",
      meta: { connectionId: "one" },
    });
    await repo.append({
      action: "connection_public_policy_update",
      targetType: "canvas",
      targetId: "board",
      meta: { connectionId: "one", key: "prices", publicPolicy: { paths: ["/private"] } },
    });
    const query = {
      actions: [
        "connection_public_policy_update",
        "connection_profile_update",
        "connection_grant_attach",
        "deploy",
      ],
      connectionId: "one",
      offset: 0,
      limit: 1,
    };
    const result = await repo.listFiltered(query);
    expect(result.total).toBe(3);
    expect(result.items).toHaveLength(1);
    expect((await repo.listFiltered({ ...query, canvasId: "board" })).total).toBe(2);
    const { listAdminActivity } = await import("../../admin/activity.js");
    const page = await listAdminActivity(repo, { connectionId: "one", limit: 10, offset: 0 });
    expect(
      page.events.find((e) => e.action === "connection_public_policy_update")?.details,
    ).toEqual({ connectionId: "one", key: "prices" });
  });

  it("filters administrative history before stable pagination and counts", async () => {
    client = await makeTestDb(dialect);
    const repo = auditRepository(client);
    for (let i = 0; i < 4; i++)
      await repo.append({
        actorId: "admin-1",
        action: "canvas_disable",
        targetType: "canvas",
        targetId: "canvas-1",
        meta: { reason: `reason ${i}` },
      });
    await repo.append({
      actorId: "admin-2",
      action: "canvas_disable",
      targetType: "canvas",
      targetId: "canvas-2",
    });
    await repo.append({
      actorId: "admin-1",
      action: "auth_denied",
      targetType: "canvas",
      targetId: "canvas-1",
    });
    const filter = {
      actions: ["canvas_disable"],
      actor: "admin-1",
      canvasId: "canvas-1",
      limit: 2,
      since: 0,
      until: Date.now() + 1_000,
    };
    const first = await repo.listFiltered({ ...filter, offset: 0 });
    const second = await repo.listFiltered({ ...filter, offset: 2 });
    expect(first.total).toBe(4);
    expect(second.total).toBe(4);
    expect(new Set([...first.items, ...second.items].map((r) => r.id)).size).toBe(4);
    expect(first.items.every((r) => r.action === "canvas_disable" && r.actorId === "admin-1")).toBe(
      true,
    );
    expect((await repo.listFiltered({ ...filter, offset: 0, until: 1 })).total).toBe(0);
    expect((await repo.listFiltered({ ...filter, offset: 0, actions: [] })).total).toBe(0);
  });
});
