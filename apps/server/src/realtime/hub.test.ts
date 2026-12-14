import { type Config, loadConfig } from "@canvas-drop/shared";
import type { Canvas } from "@canvas-drop/shared/db";
import { describe, expect, it } from "vitest";
import { decideCanvasAccess } from "../canvas/authorization.js";
import type { Principal } from "../http/types.js";
import {
  CLOSE_CAPABILITY_DISABLED,
  CLOSE_UNAUTHORIZED,
  type Conn,
  type ConnUser,
  createHub,
  MAX_CHANNEL_BYTES,
  MAX_CHANNELS_PER_CONN,
  MAX_CONNECTIONS_PER_CANVAS,
  MAX_MESSAGE_BYTES,
  MAX_MESSAGES_PER_MIN,
  RATE_WINDOW_MS,
  type Socket,
} from "./hub.js";

const config: Config = loadConfig({ CANVAS_DROP_AUTH_MODE: "dev" }); // realtime on by default

class FakeSocket implements Socket {
  sent: Array<Record<string, unknown>> = [];
  closed: { code: number; reason?: string } | null = null;
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(code: number, reason?: string): void {
    this.closed = { code, reason };
  }
  /** Messages of a given type. */
  ofType(type: string): Array<Record<string, unknown>> {
    return this.sent.filter((m) => m.type === type);
  }
}

function fakeCanvas(over: Partial<Canvas> = {}): Canvas {
  return {
    id: "c1",
    ownerId: "owner",
    slug: "app",
    status: "active",
    access: "whole_org",
    sharedExpiresAt: null,
    passwordHash: null,
    passwordVersion: 0,
    backendEnabled: true,
    capKv: true,
    capFiles: true,
    capAi: true,
    capRealtime: true,
    capAuthoring: true,
    authoringAudience: "viewers",
    ...over,
  } as unknown as Canvas;
}

const user = (id: string, isAdmin = false, orgIds = new Set<string>()): ConnUser => ({
  id,
  name: id,
  isAdmin,
  orgIds,
});

function makeHub(
  canvas: Canvas | null = fakeCanvas(),
  isUserActive?: (id: string) => Promise<boolean>,
  isPrincipalAllowed?: (
    canvasId: string,
    p: { userId?: string; email?: string },
  ) => Promise<boolean>,
) {
  return createHub({
    config,
    resolveCanvas: async () => canvas,
    isUserActive,
    isPrincipalAllowed,
  });
}

/** Connect and assert the per-canvas limit wasn't hit (keeps tests assertion-free of `!`). */
function mc(hub: ReturnType<typeof makeHub>, canvasId: string, u: ConnUser, sock: Socket): Conn {
  const c = hub.connect(canvasId, u, sock);
  if (!c) throw new Error("connect returned null (unexpected limit)");
  return c;
}

