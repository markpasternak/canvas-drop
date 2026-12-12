import { pgSchema, sqliteSchema } from "@canvas-drop/shared/db";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DbClient } from "../factory.js";
import { DIALECTS, makeTestDb } from "../testing.js";
import { canvasesRepository } from "./canvases.js";
import { seedListed, seedUser } from "./gallery-test-helpers.js";
import { orgsRepository } from "./orgs.js";
import { usersRepository } from "./users.js";

const NOW = 1_000_000;

/** Set a canvas's org_id + access directly (the cutover/settings paths aren't under test
 *  here — we just need rows in known tenancy states). */
async function setTenancy(
  client: DbClient,
  id: string,
  patch: { orgId?: string | null; access?: string },
) {
  // biome-ignore lint/suspicious/noExplicitAny: dual-dialect test seam
  const db = client.db as any;
  const t = client.dialect === "sqlite" ? sqliteSchema.canvases : pgSchema.canvases;
  await db.update(t).set(patch).where(eq(t.id, id));
}

async function setDiscoverability(client: DbClient, id: string, discoverability: string) {
  // biome-ignore lint/suspicious/noExplicitAny: dual-dialect test seam
  const db = client.db as any;
  const t = client.dialect === "sqlite" ? sqliteSchema.canvases : pgSchema.canvases;
  await db.update(t).set({ discoverability }).where(eq(t.id, id));
}

