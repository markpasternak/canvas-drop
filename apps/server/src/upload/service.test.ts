import { createHash } from "node:crypto";
import { type Config, loadConfig } from "@canvas-drop/shared";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuditLog } from "../audit/audit-log.js";
import { makeOrgMembershipResolver } from "../auth/org-membership.js";
import { purgeCanvas } from "../canvas/purge.js";
import { blobKey } from "../canvas/storage-keys.js";
import type { DbClient } from "../db/factory.js";
import { auditRepository } from "../db/repositories/audit.js";
import { canvasesRepository } from "../db/repositories/canvases.js";
import { draftsRepository } from "../db/repositories/drafts.js";
import { orgMembersRepository } from "../db/repositories/org-members.js";
import { orgsRepository } from "../db/repositories/orgs.js";
import { uploadSessionsRepository } from "../db/repositories/upload-sessions.js";
import { usersRepository } from "../db/repositories/users.js";
import { versionsRepository } from "../db/repositories/versions.js";
import { DIALECTS, makeTestDb } from "../db/testing.js";
import { deployEngine } from "../deploy/engine.js";
import { draftService } from "../draft/service.js";
import type { StorageDriver } from "../storage/driver.js";
import { memStorage } from "../storage/mem.js";
import { collectImports, type DraftImportRequest, importPrefix } from "./draft-import.js";
import { hashUploadId } from "./handle.js";
import { PART_BYTES } from "./parts.js";
import { FINALIZE_LEASE_MS, type ManifestInput, UPLOAD_TTL_MS, uploadService } from "./service.js";

const config: Config = loadConfig({ CANVAS_DROP_AUTH_MODE: "dev" });
const silent = pino({ level: "silent" });
const enc = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => createHash("sha256").update(enc(s)).digest("hex");
const manifestFor = (files: Record<string, string>): ManifestInput[] =>
  Object.entries(files).map(([path, content]) => ({
    path,
    hash: sha(content),
    size: enc(content).byteLength,
  }));

