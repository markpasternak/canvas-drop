import { type Config, loadConfig } from "@canvas-drop/shared";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { materializePendingInvitations } from "../auth/invitations.js";
import type { DbClient } from "../db/factory.js";
import { canvasesRepository } from "../db/repositories/canvases.js";
import { invitationsRepository } from "../db/repositories/invitations.js";
import { orgMembersRepository } from "../db/repositories/org-members.js";
import { orgsRepository } from "../db/repositories/orgs.js";
import { teamsRepository } from "../db/repositories/teams.js";
import { usersRepository } from "../db/repositories/users.js";
import { DIALECTS, makeTestDb } from "../db/testing.js";
import type { AppEnv } from "../http/types.js";
import { peopleRoutes } from "./people.js";

const config: Config = loadConfig({
  CANVAS_DROP_AUTH_MODE: "dev",
  CANVAS_DROP_ORG_NAME: "Acme",
});

async function jsonOf<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function appFor(
  client: DbClient,
  actor: { id: string; email: string; name: string; isAdmin: boolean },
  orgIds: Set<string>,
  cfg = config,
) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("user", { ...actor, canPublishPublic: true } as never);
    c.set("orgIds", orgIds);
    await next();
  });
  app.route(
    "/api/people",
    peopleRoutes({
      config: cfg,
      canvases: canvasesRepository(client),
      teams: teamsRepository(client),
      users: usersRepository(client),
      orgMembers: orgMembersRepository(client),
    }),
  );
  return app;
}

async function user(client: DbClient, email: string, name = email) {
  return usersRepository(client).upsert({ providerSub: email, email, name, isAdmin: false });
}