describe.each(DIALECTS)("gallery org-scope (plan 002 U5) [%s]", (dialect) => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  /** Two real orgs, a public_link template (org_id null) + a whole_org template homed in
   *  org A, with DISTINCT tags so facet-scoping is observable. */
  async function seedOrgAndPublic() {
    client = await makeTestDb(dialect);
    const orgs = orgsRepository(client);
    const orgA = await orgs.ensureOrg({ name: "A", slug: "a", domains: ["a.example"] });
    const orgB = await orgs.ensureOrg({ name: "B", slug: "b", domains: ["b.example"] });
    const owner = await seedUser(client, "owner");
    const orgCanvas = await seedListed(client, owner.id, {
      galleryTemplatable: true,
      tags: ["org-only"],
    });
    await setTenancy(client, orgCanvas, { orgId: orgA.id, access: "whole_org" });
    const publicCanvas = await seedListed(client, owner.id, {
      galleryTemplatable: true,
      tags: ["public-tag"],
    });
    await setTenancy(client, publicCanvas, { orgId: null, access: "public_link" });
    return {
      repo: canvasesRepository(client),
      orgCanvas,
      publicCanvas,
      a: new Set([orgA.id]),
      b: new Set([orgB.id]),
    };
  }

  it("gates even a stale public row on both effective switches while preserving direct access", async () => {
    const { repo, publicCanvas, b } = await seedOrgAndPublic();
    const viewer = await seedUser(client, "outsider");
    const scope = { viewerId: viewer.id, viewerOrgIds: b, tenancyActive: true };
    const options = { limit: 10, offset: 0, now: NOW };
    const blocked = async (publicLinksEnabled: boolean) => {
      const active = { ...scope, publicLinksEnabled };
      expect((await repo.searchAccessible(active, options)).total).toBe(0);
      expect((await repo.searchAccessible(active, { ...options, ids: [publicCanvas] })).total).toBe(
        0,
      );
      expect(await repo.findCloneableTemplate(publicCanvas, NOW, active)).toBeNull();
      expect((await repo.listGallery({ ...options, scope: active })).total).toBe(0);
      expect((await repo.listGalleryFacets(NOW, active)).owners).toHaveLength(0);
    };
    expect((await repo.searchAccessible(scope, options)).total).toBe(1);
    await blocked(false);
    const row = await repo.findById(publicCanvas);
    if (!row) throw new Error("Missing public fixture");
    await usersRepository(client).setPublishPublic(row.ownerId, false);
    await blocked(true);
    await repo.addAllowlistEntry({
      canvasId: publicCanvas,
      principalKind: "member",
      userId: viewer.id,
    });
    expect(
      (await repo.searchAccessible({ ...scope, publicLinksEnabled: false }, options)).items,
    ).toMatchObject([{ relationship: "direct", template: 0 }]);
  });
  it("uses two statements for an overlapping search page and applies tenancy before paging", async () => {
    const { repo, orgCanvas, publicCanvas, a, b } = await seedOrgAndPublic();
    const me = await seedUser(client, "maker"),
      peer = await seedUser(client, "stranger");
    const scope = { viewerId: me.id, viewerOrgIds: a, tenancyActive: true };
    const options = { q: "workshop", now: NOW, limit: 2, offset: 0 };
    for (const id of [orgCanvas, publicCanvas])
      await repo.updateSettings(id, { title: "Workshop" });
    const direct = await repo.addAllowlistEntry({
      canvasId: orgCanvas,
      userId: me.id,
      principalKind: "member",
      role: "editor",
    });
    const created = [];
    for (let i = 0; i < 5; i++) {
      const id = await seedListed(client, me.id, {
        title: "Workshop",
        access: "private",
        galleryListed: false,
      });
      created.push(id);
    }
    const hidden = await seedListed(client, peer.id, {
      title: "Workshop",
      galleryListed: false,
      access: "private",
    });
    await setTenancy(client, hidden, { orgId: [...b][0] });
    const outsider = await seedListed(client, peer.id, { title: "Workshop", galleryListed: true });
    await setTenancy(client, outsider, { orgId: [...b][0] });
    const session = (
      client.db as unknown as { session: { prepareQuery: (...args: unknown[]) => unknown } }
    ).session;
    const spy = vi.spyOn(session, "prepareQuery");
    try {
      const first = await repo.searchAccessible(scope, options);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(first.total).toBe(7);
      const all = [...first.items];
      for (const offset of [2, 4, 6])
        all.push(...(await repo.searchAccessible(scope, { ...options, offset })).items);
      expect(new Set(all.map((row) => row.canvas.id))).toEqual(
        new Set([...created, orgCanvas, publicCanvas]),
      );
      expect(all).toHaveLength(7);
      expect(all.find((row) => row.canvas.id === orgCanvas)?.relationship).toBe("editor");
      expect(all.find((row) => row.canvas.id === publicCanvas)).toMatchObject({
        relationship: "gallery",
        template: 1,
      });
      expect(
        (await repo.searchAccessible(scope, { ...options, q: "public-tag" })).items.map(
          (row) => row.canvas.id,
        ),
      ).toEqual([publicCanvas]);
      // Losing the organization drops management. The direct grant still gives viewer access.
      const downgraded = await repo.searchAccessible(
        { ...scope, viewerOrgIds: new Set() },
        { ...options, limit: 10 },
      );
      expect(downgraded.items.find((row) => row.canvas.id === orgCanvas)?.relationship).toBe(
        "direct",
      );
      await repo.removeAllowlistEntry(orgCanvas, direct.id);
      expect(
        (await repo.searchAccessible({ ...scope, viewerOrgIds: new Set() }, options)).total,
      ).toBe(6);
    } finally {
      spy.mockRestore();
    }
  });

  it("active tenancy: a member of org A sees both the org template and the public one", async () => {
    const { repo, orgCanvas, publicCanvas, a } = await seedOrgAndPublic();
    const { items } = await repo.listGallery({
      now: NOW,
      scope: { tenancyActive: true, viewerOrgIds: a },
      limit: 24,
      offset: 0,
    });
    expect(new Set(items.map((i) => i.canvas.id))).toEqual(new Set([orgCanvas, publicCanvas]));
  });

  it("active tenancy: a member of a DIFFERENT org B sees ZERO org-A canvases (only public)", async () => {
    const { repo, publicCanvas, b } = await seedOrgAndPublic();
    const { items } = await repo.listGallery({
      now: NOW,
      scope: { tenancyActive: true, viewerOrgIds: b },
      limit: 24,
      offset: 0,
    });
    expect(items.map((i) => i.canvas.id)).toEqual([publicCanvas]);
  });

  it("active tenancy: a guest/personal viewer (∅) sees only public_link, never an org gallery", async () => {
    const { repo, publicCanvas } = await seedOrgAndPublic();
    const { items } = await repo.listGallery({
      now: NOW,
      scope: { tenancyActive: true, viewerOrgIds: new Set() },
      limit: 24,
      offset: 0,
    });
    expect(items.map((i) => i.canvas.id)).toEqual([publicCanvas]);
  });

  it("inert tenancy (no scope): both are visible — legacy org-agnostic gallery", async () => {
    const { repo, orgCanvas, publicCanvas } = await seedOrgAndPublic();
    const { items } = await repo.listGallery({ now: NOW, limit: 24, offset: 0 });
    expect(new Set(items.map((i) => i.canvas.id))).toEqual(new Set([orgCanvas, publicCanvas]));
  });

  it("facets honor the same scope — a member of B never sees the org-A template's tag", async () => {
    const { repo, a, b } = await seedOrgAndPublic();
    const aFacets = await repo.listGalleryFacets(NOW, { tenancyActive: true, viewerOrgIds: a });
    const bFacets = await repo.listGalleryFacets(NOW, { tenancyActive: true, viewerOrgIds: b });
    expect(aFacets.tags).toEqual(expect.arrayContaining(["org-only", "public-tag"]));
    expect(bFacets.tags).toContain("public-tag");
    expect(bFacets.tags).not.toContain("org-only");
  });

  it("clone eligibility: an org-A template is NOT cloneable by a member of org B (404 seam)", async () => {
    const { repo, orgCanvas, publicCanvas, b } = await seedOrgAndPublic();
    const bScope = { tenancyActive: true, viewerOrgIds: b };
    expect(await repo.findCloneableTemplate(orgCanvas, NOW, bScope)).toBeNull();
    // …but the personal public_link template (org_id null) stays cloneable.
    expect((await repo.findCloneableTemplate(publicCanvas, NOW, bScope))?.id).toBe(publicCanvas);
  });

  it("clone eligibility: a guest (∅) cannot clone an org template", async () => {
    const { repo, orgCanvas } = await seedOrgAndPublic();
    expect(
      await repo.findCloneableTemplate(orgCanvas, NOW, {
        tenancyActive: true,
        viewerOrgIds: new Set(),
      }),
    ).toBeNull();
  });

  it("listed Whole-org gallery rows disappear when switched to link-only discovery", async () => {
    const { repo, orgCanvas, publicCanvas, a } = await seedOrgAndPublic();
    await setDiscoverability(client, orgCanvas, "link_only");
    const scope = { tenancyActive: true, viewerOrgIds: a };

    const { items } = await repo.listGallery({ now: NOW, scope, limit: 24, offset: 0 });
    expect(items.map((i) => i.canvas.id)).toEqual([publicCanvas]);

    const facets = await repo.listGalleryFacets(NOW, scope);
    expect(facets.tags).toContain("public-tag");
    expect(facets.tags).not.toContain("org-only");
    expect(await repo.findCloneableTemplate(orgCanvas, NOW, scope)).toBeNull();
  });
});
