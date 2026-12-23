import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { DbClient } from "../db/factory.js";
import { allowedEmailsRepository } from "../db/repositories/allowed-emails.js";
import { auditRepository } from "../db/repositories/audit.js";
import { canvasesRepository } from "../db/repositories/canvases.js";
import { orgMembersRepository } from "../db/repositories/org-members.js";
import { orgsRepository } from "../db/repositories/orgs.js";
import { settingsRepository } from "../db/repositories/settings.js";
import { teamsRepository } from "../db/repositories/teams.js";
import { usersRepository } from "../db/repositories/users.js";
import { DIALECTS, makeTestDb } from "../db/testing.js";
import { CLOSE_UNAUTHORIZED } from "../realtime/hub.js";
import {
  connectMcp,
  type Harness,
  jsonOf,
  makeHarness,
  mcpIsError,
  mcpPayload,
  scenarioConfig,
} from "./scenario-harness.js";

/**
 * Lifecycle + collision scenarios for canvas editor roles (editor-roles plan U12; R5, R22,
 * AE12, AE18, KTD14) over the REAL composed app — gateway → orgIds → role resolver →
 * management / draft / MCP / realtime. The headline invariant: a role change (removal,
 * demotion, org departure, transfer) takes effect on the NEXT request on every surface,
 * with no reconcile job and no timing beyond "next request" (the realtime sweep is the
 * heartbeat the server runs; the scenario invokes it directly).
 */

const OWNER = "owner@example.com"; // Acme member; canvas owner
const EDITOR = "editor@example.com"; // Acme member; granted editor
const MATE = "mate@contractor.test"; // Acme member via the contractor.test domain
const NEWBIE = "newbie@example.com"; // never signed in before the scenario needs them

function editorConfig() {
  return scenarioConfig({
    CANVAS_DROP_ORG_NAME: "Acme",
    CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com,contractor.test",
  });
}

async function seedAcme(client: DbClient): Promise<string> {
  const org = await orgsRepository(client).ensureOrg({
    name: "Acme",
    slug: "acme",
    domains: ["example.com", "contractor.test"],
  });
  return org.id;
}

/** Sign everyone in once (materializes org membership) and publish a backend-on canvas. */
async function setupCanvas(
  h: Harness,
  people: string[],
): Promise<{ canvasId: string; slug: string }> {
  for (const who of people) await (await h.GET(who, "/api/me")).text();
  const pasteRes = await h.SEND(OWNER, "POST", "/api/canvases/paste", {
    html: "<h1>owner content</h1>",
    title: "Roles doc",
    backendEnabled: true,
  });
  expect(pasteRes.status).toBe(201);
  const cv = await jsonOf<{ id: string; slug: string }>(pasteRes);
  return { canvasId: cv.id, slug: cv.slug };
}

function timeout(ms: number, what: string): Promise<never> {
  return new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms),
  );
}

async function userId(client: DbClient, email: string): Promise<string> {
  const u = await usersRepository(client).findByEmail(email);
  if (!u) throw new Error(`seed: ${email} missing`);
  return u.id;
}

/** Raw-body draft write as `email` (the same route the dashboard autosave uses), carrying
 *  the file's current hash as `If-Draft-File-Hash` the way the editor does — a write with
 *  no precondition is refused whenever another user wrote the entry last (KTD8). A caller
 *  who can't read the draft sends none (and is expected to be refused anyway). */
async function putDraft(h: Harness, email: string, canvasId: string, content: string) {
  const view = await h.GET(email, `/api/canvases/${canvasId}/draft`);
  let hash: string | undefined;
  if (view.status === 200) {
    const { files } = await jsonOf<{ files: Array<{ path: string; hash: string }> }>(view);
    hash = files.find((f) => f.path === "index.html")?.hash;
  } else {
    await view.text();
  }
  return h.app.request(`/api/canvases/${canvasId}/draft/file?path=index.html`, {
    method: "PUT",
    headers: h.headers(email, {
      "Sec-Fetch-Site": "same-origin",
      "content-type": "application/octet-stream",
      ...(hash ? { "If-Draft-File-Hash": hash } : {}),
    }),
    body: content,
  });
}

async function roleOf(h: Harness, email: string, canvasId: string): Promise<string | null> {
  const res = await h.GET(email, `/api/canvases/${canvasId}`);
  if (res.status === 404) {
    await res.text();
    return null;
  }
  expect(res.status).toBe(200);
  return (await jsonOf<{ role: string }>(res)).role;
}

