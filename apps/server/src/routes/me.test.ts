import type { Org } from "@canvas-drop/shared/db";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { AppEnv } from "../http/types.js";
import { meRoutes } from "./me.js";

interface MeBody {
  id: string;
  orgs: Array<{ id: string; name: string }>;
  isGuest: boolean;
  deployLimits: { maxCanvasBytes: number; maxFileBytes: number; maxFiles: number };
}

function appWith(
  orgIds: Set<string>,
  tenancyActive: boolean,
  deployLimits?: { maxCanvasBytes: number; maxFileBytes: number; maxFiles: number },
  mcpEnabled = false,
) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("user", {
      id: "u1",
      email: "u@acme.com",
      name: "U",
      avatarUrl: null,
      isAdmin: false,
      canPublishPublic: false,
    } as never);
    c.set("orgIds", orgIds);
    await next();
  });
  app.route(
    "/",
    meRoutes({
      mcpEnabled,
      authMode: "dev",
      urlMode: "path",
      baseUrl: "http://localhost",
      apiBaseUrl: "https://omitted:unused@ship.example.org:8443/public/?unused=1#test",
      designSkin: async () => "editorial",
      orgs: {
        async findById(id: string): Promise<Org | null> {
          return { id, name: `Org ${id}`, slug: id, createdAt: 0 };
        },
      },
      tenancyActive,
      deployLimits,
    }),
  );
  return app;
}

describe("meRoutes — MCP endpoint", () => {
  it.each([true, false])(
    "returns a configured destination only when MCP is enabled (%s)",
    async (enabled) => {
      const res = await appWith(new Set(), false, undefined, enabled).request("/", {
        headers: { host: "wrong.example" },
      });
      expect(await res.json()).toMatchObject({
        apiBaseUrl: "https://ship.example.org:8443/public",
        mcpEndpoint: enabled ? "http://localhost/mcp" : null,
      });
    },
  );
});
describe("meRoutes — deploy limits", () => {
  it("reports the default deploy limits when none are configured", async () => {
    const body = (await (await appWith(new Set(), false).request("/")).json()) as MeBody;
    expect(body.deployLimits).toEqual({
      maxCanvasBytes: 100 * 1024 * 1024,
      maxFileBytes: 25 * 1024 * 1024,
      maxFiles: 2000,
    });
  });

  it("reports the configured deploy limits", async () => {
    const limits = {
      maxCanvasBytes: 500 * 1024 * 1024,
      maxFileBytes: 100 * 1024 * 1024,
      maxFiles: 9,
    };
    const body = (await (await appWith(new Set(), false, limits).request("/")).json()) as MeBody;
    expect(body.deployLimits).toEqual(limits);
  });
});

describe("meRoutes — tenancy (plan 002 U6)", () => {
  it("a member exposes their orgs and is not a guest", async () => {
    const res = await appWith(new Set(["org-1"]), true).request("/");
    const body = (await res.json()) as MeBody;
    expect(body.orgs).toEqual([{ id: "org-1", name: "Org org-1" }]);
    expect(body.isGuest).toBe(false);
  });

  it("a signed-in user in no org is a guest (active tenancy)", async () => {
    const res = await appWith(new Set(), true).request("/");
    const body = (await res.json()) as MeBody;
    expect(body.orgs).toEqual([]);
    expect(body.isGuest).toBe(true);
  });

  it("inert tenancy: no org boundary — isGuest is false even with no orgs", async () => {
    const res = await appWith(new Set(), false).request("/");
    const body = (await res.json()) as MeBody;
    expect(body.orgs).toEqual([]);
    expect(body.isGuest).toBe(false);
  });
});