describe("RealtimeHub", () => {
  it("fans out a publish to all subscribers of a channel in the same canvas", async () => {
    const hub = makeHub();
    const sa = new FakeSocket();
    const sb = new FakeSocket();
    const a = mc(hub, "c1", user("ua"), sa);
    const b = mc(hub, "c1", user("ub"), sb);
    await hub.handleMessage(a, JSON.stringify({ type: "subscribe", channel: "participants:room" }));
    await hub.handleMessage(b, JSON.stringify({ type: "subscribe", channel: "participants:room" }));
    await hub.handleMessage(
      a,
      JSON.stringify({
        type: "publish",
        channel: "participants:room",
        event: "msg",
        data: { x: 1 },
      }),
    );

    const bMsg = sb.ofType("message");
    expect(bMsg).toHaveLength(1);
    expect(bMsg[0]).toMatchObject({
      channel: "participants:room",
      event: "msg",
      data: { x: 1 },
      from: { id: "ua" },
    });
  });

  it("isolates canvases — a publish in canvas A never reaches canvas B (same channel name)", async () => {
    const hub = makeHub();
    const sa = new FakeSocket();
    const sb = new FakeSocket();
    const a = mc(hub, "canvasA", user("ua"), sa);
    const b = mc(hub, "canvasB", user("ub"), sb);
    await hub.handleMessage(a, JSON.stringify({ type: "subscribe", channel: "participants:room" }));
    await hub.handleMessage(b, JSON.stringify({ type: "subscribe", channel: "participants:room" }));
    await hub.handleMessage(
      a,
      JSON.stringify({ type: "publish", channel: "participants:room", event: "x", data: 1 }),
    );

    expect(sb.ofType("message")).toHaveLength(0); // cross-canvas isolation (§12.0 #4)
  });

  it("from is the server identity even if the client tries to spoof it", async () => {
    const hub = makeHub();
    const sa = new FakeSocket();
    const sb = new FakeSocket();
    const a = mc(hub, "c1", user("ua"), sa);
    const b = mc(hub, "c1", user("ub"), sb);
    await hub.handleMessage(b, JSON.stringify({ type: "subscribe", channel: "participants:room" }));
    // client puts a bogus `from` in the frame; it must be ignored
    await hub.handleMessage(
      a,
      JSON.stringify({
        type: "publish",
        channel: "participants:room",
        event: "x",
        data: 1,
        from: { id: "admin" },
      }),
    );
    expect(sb.ofType("message")[0]?.from).toEqual({ id: "ua", name: "ua", canvasRole: "viewer" });
  });

  it("presence dedupes per user across tabs and emits join/leave once", async () => {
    const hub = makeHub();
    const watcher = new FakeSocket();
    const w = mc(hub, "c1", user("watcher"), watcher);
    await hub.handleMessage(w, JSON.stringify({ type: "subscribe", channel: "participants:room" }));

    // user "u" connects twice (two tabs)
    const t1 = mc(hub, "c1", user("u"), new FakeSocket());
    const t2 = mc(hub, "c1", user("u"), new FakeSocket());
    await hub.handleMessage(
      t1,
      JSON.stringify({ type: "subscribe", channel: "participants:room" }),
    );
    await hub.handleMessage(
      t2,
      JSON.stringify({ type: "subscribe", channel: "participants:room" }),
    );

    // watcher saw exactly one join for "u" (deduped)
    expect(
      watcher.ofType("join").filter((j) => (j.user as { id: string }).id === "u"),
    ).toHaveLength(1);
    // presence lists watcher + u once each
    expect(
      hub
        .presence("c1", "participants:room")
        .map((p) => p.id)
        .sort(),
    ).toEqual(["u", "watcher"]);

    // first tab leaves → no leave yet (other tab still present)
    await hub.handleMessage(
      t1,
      JSON.stringify({ type: "unsubscribe", channel: "participants:room" }),
    );
    expect(watcher.ofType("leave")).toHaveLength(0);
    // second tab leaves → leave fires once
    await hub.handleMessage(
      t2,
      JSON.stringify({ type: "unsubscribe", channel: "participants:room" }),
    );
    expect(
      watcher.ofType("leave").filter((l) => (l.user as { id: string }).id === "u"),
    ).toHaveLength(1);
  });

  it("rejects the connection over the per-canvas limit", async () => {
    const hub = makeHub();
    for (let i = 0; i < MAX_CONNECTIONS_PER_CANVAS; i++) {
      expect(hub.connect("c1", user(`u${i}`), new FakeSocket())).not.toBeNull();
    }
    expect(hub.connect("c1", user("overflow"), new FakeSocket())).toBeNull();
  });

  it("rate-limits a user past the per-minute cap (drops + error frame)", async () => {
    const hub = makeHub();
    const s = new FakeSocket();
    const a = mc(hub, "c1", user("ua"), s);
    await hub.handleMessage(a, JSON.stringify({ type: "subscribe", channel: "participants:room" }));
    const now = 1_000_000;
    for (let i = 0; i < MAX_MESSAGES_PER_MIN; i++) {
      await hub.handleMessage(
        a,
        JSON.stringify({ type: "publish", channel: "participants:room", event: "x", data: i }),
        now,
      );
    }
    // one over the cap, same window
    await hub.handleMessage(
      a,
      JSON.stringify({ type: "publish", channel: "participants:room", event: "x", data: "over" }),
      now,
    );
    expect(s.ofType("error").some((e) => e.code === "RATE_LIMITED")).toBe(true);
    // exactly MAX delivered to self (subscriber), the 101st dropped
    expect(s.ofType("message")).toHaveLength(MAX_MESSAGES_PER_MIN);
  });

  it("rejects an oversized frame (>16KB)", async () => {
    const hub = makeHub();
    const s = new FakeSocket();
    const a = mc(hub, "c1", user("ua"), s);
    const big = "x".repeat(MAX_MESSAGE_BYTES + 1);
    await hub.handleMessage(
      a,
      JSON.stringify({ type: "publish", channel: "participants:room", event: "x", data: big }),
    );
    expect(s.ofType("error").some((e) => e.code === "MESSAGE_TOO_LARGE")).toBe(true);
  });

  it("rechecks room admission, grants and guests on each sweep, failing closed", async () => {
    const active = new Set(["a", "b", "c", "d"]);
    const admitted = new Set(["a@x.com", "b@x.com", "c@x.com", "d@x.com"]);
    const listed = new Set(active);
    let fail = false;
    let guest = true;
    const batches: string[][] = [];
    const hub = createHub({
      config,
      resolveCanvas: async () => fakeCanvas({ access: "private" }),
      members: {
        load: async (_, ids) => {
          batches.push(ids);
          if (fail) throw new Error("SQL failed");
          return new Map(
            ids
              .filter((id) => active.has(id))
              .map((id) => [
                id,
                {
                  email: `${id}@x.com`,
                  orgIds: new Set<string>(),
                  listed: listed.has(id),
                  team: false,
                  editor: false,
                },
              ]),
          );
        },
        individuallyAllowed: async () => admitted,
      },
      isPrincipalAllowed: async (_, p) => guest && p.email === "g@x.com",
    });
    const [a, b, c, d, other] = ["a", "b", "c", "d", "d"].map((id) => {
      const s = new FakeSocket();
      mc(hub, "c1", { ...user(id), email: `${id}@x.com` }, s);
      return s;
    });
    const g = new FakeSocket();
    mc(
      hub,
      "c1",
      {
        ...user("guest:inv1"),
        principal: {
          kind: "guest",
          id: "guest:inv1",
          inviteId: "inv1",
          canvasId: "c1",
          email: "g@x.com",
        },
      },
      g,
    );
    await hub.revalidateCanvas("c1");
    expect(batches).toEqual([["a", "b", "c", "d"]]);
    for (const s of [a, b, c, d, other, g]) expect(s?.closed).toBeNull();
    admitted.delete("a@x.com");
    active.delete("b");
    listed.delete("c");
    guest = false;
    await hub.revalidateCanvas("c1");
    for (const s of [a, b, c, g]) expect(s?.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    for (const s of [d, other]) expect(s?.closed).toBeNull();
    fail = true;
    await hub.revalidateCanvas("c1");
    for (const s of [d, other]) expect(s?.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });

  it("revalidateCanvas drops a non-owner when the canvas is un-shared, keeps the owner", async () => {
    const hub = makeHub(fakeCanvas({ access: "private" }));
    const ownerSock = new FakeSocket();
    const viewerSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock); // ownerId = "owner"
    mc(hub, "c1", user("viewer"), viewerSock);
    await hub.revalidateCanvas("c1");
    expect(viewerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(ownerSock.closed).toBeNull();
  });

  it("revalidateCanvas org-scopes a whole_org canvas: drops a cross-org member, keeps a same-org member (plan 002)", async () => {
    // Tenancy active (config.org.name set). The re-auth fabricates the member principal
    // from conn.user.orgIds, so this exercises the realtime fallback path under tenancy.
    const tenancyConfig: Config = loadConfig({
      CANVAS_DROP_AUTH_MODE: "dev",
      CANVAS_DROP_ORG_NAME: "Acme",
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "acme.com",
    });
    const hub = createHub({
      config: tenancyConfig,
      resolveCanvas: async () =>
        fakeCanvas({ access: "whole_org", orgId: "org-A", ownerId: "owner" }),
    });
    const aSock = new FakeSocket();
    const bSock = new FakeSocket();
    mc(hub, "c1", user("ma", false, new Set(["org-A"])), aSock); // member of the canvas's org
    mc(hub, "c1", user("mb", false, new Set(["org-B"])), bSock); // member of a DIFFERENT org
    await hub.revalidateCanvas("c1");
    expect(bSock.closed?.code).toBe(CLOSE_UNAUTHORIZED); // cross-org socket dropped
    expect(aSock.closed).toBeNull(); // same-org socket kept
  });

  it("revalidateCanvas drops everyone when the realtime capability is turned off", async () => {
    const hub = makeHub(fakeCanvas({ capRealtime: false }));
    const ownerSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock);
    await hub.revalidateCanvas("c1");
    expect(ownerSock.closed?.code).toBe(CLOSE_CAPABILITY_DISABLED);
  });

  it("revalidateCanvas drops a blocked/deleted user via isUserActive", async () => {
    const blocked = new Set(["badguy"]);
    const hub = makeHub(fakeCanvas(), async (id) => !blocked.has(id));
    const ownerSock = new FakeSocket();
    const badSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock);
    mc(hub, "c1", user("badguy"), badSock);
    await hub.revalidateCanvas("c1");
    expect(badSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(ownerSock.closed).toBeNull();
  });

  it("revalidateCanvas keeps an allowlisted guest — isUserActive is a member check and must not see the synthetic guest id", async () => {
    // A guest's conn.user.id is `guest:<inviteId>`, which the users table can never
    // resolve. If revalidation ran isUserActive against it, every legacy-guest socket
    // would flap: dropped "user inactive" on the first sweep, reconnect, dropped again.
    const activeUsers = new Set(["owner"]); // no guest ids in the users table
    const hub = makeHub(
      fakeCanvas({ access: "specific_people" }),
      async (id) => activeUsers.has(id),
      async (_canvasId, p) => p.email === "g@x.com", // guest is on the allowlist
    );
    const guestSock = new FakeSocket();
    const guestUser: ConnUser = {
      ...user("guest:inv1"),
      principal: {
        kind: "guest",
        id: "guest:inv1",
        inviteId: "inv1",
        canvasId: "c1",
        email: "g@x.com",
      },
    };
    mc(hub, "c1", guestUser, guestSock);
    await hub.revalidateCanvas("c1");
    expect(guestSock.closed).toBeNull();
  });

  it("revalidateCanvas drops a non-owner socket when the canvas becomes public_link (static-only), keeps the owner", async () => {
    // public_link is static-only for non-owners: no realtime. A live socket from
    // before the rung change must be dropped instantly (§12.0 #5 lifecycle).
    const hub = makeHub(fakeCanvas({ access: "public_link" }));
    const ownerSock = new FakeSocket();
    const viewerSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock);
    mc(hub, "c1", user("viewer"), viewerSock);
    await hub.revalidateCanvas("c1");
    expect(viewerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(ownerSock.closed).toBeNull();
  });

  it("revalidateCanvas fails closed (drops the socket) when isPrincipalAllowed throws", async () => {
    // A transient DB error during re-auth must drop the socket (deny), never leave a
    // stale grant alive, and never abort the rest of the sweep.
    const hub = makeHub(fakeCanvas({ access: "specific_people" }), undefined, async () => {
      throw new Error("db down");
    });
    const ownerSock = new FakeSocket();
    const viewerSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock); // owner bypasses the allowlist check
    mc(hub, "c1", user("viewer"), viewerSock);
    await hub.revalidateCanvas("c1");
    expect(viewerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(ownerSock.closed).toBeNull();
  });

  it("revalidateCanvas fails closed (drops sockets) when isUserActive throws, without aborting the sweep", async () => {
    const hub = makeHub(fakeCanvas({ access: "whole_org" }), async () => {
      throw new Error("db down");
    });
    const ownerSock = new FakeSocket();
    const viewerSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock);
    mc(hub, "c1", user("viewer"), viewerSock);
    await hub.revalidateCanvas("c1");
    // Both reach the isUserActive stage (whole_org admits members); a throw drops
    // each rather than aborting the loop or leaving a stale grant.
    expect(ownerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(viewerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });

  it("revalidateCanvas drops everyone when the canvas is gone", async () => {
    const hub = makeHub(null);
    const s = new FakeSocket();
    mc(hub, "c1", user("owner"), s);
    await hub.revalidateCanvas("c1");
    expect(s.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });

  it("dropGatedNonOwners closes every non-owner, including an admin (admins face the gate)", async () => {
    const hub = makeHub(fakeCanvas());
    const ownerSock = new FakeSocket();
    const adminSock = new FakeSocket();
    const viewerSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock);
    mc(hub, "c1", user("anAdmin", true), adminSock);
    mc(hub, "c1", user("viewer"), viewerSock);
    await hub.dropGatedNonOwners("c1");
    expect(viewerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    // A non-owner admin gets no password bypass — its socket is dropped too.
    expect(adminSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(ownerSock.closed).toBeNull();
  });

  it("a throwing socket in a broadcast does not starve the other subscribers", async () => {
    const hub = makeHub();
    // First subscriber's send throws (dead socket); second must still receive.
    const deadSock = new FakeSocket();
    deadSock.send = () => {
      throw new Error("WebSocket is not open");
    };
    const liveSock = new FakeSocket();
    const dead = mc(hub, "c1", user("dead"), deadSock);
    const live = mc(hub, "c1", user("live"), liveSock);
    const publisher = mc(hub, "c1", user("pub"), new FakeSocket());
    await hub.handleMessage(
      dead,
      JSON.stringify({ type: "subscribe", channel: "participants:room" }),
    );
    await hub.handleMessage(
      live,
      JSON.stringify({ type: "subscribe", channel: "participants:room" }),
    );
    await hub.handleMessage(
      publisher,
      JSON.stringify({ type: "publish", channel: "participants:room", event: "x", data: 1 }),
    );
    expect(liveSock.ofType("message")).toHaveLength(1); // not starved by the dead socket
  });

  it("disconnect emits a leave to remaining channel members", async () => {
    const hub = makeHub();
    const sa = new FakeSocket();
    const sb = new FakeSocket();
    const a = mc(hub, "c1", user("ua"), sa);
    const b = mc(hub, "c1", user("ub"), sb);
    await hub.handleMessage(a, JSON.stringify({ type: "subscribe", channel: "participants:room" }));
    await hub.handleMessage(b, JSON.stringify({ type: "subscribe", channel: "participants:room" }));
    hub.disconnect(a);
    expect(sb.ofType("leave").some((l) => (l.user as { id: string }).id === "ua")).toBe(true);
    expect(hub.connectionCount("c1")).toBe(1);
  });

  it("emits INVALID_FRAME on non-JSON input", async () => {
    const hub = makeHub();
    const s = new FakeSocket();
    const a = mc(hub, "c1", user("ua"), s);
    await hub.handleMessage(a, "not-json");
    expect(s.ofType("error").some((e) => e.code === "INVALID_FRAME")).toBe(true);
  });

  it("emits UNKNOWN_FRAME on an unrecognized frame type", async () => {
    const hub = makeHub();
    const s = new FakeSocket();
    const a = mc(hub, "c1", user("ua"), s);
    await hub.handleMessage(a, JSON.stringify({ type: "bogus" }));
    expect(s.ofType("error").some((e) => e.code === "UNKNOWN_FRAME")).toBe(true);
  });

  it("recovers after the rate-limit window expires (sliding-window prune)", async () => {
    const hub = makeHub();
    const s = new FakeSocket();
    const a = mc(hub, "c1", user("ua"), s);
    await hub.handleMessage(a, JSON.stringify({ type: "subscribe", channel: "participants:room" }));
    const now = 1_000_000;
    for (let i = 0; i < MAX_MESSAGES_PER_MIN; i++) {
      await hub.handleMessage(
        a,
        JSON.stringify({ type: "publish", channel: "participants:room", event: "x", data: i }),
        now,
      );
    }
    // One over the cap in the same window → RATE_LIMITED.
    await hub.handleMessage(
      a,
      JSON.stringify({ type: "publish", channel: "participants:room", event: "x", data: "over" }),
      now,
    );
    expect(s.ofType("error").some((e) => e.code === "RATE_LIMITED")).toBe(true);
    // After the window elapses the old timestamps are pruned and a publish succeeds.
    const errsBefore = s.ofType("error").length;
    const msgsBefore = s.ofType("message").length;
    await hub.handleMessage(
      a,
      JSON.stringify({ type: "publish", channel: "participants:room", event: "x", data: "after" }),
      now + RATE_WINDOW_MS + 1,
    );
    expect(s.ofType("error").length).toBe(errsBefore); // no new RATE_LIMITED
    expect(s.ofType("message").length).toBe(msgsBefore + 1); // delivered to self (subscriber)
  });

  it("revalidateCanvas fails closed (drops every socket) when resolveCanvas throws", async () => {
    // A transient DB error during the canvas lookup must drop all live sockets with
    // CLOSE_UNAUTHORIZED rather than abandon the sweep and leave stale grants alive.
    const hub = createHub({
      config,
      resolveCanvas: async () => {
        throw new Error("db down");
      },
    });
    const ownerSock = new FakeSocket();
    const viewerSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock);
    mc(hub, "c1", user("viewer"), viewerSock);
    await hub.revalidateCanvas("c1");
    expect(ownerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(viewerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(ownerSock.closed?.reason).toBe("revalidation_error");
  });

  it("dropGatedNonOwners fails closed (drops every socket) when resolveCanvas throws", async () => {
    const hub = createHub({
      config,
      resolveCanvas: async () => {
        throw new Error("db down");
      },
    });
    const ownerSock = new FakeSocket();
    const viewerSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock);
    mc(hub, "c1", user("viewer"), viewerSock);
    await hub.dropGatedNonOwners("c1");
    // Cannot tell owner from non-owner on a lookup error → drop everyone.
    expect(ownerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(viewerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });

  it("caps the channels a single connection may subscribe to (CHANNEL_LIMIT)", async () => {
    const hub = makeHub();
    const s = new FakeSocket();
    const a = mc(hub, "c1", user("ua"), s);
    for (let i = 0; i < MAX_CHANNELS_PER_CONN; i++) {
      await hub.handleMessage(a, JSON.stringify({ type: "subscribe", channel: `room-${i}` }));
    }
    // The (cap+1)th distinct channel is refused.
    await hub.handleMessage(a, JSON.stringify({ type: "subscribe", channel: "one-too-many" }));
    expect(s.ofType("error").some((e) => e.code === "CHANNEL_LIMIT")).toBe(true);
    expect(s.ofType("subscribed")).toHaveLength(MAX_CHANNELS_PER_CONN);
  });

  it("rejects an over-long channel name (CHANNEL_NAME_TOO_LARGE)", async () => {
    const hub = makeHub();
    const s = new FakeSocket();
    const a = mc(hub, "c1", user("ua"), s);
    const longName = "x".repeat(MAX_CHANNEL_BYTES + 1);
    await hub.handleMessage(a, JSON.stringify({ type: "subscribe", channel: longName }));
    expect(s.ofType("error").some((e) => e.code === "CHANNEL_NAME_TOO_LARGE")).toBe(true);
    expect(s.ofType("subscribed")).toHaveLength(0);
  });

  it("prunes the canvas key from byCanvas once its last connection disconnects", async () => {
    const hub = makeHub();
    const a = mc(hub, "c1", user("ua"), new FakeSocket());
    expect(hub.activeCanvasIds()).toContain("c1");
    hub.disconnect(a);
    expect(hub.connectionCount("c1")).toBe(0);
    // The empty Set is removed, not retained — no stale per-canvas entry leaks.
    expect(hub.activeCanvasIds()).not.toContain("c1");
  });
});

// --- Editors on the realtime surface (editor-roles plan U3/R22) --------------------------

describe("RealtimeHub — editor role", () => {
  /** A hub whose effective-editor probe reads from a mutable set (live re-auth). */
  function editorHub(canvas: Canvas | null, editors: Set<string>, probe?: () => never) {
    return createHub({
      config,
      resolveCanvas: async () => canvas,
      isEffectiveEditor: async (_canvasId, userId) => {
        if (probe) probe();
        return editors.has(userId);
      },
    });
  }

  it("a newly-set password drops the viewer but keeps the owner AND the editor connected", async () => {
    const hub = editorHub(fakeCanvas(), new Set(["editor"]));
    const ownerSock = new FakeSocket();
    const editorSock = new FakeSocket();
    const viewerSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock);
    mc(hub, "c1", user("editor"), editorSock);
    mc(hub, "c1", user("viewer"), viewerSock);
    await hub.dropGatedNonOwners("c1");
    expect(viewerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(editorSock.closed).toBeNull();
    expect(ownerSock.closed).toBeNull();
  });

  it("revalidateCanvas keeps an editor's socket on a PRIVATE canvas and drops it once demoted (AE12)", async () => {
    const editors = new Set(["editor"]);
    const hub = editorHub(fakeCanvas({ access: "private" }), editors);
    const editorSock = new FakeSocket();
    const viewerSock = new FakeSocket();
    mc(hub, "c1", user("editor"), editorSock);
    mc(hub, "c1", user("viewer"), viewerSock);
    await hub.revalidateCanvas("c1");
    expect(viewerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED); // private: no rung admits a viewer
    expect(editorSock.closed).toBeNull();
    // Demotion takes effect on the next sweep — no reconnect needed.
    editors.delete("editor");
    await hub.revalidateCanvas("c1");
    expect(editorSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });

  it("an editor's socket survives a password gate on revalidation (editors never face the gate)", async () => {
    const hub = editorHub(
      fakeCanvas({ access: "whole_org", passwordHash: "h" }),
      new Set(["editor"]),
    );
    const editorSock = new FakeSocket();
    mc(hub, "c1", user("editor"), editorSock);
    await hub.revalidateCanvas("c1");
    expect(editorSock.closed).toBeNull();
  });

  it("requires a real password grant after editor demotion, including before the first sweep", async () => {
    const canvas = fakeCanvas({ access: "whole_org", passwordHash: "h", passwordVersion: 2 });
    const editors = new Set(["editor", "early"]);
    const hub = editorHub(canvas, editors);
    const valid = new FakeSocket(),
      editor = new FakeSocket(),
      early = new FakeSocket();
    mc(hub, "c1", { ...user("viewer"), verifiedPasswordVersion: 2 }, valid);
    mc(hub, "c1", user("editor"), editor);
    mc(hub, "c1", user("early"), early);
    editors.delete("early");
    await hub.revalidateCanvas("c1");
    expect(early.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(editor.closed).toBeNull();
    editors.clear();
    await hub.revalidateCanvas("c1");
    expect(editor.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(valid.closed).toBeNull();
    canvas.passwordVersion++;
    await hub.revalidateCanvas("c1");
    expect(valid.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });

  it("waits for a queued demotion before returning from an older room check", async () => {
    let editor = true;
    let checks = 0;
    let releaseSecond!: () => void;
    let markSecond!: () => void;
    const secondPending = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const secondStarted = new Promise<void>((resolve) => {
      markSecond = resolve;
    });
    let release!: () => void;
    let markStarted!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const hub = createHub({
      config,
      resolveCanvas: async () => fakeCanvas(),
      members: {
        load: async () => {
          const captured = editor;
          if (++checks === 1) {
            markStarted();
            await pending;
          } else if (checks === 2) {
            markSecond();
            await secondPending;
          }
          return new Map([
            [
              "a",
              {
                email: "a@x.com",
                orgIds: new Set<string>(),
                listed: true,
                team: false,
                editor: captured,
              },
            ],
          ]);
        },
        individuallyAllowed: async (emails) => new Set(emails),
      },
    });
    const conn = mc(hub, "c1", user("a"), new FakeSocket());
    const publish = hub.revalidateCanvas("c1");
    await started;
    const heartbeat = hub.revalidateCanvas("c1");
    release();
    await secondStarted;
    editor = false;
    const revoke = hub.revalidateCanvas("c1");
    releaseSecond();
    await publish;
    expect(conn.runtimeRole).toBe("viewer");
    await Promise.all([heartbeat, revoke]);
    expect(checks).toBe(3);
    expect(conn.runtimeRole).toBe("viewer");
  });

  it("fails closed when the editor probe throws: the would-be editor is dropped, the owner is kept", async () => {
    const hub = createHub({
      config,
      resolveCanvas: async () => fakeCanvas({ access: "private" }),
      isEffectiveEditor: async () => {
        throw new Error("db down");
      },
    });
    const ownerSock = new FakeSocket();
    const editorSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock);
    mc(hub, "c1", user("editor"), editorSock);
    await hub.revalidateCanvas("c1");
    expect(editorSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(ownerSock.closed).toBeNull();
    await hub.dropGatedNonOwners("c1");
    expect(ownerSock.closed).toBeNull();
  });

  it("without an editor probe wired, nobody is an editor (fail-closed default)", async () => {
    const hub = makeHub(fakeCanvas({ access: "private" }));
    const editorSock = new FakeSocket();
    mc(hub, "c1", user("editor"), editorSock);
    await hub.revalidateCanvas("c1");
    expect(editorSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });

  it("review #5: the org set is LIVE per sweep — an editor whose org membership ends is dropped, like HTTP/MCP", async () => {
    const tenancy: Config = loadConfig({
      CANVAS_DROP_AUTH_MODE: "dev",
      CANVAS_DROP_ORG_NAME: "Acme",
    });
    let orgs = new Set(["acme"]);
    const hub = createHub({
      config: tenancy,
      resolveCanvas: async () =>
        fakeCanvas({ access: "private", orgId: "acme" } as Partial<Canvas>),
      // The editor grant is effective only with a live org (the SQL predicate's contract).
      isEffectiveEditor: async (_c, userId, scope) =>
        userId === "editor" && scope.viewerOrgIds.has("acme"),
      resolveOrgIds: async () => orgs,
    });
    const editorSock = new FakeSocket();
    mc(
      hub,
      "c1",
      { ...user("editor", false, new Set(["acme"])), email: "editor@acme.test" },
      editorSock,
    );
    await hub.revalidateCanvas("c1");
    expect(editorSock.closed).toBeNull();
    // The operator drops their org membership; the handshake-time set no longer matters.
    orgs = new Set();
    await hub.revalidateCanvas("c1");
    expect(editorSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });

  it("review #5: a failing org resolver fails closed — the socket is dropped, never kept on a stale set", async () => {
    const tenancy: Config = loadConfig({
      CANVAS_DROP_AUTH_MODE: "dev",
      CANVAS_DROP_ORG_NAME: "Acme",
    });
    const hub = createHub({
      config: tenancy,
      resolveCanvas: async () => fakeCanvas({ access: "private" }),
      isEffectiveEditor: async () => true,
      resolveOrgIds: async () => {
        throw new Error("db down");
      },
    });
    const sock = new FakeSocket();
    mc(hub, "c1", { ...user("editor", false, new Set(["acme"])), email: "editor@acme.test" }, sock);
    await hub.revalidateCanvas("c1");
    expect(sock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });
});

describe("RealtimeHub — the list applies at every rung (restricted access model)", () => {
  it("revalidateCanvas keeps a directly listed viewer on a PRIVATE canvas and drops an unlisted one", async () => {
    const hub = makeHub(
      fakeCanvas({ access: "private" }),
      undefined,
      async (_canvasId, p) => p.userId === "listed",
    );
    const listedSock = new FakeSocket();
    const otherSock = new FakeSocket();
    mc(hub, "c1", user("listed"), listedSock);
    mc(hub, "c1", user("other"), otherSock);
    await hub.revalidateCanvas("c1");
    expect(listedSock.closed).toBeNull();
    expect(otherSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });

  it("revalidateCanvas keeps a granted-team member at every restricted rung (teamMatch is no longer team-rung-only)", async () => {
    for (const access of ["private", "specific_people", "team"] as const) {
      const hub = createHub({
        config,
        resolveCanvas: async () => fakeCanvas({ access }),
        teamMatch: async (_canvasId, userId) => userId === "tm",
      });
      const tmSock = new FakeSocket();
      const otherSock = new FakeSocket();
      mc(hub, "c1", user("tm"), tmSock);
      mc(hub, "c1", user("other"), otherSock);
      await hub.revalidateCanvas("c1");
      expect(tmSock.closed, access).toBeNull();
      expect(otherSock.closed?.code, access).toBe(CLOSE_UNAUTHORIZED);
    }
  });

  it("revalidateCanvas keeps a listed member's socket on a public_link canvas (full access, not the static-only public view)", async () => {
    const hub = makeHub(
      fakeCanvas({ access: "public_link" }),
      undefined,
      async (_canvasId, p) => p.userId === "listed",
    );
    const listedSock = new FakeSocket();
    const viewerSock = new FakeSocket();
    mc(hub, "c1", user("listed"), listedSock);
    mc(hub, "c1", user("viewer"), viewerSock);
    await hub.revalidateCanvas("c1");
    expect(listedSock.closed).toBeNull();
    expect(viewerSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
  });

  it("revalidateCanvas keeps a listed guest at whole_org (the list beats the members-only rung)", async () => {
    const hub = makeHub(
      fakeCanvas({ access: "whole_org" }),
      async (id) => id === "owner",
      async (_canvasId, p) => p.email === "g@x.com",
    );
    const guestSock = new FakeSocket();
    mc(
      hub,
      "c1",
      {
        ...user("guest:inv1"),
        principal: {
          kind: "guest",
          id: "guest:inv1",
          inviteId: "inv1",
          canvasId: "c1",
          email: "g@x.com",
        },
      },
      guestSock,
    );
    await hub.revalidateCanvas("c1");
    expect(guestSock.closed).toBeNull();
  });

  it("revalidateCanvas fails closed when teamMatch throws on a PRIVATE canvas (drops the member, keeps the owner)", async () => {
    const hub = createHub({
      config,
      resolveCanvas: async () => fakeCanvas({ access: "private" }),
      teamMatch: async () => {
        throw new Error("db down");
      },
    });
    const ownerSock = new FakeSocket();
    const memberSock = new FakeSocket();
    mc(hub, "c1", user("owner"), ownerSock);
    mc(hub, "c1", user("member"), memberSock);
    await hub.revalidateCanvas("c1");
    expect(memberSock.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(ownerSock.closed).toBeNull();
  });
});

describe("RealtimeHub — a failed list lookup reads as no match; the rung alone decides (review #1, rejected as a widening)", () => {
  it("a failed lookup never masks the OTHER lookup's match: a listed member stays when only teamMatch throws, a team member stays when only isPrincipalAllowed throws", async () => {
    const throwing = async () => {
      throw new Error("db down");
    };
    const listedHub = createHub({
      config,
      resolveCanvas: async () => fakeCanvas({ access: "private" }),
      isPrincipalAllowed: async () => true,
      teamMatch: throwing,
    });
    const listedSock = new FakeSocket();
    mc(listedHub, "c1", user("listed"), listedSock);
    await listedHub.revalidateCanvas("c1");
    expect(listedSock.closed).toBeNull();

    const teamHub = createHub({
      config,
      resolveCanvas: async () => fakeCanvas({ access: "private" }),
      isPrincipalAllowed: throwing,
      teamMatch: async () => true,
    });
    const teamSock = new FakeSocket();
    mc(teamHub, "c1", user("tm"), teamSock);
    await teamHub.revalidateCanvas("c1");
    expect(teamSock.closed).toBeNull();
  });

  it("drops a member on a RESTRICTED canvas when both lookups throw (nothing else admits them)", async () => {
    for (const access of ["private", "specific_people", "team"] as const) {
      const hub = createHub({
        config,
        resolveCanvas: async () => fakeCanvas({ access }),
        isPrincipalAllowed: async () => {
          throw new Error("db down");
        },
        teamMatch: async () => {
          throw new Error("db down");
        },
      });
      const memberSock = new FakeSocket();
      mc(hub, "c1", user("member"), memberSock);
      await hub.revalidateCanvas("c1");
      expect(memberSock.closed?.code, access).toBe(CLOSE_UNAUTHORIZED);
    }
  });

  it("keeps a member on a whole_org canvas when a lookup throws — the wide rung admits them regardless of the list, as it did before this round", async () => {
    const hub = createHub({
      config,
      resolveCanvas: async () => fakeCanvas({ access: "whole_org" }),
      isPrincipalAllowed: async () => {
        throw new Error("db down");
      },
      teamMatch: async () => {
        throw new Error("db down");
      },
    });
    const memberSock = new FakeSocket();
    mc(hub, "c1", user("member"), memberSock);
    await hub.revalidateCanvas("c1");
    expect(memberSock.closed).toBeNull();
  });

  it("a lookup error on one socket never aborts the sweep for the others", async () => {
    let calls = 0;
    const hub = makeHub(fakeCanvas({ access: "private" }), undefined, async (_c, key) => {
      calls += 1;
      if (key.userId === "a") throw new Error("db down");
      return key.userId === "b";
    });
    const first = new FakeSocket();
    const second = new FakeSocket();
    mc(hub, "c1", user("a"), first);
    mc(hub, "c1", user("b"), second);
    await hub.revalidateCanvas("c1");
    expect(first.closed?.code).toBe(CLOSE_UNAUTHORIZED);
    expect(second.closed).toBeNull();
    expect(calls).toBe(2);
  });
});

describe("RealtimeHub — verdict parity with decideCanvasAccess over one fixture matrix (plan R-a)", () => {
  const RUNGS = ["private", "specific_people", "team", "whole_org", "public_link"] as const;
  const PRINCIPALS = [
    { name: "a directly listed member", id: "listed", isAllowed: true, teamMatch: false },
    { name: "a granted-team member", id: "tm", isAllowed: false, teamMatch: true },
    { name: "an unlisted member", id: "other", isAllowed: false, teamMatch: false },
  ] as const;
  for (const access of RUNGS) {
    for (const p of PRINCIPALS) {
      it(`${p.name} on ${access}: the socket survives exactly when the HTTP decision allows full access`, async () => {
        const canvas = fakeCanvas({ access });
        const hub = createHub({
          config,
          resolveCanvas: async () => canvas,
          isPrincipalAllowed: async (_canvasId, key) => key.userId === "listed",
          teamMatch: async (_canvasId, userId) => userId === "tm",
        });
        const sock = new FakeSocket();
        mc(hub, "c1", user(p.id), sock);
        await hub.revalidateCanvas("c1");
        const decision = decideCanvasAccess(
          canvas,
          { kind: "member", id: p.id, isAdmin: false, orgIds: new Set<string>() },
          Date.now(),
          { isAllowed: p.isAllowed, teamMatch: p.teamMatch, tenancyActive: false },
        );
        // Neither side resolves `publicEnabled` here, so an unlisted member on public_link is
        // denied by the HTTP decision (no realtime) and dropped by the hub — the same verdict.
        const httpKeepsSocket = decision.action === "allow" && !decision.staticOnly;
        expect(sock.closed === null, `${p.name} on ${access}`).toBe(httpKeepsSocket);
      });
    }
  }

  const edgeCases: Array<{
    name: string;
    canvas: Canvas;
    principal: Principal;
    isAllowed?: boolean;
    teamMatch?: boolean;
    tenancyActive?: boolean;
    passwordGatePassed?: boolean;
  }> = [
    {
      name: "password-gated listed member after a successful socket handshake",
      canvas: fakeCanvas({ access: "private", passwordHash: "argon2hash" }),
      principal: { kind: "member", id: "listed", isAdmin: false, orgIds: new Set() },
      isAllowed: true,
      passwordGatePassed: true,
    },
    {
      name: "expired directly listed member",
      canvas: fakeCanvas({ access: "private", sharedExpiresAt: Date.now() - 1_000 }),
      principal: { kind: "member", id: "listed", isAdmin: false, orgIds: new Set() },
      isAllowed: true,
    },
    {
      name: "active-tenancy member of another org",
      canvas: fakeCanvas({ access: "whole_org", orgId: "org-a" }),
      principal: { kind: "member", id: "cross-org", isAdmin: false, orgIds: new Set(["org-b"]) },
      tenancyActive: true,
    },
    {
      name: "legacy guest on the people list",
      canvas: fakeCanvas({ access: "private" }),
      principal: {
        kind: "guest",
        id: "guest:invite",
        inviteId: "invite",
        canvasId: "c1",
        email: "guest@example.com",
      },
      isAllowed: true,
    },
    {
      name: "anonymous visitor to a public link",
      canvas: fakeCanvas({ access: "public_link" }),
      principal: { kind: "anonymous" },
    },
  ];

  for (const testCase of edgeCases) {
    it(`${testCase.name}: the socket re-authorization matches the HTTP access decision`, async () => {
      const caseConfig = testCase.tenancyActive
        ? loadConfig({ CANVAS_DROP_AUTH_MODE: "dev", CANVAS_DROP_ORG_NAME: "Acme" })
        : config;
      const hub = createHub({
        config: caseConfig,
        resolveCanvas: async () => testCase.canvas,
        isPrincipalAllowed: async () => testCase.isAllowed ?? false,
        teamMatch: async () => testCase.teamMatch ?? false,
      });
      const principal = testCase.principal;
      const id =
        principal.kind === "member" || principal.kind === "guest"
          ? principal.id
          : principal.kind === "capture"
            ? `capture:${principal.canvasId}`
            : "anonymous";
      const connUser: ConnUser = {
        id,
        name: id,
        isAdmin: principal.kind === "member" && principal.isAdmin,
        orgIds: principal.kind === "member" ? principal.orgIds : new Set(),
        principal,
        verifiedPasswordVersion: testCase.passwordGatePassed
          ? testCase.canvas.passwordVersion
          : undefined,
      };
      const sock = new FakeSocket();
      mc(hub, "c1", connUser, sock);
      await hub.revalidateCanvas("c1");

      const decision = decideCanvasAccess(testCase.canvas, principal, Date.now(), {
        isAllowed: testCase.isAllowed,
        teamMatch: testCase.teamMatch,
        tenancyActive: testCase.tenancyActive,
      });
      // A live socket has already completed the password challenge at handshake. The
      // password-setting mutation drops old sockets; subsequent heartbeats preserve a
      // successfully gated socket until the password version changes.
      if (testCase.passwordGatePassed) {
        expect(decision).toMatchObject({ action: "allow", needsPasswordGate: true });
      }
      const httpKeepsEstablishedSocket = decision.action === "allow" && !decision.staticOnly;
      expect(sock.closed === null, testCase.name).toBe(httpKeepsEstablishedSocket);
    });
  }
});

it("enforces configured receive, publish and presence rights and revokes receivers before fan-out", async () => {
  const canvas = fakeCanvas({ access: "whole_org" });
  const policy = {
    defaultMode: "participation",
    collections: {},
    fileGroups: {},
    connections: {},
    channels: {
      activity: {
        subscribe: "viewers",
        publish: "viewers",
        seePresence: "editors",
        participatePresence: "editors",
      },
      updates: {
        subscribe: "viewers",
        publish: "editors",
        seePresence: "viewers",
        participatePresence: "viewers",
      },
    },
  };
  canvas.runtimePolicy = JSON.stringify(policy);
  const hub = createHub({ config, resolveCanvas: async () => canvas });
  const ownerSocket = new FakeSocket(),
    viewerSocket = new FakeSocket();
  const owner = mc(hub, canvas.id, user(canvas.ownerId), ownerSocket);
  const viewer = mc(hub, canvas.id, user("viewer"), viewerSocket);
  for (const conn of [owner, viewer])
    for (const channel of ["activity", "updates"])
      await hub.handleMessage(conn, JSON.stringify({ type: "subscribe", channel }));
  expect(hub.presence(canvas.id, "activity").map((person) => person.id)).toEqual([canvas.ownerId]);
  expect(
    viewerSocket.ofType("presence").filter((frame) => frame.channel === "activity"),
  ).toHaveLength(0);
  await hub.handleMessage(viewer, JSON.stringify({ type: "presence", channel: "activity" }));
  expect(viewerSocket.ofType("error").at(-1)).toMatchObject({ code: "PERMISSION_DENIED" });
  await hub.handleMessage(
    viewer,
    JSON.stringify({ type: "publish", channel: "activity", event: "ping" }),
  );
  expect(ownerSocket.ofType("message").at(-1)).toMatchObject({
    event: "ping",
    from: { id: "viewer", canvasRole: "viewer" },
  });
  await hub.handleMessage(
    viewer,
    JSON.stringify({ type: "publish", channel: "updates", event: "forged" }),
  );
  expect(ownerSocket.ofType("message").filter((frame) => frame.event === "forged")).toHaveLength(0);
  await hub.handleMessage(
    owner,
    JSON.stringify({ type: "publish", channel: "updates", event: "changed" }),
  );
  expect(viewerSocket.ofType("message").at(-1)).toMatchObject({ event: "changed" });
  policy.channels.updates.subscribe = "editors";
  canvas.runtimePolicy = JSON.stringify(policy);
  await hub.handleMessage(
    owner,
    JSON.stringify({ type: "publish", channel: "updates", event: "private" }),
  );
  expect(viewerSocket.ofType("message").filter((frame) => frame.event === "private")).toHaveLength(
    0,
  );
  expect(viewer.channels.has("updates")).toBe(false);
});

it("protects shared channels with live roles while allowing attributed participant events", async () => {
  let editing = true;
  const canvas = fakeCanvas({ access: "whole_org" });
  const hub = createHub({
    config,
    resolveCanvas: async () => canvas,
    isEffectiveEditor: async () => editing,
  });
  const socket = new FakeSocket();
  const c = mc(hub, canvas.id, user("editor"), socket);
  await hub.handleMessage(c, JSON.stringify({ type: "subscribe", channel: "slides" }));
  await hub.handleMessage(
    c,
    JSON.stringify({ type: "publish", channel: "slides", event: "advance" }),
  );
  expect(socket.ofType("message")).toHaveLength(1);
  editing = false;
  await hub.handleMessage(
    c,
    JSON.stringify({ type: "publish", channel: "slides", event: "advance" }),
  );
  expect(socket.ofType("message")).toHaveLength(1);
  expect(socket.ofType("error").at(-1)).toMatchObject({ code: "PERMISSION_DENIED" });
  await hub.handleMessage(
    c,
    JSON.stringify({ type: "subscribe", channel: "participants:questions" }),
  );
  await hub.handleMessage(
    c,
    JSON.stringify({
      type: "publish",
      channel: "participants:questions",
      event: "ask",
      from: { canvasRole: "owner" },
    }),
  );
  expect(socket.ofType("message").at(-1)).toMatchObject({
    from: { id: "editor", canvasRole: "viewer" },
  });
  canvas.status = "disabled";
  await hub.handleMessage(
    c,
    JSON.stringify({ type: "publish", channel: "participants:questions", event: "ask" }),
  );
  expect(socket.closed?.code).toBe(CLOSE_UNAUTHORIZED);
});
