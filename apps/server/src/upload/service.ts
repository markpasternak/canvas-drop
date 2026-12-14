import { createHash } from "node:crypto";
import type { Config } from "@canvas-drop/shared";
import type { Canvas, Manifest, UploadSession } from "@canvas-drop/shared/db";
import type { OrgMembershipResolver } from "../auth/org-membership.js";
import { looksLikeApiKey } from "../canvas/api-key.js";
import { memberPrincipal } from "../canvas/authorization.js";
import { rootEntry } from "../canvas/manifest.js";
import { decodeText, isTextContentType, mimeFor } from "../canvas/mime.js";
import { classifyMutability } from "../canvas/owner-guard.js";
import { resolveManagementGrant } from "../canvas/role.js";
import { blobKey, canvasBlobPrefix, hashFromBlobKey } from "../canvas/storage-keys.js";
import type { CanvasesRepository } from "../db/repositories/canvases.js";
import type { UploadSessionsRepository } from "../db/repositories/upload-sessions.js";
import type { UsersRepository } from "../db/repositories/users.js";
import type { DeployEngine, DeployResult } from "../deploy/engine.js";
import {
  DeployError,
  formatLimitBytes,
  PublicationConflictError,
  resumableLimit,
} from "../deploy/errors.js";
import { type FileInput, fromFilesArray } from "../deploy/ingest.js";
import {
  alreadyCurrentOutcome,
  type Coordination,
  type CoordinationInput,
  normalizeCoordination,
} from "../deploy/publication.js";
import { normalizeEntryPath } from "../deploy/validate.js";
import type { DraftService } from "../draft/service.js";
import type { Logger } from "../log/logger.js";
import type { StorageDriver } from "../storage/driver.js";
import { type DraftImportRequest, importPrefix } from "./draft-import.js";
import { generateUploadId, hashUploadId } from "./handle.js";
import { makeImageCopy } from "./image-copy.js";
import { type PartOperation, transferPart } from "./parts.js";
import { type HandoffAction, linkInfo, transferHandle } from "./transfer.js";

/** How long an upload session lives before finalize must have happened (plan 003). */
export const UPLOAD_TTL_MS = 15 * 60 * 1000;
/** Stale-finalize lease: a crashed/transient finalize older than this can be re-claimed. */
export const FINALIZE_LEASE_MS = 60 * 1000;
// Match the deploy engine's bounded PUT fanout. Each size check is a remote
// HEAD on S3, including unchanged files in an incremental publication.
const SIZE_CONCURRENCY = 8;

/** One declared file in a begin manifest: server computes mime; client gives path+hash+size. */
export interface ManifestInput {
  path: string;
  hash: string;
  size: number;
}

export interface BeginResult {
  uploadId: string;
  missingHashes: string[];
  /**
   * Deployment coordination (KTD11 / R12): when the requested release is live already, no
   * session is opened — this carries the `already_current` result instead and `uploadId`
   * is the empty string. Callers check this field first.
   */
  alreadyCurrent?: DeployResult;
}

export interface UploadServiceDeps {
  config: Config;
  canvases: CanvasesRepository;
  users: UsersRepository;
  uploadSessions: UploadSessionsRepository;
  storage: StorageDriver;
  engine: DeployEngine;
  log?: Logger;
  /** Live org-membership resolver (editor-roles plan, KTD2): finalize re-resolves the
   *  actor's membership on use so an editor's grant is checked against the LIVE org
   *  set. Optional — omitted (focused tests) ⇒ an empty set, which under inert tenancy
   *  changes nothing and under active tenancy admits only the owner. */
  orgMembership?: OrgMembershipResolver;
  /** Injectable clock for tests; defaults to Date.now. */
  now?: () => number;
}

/**
 * Two-channel upload service (plan 003, U2). The shared core both the keyed
 * Deploy-API routes (U5) and the MCP tools (U6) call — no parallel logic.
 *
 *   begin → record the canonical manifest + a single-use handle; report which
 *           blobs are missing (content-addressed skip-unchanged)
 *   stage → write the missing blobs into the shared content-addressed store
 *   finalize → idempotent single-use: re-validate identity + ownership, assert
 *           every manifest hash is present, then commit a ready version via the
 *           engine's shared commit tail.
 *
 * Identity (`callerId`) and the target `canvasId` are always supplied by the
 * gated front-ends (the MCP role gate / Deploy-API `authCanvas`); the service binds
 * each session to that ACTOR (the `owner_id` column of `upload_sessions` holds the
 * actor who began it — owner or editor), re-checks the binding on every staging op,
 * and re-resolves the actor's role on the canvas at finalize (block-after-issue).
 */