/** The people-list entry id for `email` (`member:<rowId>` / `pending:<invitationId>`). */
async function entryIdFor(
  h: Harness,
  canvasId: string,
  email: string,
  actor = OWNER,
): Promise<string> {
  const res = await h.GET(actor, `/api/canvases/${canvasId}/allowlist`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { entries?: PeopleRow[] } | PeopleRow[];
  const entries = Array.isArray(body) ? body : (body.entries ?? []);
  const hit = entries.find((e) => e.email?.toLowerCase() === email.toLowerCase());
  if (!hit) throw new Error(`people list has no entry for ${email}`);
  return hit.id;
}
interface PeopleRow {
  id: string;
  email?: string | null;
  role?: string;
}

async function grant(
  h: Harness,
  canvasId: string,
  body: { email?: string; teamId?: string; role?: "viewer" | "editor" },
) {
  const res = await h.SEND(OWNER, "POST", `/api/canvases/${canvasId}/allowlist`, body);
  expect([200, 201]).toContain(res.status);
  await res.text();
}

describe.each(DIALECTS)("editor role scenarios [%s]", (dialect) => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  it("compares saved drafts without initialising them or following later writes", async () => {
    client = await makeTestDb(dialect);
    await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId: id } = await setupCanvas(h, [OWNER, EDITOR, NEWBIE]);
    await grant(h, id, { email: EDITOR, role: "editor" });
    const url = `/api/canvases/${id}/versions/draft/inspect?versionId=`;
    const before = await h.repos.drafts.getByCanvas(id);
    expect((await h.GET(EDITOR, url + "draft")).status).toBe(before ? 200 : 404);
    expect(await h.repos.drafts.getByCanvas(id)).toEqual(before);
    expect((await putDraft(h, OWNER, id, "first")).ok).toBe(true);
    const { versionId } = await jsonOf<{ versionId: string }>(await h.GET(EDITOR, url + "draft"));
    const read = `${url}${versionId}&path=index.html`;
    const preview = `/api/canvases/${id}/versions/0/inspect?preview=1&versionId=`;
    expect((await h.GET(EDITOR, preview + "draft")).status).toBe(400);
    expect((await h.GET(NEWBIE, preview + versionId)).status).toBe(404);
    const { src } = await jsonOf<{ src: string }>(await h.GET(EDITOR, preview + versionId));
    const page = await h.GET(EDITOR, src);
    expect(page.headers.get("content-security-policy")).toContain("script-src 'none'");
    expect(await page.text()).toBe("first");
    expect((await h.GET(EDITOR, src.replace("/site-", "/run-"))).status).toBe(404);
    expect((await h.GET(NEWBIE, src)).status).toBe(404);
    expect((await h.GET(NEWBIE, read)).status).toBe(404);
    expect(await (await h.GET(EDITOR, read)).json()).toMatchObject({ text: "first" });
    expect((await putDraft(h, OWNER, id, "second")).ok).toBe(true);
    expect((await h.GET(EDITOR, read)).status).toBe(404);
    expect((await h.GET(EDITOR, src)).status).toBe(404);
  });
  it("keeps historical site access scoped to the one owner and live direct and team editors", async () => {
    client = await makeTestDb(dialect);
    const orgId = await seedAcme(client);
    const admin = "admin@example.com";
    // The usual harness defaults to the owner when no test header is set.
    const h = makeHarness(client, {
      config: editorConfig(),
      strategy: {
        async resolveIdentity(c) {
          const email = c.req.header("x-test-user");
          return email ? { sub: `dev:${email}`, email, name: email } : null;
        },
      },
    });
    const { canvasId: id } = await setupCanvas(h, [OWNER, EDITOR, MATE, NEWBIE, admin]);
    const base = `/api/canvases/${id}`;
    const version = await h.repos.versions.findReadyByNumber(id, 1);
    const root = `${base}/versions/1/preview/${version?.id}/site/`;
    const info = `${base}/versions/1/inspect?preview=1&versionId=${version?.id}`;
    await grant(h, id, { email: EDITOR, role: "editor" });
    await grant(h, id, { email: NEWBIE, role: "viewer" });
    const { team } = await jsonOf<{ team: { id: string } }>(
      await h.SEND(OWNER, "POST", "/api/teams", { orgId, name: "Reviewers" }),
    );
    await h.SEND(OWNER, "POST", `/api/teams/${team.id}/members`, { email: MATE });
    await grant(h, id, { teamId: team.id, role: "editor" });
    await h.repos.canvases.setAccess(id, "public_link");
    expect((await h.repos.users.findByEmail(admin))?.isAdmin).toBe(true);
    const before = await h.repos.drafts.getByCanvas(id);
    const token = (await h.repos.canvases.findById(id))?.publicationToken;
    for (const who of [NEWBIE, admin, null]) {
      for (const path of [
        root,
        `${root}index.html`,
        info,
        `${base}/versions/draft/inspect?versionId=draft`,
        root.replace("site/", "run/"),
      ]) {
        expect((await h.GET(who, path)).status, `${who} ${path}`).toBe(who ? 404 : 401);
      }
    }
    for (const who of [OWNER, EDITOR, MATE]) {
      const target = await h.GET(who, info);
      expect(await target.json()).toMatchObject({
        kind: "site",
        src: expect.stringMatching(new RegExp(`^${root.slice(0, -1)}-[a-f0-9]{32}/$`)),
        path: "index.html",
      });
      const result = await h.GET(who, `${root}?edit=1`);
      expect(await result.text()).toBe("<h1>owner content</h1>");
      expect(result.headers.get("content-security-policy")).toContain("script-src 'none'");
      expect(result.headers.get("cache-control")).toContain("no-store");
    }
    // Without an app session the key belongs to the account.
    const embed = async (who: string, path: string) =>
      (
        await h.app.request(path, {
          headers: {
            "x-test-user": who,
            "sec-fetch-site": "cross-site",
            "sec-fetch-dest": "image",
          },
        })
      ).status;
    const { src } = await jsonOf<{ src: string }>(await h.GET(EDITOR, info));
    expect(await embed(EDITOR, `${src}index.html`)).toBe(200);
    expect(await embed(OWNER, `${src}index.html`)).toBe(403);
    expect(await embed(EDITOR, `${root}index.html`)).toBe(403);
    expect((await h.GET(EDITOR, `${root}no.js`)).status).toBe(404);
    await h.SEND(OWNER, "DELETE", `${base}/allowlist/team:${team.id}`);
    expect((await h.GET(MATE, `${root}index.html`)).status).toBe(404);
    expect((await h.GET(EDITOR, root)).status).toBe(200);
    expect(await h.repos.drafts.getByCanvas(id)).toEqual(before);
    expect((await h.repos.canvases.findById(id))?.publicationToken).toBe(token);
  });

  it("streams only the pinned recording to current editors on every seek", async () => {
    client = await makeTestDb(dialect);
    await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { id } = await jsonOf<{ id: string }>(
      await h.SEND(OWNER, "POST", "/api/canvases", { title: "Film" }),
    );
    const base = `/api/canvases/${id}`;
    const path = "films/first #1+%23?.mp4";
    const put = async (body: string) => {
      const response = await h.app.request(`${base}/draft/file?path=${encodeURIComponent(path)}`, {
        method: "PUT",
        headers: h.headers(OWNER, {
          "Sec-Fetch-Site": "same-origin",
          "content-type": "application/octet-stream",
        }),
        body,
      });
      expect(response.status).toBe(200);
    };
    await put("first cut");
    const { versionId } = await jsonOf<{ versionId: string }>(
      await h.SEND(OWNER, "POST", `${base}/publish`, {}),
    );
    await put("second cut");
    await h.SEND(OWNER, "POST", `${base}/publish`, {});
    await put("third cut");
    const info = `${base}/versions/1/inspect?preview=1&versionId=${versionId}`;
    const url = `${base}/versions/1/preview/${versionId}/media/films/${encodeURIComponent(path.slice(6))}`;
    const seek = (who: string, range = "bytes=1-3") =>
      h.app.request(url, { headers: h.headers(who, { Range: range }) });
    await h.GET(EDITOR, "/api/me");
    await grant(h, id, { email: EDITOR, role: "viewer" });
    expect((await h.GET(EDITOR, info)).status).toBe(404);
    expect((await seek(EDITOR)).status).toBe(404);
    await grant(h, id, { email: MATE, role: "editor" });
    await h.GET(MATE, "/api/me");
    expect(await (await h.GET(MATE, info)).json()).toMatchObject({
      kind: "media",
      path,
      src: url,
      versionId,
    });
    for (const bad of [
      url.replace("/versions/1/", "/versions/2/"),
      url.replace(versionId, "missing"),
      url.replace("films/", "films%2F"),
      `${url}x`,
      `${info}&path=index.html`,
    ]) {
      expect((await h.GET(OWNER, bad)).status).toBe(404);
    }
    const head = await h.app.request(url, { method: "HEAD", headers: h.headers(OWNER) });
    expect(head.headers.get("content-length")).toBe("9");
    expect(head.headers.get("content-type")).toBe("video/mp4");
    expect(await head.text()).toBe("");
    const part = await seek(MATE);
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 1-3/9");
    expect(part.headers.get("cache-control")).toContain("no-store");
    expect(await part.text()).toBe("irs");
    expect((await seek(OWNER, "bytes=9-")).status).toBe(416);
    const cached = await h.app.request(url, {
      headers: h.headers(OWNER, { "If-None-Match": part.headers.get("etag") ?? "" }),
    });
    expect(cached.status).toBe(304);
    await h.SEND(OWNER, "DELETE", `${base}/allowlist/${await entryIdFor(h, id, MATE)}`);
    expect((await seek(MATE)).status).toBe(404);
    expect(await (await h.GET(OWNER, url)).text()).toBe("first cut");
    expect(
      await (await h.GET(OWNER, `${base}/draft/file?path=${encodeURIComponent(path)}`)).text(),
    ).toBe("third cut");
    const pin = await jsonOf<{ versionId: string }>(
      await h.GET(OWNER, base + "/versions/draft/inspect?versionId=draft"),
    );
    const saved = url.replace("/versions/1/", "/versions/0/").replace(versionId, pin.versionId);
    const audioRange = (who: string) =>
      h.app.request(saved, { headers: h.headers(who, { Range: "bytes=0-4" }) });
    expect((await audioRange(EDITOR)).status).toBe(404);
    const tail = await audioRange(OWNER);
    expect(tail.status).toBe(206);
    expect(await tail.text()).toBe("third");
    await put("next cut");
    expect((await audioRange(OWNER)).status).toBe(404);
    await h.SEND(OWNER, "DELETE", `${base}/versions/1`);
    expect((await seek(OWNER)).status).toBe(404);
  });

  it("shows a saved image on its own, and never a file that could run scripts", async () => {
    client = await makeTestDb(dialect);
    await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { id } = await jsonOf<{ id: string }>(
      await h.SEND(OWNER, "POST", "/api/canvases", { title: "Photos" }),
    );
    const base = `/api/canvases/${id}`;
    for (const path of [
      "index.html",
      "img/quay.png",
      "img/mark.svg",
      "run.js",
      "book.pdf",
      "item.zip",
      "type.woff2",
    ]) {
      const saved = await h.app.request(`${base}/draft/file?path=${encodeURIComponent(path)}`, {
        method: "PUT",
        headers: h.headers(OWNER, {
          "Sec-Fetch-Site": "same-origin",
          "content-type": "application/octet-stream",
        }),
        body: `saved ${path}`,
      });
      expect(saved.status).toBe(200);
    }
    const { versionId } = await jsonOf<{ versionId: string }>(
      await h.SEND(OWNER, "POST", `${base}/publish`, {}),
    );
    const info = (path: string) =>
      `${base}/versions/1/inspect?preview=1&versionId=${versionId}&path=${encodeURIComponent(path)}`;
    const media = (path: string) => `${base}/versions/1/preview/${versionId}/media/${path}`;
    expect(await (await h.GET(OWNER, info("img/quay.png"))).json()).toMatchObject({
      kind: "media",
      path: "img/quay.png",
      src: media("img/quay.png"),
    });
    const image = await h.GET(OWNER, media("img/quay.png"));
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(image.headers.get("cache-control")).toContain("no-store");
    expect(await image.text()).toBe("saved img/quay.png");
    await h.GET(EDITOR, "/api/me");
    await grant(h, id, { email: EDITOR, role: "viewer" });
    expect((await h.GET(EDITOR, media("img/quay.png"))).status).toBe(404);
    for (const path of ["book.pdf", "item.zip", "type.woff2"]) {
      const src = media(path).replace("/media/", "/document/");
      expect(await (await h.GET(OWNER, info(path))).json()).toMatchObject({
        kind: "document",
        src,
      });
      const doc = await h.GET(OWNER, src);
      expect(doc.headers.get("content-disposition")).toBe("attachment");
      expect(doc.headers.get("content-type")).toBe("application/octet-stream");
      expect(doc.headers.get("cache-control")).toContain("no-store");
      expect(await doc.text()).toBe("saved " + path);
      expect((await h.GET(OWNER, media(path))).status).toBe(404);
      expect((await h.GET(EDITOR, src)).status).toBe(404);
    }
    for (const path of ["img/mark.svg", "index.html", "run.js"]) {
      expect((await h.GET(OWNER, media(path).replace("/media/", "/document/"))).status).toBe(404);
      expect((await h.GET(OWNER, info(path))).status, path).toBe(404);
      expect((await h.GET(OWNER, media(path))).status, path).toBe(404);
    }
  });

  it("F1/F4/F6/F7: two editors collaborate with conflict protection, then ownership transfers and the former owner is demoted and removed", async () => {
    client = await makeTestDb(dialect);
    await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId, slug } = await setupCanvas(h, [OWNER, EDITOR, MATE]);
    const editorId = await userId(client, EDITOR);

    // F1: direct people-list grants make both colleagues effective editors immediately.
    await grant(h, canvasId, { email: EDITOR, role: "editor" });
    await grant(h, canvasId, { email: MATE, role: "editor" });
    expect(await roleOf(h, EDITOR, canvasId)).toBe("editor");
    expect(await roleOf(h, MATE, canvasId)).toBe("editor");

    // Per-file concurrency also means editors working on different paths do not block
    // one another. Both writes survive before the same-file conflict witness below.
    expect((await putDraft(h, EDITOR, canvasId, "<h1>baseline</h1>")).status).toBe(200);
    const mateFile = await h.app.request(`/api/canvases/${canvasId}/draft/file?path=mate.html`, {
      method: "PUT",
      headers: h.headers(MATE, {
        "Sec-Fetch-Site": "same-origin",
        "content-type": "application/octet-stream",
      }),
      body: "<p>mate path</p>",
    });
    expect(mateFile.status).toBe(200);
    const editorFile = await h.app.request(
      `/api/canvases/${canvasId}/draft/file?path=editor.html`,
      {
        method: "PUT",
        headers: h.headers(EDITOR, {
          "Sec-Fetch-Site": "same-origin",
          "content-type": "application/octet-stream",
        }),
        body: "<p>editor path</p>",
      },
    );
    expect(editorFile.status).toBe(200);
    expect(
      await (await h.GET(MATE, `/api/canvases/${canvasId}/draft/file?path=mate.html`)).text(),
    ).toBe("<p>mate path</p>");
    expect(
      await (await h.GET(EDITOR, `/api/canvases/${canvasId}/draft/file?path=editor.html`)).text(),
    ).toBe("<p>editor path</p>");

    // F7: both editors open the same file at the same version. The first write lands;
    // the second carries the now-stale hash and is refused instead of overwriting it.
    const open = await h.GET(EDITOR, `/api/canvases/${canvasId}/draft`);
    const { files } = await jsonOf<{ files: Array<{ path: string; hash: string }> }>(open);
    const sharedHash = files.find((file) => file.path === "index.html")?.hash;
    if (!sharedHash) throw new Error("index.html hash missing");

    const first = await h.app.request(`/api/canvases/${canvasId}/draft/file?path=index.html`, {
      method: "PUT",
      headers: h.headers(EDITOR, {
        "Sec-Fetch-Site": "same-origin",
        "content-type": "application/octet-stream",
        "If-Draft-File-Hash": sharedHash,
      }),
      body: "<h1>editor wins</h1>",
    });
    expect(first.status).toBe(200);
    await first.text();
    const stale = await h.app.request(`/api/canvases/${canvasId}/draft/file?path=index.html`, {
      method: "PUT",
      headers: h.headers(MATE, {
        "Sec-Fetch-Site": "same-origin",
        "content-type": "application/octet-stream",
        "If-Draft-File-Hash": sharedHash,
      }),
      body: "<h1>mate overwrites</h1>",
    });
    expect(stale.status).toBe(409);
    expect(await jsonOf<{ code: string; path: string }>(stale)).toMatchObject({
      code: "DRAFT_CONFLICT",
      path: "index.html",
    });
    expect((await putDraft(h, MATE, canvasId, "<h1>mate after refresh</h1>")).status).toBe(200);

    // F4: transfer is owner-only and promotes the chosen direct editor; the former
    // owner remains an editor so the hand-off does not strand their work.
    const transfer = await h.SEND(OWNER, "POST", `/api/canvases/${canvasId}/transfer`, {
      toUserId: editorId,
    });
    expect(transfer.status).toBe(200);
    await transfer.text();
    expect(await roleOf(h, EDITOR, canvasId)).toBe("owner");
    expect(await roleOf(h, OWNER, canvasId)).toBe("editor");

    // F6: the new owner can demote and then remove the former owner. Demotion retains
    // view access through the row; removal closes the Restricted canvas completely.
    const formerOwnerEntry = await entryIdFor(h, canvasId, OWNER, EDITOR);
    const demote = await h.SEND(
      EDITOR,
      "PATCH",
      `/api/canvases/${canvasId}/allowlist/${formerOwnerEntry}`,
      { role: "viewer" },
    );
    expect(demote.status).toBe(200);
    await demote.text();
    expect(await roleOf(h, OWNER, canvasId)).toBeNull();
    expect((await h.GET(OWNER, `/c/${slug}/`)).status).toBe(200);

    const remove = await h.SEND(
      EDITOR,
      "DELETE",
      `/api/canvases/${canvasId}/allowlist/${formerOwnerEntry}`,
    );
    expect([200, 204]).toContain(remove.status);
    await remove.text();
    const gone = await h.GET(OWNER, `/c/${slug}/`);
    expect(gone.status).toBe(404);
    await gone.text();
  });

  it("AE12: a demoted editor loses management, draft and MCP on the next request; the live socket survives as a viewer and drops once the row is removed", async () => {
    client = await makeTestDb(dialect);
    const acmeId = await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId, slug } = await setupCanvas(h, [OWNER, EDITOR]);
    const editorId = await userId(client, EDITOR);
    const caps = await h.SEND(OWNER, "PATCH", `/api/canvases/${canvasId}/capabilities`, {
      realtime: true,
    });
    expect(caps.status).toBe(200);
    await caps.text();

    await grant(h, canvasId, { email: EDITOR, role: "editor" });

    // Baseline: the editor manages the canvas on every surface.
    expect(await roleOf(h, EDITOR, canvasId)).toBe("editor");
    expect((await putDraft(h, EDITOR, canvasId, "<h1>editor draft</h1>")).status).toBe(200);
    const mcp = await connectMcp(h, {
      userId: editorId,
      orgIds: new Set([acmeId]),
      tenancyActive: true,
    });
    expect(
      mcpIsError(await mcp.callTool({ name: "get_canvas", arguments: { id: canvasId } })),
    ).toBe(false);

    const server = await h.listen();
    let sock: WebSocket | null = null;
    try {
      // The editor holds a live socket on the PRIVATE canvas purely by role.
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/v1/c/${slug}/realtime`, {
        headers: h.headers(EDITOR),
      });
      sock = ws;
      const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
      const opened = new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("unexpected-response", (_req, res) =>
          reject(new Error(`handshake refused: ${res.statusCode}`)),
        );
        ws.once("error", reject);
      });
      await Promise.race([opened, timeout(3000, "socket open")]);

      // The owner demotes the editor to viewer.
      const demote = await h.SEND(
        OWNER,
        "PATCH",
        `/api/canvases/${canvasId}/allowlist/${await entryIdFor(h, canvasId, EDITOR)}`,
        { role: "viewer" },
      );
      expect(demote.status).toBe(200);
      await demote.text();

      // The realtime sweep (what the heartbeat runs) KEEPS the socket: demotion removes the
      // management role, not the door — a listed viewer opens the canvas at every rung
      // (restricted access model), private included.
      await h.hub.revalidateCanvas(canvasId);
      // `dropConn` removes the connection synchronously inside the sweep, so the count is
      // a deterministic witness that the socket survived (no wall-clock race).
      expect(h.hub.connectionCount(canvasId)).toBe(1);
      // Removing the row closes the door, and with it the socket (unauthorized close code).
      const revoke = await h.SEND(
        OWNER,
        "DELETE",
        `/api/canvases/${canvasId}/allowlist/${await entryIdFor(h, canvasId, EDITOR)}`,
      );
      expect([200, 204]).toContain(revoke.status);
      await revoke.text();
      await h.hub.revalidateCanvas(canvasId);
      expect(h.hub.connectionCount(canvasId)).toBe(0);
      expect(await Promise.race([closed, timeout(3000, "socket close")])).toBe(CLOSE_UNAUTHORIZED);
    } finally {
      // A still-open client socket would hold the server's close() forever.
      sock?.terminate();
      await server.close();
    }

    // Next request on every other surface: not found (a viewer has no management role).
    expect(await roleOf(h, EDITOR, canvasId)).toBeNull();
    const put = await putDraft(h, EDITOR, canvasId, "<h1>too late</h1>");
    expect(put.status).toBe(404);
    await put.text();
    const again = await mcp.callTool({ name: "get_canvas", arguments: { id: canvasId } });
    expect(mcpIsError(again)).toBe(true);
    // The owner's draft content is exactly what the editor last saved — nothing after.
    const draft = await h.GET(OWNER, `/api/canvases/${canvasId}/draft/file?path=index.html`);
    expect(await draft.text()).toBe("<h1>editor draft</h1>");
  });

  it("AE18: the owner removed from an editor team is still the owner — every owner route succeeds", async () => {
    client = await makeTestDb(dialect);
    const acmeId = await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId } = await setupCanvas(h, [OWNER, EDITOR]);
    const ownerId = await userId(client, OWNER);

    // EDITOR creates the team and adds the OWNER; the owner grants that team editor.
    const teamRes = await h.SEND(EDITOR, "POST", "/api/teams", { orgId: acmeId, name: "Design" });
    expect(teamRes.status).toBe(201);
    const { team } = await jsonOf<{ team: { id: string } }>(teamRes);
    const add = await h.SEND(EDITOR, "POST", `/api/teams/${team.id}/members`, { email: OWNER });
    expect(add.status).toBe(200);
    await add.text();
    await grant(h, canvasId, { teamId: team.id, role: "editor" });
    expect(await teamsRepository(client).isTeamMember(team.id, ownerId)).toBe(true);
    expect(await roleOf(h, OWNER, canvasId)).toBe("owner");

    // The team creator removes the owner from the editor team.
    const remove = await h.SEND(EDITOR, "DELETE", `/api/teams/${team.id}/members/${ownerId}`);
    expect([200, 204]).toContain(remove.status);
    await remove.text();
    expect(await teamsRepository(client).isTeamMember(team.id, ownerId)).toBe(false);

    // Still the owner: read, settings, draft, people list, and the owner-only delete.
    expect(await roleOf(h, OWNER, canvasId)).toBe("owner");
    const settings = await h.SEND(OWNER, "PATCH", `/api/canvases/${canvasId}/settings`, {
      title: "Still mine",
    });
    expect(settings.status).toBe(200);
    await settings.text();
    expect((await putDraft(h, OWNER, canvasId, "<h1>owner edit</h1>")).status).toBe(200);
    const people = await h.GET(OWNER, `/api/canvases/${canvasId}/allowlist`);
    expect(people.status).toBe(200);
    await people.text();
    // And the teammate who stayed on the team is an editor, not an owner.
    expect(await roleOf(h, EDITOR, canvasId)).toBe("editor");
    const del = await h.SEND(OWNER, "DELETE", `/api/canvases/${canvasId}`);
    expect([200, 204]).toContain(del.status);
    await del.text();
  });

  it("explains only visible subjects, anticipates overlapping access and tracks actual requests", async () => {
    client = await makeTestDb(dialect);
    const org = await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId: id, slug } = await setupCanvas(h, [OWNER, EDITOR, MATE]);
    const base = `/api/canvases/${id}/allowlist`;
    const explain = (who: string, entryId: string, memberId?: string) =>
      h.GET(
        who,
        `${base}/explain?entryId=${encodeURIComponent(entryId)}${memberId ? `&memberId=${memberId}` : ""}`,
      );
    const url = `/c/${slug}/`;
    expect((await h.GET(MATE, url)).status).toBe(404);
    for (const entry of [MATE, "someone@unknown.test", "member:missing"]) {
      expect((await explain(OWNER, entry)).status).toBe(404);
    }
    await grant(h, id, { email: MATE });
    await grant(h, id, { email: EDITOR, role: "editor" });
    await grant(h, id, { email: NEWBIE });
    const roster = await jsonOf<{ entries: Array<{ id: string; email: string }> }>(
      await h.GET(OWNER, base),
    );
    const direct = roster.entries.find((e) => e.email === MATE)?.id ?? "";
    const pending = roster.entries.find((e) => e.email === NEWBIE)?.id ?? "";
    const before = h.mailer.sent.length;
    expect((await explain(MATE, direct)).status).toBe(404);
    expect(await (await explain(EDITOR, direct)).json()).toMatchObject({
      role: "viewer",
      access: "allowed",
      afterRemoval: "denied",
      password: false,
    });
    expect(await (await explain(OWNER, pending)).json()).toMatchObject({ access: "pending" });
    expect(h.mailer.sent).toHaveLength(before);
    expect((await h.GET(MATE, url)).status).toBe(200);
    const teams = teamsRepository(client);
    const owner = await userId(client, OWNER),
      viewer = await userId(client, MATE);
    const team = await teams.create({ orgId: null, name: "Design", createdBy: owner });
    await teams.addMember(team.id, owner);
    await teams.addMember(team.id, viewer);
    expect(
      (await h.SEND(OWNER, "POST", base, { teamId: team.id, file: "unavailable.csv" })).status,
    ).toBe(400);
    await grant(h, id, { teamId: team.id, role: "editor" });
    const grantId = `team:${team.id}`;
    const visible = await (await explain(OWNER, direct)).json();
    expect(visible).toMatchObject({
      access: "allowed",
      role: "editor",
      afterRemoval: "allowed",
      paths: ["Direct grant", "Team · Design"],
    });
    expect(await (await explain(OWNER, grantId, viewer)).json()).toMatchObject({
      afterRemoval: "allowed",
    });
    expect((await explain(EDITOR, grantId, viewer)).status).toBe(404);
    const redacted = await (await explain(EDITOR, direct)).json();
    expect(redacted).toMatchObject({
      hidden: true,
      paths: ["Direct grant"],
      afterRemoval: "unknown",
    });
    expect(JSON.stringify(redacted)).not.toContain("Design");
    const agent = await connectMcp(h, {
      userId: owner,
      orgIds: new Set([org]),
      tenancyActive: true,
    });
    try {
      expect(
        mcpIsError(
          await agent.callTool({
            name: "grant_access",
            arguments: { id, teamId: team.id, file: "unavailable.csv" },
          }),
        ),
      ).toBe(true);
      const card = await h.GET(EDITOR, `/api/canvases/${id}/link-card`);
      expect(card.status).toBe(200);
      expect((await h.GET(NEWBIE, `/api/canvases/${id}/link-card`)).status).toBe(404);
      const cardResponse = await agent.callTool({ name: "get_link_card", arguments: { id } });
      expect(mcpPayload(cardResponse)).toEqual(await card.json());
      const answer = await agent.callTool({
        name: "explain_access",
        arguments: { id, entryId: direct },
      });
      expect(mcpPayload(answer)).toMatchObject({
        access: "allowed",
        role: "editor",
        afterRemoval: "allowed",
      });
    } finally {
      await agent.close();
    }
    expect([200, 204]).toContain((await h.SEND(OWNER, "DELETE", `${base}/${direct}`)).status);
    expect((await explain(OWNER, direct)).status).toBe(404);
    expect((await h.GET(MATE, url)).status).toBe(200);
    expect(await (await explain(OWNER, grantId, viewer)).json()).toMatchObject({
      afterRemoval: "denied",
    });
    expect([200, 204]).toContain((await h.SEND(OWNER, "DELETE", `${base}/${grantId}`)).status);
    expect((await h.GET(MATE, url)).status).toBe(404);
  });
  it("checks a revoked external sign-in permit on both explanation surfaces", async () => {
    client = await makeTestDb(dialect);
    const org = await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const outsider = "permit@outside.test";
    const permits = allowedEmailsRepository(client);
    const permit = await permits.add(outsider, null);
    const { canvasId: id, slug } = await setupCanvas(h, [OWNER, outsider]);
    await grant(h, id, { email: outsider });
    const entryId = await entryIdFor(h, id, outsider);
    const query = () =>
      h.GET(OWNER, `/api/canvases/${id}/allowlist/explain?entryId=${encodeURIComponent(entryId)}`);
    expect(await (await query()).json()).toMatchObject({ access: "allowed" });
    const agent = await connectMcp(h, {
      userId: await userId(client, OWNER),
      orgIds: new Set([org]),
      tenancyActive: true,
    });
    try {
      const check = async () =>
        mcpPayload(await agent.callTool({ name: "explain_access", arguments: { id, entryId } }));
      expect(await check()).toMatchObject({ access: "allowed" });
      await permits.remove(permit.id);
      expect((await h.GET(outsider, `/c/${slug}/`)).status).not.toBe(200);
      expect(await (await query()).json()).toMatchObject({ access: "unavailable" });
      expect(await check()).toMatchObject({ access: "unavailable" });
    } finally {
      await agent.close();
    }
  });
  it("inspects and restores a single file through the same HTTP and MCP edit boundary", async () => {
    client = await makeTestDb(dialect);
    const org = await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId: id, slug } = await setupCanvas(h, [OWNER, EDITOR, MATE]);
    const base = `/api/canvases/${id}`,
      live = `/c/${slug}/`;
    await grant(h, id, { email: EDITOR, role: "editor" });
    await grant(h, id, { email: MATE, role: "viewer" });
    const readLive = async () => (await h.GET(MATE, live)).text();
    const publish = async () =>
      expect((await h.SEND(EDITOR, "POST", `${base}/publish`, {})).ok).toBe(true);
    for (const capacity of [124, 140]) {
      expect((await putDraft(h, EDITOR, id, `<h1>Capacity ${capacity}</h1>`)).ok).toBe(true);
      await publish();
      expect(await readLive()).toContain(`Capacity ${capacity}`);
    }
    const list = await jsonOf<{ versions: { versionId: string; number: number }[] }>(
      await h.GET(EDITOR, `${base}/versions`),
    );
    const old = list.versions.find((v) => v.number === 2);
    if (!old) throw new Error("Missing workshop version");
    const path = "index.html";
    const ref = { version: old.number, versionId: old.versionId, path };
    const url = `${base}/versions/2/inspect?versionId=${encodeURIComponent(ref.versionId)}&path=index.html`;
    const draft = async () =>
      jsonOf<{ files: Array<{ hash: string; path: string }> }>(
        await h.GET(EDITOR, `${base}/draft`),
      );
    const expectedHash = (await draft()).files.find((file) => file.path === path)?.hash;
    const conditionalRead = await h.app.request(`${base}/draft/file?path=index.html`, {
      headers: h.headers(EDITOR, { "If-Draft-File-Hash": "obsolete" }),
    });
    expect(conditionalRead.status).toBe(404);
    expect(expectedHash).toBeTruthy();
    const args = { ...ref, expectedHash };
    const response = await h.GET(EDITOR, url);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const text = await response.json();
    expect(text).toMatchObject({ text: "<h1>Capacity 124</h1>" });
    expect((await h.GET(MATE, url)).status).toBe(404);
    expect((await h.SEND(MATE, "POST", `${base}/restore-file`, args)).ok).toBe(false);
    for (const email of [MATE, EDITOR]) {
      const agent = await connectMcp(h, {
        userId: await userId(client, email),
        orgIds: new Set([org]),
        tenancyActive: true,
      });
      try {
        const read = await agent.callTool({ name: "inspect_version", arguments: { id, ...ref } });
        const restore = await agent.callTool({
          name: "restore_draft_file",
          arguments: { id, ...args },
        });
        expect(mcpIsError(read)).toBe(email === MATE);
        expect(mcpIsError(restore)).toBe(email === MATE);
        if (email === EDITOR) expect(mcpPayload(read)).toEqual(text);
      } finally {
        await agent.close();
      }
    }
    expect(await readLive()).toContain("Capacity 140");
    expect(await (await h.GET(EDITOR, `${base}/draft/file?path=index.html`)).text()).toContain(
      "Capacity 124",
    );
    expect((await h.SEND(EDITOR, "POST", `${base}/restore-file`, args)).status).toBe(409);
    await publish();
    expect(await readLive()).toContain("Capacity 124");
    expect((await putDraft(h, EDITOR, id, "New note")).ok).toBe(true);
    const hash = (await draft()).files.find((f) => f.path === path)?.hash;
    expect(
      (await h.SEND(EDITOR, "POST", `${base}/restore-file`, { ...args, expectedHash: hash })).ok,
    ).toBe(true);
    expect(await readLive()).toContain("Capacity 124");
  });
  it("searches only the current account's visible results over HTTP and MCP", async () => {
    client = await makeTestDb(dialect);
    const org = await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId: id } = await setupCanvas(h, [OWNER, EDITOR, MATE, NEWBIE]);
    const search = async (email: string) =>
      jsonOf<{ canvases: { id: string; relationship: string }[]; total: number }>(
        await h.GET(email, "/api/canvases/search?q=roles&limit=1"),
      );
    expect((await search(NEWBIE)).total).toBe(0);
    expect(
      (
        await h.GET(MATE, "/api/canvases/search?offset=24", {
          "X-Expected-Account": await userId(client, OWNER),
        })
      ).status,
    ).toBe(409);
    await grant(h, id, { email: MATE, role: "viewer" });
    await grant(h, id, { email: EDITOR, role: "editor" });
    expect(await search(OWNER)).toMatchObject({
      canvases: [{ id, relationship: "owner", manage: true }],
    });
    expect(
      (
        await h.SEND(
          EDITOR,
          "POST",
          `/api/canvases/${id}/draft/rename`,
          { from: "index.html", to: "other.html" },
          { "X-Expected-Account": await userId(client, OWNER) },
        )
      ).status,
    ).toBe(409);
    expect(await search(EDITOR)).toMatchObject({
      canvases: [{ id, relationship: "editor", manage: true }],
    });
    const agent = await connectMcp(h, {
      userId: await userId(client, MATE),
      orgIds: new Set([org]),
      tenancyActive: true,
    });
    const run = async () =>
      mcpPayload(
        await agent.callTool({ name: "search_canvases", arguments: { q: "roles", limit: 1 } }),
      );
    try {
      const hit = await search(MATE);
      expect(hit).toMatchObject({
        canvases: [{ id, relationship: "direct", manage: false, canClone: true }],
        total: 1,
      });
      expect(await run()).toEqual(hit);
      expect(
        (
          await h.SEND(OWNER, "PATCH", `/api/canvases/${id}/settings`, {
            password: "workshop password",
          })
        ).ok,
      ).toBe(true);
      expect(await run()).toMatchObject({
        canvases: [{ id, canClone: false, requiresPassword: true }],
      });
      const entry = await entryIdFor(h, id, MATE);
      expect((await h.SEND(OWNER, "DELETE", `/api/canvases/${id}/allowlist/${entry}`)).ok).toBe(
        true,
      );
      expect(await run()).toEqual(await search(MATE));
      expect((await search(MATE)).total).toBe(0);
    } finally {
      await agent.close();
    }
  });

  it("keeps pins private, ordered across sessions, and resolves permissions before every read", async () => {
    client = await makeTestDb(dialect);
    const org = await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId: id } = await setupCanvas(h, [OWNER, EDITOR, MATE, NEWBIE]);
    const { canvasId: second } = await setupCanvas(h, []);
    const pins = "/api/canvases/pins";
    const user = await userId(client, MATE);
    const get = async (email: string) =>
      jsonOf<{ accountId: string; canvases: Array<{ id: string }> }>(await h.GET(email, pins));
    const mutate = async (id: string, action: string) =>
      h.SEND(MATE, "POST", pins, { id, action, accountId: user });
    expect((await mutate(id, "pin")).status).toBe(404);
    expect(
      (await h.SEND(NEWBIE, "POST", pins, { id, action: "pin", accountId: user })).status,
    ).toBe(409);
    await grant(h, id, { email: MATE });
    await grant(h, second, { email: MATE });
    for (const target of [id, id, second]) expect((await mutate(target, "pin")).ok).toBe(true);
    expect((await get(MATE)).canvases.map((c) => c.id)).toEqual([id, second]);
    expect((await get(OWNER)).canvases).toEqual([]);
    expect((await get(NEWBIE)).canvases).toEqual([]);
    const agent = await connectMcp(h, {
      userId: user,
      orgIds: new Set([org]),
      tenancyActive: true,
    });
    const read = async () => mcpPayload(await agent.callTool({ name: "list_pins", arguments: {} }));
    try {
      expect(await read()).toMatchObject({ canvases: [{ id }, { id: second }] });
      expect(
        mcpIsError(await agent.callTool({ name: "update_pin", arguments: { id, action: "down" } })),
      ).toBe(false);
      expect((await get(MATE)).canvases.map((c) => c.id)).toEqual([second, id]);
      const original = await canvasesRepository(client).listPins(user);
      expect((await mutate(id, "unpin")).ok).toBe(true);
      expect((await get(MATE)).canvases).toHaveLength(1);
      if (!original[0] || !original[1]) throw new Error("Expected two pins");
      expect(await canvasesRepository(client).swapPins(user, original[0], original[1])).toBe(false);
      expect((await mutate(second, "up")).status).toBe(409);
      expect((await canvasesRepository(client).listPins(user))[0]?.position).toEqual(
        original[0].position,
      );
      expect((await mutate(id, "pin")).ok).toBe(true);
      const entry = await entryIdFor(h, id, MATE);
      expect((await h.SEND(OWNER, "DELETE", `/api/canvases/${id}/allowlist/${entry}`)).ok).toBe(
        true,
      );
      expect((await get(MATE)).canvases.map((c) => c.id)).toEqual([second]);
      expect(
        mcpIsError(await agent.callTool({ name: "update_pin", arguments: { id, action: "pin" } })),
      ).toBe(true);
      const repo = canvasesRepository(client);
      await repo.updateSettings(second, { sharedExpiresAt: Date.now() - 1 });
      expect(await read()).toEqual({ canvases: [] });
      await repo.updateSettings(second, { sharedExpiresAt: null });
      expect((await get(MATE)).canvases).toHaveLength(1);
      await repo.archive(second);
      expect(await read()).toEqual({ canvases: [] });
      await repo.unarchive(second);
      expect((await h.SEND(OWNER, "DELETE", `/api/canvases/${second}`)).ok).toBe(true);
      expect((await get(MATE)).canvases).toHaveLength(0);
      await h.audit.flush();
      const events = (await auditRepository(client).recent()).filter(
        (e) => e.action === "account_pins",
      );
      expect(events.length).toBeGreaterThanOrEqual(4);
      expect(events.every((e) => e.actorId === user && e.targetId === user)).toBe(true);
      expect(JSON.stringify(events)).not.toContain(second);
    } finally {
      await agent.close();
    }
  });

  it("publishes a file-only canvas and serves the exact encoded path in the captured access email", async () => {
    client = await makeTestDb(dialect);
    await seedAcme(client);
    await settingsRepository(client).set("config.email.invitesEnabled", true);
    const h = makeHarness(client, { config: editorConfig() });
    const { id, slug } = await jsonOf<{ id: string; slug: string }>(
      await h.SEND(OWNER, "POST", "/api/canvases", { title: "Files" }),
    );
    const file = "reports/estimate #1?+%23.csv";
    const encoded = file.split("/").map(encodeURIComponent).join("/");
    const base = `/api/canvases/${id}`;
    const content = "capacity,124";
    const write = await h.app.request(`${base}/draft/file?path=${encodeURIComponent(file)}`, {
      method: "PUT",
      headers: h.headers(OWNER, {
        "Sec-Fetch-Site": "same-origin",
        "content-type": "application/octet-stream",
      }),
      body: content,
    });
    expect(write.status).toBe(200);
    expect(await (await h.GET(OWNER, `${base}/preview/${encoded}`)).text()).toBe(content);
    expect((await h.SEND(OWNER, "POST", `${base}/publish`, {})).ok).toBe(true);
    await h.GET(MATE, "/api/me");
    const link = `/c/${slug}/${encoded}`;
    expect((await h.GET(MATE, `/c/${slug}/`)).status).toBe(404);
    expect((await h.GET(MATE, link)).status).toBe(404);
    expect(
      (await h.SEND(OWNER, "POST", `${base}/allowlist`, { email: MATE, file: "gone.csv" })).status,
    ).toBe(400);
    expect(h.mailer.sent).toHaveLength(0);
    const grantRes = await h.SEND(OWNER, "POST", `${base}/allowlist`, { email: MATE, file });
    expect(await grantRes.json()).toMatchObject({
      status: "granted",
      emailDelivery: { status: "sent" },
    });
    expect(h.mailer.sent[0]?.text).toContain(link);
    const search = async () =>
      jsonOf<{ canvases: { url: string | null }[] }>(
        await h.GET(MATE, "/api/canvases/search?q=Files"),
      );
    expect((await search()).canvases[0]?.url).toBe(h.config.baseUrl + link);
    expect(await (await h.GET(MATE, `/c/${slug}/`)).text()).toBe(content);
    expect(await (await h.GET(MATE, link)).text()).toBe(content);
    expect((await h.GET(MATE, link.replace("reports/", "reports%2F"))).status).toBe(404);
    expect(await (await h.GET(OWNER, `${base}/link-card`)).json()).toMatchObject({
      files: [{ path: file }],
    });
    await h.repos.canvases.setPassword(id, "protected");
    const gated = await search();
    expect(gated.canvases[0]?.url).toBe(`${h.config.baseUrl}/c/${slug}/`);
    expect(JSON.stringify(gated)).not.toContain("estimate");
    const second = await h.app.request(`${base}/draft/file?path=another.csv`, {
      method: "PUT",
      headers: h.headers(OWNER, {
        "Sec-Fetch-Site": "same-origin",
        "content-type": "application/octet-stream",
      }),
      body: "capacity,130",
    });
    expect(second.status).toBe(200);
    expect((await h.SEND(OWNER, "POST", `${base}/publish`, {})).ok).toBe(true);
    expect((await search()).canvases[0]?.url).toBeNull();
  });
  it("explains only visible password, expiry, guest, public and direct paths with the actual grant rules", async () => {
    client = await makeTestDb(dialect);
    await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId: id, slug } = await setupCanvas(h, [OWNER, EDITOR, MATE]);
    const explain = async (entry: string) =>
      (
        await h.GET(
          OWNER,
          `/api/canvases/${id}/allowlist/explain?entryId=${encodeURIComponent(entry)}`,
        )
      ).json();
    await grant(h, id, { email: MATE });
    await grant(h, id, { email: EDITOR, role: "editor" });
    const editor = await entryIdFor(h, id, EDITOR),
      viewer = await entryIdFor(h, id, MATE);
    const url = `/c/${slug}/`;
    const settings = `/api/canvases/${id}/settings`;
    const guest = await h.repos.canvases.addAllowlistEntry({
      canvasId: id,
      principalKind: "guest",
      email: "retired@outside.test",
    });
    expect(await explain(`guest:${guest.id}`)).toMatchObject({ access: "legacy", password: false });
    expect(
      (await h.SEND(OWNER, "PATCH", settings, { access: "whole_org", password: "sample password" }))
        .status,
    ).toBe(200);
    expect(await explain("owner")).toMatchObject({
      role: "owner",
      password: false,
      access: "allowed",
    });
    expect(await explain(editor)).toMatchObject({
      role: "editor",
      password: false,
      access: "allowed",
    });
    expect((await h.GET(EDITOR, url)).status).toBe(200);
    expect(await explain(viewer)).toMatchObject({
      role: "viewer",
      password: true,
      access: "allowed",
      afterRemoval: "allowed",
    });
    expect((await h.GET(MATE, url)).status).toBe(401);
    await h.repos.canvases.updateSettings(id, { sharedExpiresAt: Date.now() - 1 });
    expect((await h.GET(MATE, url)).status).toBe(404);
    expect(await explain(viewer)).toMatchObject({ access: "expired" });
    expect(await explain(editor)).toMatchObject({ access: "allowed", afterRemoval: "expired" });
    await h.repos.canvases.setPassword(id, null);
    await h.repos.canvases.updateSettings(id, {
      sharedExpiresAt: null,
      access: "public_link",
    });
    expect(await explain(viewer)).toMatchObject({ afterRemoval: "public", password: false });
    await usersRepository(client).setPublishPublic(await userId(client, OWNER), false);
    expect(await explain(viewer)).toMatchObject({ access: "allowed", afterRemoval: "denied" });
    expect((await h.GET(MATE, url)).status).toBe(200);
    expect((await h.GET(NEWBIE, url)).status).toBe(404);
  });
  it("viewer row + editor team: edits while the team grant stands; view-only via the row once it is removed", async () => {
    client = await makeTestDb(dialect);
    const acmeId = await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId, slug } = await setupCanvas(h, [OWNER, EDITOR]);

    // A viewer row for EDITOR on a specific_people canvas...
    await grant(h, canvasId, { email: EDITOR });
    const rung = await h.SEND(OWNER, "PATCH", `/api/canvases/${canvasId}/settings`, {
      access: "specific_people",
    });
    expect(rung.status).toBe(200);
    await rung.text();
    // ...plus an editor grant through a team they are on.
    const teamRes = await h.SEND(OWNER, "POST", "/api/teams", { orgId: acmeId, name: "Design" });
    const { team } = await jsonOf<{ team: { id: string } }>(teamRes);
    const add = await h.SEND(OWNER, "POST", `/api/teams/${team.id}/members`, { email: EDITOR });
    expect(add.status).toBe(200);
    await add.text();
    await grant(h, canvasId, { teamId: team.id, role: "editor" });

    // The editor team wins: they manage and edit.
    expect(await roleOf(h, EDITOR, canvasId)).toBe("editor");
    expect((await putDraft(h, EDITOR, canvasId, "<h1>team edit</h1>")).status).toBe(200);

    // Remove the team grant → view only, through the row that never went away.
    const remove = await h.SEND(
      OWNER,
      "DELETE",
      `/api/canvases/${canvasId}/allowlist/team:${team.id}`,
    );
    expect([200, 204]).toContain(remove.status);
    await remove.text();
    expect(await roleOf(h, EDITOR, canvasId)).toBeNull();
    const put = await putDraft(h, EDITOR, canvasId, "<h1>no longer</h1>");
    expect(put.status).toBe(404);
    await put.text();
    const view = await h.GET(EDITOR, `/c/${slug}/`);
    expect(view.status).toBe(200);
    expect(await view.text()).toContain("owner content");
  });

  it("org departure: the editor row lingers but reads as no role on the next request (no reconcile)", async () => {
    client = await makeTestDb(dialect);
    const acmeId = await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId, slug } = await setupCanvas(h, [OWNER, MATE]);
    const mateId = await userId(client, MATE);
    await grant(h, canvasId, { email: MATE, role: "editor" });
    expect(await roleOf(h, MATE, canvasId)).toBe("editor");
    expect((await putDraft(h, MATE, canvasId, "<h1>mate edit</h1>")).status).toBe(200);

    // The operator drops contractor.test from Acme and revokes the explicit membership —
    // no reconcile: the editor row stays exactly as it was.
    await orgsRepository(client).ensureOrg({
      name: "Acme",
      slug: "acme",
      domains: ["example.com"],
    });
    await orgMembersRepository(client).remove(acmeId, mateId);
    const row = await h.repos.canvases.findMemberEntry(canvasId, mateId);
    expect(row?.role).toBe("editor");

    // Next request: no management role anywhere — management and the draft are gone…
    expect(await roleOf(h, MATE, canvasId)).toBeNull();
    const put = await putDraft(h, MATE, canvasId, "<h1>outsider</h1>");
    expect(put.status).toBe(404);
    await put.text();
    // …but the lingering row still names them on the people-and-teams list, and the list
    // applies at every rung (restricted access model): they keep VIEW access exactly like
    // any invited outsider until the owner removes the row. Editing power alone is org-scoped.
    const view = await h.GET(MATE, `/c/${slug}/`);
    expect(view.status).toBe(200);
    await view.text();
    const revoke = await h.SEND(
      OWNER,
      "DELETE",
      `/api/canvases/${canvasId}/allowlist/member:${(row as { id: string }).id}`,
    );
    expect([200, 204]).toContain(revoke.status);
    await revoke.text();
    const gone = await h.GET(MATE, `/c/${slug}/`);
    expect(gone.status).toBe(404);
    await gone.text();
    // The owner-visible draft is untouched by the refused write.
    const draft = await h.GET(OWNER, `/api/canvases/${canvasId}/draft/file?path=index.html`);
    expect(await draft.text()).toBe("<h1>mate edit</h1>");
  });

  it("a pending editor invite survives a transfer and materializes under the new owner as editor", async () => {
    client = await makeTestDb(dialect);
    await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId } = await setupCanvas(h, [OWNER, EDITOR]);
    const editorId = await userId(client, EDITOR);

    // Invite someone who has never signed in, as an editor; grant EDITOR and hand over.
    // An admissible org-domain email that has never signed in becomes a PENDING entry
    // (auth-delegated Add person), carrying the invited role.
    const invite = await h.SEND(OWNER, "POST", `/api/canvases/${canvasId}/allowlist`, {
      email: NEWBIE,
      role: "editor",
    });
    const inviteBody = await invite.text();
    expect(`${invite.status} ${inviteBody}`).toMatch(/^20[01] .*pending/);
    await grant(h, canvasId, { email: EDITOR, role: "editor" });
    const transfer = await h.SEND(OWNER, "POST", `/api/canvases/${canvasId}/transfer`, {
      toUserId: editorId,
    });
    expect(transfer.status).toBe(200);
    await transfer.text();
    expect(await roleOf(h, EDITOR, canvasId)).toBe("owner");
    expect(await roleOf(h, OWNER, canvasId)).toBe("editor");

    // The invitee's first sign-in materializes the grant — under the NEW owner, as editor.
    await (await h.GET(NEWBIE, "/api/me")).text();
    expect(await roleOf(h, NEWBIE, canvasId)).toBe("editor");
    const newbieId = await userId(client, NEWBIE);
    expect((await h.repos.canvases.findMemberEntry(canvasId, newbieId))?.role).toBe("editor");
    expect((await putDraft(h, NEWBIE, canvasId, "<h1>newbie</h1>")).status).toBe(200);
    // The new owner's people list carries them as an editor.
    const people = await h.GET(EDITOR, `/api/canvases/${canvasId}/allowlist`);
    expect(people.status).toBe(200);
    const { entries } = await jsonOf<{ entries: PeopleRow[] }>(people);
    expect(entries.find((e) => e.email === NEWBIE)).toMatchObject({ role: "editor" });
    // ...and the previous owner now sits in it as an editor.
    expect(entries.find((e) => e.email === OWNER)).toMatchObject({ role: "editor" });
  });

  it("review #7/#15: the owner's people list carries transfer candidates from editor TEAMS; re-adding a team without a role keeps it an editor", async () => {
    client = await makeTestDb(dialect);
    const acmeId = await seedAcme(client);
    const h = makeHarness(client, { config: editorConfig() });
    const { canvasId } = await setupCanvas(h, [OWNER, EDITOR, MATE]);
    const editorId = await userId(client, EDITOR);
    const mateId = await userId(client, MATE);

    // MATE becomes an editor only through a team; EDITOR directly.
    const teamRes = await h.SEND(OWNER, "POST", "/api/teams", { orgId: acmeId, name: "Design" });
    const { team } = await jsonOf<{ team: { id: string } }>(teamRes);
    const add = await h.SEND(OWNER, "POST", `/api/teams/${team.id}/members`, { email: MATE });
    expect(add.status).toBe(200);
    await add.text();
    await grant(h, canvasId, { teamId: team.id, role: "editor" });
    await grant(h, canvasId, { email: EDITOR, role: "editor" });

    // The owner sees BOTH as transfer candidates (team-derived editors included).
    const owned = await h.GET(OWNER, `/api/canvases/${canvasId}/allowlist`);
    const body = await jsonOf<{ transferCandidates?: Array<{ id: string }> }>(owned);
    expect((body.transferCandidates ?? []).map((c) => c.id).sort()).toEqual(
      [editorId, mateId].sort(),
    );
    // An editor sees no candidates at all (owner-only projection).
    const asEditor = await h.GET(EDITOR, `/api/canvases/${canvasId}/allowlist`);
    expect(
      (await jsonOf<{ transferCandidates?: unknown }>(asEditor)).transferCandidates,
    ).toBeUndefined();

    // Re-adding the team with NO role must not demote it (review #15).
    const again = await h.SEND(OWNER, "POST", `/api/canvases/${canvasId}/allowlist`, {
      teamId: team.id,
    });
    expect(again.status).toBe(200);
    expect(await jsonOf<{ status: string; role: string }>(again)).toMatchObject({
      status: "already_added",
      role: "editor",
    });
    expect(await roleOf(h, MATE, canvasId)).toBe("editor");
  });
});