describe.each(DIALECTS)("uploadService (%s)", (dialect) => {
  let client: DbClient;
  let clock = 1_000_000;

  afterEach(async () => {
    await client?.close();
  });

  async function setup() {
    clock = 1_000_000;
    client = await makeTestDb(dialect);
    const users = usersRepository(client);
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const uploadSessions = uploadSessionsRepository(client);
    const storage = memStorage();
    const engine = deployEngine({ config, canvases, versions, drafts, storage, log: silent });
    const owner = await users.upsert({
      providerSub: "o",
      email: "o@e.com",
      name: "O",
      isAdmin: false,
    });
    const other = await users.upsert({
      providerSub: "x",
      email: "x@e.com",
      name: "X",
      isAdmin: false,
    });
    const canvas = await canvases.create({ ownerId: owner.id, slug: "s", apiKeyHash: "h" });
    const svc = uploadService({
      config,
      canvases,
      users,
      uploadSessions,
      storage,
      engine,
      log: silent,
      now: () => clock,
    });
    return {
      svc,
      users,
      canvases,
      versions,
      storage,
      canvas,
      ownerId: owner.id,
      otherId: other.id,
    };
  }

  it("verifies each distinct blob once with bounded concurrency before activating", async () => {
    const { svc, canvas, storage, ownerId } = await setup();
    const files: Record<string, string> = Object.fromEntries(
      Array.from({ length: 18 }, (_, i) => [`asset-${i}.txt`, String(i)]),
    );
    files["index.html"] = "0";
    const { uploadId } = await svc.begin(canvas, ownerId, manifestFor(files));
    await svc.stageFiles(
      uploadId,
      ownerId,
      canvas.id,
      Object.entries(files).map(([path, content]) => ({ path, content })),
    );
    const real = storage.size.bind(storage);
    let active = 0,
      peak = 0;
    const checks = vi.spyOn(storage, "size").mockImplementation(async (key) => {
      active++;
      peak = Math.max(peak, active);
      try {
        return await real(key);
      } finally {
        active--;
      }
    });
    expect((await svc.finalize(uploadId, ownerId, canvas.id)).fileCount).toBe(19);
    expect(checks).toHaveBeenCalledTimes(18);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(active).toBe(0);
  });

  async function importFixture() {
    const ctx = await setup();
    const repo = draftsRepository(client);
    const sessions = uploadSessionsRepository(client);
    const audit = createAuditLog(auditRepository(client), silent);
    const drafts = draftService({
      config,
      canvases: ctx.canvases,
      versions: ctx.versions,
      drafts: repo,
      storage: ctx.storage,
      log: silent,
      uploadSessions: sessions,
      audit,
    });
    const send = (request: DraftImportRequest, actor = ctx.ownerId) =>
      ctx.svc.importDraft(ctx.canvas, actor, request, drafts);
    const start = async (content = "hi") => {
      const result = await send({
        action: "begin",
        files: manifestFor({ "a.txt": content, "b.txt": content }),
      });
      if (!("uploadId" in result) || !result.uploadId) throw new Error("Missing session");
      return result.uploadId;
    };
    const batch = (uploadId: string, content = "hi") =>
      send({
        action: "batch",
        uploadId,
        blobs: [{ hash: sha(content), base64: Buffer.from(content).toString("base64") }],
      });
    return { ...ctx, send, start, batch, sessions, drafts, repo, audit };
  }

  it("keeps a saved receipt on lost responses, rejects changed picks and expires stale links", async () => {
    const t = await importFixture();
    const create = () =>
      t.svc.createTransfer(t.canvas, t.ownerId, t.drafts, { path: "a.txt", mode: "file" });
    const { reference } = await create();
    const handoff = (action: "begin" | "cancel" | "save" | "status", files?: ManifestInput[]) =>
      t.svc.transfer(t.canvas, t.ownerId, t.drafts, { action, reference, files });
    const begin = await handoff("begin", manifestFor({ "a.txt": "hi" }));
    if (!("uploadId" in begin) || !begin.uploadId) throw Error("Missing session");
    await expect(handoff("begin", manifestFor({ "a.txt": "bye" }))).rejects.toMatchObject({
      code: "INVALID_MANIFEST",
    });
    await t.batch(begin.uploadId);
    expect((await handoff("status")).state).toBe("ready");
    for (const action of ["save", "cancel", "status", "save"] as const)
      expect((await handoff(action)).state).toBe("saved");
    const link = await create();
    clock += UPLOAD_TTL_MS + 1;
    await expect(
      t.svc.transfer(t.canvas, t.ownerId, t.drafts, {
        reference: link.reference,
        action: "status",
      }),
    ).rejects.toMatchObject({ code: "UPLOAD_EXPIRED" });
  });
  it("aborts a transfer if a release lands while copying verified bytes", async () => {
    const t = await importFixture();
    const { reference } = await t.svc.createTransfer(t.canvas, t.ownerId, t.drafts, {
      path: "a.txt",
      mode: "file",
    });
    const begin = await t.svc.transfer(t.canvas, t.ownerId, t.drafts, {
      action: "begin",
      reference,
      files: manifestFor({ "a.txt": "hi" }),
    });
    if (!("uploadId" in begin) || !begin.uploadId) throw Error("Missing session");
    await t.batch(begin.uploadId);
    const copy = t.storage.copy.bind(t.storage);
    vi.spyOn(t.storage, "copy").mockImplementationOnce(async (...args) => {
      await copy(...args);
      const v = await t.versions.createPending({
        canvasId: t.canvas.id,
        number: 1,
        createdBy: t.ownerId,
        source: "editor",
      });
      await t.versions.markReady(v.id, { fileCount: 1, totalBytes: 1, manifest: {} });
      await t.canvases.setCurrentVersion(t.canvas.id, v.id);
    });
    await expect(
      t.svc.transfer(t.canvas, t.ownerId, t.drafts, { action: "save", reference }),
    ).rejects.toMatchObject({ code: "DRAFT_BUSY" });
    expect(await t.drafts.readFile(t.canvas, "a.txt")).toBeNull();
  });
  it("resumes only the bound actor's parts and attaches a verified file atomically", async () => {
    const t = await importFixture();
    const first = Buffer.alloc(PART_BYTES, 2);
    const tail = Buffer.from("tail");
    const hash = createHash("sha256").update(first).update(tail).digest("hex");
    const files = [{ path: "film.mp4", size: first.length + tail.length, hash }];
    const begin = async () => {
      const session = await t.send({ action: "begin", files });
      if (!("uploadId" in session) || !session.uploadId) throw new Error("Missing session");
      return session.uploadId;
    };
    const uploadId = await begin();
    const part = (handle: string, index: number, bytes: Uint8Array) =>
      t.svc.stagePart("draft", handle, t.ownerId, t.canvas.id, {
        action: "part",
        index,
        bytes,
        hash,
      });
    const assemble = (handle: string) => t.send({ action: "assemble", hash, uploadId: handle });
    await expect(part(uploadId, 2, tail)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(part(uploadId, 0, tail)).rejects.toMatchObject({ code: "BLOB_HASH_MISMATCH" });
    await expect(t.send({ action: "parts", uploadId, hash: sha("other") })).rejects.toMatchObject({
      code: "UPLOAD_UNEXPECTED_BLOB",
    });
    await expect(t.send({ action: "parts", uploadId, hash }, t.otherId)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
    clock += UPLOAD_TTL_MS - 1;
    await part(uploadId, 0, first);
    clock += 100;
    await expect(assemble(uploadId)).rejects.toMatchObject({ code: "UPLOAD_MISSING_BLOB" });
    const live = await t.svc.begin(t.canvas, t.ownerId, files);
    expect(
      await t.svc.stagePart("deploy", live.uploadId, t.ownerId, t.canvas.id, {
        action: "parts",
        hash,
      }),
    ).toMatchObject({ received: [] });
    await collectImports(t.storage, t.sessions, clock);
    const next = await begin();
    expect(await t.send({ action: "parts", hash, uploadId: next })).toMatchObject({
      received: [0],
      partBytes: PART_BYTES,
    });
    await part(next, 1, tail);
    await part(next, 1, tail);
    await assemble(next);
    await assemble(next);
    expect(await t.storage.exists(blobKey(t.canvas.id, hash))).toBe(false);
    expect((await t.drafts.getOrCreate(t.canvas)).manifest).toEqual({});
    await t.send({ action: "commit", uploadId: next });
    expect(await t.storage.size(blobKey(t.canvas.id, hash))).toBe(first.length + 4);
    expect((await t.canvases.findById(t.canvas.id))?.currentVersionId).toBeNull();
  });

  it("drops corrupt bytes before promotion and collects abandoned parts on expiry", async () => {
    const t = await importFixture();
    const uploadId = await t.start("ok");
    const hash = sha("ok");
    const send = (base64: string) => t.send({ action: "part", hash, base64, uploadId, index: 0 });
    await send("bm8=");
    await expect(t.send({ action: "assemble", hash, uploadId })).rejects.toMatchObject({
      code: "BLOB_HASH_MISMATCH",
    });
    expect(await t.storage.list("")).toEqual([]);
    await send("b2s=");
    expect(await t.storage.list("")).toHaveLength(1);
    clock += UPLOAD_TTL_MS + 1;
    await expect(t.send({ action: "assemble", hash, uploadId })).rejects.toMatchObject({
      code: "UPLOAD_EXPIRED",
    });
    await collectImports(t.storage, t.sessions, clock);
    expect(await t.storage.list("")).toEqual([]);
  });

  it("replaces exactly one draft file with a matching precondition", async () => {
    const t = await importFixture();
    await t.drafts.writeFile(t.canvas, "a.txt", enc("old"), { actor: t.ownerId });
    const begun = await t.send({ action: "begin", files: manifestFor({ "a.txt": "new" }) });
    if (!("uploadId" in begun) || !begun.uploadId) throw new Error("Missing session");
    const { uploadId } = begun;
    await t.batch(uploadId, "new");
    await expect(
      t.send({ action: "commit", uploadId, expectedHash: sha("stale") }),
    ).rejects.toMatchObject({ code: "DRAFT_CONFLICT" });
    await expect(t.send({ action: "commit", uploadId })).rejects.toMatchObject({
      code: "DRAFT_CONFLICT",
    });
    await expect(
      t.send({ action: "commit", uploadId, expectedHash: sha("old") }),
    ).resolves.toMatchObject({ added: 1 });
    const many = await t.start("three");
    await expect(
      t.send({ action: "commit", uploadId: many, expectedHash: sha("new") }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("checks all mixed-file replacements together before attaching any of them", async () => {
    const t = await importFixture();
    await t.drafts.writeFile(t.canvas, "a.txt", enc("old"), { actor: t.ownerId });
    const uploadId = await t.start("next");
    await t.batch(uploadId, "next");
    const replace = (hash: string) =>
      t.send({ action: "commit", uploadId, replacements: [{ path: "a.txt", hash }] });
    await expect(replace(sha("mismatch"))).rejects.toMatchObject({ code: "DRAFT_CONFLICT" });
    expect((await t.drafts.getOrCreate(t.canvas)).manifest).not.toHaveProperty(["b.txt"]);
    expect(await replace(sha("old"))).toMatchObject({ added: 2 });
  });

  it("isolates draft handles from deployments, endpoints and actors and recovers after a lost response", async () => {
    const {
      canvas,
      storage,
      versions,
      canvases,
      ownerId,
      otherId,
      svc,
      send,
      start,
      batch,
      sessions,
      drafts,
      audit,
    } = await importFixture();
    await drafts.writeFile(canvas, "untouched", enc("old"), { actor: otherId });
    const uploadId = await start();
    const live = await svc.begin(canvas, ownerId, manifestFor({ "c.txt": "hi" }));
    await expect(send({ action: "inspect", uploadId: live.uploadId })).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
    await expect(send({ action: "commit", uploadId }, otherId)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
    await expect(send({ action: "commit", uploadId })).rejects.toMatchObject({
      code: "UPLOAD_MISSING_BLOB",
    });
    await expect(batch(uploadId, "wrong")).rejects.toMatchObject({
      code: "UPLOAD_UNEXPECTED_BLOB",
    });
    await batch(uploadId);
    await expect(svc.finalize(uploadId, ownerId, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
    await expect(
      svc.stageBlob(uploadId, ownerId, canvas.id, sha("hi"), enc("hi")),
    ).rejects.toMatchObject({ code: "UPLOAD_HANDLE_INVALID" });
    expect(await storage.exists(blobKey(canvas.id, sha("hi")))).toBe(false);
    await collectImports(storage, sessions, clock);
    expect(await send({ action: "inspect", uploadId })).toMatchObject({ missingHashes: [] });
    const replay = await start();
    expect(await send({ action: "inspect", uploadId: replay })).toMatchObject({
      missingHashes: [],
    });
    const first = await send({ action: "commit", uploadId });
    expect(first).toMatchObject({ added: 2 });
    expect(await send({ action: "commit", uploadId })).toEqual({ ...first, added: 0 });
    const saved = await drafts.getOrCreate(canvas);
    expect(saved.manifest).toMatchObject({
      "a.txt": { updatedBy: ownerId },
      "b.txt": { updatedBy: ownerId },
      untouched: { updatedBy: otherId },
    });
    expect(await versions.listByCanvas(canvas.id)).toHaveLength(0);
    expect(await canvases.findById(canvas.id)).toEqual(canvas);
    await audit.flush();
    clock += UPLOAD_TTL_MS + 1;
    await expect(send({ action: "commit", uploadId })).rejects.toMatchObject({
      code: "UPLOAD_EXPIRED",
    });
    await collectImports(storage, sessions, clock);
    expect(await storage.list(importPrefix(canvas.id))).toHaveLength(0);
    expect(new TextDecoder().decode((await drafts.readFile(canvas, "a.txt")) ?? undefined)).toBe(
      "hi",
    );
  });
  it("refuses an ambiguous manifest, premature replacement, stale commit, size mismatch and cancelled session", async () => {
    const { canvas, send, start, batch, drafts, otherId } = await importFixture();
    const files = manifestFor({ "a.txt": "hi" });
    await expect(send({ action: "begin", files: [...files, ...files] })).rejects.toMatchObject({
      code: "INVALID_MANIFEST",
    });
    const uploadId = await start();
    await batch(uploadId);
    await drafts.writeFile(canvas, "separate", enc("other"), { actor: otherId });
    await expect(send({ action: "commit", uploadId })).rejects.toMatchObject({
      code: "DRAFT_BUSY",
    });
    const lie = await send({ action: "begin", files: files.map((f) => ({ ...f, size: 0 })) });
    await expect(
      send({ action: "commit", uploadId: String("uploadId" in lie && lie.uploadId) }),
    ).rejects.toMatchObject({
      code: "BLOB_HASH_MISMATCH",
    });
    const newer = await start();
    await drafts.writeFile(canvas, "b.txt", enc("new"), { actor: otherId });
    await expect(send({ action: "commit", uploadId: newer })).rejects.toMatchObject({
      code: "DRAFT_CONFLICT",
      path: "b.txt",
    });
    expect(await drafts.readFile(canvas, "a.txt")).toBeNull();
    await send({ action: "cancel", uploadId: newer });
    await expect(send({ action: "commit", uploadId: newer })).rejects.toMatchObject({
      code: "UPLOAD_ALREADY_FINALIZED",
    });
  });

  it("defers purge during a copy and rechecks deletion before attaching bytes", async () => {
    const { canvas, storage, versions, canvases, repo, send, start, batch } = await importFixture();
    clock = Date.now();
    const uploadId = await start();
    await batch(uploadId);
    const copy = storage.copy.bind(storage);
    const purge = () =>
      purgeCanvas({ canvases, versions, drafts: repo, storage, log: silent }, canvas.id, {
        now: Date.now() + 1000,
      });
    vi.spyOn(storage, "copy").mockImplementationOnce(async (from, to) => {
      await canvases.setStatus(canvas.id, "deleted");
      expect(await canvases.hasImportInProgress(canvas.id, clock - 1000)).toBe(true);
      expect((await purge()).status).toBe("busy");
      await copy(from, to);
    });
    clock = Date.now();
    await expect(send({ action: "commit", uploadId })).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
    expect((await purge()).status).toBe("purged");
    expect(await storage.list(importPrefix(canvas.id))).toHaveLength(0);
    expect(await storage.exists(blobKey(canvas.id, sha("hi")))).toBe(false);
  });
  it("probes only requested hashes for a short live or draft selection", async () => {
    const t = await importFixture();
    const list = vi.spyOn(t.storage, "list");
    const probe = vi.fn(async (prefix: string, hashes: string[]) => {
      const result = new Map<string, number>();
      for (const hash of hashes) {
        const size = await t.storage.size(prefix + hash);
        if (size !== null) result.set(hash, size);
      }
      return result;
    });
    t.storage.probeHashes = probe;
    const uploadId = await t.start();
    await t.storage.put(importPrefix(t.canvas.id) + sha("hi"), enc("x"));
    expect(await t.send({ action: "inspect", uploadId })).toMatchObject({
      missingHashes: [sha("hi")],
    });
    await t.batch(uploadId);
    expect(await t.send({ action: "inspect", uploadId })).toMatchObject({ missingHashes: [] });
    const live = await t.svc.begin(t.canvas, t.ownerId, manifestFor({ "a.txt": "hi" }));
    expect(live.missingHashes).toEqual([sha("hi")]);
    expect(probe).toHaveBeenCalledTimes(7);
    expect(list).not.toHaveBeenCalled();
  });

  it("re-stages interrupted bytes and preserves a stale draft when a deploy lands", async () => {
    const { canvas, storage, repo, send, start, batch } = await importFixture();
    const uploadId = await start();
    await storage.put(importPrefix(canvas.id) + sha("hi"), enc("h"));
    expect(await send({ action: "inspect", uploadId })).toMatchObject({
      missingHashes: [sha("hi")],
    });
    await batch(uploadId);
    await repo.markStale(canvas.id);
    await send({ action: "commit", uploadId });
    expect((await repo.getByCanvas(canvas.id))?.stale).toBe(true);
  });
  it("rechecks the current editor even when access changed during the commit", async () => {
    const { send, canvas, otherId, canvases, repo, storage } = await importFixture();
    const entry = await canvases.addAllowlistEntry({
      canvasId: canvas.id,
      principalKind: "member",
      userId: otherId,
      role: "editor",
    });
    const begin = await send({ action: "begin", files: manifestFor({ "a.txt": "hi" }) }, otherId);
    const uploadId = String("uploadId" in begin && begin.uploadId);
    await send(
      { action: "batch", uploadId, blobs: [{ hash: sha("hi"), base64: "aGk=" }] },
      otherId,
    );
    const copy = storage.copy.bind(storage);
    vi.spyOn(storage, "copy").mockImplementationOnce(async (from, to) => {
      await copy(from, to);
      await canvases.removeAllowlistEntry(canvas.id, entry.id);
    });
    await expect(send({ action: "commit", uploadId }, otherId)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
    expect((await repo.getByCanvas(canvas.id))?.manifest).toEqual({});
  });
  async function stageAll(
    svc: ReturnType<typeof uploadService>,
    uploadId: string,
    ownerId: string,
    canvasId: string,
    files: Record<string, string>,
  ) {
    for (const [, content] of Object.entries(files)) {
      await svc.stageBlob(uploadId, ownerId, canvasId, sha(content), enc(content));
    }
  }

  it("begin reports all hashes missing on a fresh canvas, then stage+finalize publishes", async () => {
    const { svc, canvases, versions, storage, canvas, ownerId } = await setup();
    const files = { "index.html": "<h1>x</h1>", "app.js": "console.log(1)" };
    const { uploadId, missingHashes } = await svc.begin(canvas, ownerId, manifestFor(files));
    expect(missingHashes.sort()).toEqual([sha(files["index.html"]), sha(files["app.js"])].sort());

    await stageAll(svc, uploadId, ownerId, canvas.id, files);
    const result = await svc.finalize(uploadId, ownerId, canvas.id);
    expect(result.version).toBe(1);
    expect(result.fileCount).toBe(2);

    const after = await canvases.findById(canvas.id);
    const v = await versions.findById(after?.currentVersionId as string);
    expect(v?.status).toBe("ready");
    expect(v?.source).toBe("upload");
    expect(await storage.get(blobKey(canvas.id, sha(files["index.html"])))).not.toBeNull();
  });

  it("skip-unchanged: a re-begin with already-present blobs reports nothing missing", async () => {
    const { svc, canvas, ownerId } = await setup();
    const files = { "index.html": "same" };
    const first = await svc.begin(canvas, ownerId, manifestFor(files));
    await stageAll(svc, first.uploadId, ownerId, canvas.id, files);
    await svc.finalize(first.uploadId, ownerId, canvas.id);

    const second = await svc.begin(canvas, ownerId, manifestFor(files));
    expect(second.missingHashes).toEqual([]);
    // Finalize with zero newly-staged blobs still produces a correct version 2.
    const r2 = await svc.finalize(second.uploadId, ownerId, canvas.id);
    expect(r2.version).toBe(2);
  });

  it("a reused blob must be declared at its stored size: under-declaring cannot slip the byte cap (audit #22)", async () => {
    const { svc, versions, canvas, ownerId } = await setup();
    const content = "0123456789abcdef"; // 16 bytes
    const first = await svc.begin(canvas, ownerId, manifestFor({ "index.html": content }));
    await stageAll(svc, first.uploadId, ownerId, canvas.id, { "index.html": content });
    await svc.finalize(first.uploadId, ownerId, canvas.id);

    // Three paths reference the already-present blob, each declared at size 0.
    const lying = ["a.html", "b.html", "c.html"].map((path) => ({
      path,
      hash: sha(content),
      size: 0,
    }));
    const second = await svc.begin(canvas, ownerId, lying);
    expect(second.missingHashes).toEqual([]);
    await expect(svc.finalize(second.uploadId, ownerId, canvas.id)).rejects.toMatchObject({
      code: "BLOB_HASH_MISMATCH",
    });
    expect(await versions.listByCanvas(canvas.id)).toHaveLength(1);

    // Declared honestly, the same reuse publishes with the real total.
    const honest = ["a.html", "b.html", "c.html"].map((path) => ({
      path,
      hash: sha(content),
      size: 16,
    }));
    const third = await svc.begin(canvas, ownerId, honest);
    const r = await svc.finalize(third.uploadId, ownerId, canvas.id);
    expect((await versions.findById(r.versionId))?.totalBytes).toBe(48);
  });

  it("rejects a non-owner caller (no existence leak)", async () => {
    const { svc, canvas, ownerId, otherId } = await setup();
    const { uploadId } = await svc.begin(canvas, ownerId, manifestFor({ "index.html": "a" }));
    await expect(svc.finalize(uploadId, otherId, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
  });

  it("rejects staging a handle against the wrong canvas", async () => {
    const { svc, canvas, ownerId } = await setup();
    const { uploadId } = await svc.begin(canvas, ownerId, manifestFor({ "index.html": "a" }));
    await expect(
      svc.stageBlob(uploadId, ownerId, "some-other-canvas", sha("a"), enc("a")),
    ).rejects.toMatchObject({ code: "UPLOAD_HANDLE_INVALID" });
  });

  it("block-after-issue: owner blocked after begin fails finalize", async () => {
    const { svc, users, canvas, ownerId } = await setup();
    const files = { "index.html": "a" };
    const { uploadId } = await svc.begin(canvas, ownerId, manifestFor(files));
    await stageAll(svc, uploadId, ownerId, canvas.id, files);
    await users.setBlocked(ownerId, true);
    await expect(svc.finalize(uploadId, ownerId, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
  });

  it("is single-use: a second finalize reports ALREADY_FINALIZED", async () => {
    const { svc, canvas, ownerId } = await setup();
    const files = { "index.html": "a" };
    const { uploadId } = await svc.begin(canvas, ownerId, manifestFor(files));
    await stageAll(svc, uploadId, ownerId, canvas.id, files);
    await svc.finalize(uploadId, ownerId, canvas.id);
    await expect(svc.finalize(uploadId, ownerId, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_ALREADY_FINALIZED",
    });
  });

  it("idempotent retry: finalize fails on a missing blob, then succeeds after staging it", async () => {
    const { svc, canvases, canvas, ownerId } = await setup();
    const files = { "index.html": "a", "app.js": "b" };
    const { uploadId } = await svc.begin(canvas, ownerId, manifestFor(files));
    // Stage only one of two declared blobs.
    await svc.stageBlob(uploadId, ownerId, canvas.id, sha("a"), enc("a"));
    await expect(svc.finalize(uploadId, ownerId, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_MISSING_BLOB",
    });
    // The handle was NOT consumed — stage the rest and retry.
    await svc.stageBlob(uploadId, ownerId, canvas.id, sha("b"), enc("b"));
    const result = await svc.finalize(uploadId, ownerId, canvas.id);
    expect(result.version).toBe(1);
    const after = await canvases.findById(canvas.id);
    expect(after?.currentVersionId).toBeTruthy();
  });

  it("rejects staging a blob not referenced by the begin-manifest", async () => {
    const { svc, storage, canvas, ownerId } = await setup();
    const { uploadId } = await svc.begin(canvas, ownerId, manifestFor({ "index.html": "a" }));
    // Correct hash for its bytes, but never declared at begin — could never
    // finalize, so it must not reach storage.
    await expect(
      svc.stageBlob(uploadId, ownerId, canvas.id, sha("sneaky"), enc("sneaky")),
    ).rejects.toMatchObject({ code: "UPLOAD_UNEXPECTED_BLOB" });
    expect(await storage.get(blobKey(canvas.id, sha("sneaky")))).toBeNull();
  });

  it("rejects a blob whose bytes do not match its declared hash", async () => {
    const { svc, canvas, ownerId } = await setup();
    const { uploadId } = await svc.begin(canvas, ownerId, manifestFor({ "index.html": "a" }));
    await expect(
      svc.stageBlob(uploadId, ownerId, canvas.id, sha("a"), enc("tampered")),
    ).rejects.toMatchObject({ code: "BLOB_HASH_MISMATCH" });
  });

  it("rejects an oversized single file at begin (per-file cap)", async () => {
    const { svc, canvas, ownerId } = await setup();
    await expect(
      svc.begin(canvas, ownerId, [{ path: "big.bin", hash: sha("x"), size: 26 * 1024 * 1024 }]),
    ).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
  });

  it("rejects a manifest whose declared total exceeds the canvas cap at begin", async () => {
    const { svc, canvas, ownerId } = await setup();
    // 5 files × 25 MB = 125 MB > 100 MB, each within the per-file cap.
    const huge: ManifestInput[] = Array.from({ length: 5 }, (_, i) => ({
      path: `f${i}.bin`,
      hash: sha(`f${i}`),
      size: 25 * 1024 * 1024,
    }));
    await expect(svc.begin(canvas, ownerId, huge)).rejects.toMatchObject({
      code: "CANVAS_TOO_LARGE",
    });
  });

  it("rejects staged bytes whose length disagrees with the declared size", async () => {
    const { svc, canvas, ownerId } = await setup();
    // Declare size 1 for a hash, then stage bytes of a different length.
    const { uploadId } = await svc.begin(canvas, ownerId, [
      { path: "index.html", hash: sha("aaaa"), size: 1 },
    ]);
    await expect(
      svc.stageBlob(uploadId, ownerId, canvas.id, sha("aaaa"), enc("aaaa")),
    ).rejects.toMatchObject({ code: "BLOB_HASH_MISMATCH" });
  });

  it("expires a session past its TTL", async () => {
    const { svc, canvas, ownerId } = await setup();
    const { uploadId } = await svc.begin(canvas, ownerId, manifestFor({ "index.html": "a" }));
    clock += 16 * 60 * 1000; // past the 15-min TTL
    await expect(svc.finalize(uploadId, ownerId, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_EXPIRED",
    });
  });

  it("rejects a zip-slip path in the begin manifest", async () => {
    const { svc, canvas, ownerId } = await setup();
    await expect(
      svc.begin(canvas, ownerId, [{ path: "../escape.html", hash: sha("a"), size: 1 }]),
    ).rejects.toMatchObject({ code: "ZIP_SLIP_REJECTED" });
  });

  it("no double-publish when commit fails after the handle is consumed (server-canvas-1)", async () => {
    // Build a service whose engine.commitReadyVersion throws on the first call only,
    // simulating a transient DB hiccup right after the handle is marked consumed.
    // markConsumed runs BEFORE commitReadyVersion, so a retry must be refused
    // (UPLOAD_ALREADY_FINALIZED) rather than create a second identical version.
    client = await makeTestDb(dialect);
    const users = usersRepository(client);
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const uploadSessions = uploadSessionsRepository(client);
    const storage = memStorage();
    const engine = deployEngine({ config, canvases, versions, drafts, storage, log: silent });
    let commitCalls = 0;
    const flakyEngine = {
      ...engine,
      commitReadyVersion: (...args: Parameters<typeof engine.commitReadyVersion>) => {
        commitCalls++;
        if (commitCalls === 1) throw new Error("transient commit failure");
        return engine.commitReadyVersion(...args);
      },
    };
    const owner = await users.upsert({
      providerSub: "o",
      email: "o@e.com",
      name: "O",
      isAdmin: false,
    });
    const canvas = await canvases.create({ ownerId: owner.id, slug: "s", apiKeyHash: "h" });
    const svc = uploadService({
      config,
      canvases,
      users,
      uploadSessions,
      storage,
      engine: flakyEngine,
      log: silent,
      now: () => clock,
    });

    const files = { "index.html": "<h1>once</h1>" };
    const { uploadId } = await svc.begin(canvas, owner.id, manifestFor(files));
    await svc.stageBlob(
      uploadId,
      owner.id,
      canvas.id,
      sha(files["index.html"]),
      enc(files["index.html"]),
    );

    // First finalize: handle marked consumed, then the commit throws.
    await expect(svc.finalize(uploadId, owner.id, canvas.id)).rejects.toThrow(
      "transient commit failure",
    );
    // Retry: the consumed handle is terminal — a fresh begin() is required, so NO
    // second version is created from the same content.
    await expect(svc.finalize(uploadId, owner.id, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_ALREADY_FINALIZED",
    });
    expect(commitCalls).toBe(1); // commit was never re-attempted by a retry
    // No live version was committed (the only commit attempt failed), and the row
    // table never gained a second pending/ready version from a re-claim.
    const after = await canvases.findById(canvas.id);
    expect(after?.currentVersionId ?? null).toBeNull();
  });
});

// --- Editor actor (editor-roles plan U3): sessions bind to the authorizing actor and
//     finalize re-resolves the actor's role on the canvas, live. ----------------------

describe.each(DIALECTS)("uploadService — editor actor [%s]", (dialect) => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  async function setup(tenancyActive = false) {
    client = await makeTestDb(dialect);
    const cfg: Config = tenancyActive
      ? loadConfig({ CANVAS_DROP_AUTH_MODE: "dev", CANVAS_DROP_ORG_NAME: "Acme" })
      : config;
    const users = usersRepository(client);
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const uploadSessions = uploadSessionsRepository(client);
    const orgs = orgsRepository(client);
    const orgMembers = orgMembersRepository(client);
    const storage = memStorage();
    const engine = deployEngine({ config: cfg, canvases, versions, drafts, storage, log: silent });
    await orgs.ensureOrg({ name: "Acme", slug: "acme", domains: ["acme.com"] });
    const mk = (sub: string) =>
      users.upsert({ providerSub: sub, email: `${sub}@acme.com`, name: sub, isAdmin: false });
    const owner = await mk("owner");
    const editor = await mk("editor");
    const nobody = await mk("nobody");
    const canvas = await canvases.create({ ownerId: owner.id, slug: "s", apiKeyHash: "h" });
    const grant = await canvases.addAllowlistEntry({
      canvasId: canvas.id,
      principalKind: "member",
      userId: editor.id,
      role: "editor",
    });
    const svc = uploadService({
      config: cfg,
      canvases,
      users,
      uploadSessions,
      storage,
      engine,
      log: silent,
      orgMembership: makeOrgMembershipResolver(orgs, orgMembers),
    });
    const files = { "index.html": "<h1>by editor</h1>" };
    const stage = async (uploadId: string, actorId: string) => {
      for (const content of Object.values(files)) {
        await svc.stageBlob(uploadId, actorId, canvas.id, sha(content), enc(content));
      }
    };
    return {
      svc,
      users,
      canvases,
      versions,
      canvas,
      owner,
      editor,
      nobody,
      grant,
      files,
      stage,
      storage,
    };
  }

  it("an editor begins, stages, and finalizes; the version records the editor as creator", async () => {
    const { svc, versions, canvas, editor, files, stage } = await setup();
    const { uploadId } = await svc.begin(canvas, editor.id, manifestFor(files));
    await stage(uploadId, editor.id);
    const result = await svc.finalize(uploadId, editor.id, canvas.id);
    expect(result.version).toBe(1);
    const [v] = await versions.listByCanvas(canvas.id);
    expect(v?.createdBy).toBe(editor.id);
  });

  it("a session is bound to the actor who began it: another member cannot stage or finalize it", async () => {
    const { svc, canvas, editor, owner, nobody, files, stage } = await setup();
    const { uploadId } = await svc.begin(canvas, editor.id, manifestFor(files));
    // Even the OWNER cannot use the editor's session handle (actor binding, no leak).
    await expect(svc.finalize(uploadId, owner.id, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
    await expect(
      svc.stageBlob(
        uploadId,
        nobody.id,
        canvas.id,
        sha(files["index.html"]),
        enc(files["index.html"]),
      ),
    ).rejects.toMatchObject({ code: "UPLOAD_HANDLE_INVALID" });
    await stage(uploadId, editor.id);
    await expect(svc.finalize(uploadId, nobody.id, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
  });

  it("a forged session by a no-role member fails at finalize (the role is re-resolved on use)", async () => {
    const { svc, canvas, nobody, files, stage } = await setup();
    // The service-level begin has no gate (the front-ends gate it); finalize must still refuse.
    const { uploadId } = await svc.begin(canvas, nobody.id, manifestFor(files));
    await stage(uploadId, nobody.id);
    await expect(svc.finalize(uploadId, nobody.id, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
  });

  it("rechecks the actor after a slow storage check before committing", async () => {
    const t = await setup();
    const { uploadId } = await t.svc.begin(t.canvas, t.editor.id, manifestFor(t.files));
    await t.stage(uploadId, t.editor.id);
    const size = t.storage.size.bind(t.storage);
    vi.spyOn(t.storage, "size").mockImplementationOnce(async (key) => {
      await t.canvases.setAllowlistRole(t.canvas.id, t.grant.id, "viewer");
      return size(key);
    });
    await expect(t.svc.finalize(uploadId, t.editor.id, t.canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
    expect(await t.versions.listByCanvas(t.canvas.id)).toHaveLength(0);
    expect((await t.canvases.findById(t.canvas.id))?.currentVersionId).toBeNull();
  });

  it("block-after-issue for roles: an editor demoted after begin cannot finalize", async () => {
    const { svc, canvases, canvas, editor, grant, files, stage } = await setup();
    const { uploadId } = await svc.begin(canvas, editor.id, manifestFor(files));
    await stage(uploadId, editor.id);
    await canvases.setAllowlistRole(canvas.id, grant.id, "viewer");
    await expect(svc.finalize(uploadId, editor.id, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
  });

  it("KTD2 live org predicate: under active tenancy an editor who left the org cannot finalize", async () => {
    const { svc, users, canvas, editor, files, stage } = await setup(true);
    const { uploadId } = await svc.begin(canvas, editor.id, manifestFor(files));
    await stage(uploadId, editor.id);
    // Re-home the editor's account outside the org's domains → live membership ∅.
    await users.upsert({
      providerSub: "editor",
      email: "editor@gmail.com",
      name: "editor",
      isAdmin: false,
    });
    await expect(svc.finalize(uploadId, editor.id, canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_HANDLE_INVALID",
    });
  });

  it("under active tenancy an in-org editor finalizes (membership resolved live from the email domain)", async () => {
    const { svc, canvas, editor, files, stage } = await setup(true);
    const { uploadId } = await svc.begin(canvas, editor.id, manifestFor(files));
    await stage(uploadId, editor.id);
    expect((await svc.finalize(uploadId, editor.id, canvas.id)).version).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Deployment coordination on the staged path (plan 2026-09-12, KTD11 / U3).
// ---------------------------------------------------------------------------
describe.each(DIALECTS)("uploadService — deployment coordination (%s)", (dialect) => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  const R = "gh:acme/roadmap@3f9c2e1:prod";
  const S = "gh:acme/roadmap@77aa01b:prod";

  async function setup() {
    client = await makeTestDb(dialect);
    const users = usersRepository(client);
    const canvases = canvasesRepository(client);
    const versions = versionsRepository(client);
    const drafts = draftsRepository(client);
    const uploadSessions = uploadSessionsRepository(client);
    const base = memStorage();
    /** A one-shot hook fired on the next blob size check (finalize's slow phase). */
    const hooks: { onBlobCheck?: () => Promise<void> } = {};
    const storage: StorageDriver = {
      ...base,
      async size(key) {
        const fire = hooks.onBlobCheck;
        if (fire) {
          hooks.onBlobCheck = undefined;
          await fire();
        }
        return base.size(key);
      },
    };
    const engine = deployEngine({
      config,
      canvases,
      versions,
      drafts,
      storage,
      log: silent,
      waitOptions: { intervalMs: 5 },
    });
    const owner = await users.upsert({
      providerSub: "o",
      email: "o@e.com",
      name: "O",
      isAdmin: false,
    });
    const canvas = await canvases.create({ ownerId: owner.id, slug: "s", apiKeyHash: "h" });
    /** The service's clock; a test moves it forward to let a finalize lease lapse. */
    const clock = { now: Date.now() };
    const svc = uploadService({
      config,
      canvases,
      users,
      uploadSessions,
      storage,
      engine,
      log: silent,
      now: () => clock.now,
    });
    /** An unrelated publication landing in between (an editor publish). */
    const publishElsewhere = async () => {
      const v = await versions.createPending({
        canvasId: canvas.id,
        number: await versions.nextNumber(canvas.id),
        createdBy: owner.id,
        source: "editor",
      });
      await versions.markReady(v.id, { fileCount: 1, totalBytes: 1, manifest: {} });
      await canvases.setCurrentVersion(canvas.id, v.id);
      return v;
    };
    const token = async () => (await canvases.findById(canvas.id))?.publicationToken ?? "";
    const session = async (
      files: Record<string, string>,
      coordination?: { releaseId?: string; expectedPublicationToken?: string },
    ) => {
      const begun = await svc.begin(canvas, owner.id, manifestFor(files), coordination);
      expect(begun.alreadyCurrent).toBeUndefined();
      for (const [, content] of Object.entries(files)) {
        await svc.stageBlob(begun.uploadId, owner.id, canvas.id, sha(content), enc(content));
      }
      return begun.uploadId;
    };
    const readyRows = async () =>
      (await versions.listByCanvas(canvas.id)).filter((v) => v.status === "ready");
    return {
      svc,
      canvases,
      versions,
      uploadSessions,
      canvas,
      ownerId: owner.id,
      publishElsewhere,
      token,
      session,
      readyRows,
      hooks,
      clock,
    };
  }

  it("begin with a release that is already live returns already_current and opens no session", async () => {
    const t = await setup();
    const id = await t.session({ "index.html": "a" }, { releaseId: R });
    const live = await t.svc.finalize(id, t.ownerId, t.canvas.id);
    expect(live.outcome).toBe("published");
    const begun = await t.svc.begin(t.canvas, t.ownerId, manifestFor({ "index.html": "b" }), {
      releaseId: R,
    });
    expect(begun.alreadyCurrent?.outcome).toBe("already_current");
    expect(begun.alreadyCurrent?.versionId).toBe(live.versionId);
    expect(begun.uploadId).toBe("");
    expect(
      await t.uploadSessions.listActiveByCanvas(t.canvas.id, Date.now() + 120_000),
    ).toHaveLength(0);
  });

  it("begin with a stale token is PUBLICATION_CHANGED and opens no session", async () => {
    const t = await setup();
    const stale = await t.token();
    await t.publishElsewhere();
    await expect(
      t.svc.begin(t.canvas, t.ownerId, manifestFor({ "index.html": "a" }), {
        expectedPublicationToken: stale,
      }),
    ).rejects.toMatchObject({ code: "PUBLICATION_CHANGED" });
    expect(await t.uploadSessions.listActiveByCanvas(t.canvas.id, Date.now())).toHaveLength(0);
  });

  it("Covers AE12 / F6. a stale token at finalize conflicts BEFORE any claim; the handle stays usable and finalizes with the fresh token", async () => {
    const t = await setup();
    const t1 = await t.token();
    const id = await t.session(
      { "index.html": "mine" },
      { releaseId: R, expectedPublicationToken: t1 },
    );
    const editors = await t.publishElsewhere(); // T2 now
    const before = (await t.versions.listByCanvas(t.canvas.id)).length;
    await expect(t.svc.finalize(id, t.ownerId, t.canvas.id)).rejects.toMatchObject({
      code: "PUBLICATION_CHANGED",
      current: expect.objectContaining({ versionId: editors.id }),
    });
    // Pre-check path: no version number allocated, session neither claimed nor consumed.
    expect(await t.versions.listByCanvas(t.canvas.id)).toHaveLength(before);
    const s = await t.uploadSessions.findByHandleHash(hashUploadId(id));
    expect(s?.consumedAt).toBeNull();
    expect(s?.finalizingAt).toBeNull();
    // Reassessed: finalize again with the token read back now, without re-staging.
    const t2 = await t.token();
    const r = await t.svc.finalize(id, t.ownerId, t.canvas.id, { expectedPublicationToken: t2 });
    expect(r.outcome).toBe("published");
    expect(r.releaseId).toBe(R);
    expect(r.publicationToken).not.toBe(t2);
    expect((await t.versions.findById(r.versionId))?.source).toBe("upload");
    expect((await t.uploadSessions.findByHandleHash(hashUploadId(id)))?.consumedAt).not.toBeNull();
  });

  it("a conflict raised by the atomic activation un-consumes the session so it can finalize again", async () => {
    const t = await setup();
    const t1 = await t.token();
    const id = await t.session({ "index.html": "mine" }, { expectedPublicationToken: t1 });
    // The publication changes between finalize's pre-check and its swap.
    const original = t.canvases.activateVersion.bind(t.canvases);
    const spy = vi
      .spyOn(t.canvases, "activateVersion")
      .mockImplementationOnce(async (cid, vid, opts) => {
        await t.publishElsewhere();
        return original(cid, vid, opts);
      });
    await expect(t.svc.finalize(id, t.ownerId, t.canvas.id)).rejects.toMatchObject({
      code: "PUBLICATION_CHANGED",
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const s = await t.uploadSessions.findByHandleHash(hashUploadId(id));
    expect(s?.consumedAt).toBeNull();
    expect(s?.finalizingAt).toBeNull();
    // Our candidate is gone; only the intervening publish is ready.
    expect(await t.readyRows()).toHaveLength(1);
    const t2 = await t.token();
    const r = await t.svc.finalize(id, t.ownerId, t.canvas.id, { expectedPublicationToken: t2 });
    expect(r.outcome).toBe("published");
    expect(await t.readyRows()).toHaveLength(2);
  });

  it.each([true, false])(
    "a stale finalize cannot consume a newer lease (with publication token: %s)",
    async (withToken) => {
      const t = await setup();
      const t1 = await t.token();
      const id = await t.session(
        { "index.html": "mine" },
        withToken ? { expectedPublicationToken: t1 } : {},
      );
      const handle = hashUploadId(id);
      let newer: Awaited<ReturnType<typeof t.svc.finalize>> | undefined;
      // Attempt A claims, then stalls on its storage checks past FINALIZE_LEASE_MS; the
      // client's retry (B) re-claims the stale lease, publishes with the captured token and
      // rotates it. A loses its lease and must not reopen B's consumed handle.
      // The lease lapses by moving the service clock, as real time would: B's claim stamp
      // is then strictly newer than A's. (Backdating the row instead let B re-claim in the
      // same millisecond as A, giving both the same stamp, so A's fence matched B's lease.)
      t.hooks.onBlobCheck = async () => {
        t.clock.now += FINALIZE_LEASE_MS + 1000;
        newer = await t.svc.finalize(id, t.ownerId, t.canvas.id);
      };
      await expect(t.svc.finalize(id, t.ownerId, t.canvas.id)).rejects.toMatchObject({
        code: "UPLOAD_ALREADY_FINALIZED",
      });
      expect(newer?.outcome).toBe("published");
      const s = await t.uploadSessions.findByHandleHash(handle);
      expect(s?.consumedAt).not.toBeNull(); // B's consume stands; A's stale unconsume matched nothing
      expect(await t.readyRows()).toHaveLength(1);
      expect((await t.canvases.findById(t.canvas.id))?.currentVersionId).toBe(newer?.versionId);
      await expect(t.svc.finalize(id, t.ownerId, t.canvas.id)).rejects.toMatchObject({
        code: "UPLOAD_ALREADY_FINALIZED",
      });
    },
  );

  it("a finalize releaseId that differs from begin's is RELEASE_ID_MISMATCH and touches nothing", async () => {
    const t = await setup();
    const id = await t.session({ "index.html": "a" }, { releaseId: R });
    await expect(
      t.svc.finalize(id, t.ownerId, t.canvas.id, { releaseId: S }),
    ).rejects.toMatchObject({
      code: "RELEASE_ID_MISMATCH",
    });
    expect(await t.readyRows()).toHaveLength(0);
    const s = await t.uploadSessions.findByHandleHash(hashUploadId(id));
    expect(s?.consumedAt).toBeNull();
    // The same release repeated at finalize is fine; a finalize without one inherits it.
    const r = await t.svc.finalize(id, t.ownerId, t.canvas.id, { releaseId: R });
    expect(r.releaseId).toBe(R);
  });

  it("finalize without coordination inherits begin's values (a stale begin token still conflicts)", async () => {
    const t = await setup();
    const t1 = await t.token();
    const id = await t.session({ "index.html": "a" }, { expectedPublicationToken: t1 });
    await t.publishElsewhere();
    await expect(t.svc.finalize(id, t.ownerId, t.canvas.id)).rejects.toMatchObject({
      code: "PUBLICATION_CHANGED",
    });
  });

  it("two sessions for one release finalized in sequence: the second is already_current, one ready version", async () => {
    const t = await setup();
    const a = await t.session({ "index.html": "a" }, { releaseId: R });
    const b = await t.session({ "index.html": "b" }, { releaseId: R });
    const first = await t.svc.finalize(a, t.ownerId, t.canvas.id);
    const second = await t.svc.finalize(b, t.ownerId, t.canvas.id);
    expect(first.outcome).toBe("published");
    expect(second.outcome).toBe("already_current");
    expect(second.versionId).toBe(first.versionId);
    expect(await t.readyRows()).toHaveLength(1);
    // The second handle was never consumed: the pre-check answered it.
    expect((await t.uploadSessions.findByHandleHash(hashUploadId(b)))?.consumedAt).toBeNull();
  });

  it("Covers R17. a repeated finalize of a consumed session whose release is live is already_current; not live is UPLOAD_ALREADY_FINALIZED", async () => {
    const t = await setup();
    const id = await t.session({ "index.html": "a" }, { releaseId: R });
    const live = await t.svc.finalize(id, t.ownerId, t.canvas.id);
    const retry = await t.svc.finalize(id, t.ownerId, t.canvas.id); // the lost-response retry
    expect(retry.outcome).toBe("already_current");
    expect(retry.versionId).toBe(live.versionId);
    expect(await t.readyRows()).toHaveLength(1);
    // Someone moved off this release: the handle is spent, as today.
    await t.publishElsewhere();
    await expect(t.svc.finalize(id, t.ownerId, t.canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_ALREADY_FINALIZED",
    });
    // A session begun without a release keeps today's terminal behavior.
    const bare = await t.session({ "index.html": "bare" });
    await t.svc.finalize(bare, t.ownerId, t.canvas.id);
    await expect(t.svc.finalize(bare, t.ownerId, t.canvas.id)).rejects.toMatchObject({
      code: "UPLOAD_ALREADY_FINALIZED",
    });
  });

  it("a successful finalize carries the additive result fields", async () => {
    const t = await setup();
    const t0 = await t.token();
    const id = await t.session(
      { "index.html": "a" },
      { releaseId: R, expectedPublicationToken: t0 },
    );
    const r = await t.svc.finalize(id, t.ownerId, t.canvas.id);
    expect(r).toMatchObject({ outcome: "published", releaseId: R, version: 1, fileCount: 1 });
    expect(r.publicationToken).toMatch(/^[0-9a-f]{32}$/);
    expect(r.publicationToken).not.toBe(t0);
    expect(r.versionId).toBe((await t.canvases.findById(t.canvas.id))?.currentVersionId);
  });
});