export function uploadService(deps: UploadServiceDeps) {
  const now = deps.now ?? Date.now;

  /** Resolve a session by plaintext uploadId, enforcing actor + canvas binding + liveness.
   *  A session is usable only by the actor who began it (editor-roles plan, U3). */
  async function requireStageable(
    handleHash: string,
    callerId: string,
    canvasId: string,
  ): Promise<UploadSession> {
    const s = await requireBound(handleHash, callerId, canvasId);
    if (s.consumedAt) throw new DeployError("UPLOAD_ALREADY_FINALIZED", "already finalized");
    return requireUnexpired(s);
  }

  /** The session bound to this actor and canvas, whatever its lifecycle state. */
  async function requireBound(
    handleHash: string,
    callerId: string,
    canvasId: string,
  ): Promise<UploadSession> {
    const s = await deps.uploadSessions.findByHandleHash(handleHash);
    // One opaque code for unknown / wrong-actor / wrong-canvas — no existence leak.
    if (!s || s.actorId !== callerId || s.canvasId !== canvasId) {
      throw new DeployError("UPLOAD_HANDLE_INVALID", "no such upload session");
    }
    return s;
  }

  function requireUnexpired(s: UploadSession): UploadSession {
    if (s.expiresAt <= now()) throw new DeployError("UPLOAD_EXPIRED", "upload session expired");
    return s;
  }

  async function putBlobIfAbsent(canvasId: string, hash: string, bytes: Uint8Array): Promise<void> {
    const key = blobKey(canvasId, hash);
    if (await deps.storage.exists(key)) return;
    await deps.storage.put(key, bytes);
  }

  /** Stage one blob: verify its size + hash, write it, record it staged. */
  async function stageOne(
    session: UploadSession,
    hash: string,
    bytes: Uint8Array,
    draft = false,
  ): Promise<void> {
    // Per-file cap on the ACTUAL bytes — both staging channels share it (the HTTP
    // route also has a body limit; the MCP add_files channel relies on this).
    if (bytes.byteLength > deps.config.deployLimits.maxFileBytes) {
      throw new DeployError(
        "FILE_TOO_LARGE",
        `staged blob exceeds ${deps.config.deployLimits.maxFileBytes} bytes`,
      );
    }
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== hash) {
      throw new DeployError("BLOB_HASH_MISMATCH", `blob bytes do not match hash ${hash}`);
    }
    // Finalize sums the manifest's DECLARED sizes for the canvas cap, so tie the
    // declared size to reality here: a client must not declare a small size and
    // stage large bytes (that would under-report totalBytes and slip past the
    // aggregate cap). Referenced (manifest) hashes carry an authoritative size.
    const manifest = (session.manifest as Manifest | null) ?? {};
    const expected = Object.values(manifest).find((e) => e.hash === hash);
    if (!expected) {
      // A blob outside the begin-manifest can never be finalized; accepting it
      // would write unreferenced bytes (GC debt) with no aggregate-cap coverage.
      throw new DeployError(
        "UPLOAD_UNEXPECTED_BLOB",
        `blob ${hash} is not referenced by this upload's manifest`,
      );
    }
    if (bytes.byteLength !== expected.size) {
      throw new DeployError(
        "BLOB_HASH_MISMATCH",
        `staged size ${bytes.byteLength} != declared ${expected.size} for ${hash}`,
      );
    }
    // Warn (don't block) if a text blob appears to embed a canvas API key (§12.1.2 —
    // keys are server-side only, never in canvas files). Mirrors the engine's deploy-
    // time scan so the staged-upload channel surfaces the same lint (review
    // server-canvas-11). The deploy engine emits this in the deploy result's warnings;
    // the staging channel has no per-blob warning surface, so it logs instead.
    if (isTextContentType(expected.mime) && looksLikeApiKey(decodeText(bytes))) {
      deps.log?.warn(
        { canvasId: session.canvasId, hash },
        "staged file may contain a canvas API key — remove it before deploying",
      );
    }
    if (draft) {
      const key = importPrefix(session.canvasId) + hash;
      await deps.storage.put(key, bytes);
      return;
    }
    await putBlobIfAbsent(session.canvasId, hash, bytes);
    const staged = new Set((session.stagedHashes as string[]) ?? []);
    staged.add(hash);
    session.stagedHashes = [...staged] as never;
    await deps.uploadSessions.setStaged(session.id, [...staged]);
  }

  function canonicalManifest(input: ManifestInput[], strict = false) {
    if (!Array.isArray(input) || input.length === 0) {
      throw new DeployError("INVALID_MANIFEST", "manifest is empty");
    }
    const manifest: Manifest = {};
    for (const e of input) {
      const path = normalizeEntryPath(e.path); // throws on zip-slip; null = dotfile/dir
      if (
        strict &&
        (!path ||
          path !== e.path ||
          /[\uD800-\uDFFF]/u.test(path) ||
          Object.hasOwn(manifest, path) ||
          path === "__proto__" ||
          path.split("/").includes("") ||
          Array.from(path).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
      )
        throw new DeployError(
          "INVALID_MANIFEST",
          "Expected a unique, normalized, visible project path.",
          e.path,
        );
      if (path === null) continue;
      if (typeof e.hash !== "string" || !/^[0-9a-f]{64}$/.test(e.hash)) {
        throw new DeployError("INVALID_MANIFEST", `bad hash for ${e.path}`, e.path);
      }
      if (!Number.isSafeInteger(e.size) || e.size < 0) {
        throw new DeployError("INVALID_MANIFEST", `bad size for ${e.path}`, e.path);
      }
      manifest[path] = { size: e.size, hash: e.hash, mime: mimeFor(path).contentType };
    }
    if (Object.keys(manifest).length === 0) {
      throw new DeployError("INVALID_MANIFEST", "manifest has no deployable files");
    }

    // Same content, same size: two entries sharing a hash but disagreeing on size
    // would let the unchecked one lie its way into the version manifest (stageOne
    // validates staged bytes against only the FIRST entry with that hash), skewing
    // totalBytes and the aggregate cap.
    const sizeByHash = new Map<string, number>();
    for (const [path, e] of Object.entries(manifest)) {
      const prior = sizeByHash.get(e.hash);
      if (prior !== undefined && prior !== e.size) {
        throw new DeployError(
          "INVALID_MANIFEST",
          `entries sharing hash ${e.hash} declare different sizes`,
          path,
        );
      }
      sizeByHash.set(e.hash, e.size);
    }

    // Fail fast on the declared manifest: reject oversized files / total / count
    // up front (stageOne re-checks actual bytes, and finalize re-checks the sum,
    // so a lying declared size can't slip the cap — this is just early rejection).
    let declaredBytes = 0;
    for (const e of Object.values(manifest)) {
      if (e.size > resumableLimit(deps.config.deployLimits)) {
        throw new DeployError(
          "FILE_TOO_LARGE",
          `a file exceeds ${resumableLimit(deps.config.deployLimits)} bytes`,
        );
      }
      declaredBytes += e.size;
    }
    if (Object.keys(manifest).length > deps.config.deployLimits.maxFiles) {
      throw new DeployError(
        "TOO_MANY_FILES",
        `manifest exceeds ${deps.config.deployLimits.maxFiles} files`,
      );
    }
    if (declaredBytes > deps.config.deployLimits.maxCanvasBytes) {
      throw new DeployError(
        "CANVAS_TOO_LARGE",
        `manifest exceeds ${formatLimitBytes(deps.config.deployLimits.maxCanvasBytes)} total`,
      );
    }

    return manifest;
  }
  // A non-hex database key cannot be looked up by any live finalizer,
  // including versions deployed before draft imports were introduced.
  const draftKey = (handle: string) => `draft:${hashUploadId(handle)}`;

  async function missingDraft(canvasId: string, manifest: Manifest) {
    const prefix = importPrefix(canvasId);
    const sizes = new Map(Object.values(manifest).map((m) => [m.hash, m.size]));
    if (deps.storage.probeHashes && sizes.size <= SIZE_CONCURRENCY) {
      const hashes = [...sizes.keys()];
      const [live, pending] = await Promise.all([
        deps.storage.probeHashes(canvasBlobPrefix(canvasId), hashes),
        deps.storage.probeHashes(prefix, hashes),
      ]);
      return hashes.filter((h) =>
        pending.has(h) ? pending.get(h) !== sizes.get(h) : !live.has(h),
      );
    }
    const [existing, staged] = await Promise.all([
      deps.storage.list(canvasBlobPrefix(canvasId)),
      deps.storage.list(prefix),
    ]);
    const present = new Set([
      ...existing.map((k) => hashFromBlobKey(canvasId, k)),
      ...staged.map((k) => k.slice(prefix.length)),
    ]);
    const missing: string[] = [];
    const temporary = new Set(staged.map((k) => k.slice(prefix.length)));
    for (const [hash, size] of sizes) {
      if (
        !present.has(hash) ||
        (temporary.has(hash) && (await deps.storage.size(prefix + hash)) !== size)
      )
        missing.push(hash);
    }
    return missing;
  }
  async function requireMutableActor(id: string, actorId: string) {
    const user = await deps.users.findById(actorId);
    if (!user || user.isBlocked) throw new DeployError("UPLOAD_HANDLE_INVALID", "Inactive account");
    const orgs = deps.orgMembership ? await deps.orgMembership(user) : new Set<string>();
    const gate = classifyMutability(
      await resolveManagementGrant(await deps.canvases.findById(id), memberPrincipal(user, orgs), {
        canvases: deps.canvases,
        tenancyActive: !!deps.config.org.name,
      }),
      "editor",
    );
    if (gate.kind !== "ok") throw new DeployError("UPLOAD_HANDLE_INVALID", "Canvas unavailable");
    return gate.canvas;
  }
  async function stagePart(
    kind: "draft" | "deploy",
    uploadId: string,
    actorId: string,
    id: string,
    op: PartOperation,
  ) {
    const handle = kind === "draft" ? draftKey(uploadId) : hashUploadId(uploadId);
    const session = await requireStageable(handle, actorId, id);
    await requireMutableActor(id, actorId);
    const file = Object.values(session.manifest as Manifest).find((f) => f.hash === op.hash);
    if (!file) throw new DeployError("UPLOAD_UNEXPECTED_BLOB", "File is outside this manifest.");
    if (file.size > resumableLimit(deps.config.deployLimits))
      throw new DeployError("FILE_TOO_LARGE", "File exceeds the current limit.");
    const target = kind === "draft" ? importPrefix(id) + file.hash : blobKey(id, file.hash);
    const result = await transferPart(
      deps.storage,
      session,
      file,
      target,
      op,
      async () => {
        await requireStageable(handle, actorId, id);
        await requireMutableActor(id, actorId);
      },
      deps.log,
    );
    if (op.action === "part") {
      const stamp = now();
      await deps.uploadSessions.touchPart(session.id, stamp, stamp + UPLOAD_TTL_MS);
    }
    if (kind === "deploy" && op.action === "assemble") {
      await deps.uploadSessions.setStaged(session.id, [
        ...new Set([...(session.stagedHashes as string[]), op.hash]),
      ]);
    }
    return result;
  }

  async function stageBatch(
    session: UploadSession,
    blobs: { hash: string; base64: string }[],
    draft: boolean,
  ) {
    const limit = Math.max(deps.config.deployLimits.maxFileBytes, 2 * 1024 * 1024);
    let bytes = 0;
    const accepted = new Set<string>();
    for (const blob of blobs) {
      if (blob.base64.length > 4 * Math.ceil((limit - bytes) / 3))
        throw new DeployError("FILE_TOO_LARGE", "Split the batch into smaller requests.");
      const data = Buffer.from(blob.base64, "base64");
      if (data.toString("base64") !== blob.base64)
        throw new DeployError("INVALID_ENCODING", "Invalid base64");
      bytes += data.byteLength;
      if (bytes > limit)
        throw new DeployError("FILE_TOO_LARGE", "Split the batch into smaller requests.");
      await stageOne(session, blob.hash, data, draft);
      accepted.add(blob.hash);
    }
    return { accepted: [...accepted] };
  }
  async function importDraft(
    canvas: Canvas,
    actorId: string,
    request: DraftImportRequest,
    drafts: DraftService,
  ) {
    const id = canvas.id;
    if (request.action === "image") {
      const { path, expectedHash, output } = request;
      // Apply the same strict path checks as a staged import *before* allocating the image.
      canonicalManifest([{ path: output, hash: expectedHash, size: 0 }], true);
      if (!/\.(?:png|jpe?g|webp|avif)$/i.test(path) || path === output)
        throw new DeployError("INVALID_PATH", "Select a still raster image and a new output path.");
      const match = await drafts.locateFile(
        await requireMutableActor(id, actorId),
        path,
        expectedHash,
      );
      if (!match)
        throw new DeployError("DRAFT_BUSY", "Image changed. Refresh files before editing.");
      if (Object.hasOwn(match.draft.manifest as Manifest, output))
        throw new DeployError("PATH_EXISTS", "Choose a new file name.", output);
      const { info, data } = await makeImageCopy(request, match.entry.size, () =>
        deps.storage.get(blobKey(id, expectedHash)),
      );
      const size = data.length;
      if (size > deps.config.deployLimits.maxFileBytes)
        throw new DeployError("FILE_TOO_LARGE", "The edited copy exceeds the file limit.");
      const hash = createHash("sha256").update(data).digest("hex");
      const incoming = canonicalManifest([{ path: output, hash, size }], true);
      const current = await drafts.getOrCreate(await requireMutableActor(id, actorId));
      if (current.updatedAt !== match.draft.updatedAt)
        throw new DeployError("DRAFT_BUSY", "The draft changed. Review it before saving a copy.");
      const entries = Object.values(current.manifest as Manifest);
      if (entries.length >= deps.config.deployLimits.maxFiles)
        throw new DeployError("TOO_MANY_FILES", "No room for a copy in this draft.");
      if (entries.reduce((sum, e) => sum + e.size, size) > deps.config.deployLimits.maxCanvasBytes)
        throw new DeployError("CANVAS_TOO_LARGE", "The copy would exceed the canvas limit.");
      // Lease the output hash before storage. A simultaneous version deletion
      // can run a garbage sweep between this put and the manifest commit.
      await deps.uploadSessions.create({
        canvasId: id,
        actorId,
        handleHash: draftKey(`di_${current.updatedAt}_${generateUploadId()}`),
        manifest: incoming,
        stagedHashes: [],
        expiresAt: now() + UPLOAD_TTL_MS,
      });
      await putBlobIfAbsent(id, hash, data);
      if ((await deps.storage.size(blobKey(id, hash))) !== size)
        throw new DeployError("BLOB_HASH_MISMATCH", "Could not verify the saved copy.");
      const saved = await drafts.attachImport(
        await requireMutableActor(id, actorId),
        actorId,
        incoming,
        match.draft.updatedAt,
      );
      return { ...saved, path: output, hash, size, width: info.width, height: info.height };
    }
    if (request.action === "begin") {
      const manifest = canonicalManifest(request.files, true);
      const current = await drafts.getOrCreate(await requireMutableActor(id, actorId));
      const uploadId = `di_${current.updatedAt}_${generateUploadId()}`;
      const expiresAt = now() + UPLOAD_TTL_MS;
      await deps.uploadSessions.create({
        canvasId: id,
        actorId,
        handleHash: draftKey(uploadId),
        manifest,
        stagedHashes: [],
        expiresAt,
      });
      return {
        uploadId,
        expiresAt,
        revision: current.updatedAt,
        missingHashes: await missingDraft(id, manifest),
      };
    }
    const { uploadId } = request;
    if (request.action === "part" || request.action === "parts" || request.action === "assemble")
      return stagePart("draft", uploadId, actorId, id, request);
    const session = await requireStageable(draftKey(uploadId), actorId, id);
    const manifest = session.manifest as Manifest;
    if (request.action === "inspect")
      return { expiresAt: session.expiresAt, missingHashes: await missingDraft(id, manifest) };
    if (request.action === "cancel") {
      if (!(await deps.uploadSessions.cancelImport(session.id, now())))
        throw new DeployError("UPLOAD_IN_PROGRESS", "Import already finishing. Inspect the draft.");
      return { cancelled: true };
    }
    if (request.action === "batch") {
      return stageBatch(session, request.blobs, true);
    }
    const replacements = new Map<string, string>();
    for (const entry of request.replacements ?? []) {
      if (!Object.hasOwn(manifest, entry.path) || replacements.has(entry.path))
        throw new DeployError(
          "INVALID_REQUEST",
          "Replacement must name a unique path in this import.",
        );
      replacements.set(entry.path, entry.hash);
    }
    const [only] = Object.keys(manifest);
    if (request.expectedHash !== undefined && only) replacements.set(only, request.expectedHash);
    if (
      request.expectedHash !== undefined &&
      (request.replacements !== undefined || Object.keys(manifest).length !== 1)
    )
      throw new DeployError("INVALID_REQUEST", "Replacement requires a single file.");
    const stamp = now();
    const lease = await deps.uploadSessions.claimForFinalize(
      draftKey(uploadId),
      stamp - 3600000,
      stamp,
    );
    if (!lease)
      throw new DeployError("UPLOAD_IN_PROGRESS", "Import already finishing. Inspect the draft.");
    try {
      await requireMutableActor(id, actorId);
      // A missing staged object, quota error or concurrent edit can leave
      // unreferenced blobs, never a partial draft. Existing hashes need the
      // same physical length check as a newly staged object.
      const distinct = new Map(Object.values(manifest).map((f) => [f.hash, f.size]));
      const objects = Array.from(distinct);
      for (let offset = 0; offset < objects.length; offset += 8) {
        const results = await Promise.allSettled(
          objects.slice(offset, offset + 8).map(async ([hash, size]) => {
            if (size > resumableLimit(deps.config.deployLimits))
              throw new DeployError("FILE_TOO_LARGE", "File exceeds the current limit.");
            const destination = blobKey(id, hash);
            const existing = await deps.storage.size(destination);
            const source = importPrefix(id) + hash;
            const stored = existing ?? (await deps.storage.size(source));
            if (stored === null)
              throw new DeployError(
                "UPLOAD_MISSING_BLOB",
                "Inspect the import and resend missing bytes.",
              );
            if (stored !== size)
              throw new DeployError(
                "BLOB_HASH_MISMATCH",
                "Stored file size differs from manifest.",
              );
            if (existing === null) await deps.storage.copy(source, destination);
          }),
        );
        // No copy can outlive the finalize lease, even when a sibling fails.
        const failed = results.find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
      }
      const fresh = await requireMutableActor(id, actorId);
      await requireStageable(draftKey(uploadId), actorId, id);
      if (session.transfer && session.expectedPublicationToken !== fresh.publicationToken)
        throw new DeployError("DRAFT_BUSY", "The live project changed. Start a new transfer.");
      // The full handle (including the revision) is bound by the stored digest.
      return await drafts.attachImport(
        fresh,
        actorId,
        manifest,
        Number(uploadId.split("_")[1]),
        replacements,
        session.transfer ? fresh.publicationToken : undefined,
      );
    } finally {
      await deps.uploadSessions.clearFinalizing(lease.id, lease.finalizingAt);
    }
  }
  return {
    async portableTarget(id: string, actor: string, reference: string) {
      const row = await requireStageable(draftKey(transferHandle(reference)), actor, id);
      const info = linkInfo.safeParse(row.transfer);
      if (!info.success || !info.data.portable)
        throw new DeployError("UPLOAD_HANDLE_INVALID", "No portable transfer.");
      return { path: info.data.path, portable: info.data.portable };
    },
    async createTransfer(
      canvas: Canvas,
      actorId: string,
      drafts: DraftService,
      target: { path: string; mode: "file" | "site"; portable?: string },
    ) {
      if (target.mode === "file")
        canonicalManifest([{ path: target.path, hash: "0".repeat(64), size: 0 }], true);
      const current = await drafts.getOrCreate(await requireMutableActor(canvas.id, actorId));
      const reference = `tr_${current.updatedAt}_${generateUploadId()}`;
      const entry = (current.manifest as Manifest)[target.path];
      const transfer = {
        path: target.path,
        mode: target.mode,
        expectedHash: entry?.hash ?? "none",
        revision: current.updatedAt,
        ...(target.portable ? { portable: target.portable } : {}),
      };
      const expiresAt = now() + UPLOAD_TTL_MS;
      await deps.uploadSessions.create({
        canvasId: canvas.id,
        actorId,
        handleHash: draftKey(transferHandle(reference)),
        manifest: {},
        stagedHashes: [],
        transfer,
        expectedPublicationToken: canvas.publicationToken,
        expiresAt,
      });
      return { reference, expiresAt, path: target.path, mode: target.mode, replace: !!entry };
    },
    async transfer(
      canvas: Canvas,
      actorId: string,
      drafts: DraftService,
      input: HandoffAction,
      portable?: string,
    ) {
      const id = canvas.id;
      const uploadId = transferHandle(input.reference);
      const key = draftKey(uploadId);
      const row = await requireBound(key, actorId, id);
      const claim = linkInfo.safeParse(row.transfer);
      if (!claim.success || claim.data.portable !== portable)
        throw new DeployError("UPLOAD_HANDLE_INVALID", "This transfer is unavailable.");
      const { path, expectedHash, mode, revision } = claim.data;
      const info = {
        path,
        mode,
        reference: input.reference,
        replace: expectedHash !== "none",
        expiresAt: row.expiresAt,
        title: canvas.title,
        slug: canvas.slug,
      };
      if (row.consumedAt && !Object.keys(row.manifest as Manifest).length)
        return { ...info, state: "cancelled" as const };
      requireUnexpired(row);
      const current = await requireMutableActor(id, actorId);
      const draft = await drafts.getOrCreate(current);
      let manifest = row.manifest as Manifest;
      if (input.action === "begin") {
        if (
          !input.files?.length ||
          (mode === "file" && (input.files.length !== 1 || input.files[0]?.path !== path))
        )
          throw new DeployError("INVALID_MANIFEST", "This link is for one exact destination.");
        const incoming = canonicalManifest(input.files, true);
        const existing = Object.keys(manifest);
        if (existing.length) {
          if (
            existing.length !== input.files.length ||
            input.files.some(
              (f) => manifest[f.path]?.hash !== f.hash || manifest[f.path]?.size !== f.size,
            )
          )
            throw new DeployError(
              "INVALID_MANIFEST",
              "Select the same file to resume. For another file, start a new transfer.",
            );
        } else {
          if (
            draft.updatedAt !== revision ||
            current.publicationToken !== row.expectedPublicationToken
          )
            throw new DeployError("DRAFT_BUSY", "The project changed. Start a fresh transfer.");
          if (
            mode === "site" &&
            input.files.some((f) => Object.hasOwn(draft.manifest as Manifest, f.path))
          )
            throw new DeployError(
              "PATH_EXISTS",
              "A site import adds new files only. Review existing paths first.",
            );
          if (!(await deps.uploadSessions.bindTransfer(row.id, incoming, now())))
            throw new DeployError(
              "UPLOAD_IN_PROGRESS",
              "This transfer just changed. Retry to check progress.",
            );
          manifest = incoming;
        }
      }

      const files = Object.entries(manifest).map(([path, { hash, size }]) => ({
        path,
        hash,
        size,
      }));
      if (files.length && files.every((f) => (draft.manifest as Manifest)[f.path]?.hash === f.hash))
        return { ...info, state: "saved" as const, files };
      if (row.consumedAt) return { ...info, state: "cancelled" as const };
      if (input.action === "cancel") {
        await importDraft(canvas, actorId, { action: "cancel", uploadId }, drafts);
        // A commit that landed between reading the draft and cancelling wins.
        const after = await drafts.getOrCreate(current);
        if (
          files.length &&
          files.every((f) => (after.manifest as Manifest)[f.path]?.hash === f.hash)
        )
          return { ...info, state: "saved" as const, files };
        return { ...info, state: "cancelled" as const };
      }
      if (draft.updatedAt !== revision || current.publicationToken !== row.expectedPublicationToken)
        throw new DeployError(
          "DRAFT_BUSY",
          "The project changed. Review it before starting a new transfer.",
        );
      if (!files.length) return { ...info, state: "waiting" as const };
      const missingHashes = await missingDraft(id, manifest);
      if (input.action === "save") {
        await importDraft(
          current,
          actorId,
          { action: "commit", uploadId, ...(mode === "file" ? { expectedHash } : {}) },
          drafts,
        );
        return { ...info, state: "saved" as const, files };
      }
      return {
        ...info,
        state: missingHashes.length ? ("uploading" as const) : ("ready" as const),
        uploadId,
        files,
        missingHashes,
      };
    },
    async withImportLease<T>(
      id: string,
      actorId: string,
      uploadId: string,
      apply: () => Promise<T>,
    ) {
      const handle = draftKey(uploadId);
      await requireStageable(handle, actorId, id);
      const stamp = now();
      const lease = await deps.uploadSessions.claimForFinalize(handle, stamp - 3600000, stamp);
      if (!lease)
        throw new DeployError("UPLOAD_IN_PROGRESS", "Already finishing this upload. Review again.");
      try {
        return await apply();
      } finally {
        await deps.uploadSessions.clearFinalizing(lease.id, lease.finalizingAt);
      }
    },
    // Only the verified, scoped imports already available to this actor can be reviewed.
    async reviewImport(
      canvasId: string,
      actorId: string,
      uploadId: string,
      path: string,
      copy = false,
    ) {
      const session = await requireStageable(draftKey(uploadId), actorId, canvasId);
      const manifest = session.manifest as Manifest;
      const entry = manifest[path];
      if (!Object.hasOwn(manifest, path) || !entry || Object.keys(manifest).length !== 1)
        throw new DeployError("INVALID_MANIFEST", "Review one staged file at its exact path.");
      if (entry.size > resumableLimit(deps.config.deployLimits))
        throw new DeployError("FILE_TOO_LARGE", "File exceeds the current limit.");
      const destination = blobKey(canvasId, entry.hash);
      const existing = await deps.storage.size(destination);
      const key = existing === null ? importPrefix(canvasId) + entry.hash : destination;
      if ((existing ?? (await deps.storage.size(key))) !== entry.size)
        throw new DeployError("UPLOAD_MISSING_BLOB", "Finish this upload before review.");
      if (copy && key !== destination) {
        await deps.storage.copy(key, destination);
        await requireStageable(draftKey(uploadId), actorId, canvasId);
      }
      return { entry, key };
    },
    importDraft,
    stagePart,
    async stageDeployBatch(
      uploadId: string,
      callerId: string,
      canvasId: string,
      blobs: { hash: string; base64: string }[],
    ) {
      return stageBatch(
        await requireStageable(hashUploadId(uploadId), callerId, canvasId),
        blobs,
        false,
      );
    },
    /**
     * Open an upload session. Records the canonical manifest (server-authoritative
     * mime; paths normalized + zip-slip rejected here so the staging hot path is
     * pure-hash) BEFORE any blob is staged — so the blob-GC live set (U7) always
     * covers a staged blob's hash. Returns the missing hashes the caller must
     * upload (content-addressed skip-unchanged).
     */
    async begin(
      canvas: Canvas,
      actorId: string,
      input: ManifestInput[],
      coordination?: CoordinationInput,
      options?: { strictPaths?: boolean },
    ): Promise<BeginResult> {
      const manifest = canonicalManifest(input, options?.strictPaths);
      // Deployment coordination (KTD11 / R12): validate the fields and answer the cheap
      // cases before a session exists — a live release needs no upload at all, and a
      // token that is already stale needs no staging. Captured values ride on the session
      // so finalize enforces them at activation (R11).
      const coord = normalizeCoordination(coordination);
      const early = await deps.engine.precheck(canvas, coord);
      if (early) {
        return {
          uploadId: "",
          missingHashes: [],
          alreadyCurrent: deps.engine.toResult(canvas, early),
        };
      }

      const wanted = [...new Set(Object.values(manifest).map((m) => m.hash))];
      const prefix = canvasBlobPrefix(canvas.id);
      const present =
        deps.storage.probeHashes && wanted.length <= SIZE_CONCURRENCY
          ? await deps.storage.probeHashes(prefix, wanted)
          : new Set(
              (await deps.storage.list(prefix)).map((key) => hashFromBlobKey(canvas.id, key)),
            );
      const missingHashes = wanted.filter((hash) => !present.has(hash));

      const uploadId = generateUploadId();
      await deps.uploadSessions.create({
        canvasId: canvas.id,
        actorId,
        handleHash: hashUploadId(uploadId),
        manifest,
        stagedHashes: [],
        expiresAt: now() + UPLOAD_TTL_MS,
        releaseId: coord.releaseId ?? null,
        expectedPublicationToken: coord.expectedPublicationToken ?? null,
      });
      return { uploadId, missingHashes };
    },

    /** Stage a single blob (the Deploy-API per-blob PUT channel). */
    async stageBlob(
      uploadId: string,
      callerId: string,
      canvasId: string,
      hash: string,
      bytes: Uint8Array,
    ): Promise<void> {
      const session = await requireStageable(hashUploadId(uploadId), callerId, canvasId);
      await stageOne(session, hash, bytes);
    },

    /** Stage a batch of files (the MCP `add_files` channel). */
    async stageFiles(
      uploadId: string,
      callerId: string,
      canvasId: string,
      files: FileInput[],
    ): Promise<void> {
      const session = await requireStageable(hashUploadId(uploadId), callerId, canvasId);
      for (const entry of fromFilesArray(files)) {
        const hash = createHash("sha256").update(entry.bytes).digest("hex");
        await stageOne(session, hash, entry.bytes);
      }
    },

    /**
     * Idempotent single-use finalize. Claims the in-progress lease atomically;
     * re-validates the owner is active and still owns the canvas (block-after-issue);
     * asserts every manifest hash is present and the aggregate caps hold; commits a
     * ready version through the engine's shared tail; only then marks the handle
     * consumed. A transient failure releases the lease so a legitimate retry resumes.
     *
     * Deployment coordination (KTD11): the fields captured at begin merge with any
     * supplied here (a finalize token replaces the captured one; a finalize release must
     * match), the KTD4 pre-check runs BEFORE the claim so the common stale-token case
     * costs no version number, lease or consume, a conflict raised by the atomic
     * activation un-consumes the handle so the caller can finalize again after
     * reassessing, and a repeated finalize of a consumed session whose release is live
     * answers `already_current` (R17 on the staged path).
     */
    async finalize(
      uploadId: string,
      callerId: string,
      canvasId: string,
      coordination?: CoordinationInput,
    ): Promise<DeployResult> {
      const handleHash = hashUploadId(uploadId);
      const supplied = normalizeCoordination(coordination);

      // Binding + liveness pre-check before claiming (clear errors for the common cases).
      const existing = await requireBound(handleHash, callerId, canvasId);
      if (existing.consumedAt) {
        if (existing.releaseId) {
          const c = await deps.engine.classifyRelease(canvasId, existing.releaseId);
          if (c.kind === "already_current") {
            return deps.engine.toResult(c.canvas, alreadyCurrentOutcome(c));
          }
        }
        throw new DeployError("UPLOAD_ALREADY_FINALIZED", "already finalized");
      }
      requireUnexpired(existing);

      // Merge the coordination fields: begin's values are the floor, finalize may
      // refresh the token after reassessing; the release identity is fixed at begin.
      if (
        supplied.releaseId !== undefined &&
        existing.releaseId &&
        supplied.releaseId !== existing.releaseId
      ) {
        throw new DeployError(
          "RELEASE_ID_MISMATCH",
          `finalize releaseId ${supplied.releaseId} differs from the releaseId captured at begin`,
        );
      }
      const coord: Coordination = {};
      const releaseId = supplied.releaseId ?? existing.releaseId ?? undefined;
      if (releaseId !== undefined) coord.releaseId = releaseId;
      const expectedToken =
        supplied.expectedPublicationToken ?? existing.expectedPublicationToken ?? undefined;
      if (expectedToken !== undefined) coord.expectedPublicationToken = expectedToken;

      // The cheap pre-check, before any claim or consume (KTD11).
      const canvasRow = await deps.canvases.findById(canvasId);
      if (!canvasRow) throw new DeployError("UPLOAD_HANDLE_INVALID", "no such upload session");
      const early = await deps.engine.precheck(canvasRow, coord);
      if (early) return deps.engine.toResult(canvasRow, early);

      const claimedAt = now();
      const claimed = await deps.uploadSessions.claimForFinalize(
        handleHash,
        claimedAt - FINALIZE_LEASE_MS,
        claimedAt,
      );
      if (!claimed) {
        const s = await deps.uploadSessions.findByHandleHash(handleHash);
        if (s?.consumedAt) throw new DeployError("UPLOAD_ALREADY_FINALIZED", "already finalized");
        throw new DeployError("UPLOAD_IN_PROGRESS", "another finalize is in progress");
      }

      try {
        await requireMutableActor(canvasId, claimed.actorId);
        const manifest = (claimed.manifest as Manifest | null) ?? {};
        const paths = Object.keys(manifest);
        if (paths.length === 0) throw new DeployError("EMPTY_DEPLOY", "no deployable files");

        const fileCount = paths.length;
        if (fileCount > deps.config.deployLimits.maxFiles) {
          throw new DeployError(
            "TOO_MANY_FILES",
            `upload exceeds ${deps.config.deployLimits.maxFiles} files`,
          );
        }
        let totalBytes = 0;
        for (const entry of Object.values(manifest)) {
          if (entry.size > resumableLimit(deps.config.deployLimits))
            throw new DeployError("FILE_TOO_LARGE", "File exceeds the current limit.");
          totalBytes += entry.size;
        }
        if (totalBytes > deps.config.deployLimits.maxCanvasBytes) {
          throw new DeployError(
            "CANVAS_TOO_LARGE",
            `upload exceeds ${formatLimitBytes(deps.config.deployLimits.maxCanvasBytes)} total`,
          );
        }

        // Assert every referenced blob is present AND its stored size is the declared
        // one. A skip-unchanged blob is never staged in this session, so its declared
        // size was otherwise taken on trust: declaring 0 for a reused hash let a manifest
        // under-report totalBytes and slip the aggregate cap (and the version ZIP export
        // that sizes from it). Content re-verification stays out of scope (plan 003
        // KTD4/A4); the stored bytes are content-addressed, so size is the check.
        const sizeByHash = new Map(Object.values(manifest).map((m) => [m.hash, m.size]));
        const entries = [...sizeByHash];
        for (let i = 0; i < entries.length; i += SIZE_CONCURRENCY) {
          const batch = entries.slice(i, i + SIZE_CONCURRENCY);
          // Drain the group before releasing a lease on failure. Process errors
          // in manifest order so retries see the same missing/malformed blob.
          const sizes = await Promise.allSettled(
            batch.map(([hash]) => deps.storage.size(blobKey(canvasId, hash))),
          );
          for (const [index, [hash, declared]] of batch.entries()) {
            const result = sizes[index];
            if (!result || result.status === "rejected")
              throw result?.reason ?? new Error("Missing storage result");
            const stored = result.value;
            if (stored === null)
              throw new DeployError("UPLOAD_MISSING_BLOB", `blob ${hash} was not staged`);
            if (stored !== declared)
              throw new DeployError(
                "BLOB_HASH_MISMATCH",
                `declared size ${declared} != stored ${stored} for ${hash}`,
              );
          }
        }

        const warnings: string[] = [];
        for (const p of paths) {
          if (mimeFor(p).downgraded) warnings.push(`${p} will be served as text/plain`);
        }
        if (!rootEntry(manifest).path) {
          warnings.push(
            "No index.html — visitors to the canvas root will get a 404. Name your entry file index.html.",
          );
        }

        // Large manifests can keep us in remote storage for a long time. Recheck
        // access and fence the final transition against a newer lease.
        const canvas = await requireMutableActor(canvasId, claimed.actorId);
        if (canvas.status !== "active")
          throw new DeployError("UPLOAD_HANDLE_INVALID", "Canvas unavailable");
        const version = await deps.engine.createVersionWithRetry(
          canvasId,
          claimed.actorId,
          "upload",
          coord.releaseId,
        );
        // Mark the handle terminal BEFORE the commit so a transient failure in
        // commitReadyVersion (or markConsumed itself succeeding then the commit
        // throwing) can never let a retry re-claim the session and create a second
        // identical version (double-publish, review server-canvas-1). The blobs are
        // already staged, so a failed commit after this point requires a fresh
        // begin()/stage/finalize cycle — acceptable, and never duplicates a version.
        if (!(await deps.uploadSessions.markConsumed(claimed.id, claimed.finalizingAt))) {
          await deps.engine.discardPending(canvasId, version.id);
          const current = await requireBound(handleHash, callerId, canvasId);
          throw new DeployError(
            current.consumedAt ? "UPLOAD_ALREADY_FINALIZED" : "UPLOAD_IN_PROGRESS",
            "A newer upload attempt took over.",
          );
        }
        const committed = await deps.engine.commitReadyVersion(
          canvas,
          version,
          manifest,
          fileCount,
          totalBytes,
          { coordination: coord },
        );
        return deps.engine.toResult(canvas, committed, warnings);
      } catch (err) {
        if (err instanceof PublicationConflictError) {
          // The pointer never moved and the candidate is gone (KTD3): reopen the handle
          // so the caller can reassess and finalize again without re-staging (R16).
          // Fenced on the lease this attempt claimed: a finalize that outlived
          // FINALIZE_LEASE_MS must never reopen a handle a newer attempt consumed.
          await deps.uploadSessions
            .unconsume(claimed.id, claimed.finalizingAt)
            .then((reopened) => {
              if (!reopened) {
                deps.log?.warn(
                  { sessionId: claimed.id },
                  "unconsume skipped: the finalize lease was re-claimed by a newer attempt",
                );
              }
            })
            .catch((e) =>
              deps.log?.warn({ err: e, sessionId: claimed.id }, "unconsume after conflict failed"),
            );
          throw err;
        }
        // Release the lease so a legitimate retry (a client that still needs to
        // upload a missing blob, or a pre-markConsumed failure) can re-claim. Once
        // the handle is marked consumed (just before commitReadyVersion), a retry
        // is intentionally refused with UPLOAD_ALREADY_FINALIZED — a fresh begin()
        // is required — so a transient commit failure can't double-publish.
        await deps.uploadSessions
          .clearFinalizing(claimed.id, claimed.finalizingAt)
          .catch((clearErr) =>
            deps.log?.warn(
              { err: clearErr, sessionId: claimed.id },
              "clearFinalizing failed; session lease will self-heal after FINALIZE_LEASE_MS",
            ),
          );
        throw err;
      }
    },
  };
}

export type UploadService = ReturnType<typeof uploadService>;