describe("peopleRoutes", () => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  it("searches eligible org members for an owned canvas and hides existing grants", async () => {
    client = await makeTestDb("sqlite");
    const org = await orgsRepository(client).ensureOrg({
      name: "Acme",
      slug: "acme",
      domains: ["example.com"],
    });
    const orgMembers = orgMembersRepository(client);
    const owner = await user(client, "owner@example.com", "Owner");
    const colleague = await user(client, "colleague@example.com", "Colleague");
    const alreadyAdded = await user(client, "added@example.com", "Already Added");
    await user(client, "outsider@example.com", "Outsider");
    for (const u of [owner, colleague, alreadyAdded]) {
      await orgMembers.upsertDomainMember(org.id, u.id);
    }
    const canvases = canvasesRepository(client);
    const canvas = await canvases.create({
      ownerId: owner.id,
      slug: "team-canvas",
      apiKeyHash: "hash",
      orgId: org.id,
    });
    await canvases.addAllowlistEntry({
      canvasId: canvas.id,
      principalKind: "member",
      userId: alreadyAdded.id,
    });

    const res = await appFor(client, owner, new Set([org.id])).request(
      `/api/people/search?context=canvas&canvasId=${canvas.id}&q=example`,
    );
    expect(res.status).toBe(200);
    const body = await jsonOf<{ people: Array<{ email: string }> }>(res);
    expect(body.people.map((p) => p.email)).toEqual(["colleague@example.com"]);

    const other = await user(client, "other@example.com", "Other");
    await orgMembers.upsertDomainMember(org.id, other.id);
    const denied = await appFor(client, other, new Set([org.id])).request(
      `/api/people/search?context=canvas&canvasId=${canvas.id}&q=colleague`,
    );
    expect(denied.status).toBe(404);
  });

  it("searches org team members and returns no autocomplete for personal teams", async () => {
    client = await makeTestDb("sqlite");
    const org = await orgsRepository(client).ensureOrg({
      name: "Acme",
      slug: "acme",
      domains: ["example.com"],
    });
    const orgMembers = orgMembersRepository(client);
    const teams = teamsRepository(client);
    const owner = await user(client, "owner@example.com", "Owner");
    const colleague = await user(client, "colleague@example.com", "Colleague");
    const alreadyAdded = await user(client, "added@example.com", "Already Added");
    await user(client, "outsider@example.com", "Outsider");
    for (const u of [owner, colleague, alreadyAdded]) {
      await orgMembers.upsertDomainMember(org.id, u.id);
    }
    const team = await teams.create({ orgId: org.id, name: "Design", createdBy: owner.id });
    await teams.addMember(team.id, alreadyAdded.id);

    const res = await appFor(client, owner, new Set([org.id])).request(
      `/api/people/search?context=team&teamId=${team.id}&q=example`,
    );
    expect(res.status).toBe(200);
    expect(
      (await jsonOf<{ people: Array<{ email: string }> }>(res)).people.map((p) => p.email),
    ).toEqual(["colleague@example.com"]);

    const personal = await teams.create({ orgId: null, name: "Friends", createdBy: owner.id });
    const personalRes = await appFor(client, owner, new Set([org.id])).request(
      `/api/people/search?context=team&teamId=${personal.id}&q=example`,
    );
    expect(personalRes.status).toBe(200);
    expect((await jsonOf<{ people: unknown[] }>(personalRes)).people).toHaveLength(0);
  });

  describe.each(DIALECTS)("personal shares with organizations [%s]", (dialect) => {
    it("only suggests the caller's live direct recipients, even for an editor or admin", async () => {
      client = await makeTestDb(dialect);
      const canvases = canvasesRepository(client);
      const org = await orgsRepository(client).ensureOrg({
        name: "Example",
        slug: "example",
        domains: ["example.com"],
      });
      const owner = await user(client, "owner@example.com");
      const editor = await user(client, "editor@example.com");
      const friend = await user(client, "friend@outside.test", "Jo Lake");
      const other = await user(client, "other@outside.test");
      const blocked = await user(client, "blocked@outside.test");
      await usersRepository(client).setBlocked(blocked.id, true);
      const create = async (slug: string, ownerId = owner.id, orgId: string | null = null) => {
        const cv = await canvases.create({ ownerId, slug, orgId, apiKeyHash: slug });
        await canvases.setCurrentVersion(cv.id, "live");
        return cv.id;
      };
      const share = (canvasId: string, userId: string, role: "editor" | "viewer" = "viewer") =>
        canvases.addAllowlistEntry({ canvasId, userId, principalKind: "member", role });
      const target = await create("target");
      await share(target, editor.id, "editor");
      const search = async (actor: typeof owner, q = "@") => {
        const res = await appFor(client, actor, new Set([org.id])).request(
          `/api/people/search?context=canvas&canvasId=${target}&q=${encodeURIComponent(q)}`,
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("Cache-Control")).toBe("private, no-store");
        return (await jsonOf<{ people: Array<{ email: string }> }>(res)).people.map((p) => p.email);
      };
      await share(await create("work", owner.id, org.id), other.id);
      const editorsCanvas = await create("editors", editor.id);
      await share(editorsCanvas, owner.id);
      await share(editorsCanvas, other.id);
      const personal = await create("personal");
      await share(personal, editor.id);
      await share(personal, blocked.id);
      await share(personal, owner.id);
      expect(await search({ ...owner, isAdmin: true })).toEqual([]);
      expect(await search(editor)).toEqual([other.email]);
      await share(personal, friend.id);
      const duplicate = await create("another");
      const row = await share(duplicate, friend.id);
      expect(await search(owner)).toEqual([friend.email]);
      expect(await search(owner, "jO La")).toEqual([friend.email]);
      expect(await search(owner, "%")).toEqual([]);
      expect(await search(editor)).toEqual([other.email]);
      await canvases.updateSettings(personal, { sharedExpiresAt: Date.now() - 1 });
      await canvases.removeAllowlistEntry(duplicate, row.id);
      expect(await search(owner)).toEqual([]);
      await share(duplicate, friend.id);
      await canvases.setStatus(duplicate, "archived");
      expect(await search(owner)).toEqual([]);
    });

    it("suggests a new address only after the verified login claims its grant", async () => {
      client = await makeTestDb(dialect);
      const owner = await user(client, "owner@personal.test");
      const canvases = canvasesRepository(client);
      const source = await canvases.create({ ownerId: owner.id, slug: "source", apiKeyHash: "h" });
      const target = await canvases.create({
        ownerId: owner.id,
        slug: "target",
        apiKeyHash: "target",
      });
      await canvases.setCurrentVersion(source.id, "live");
      const invitations = invitationsRepository(client);
      const email = "new@personal.test";
      await invitations.record({
        email,
        target: { type: "canvas", id: source.id },
        invitedBy: owner.id,
      });
      const app = appFor(client, owner, new Set());
      const search = async () =>
        (await app.request(`/api/people/search?context=canvas&canvasId=${target.id}&q=new`)).json();
      expect(await search()).toEqual({ people: [] });
      await materializePendingInvitations(
        { invitations },
        await user(client, "newer@personal.test"),
      );
      expect(await search()).toEqual({ people: [] });
      const recipient = await user(client, email, "New recipient");
      await materializePendingInvitations({ invitations }, recipient);
      expect(await search()).toEqual({
        people: [{ id: recipient.id, email, name: recipient.name }],
      });
      await canvases.addAllowlistEntry({
        canvasId: target.id,
        principalKind: "member",
        userId: recipient.id,
      });
      expect(await search()).toEqual({ people: [] });
    });
  });

  it("searches all signed-in users for a personal canvas while tenancy is inert", async () => {
    client = await makeTestDb("sqlite");
    const inertConfig = loadConfig({ CANVAS_DROP_AUTH_MODE: "dev" });
    const owner = await user(client, "owner@example.com", "Owner");
    await user(client, "colleague@example.com", "Colleague");
    const canvas = await canvasesRepository(client).create({
      ownerId: owner.id,
      slug: "personal-canvas",
      apiKeyHash: "hash",
    });

    const res = await appFor(client, owner, new Set(), inertConfig).request(
      `/api/people/search?context=canvas&canvasId=${canvas.id}&q=colleague`,
    );
    expect(res.status).toBe(200);
    expect(
      (await jsonOf<{ people: Array<{ email: string }> }>(res)).people.map((p) => p.email),
    ).toEqual(["colleague@example.com"]);
  });
});
