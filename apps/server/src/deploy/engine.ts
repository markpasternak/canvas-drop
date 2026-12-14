import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { Config } from "@canvas-drop/shared";
import type { Canvas, DeploySource, Draft, Manifest, Version } from "@canvas-drop/shared/db";
import { looksLikeApiKey } from "../canvas/api-key.js";
import { collectGarbage as collectBlobGarbage } from "../canvas/blob-gc.js";
import { manifestsEqual, rootEntry } from "../canvas/manifest.js";
import { decodeText, isTextContentType, mimeFor } from "../canvas/mime.js";
import { blobKey } from "../canvas/storage-keys.js";
import { canvasUrl } from "../canvas/url.js";
import type { CanvasesRepository, EditorScope } from "../db/repositories/canvases.js";
import type { DraftsRepository } from "../db/repositories/drafts.js";
import type { UploadSessionsRepository } from "../db/repositories/upload-sessions.js";
import type { VersionsRepository } from "../db/repositories/versions.js";
import { isUniqueViolation, RELEASE_READY_UNIQUE } from "../db/unique-violation.js";
import { stampAll } from "../draft/service.js";
import type { Logger } from "../log/logger.js";
import type { StorageDriver } from "../storage/driver.js";
import {
  createPendingVersionWithRetry,
  KEEP_VERSIONS,
  PENDING_VERSION_TTL_MS,
} from "./constants.js";
import { DeployError, formatLimitBytes, PublicationConflictError } from "./errors.js";
import type { DeployEntry } from "./ingest.js";
import {
  alreadyCurrentOutcome,
  awaitHolder,
  type Classification,
  type CommitOutcome,
  type Coordination,
  type CoordinationInput,
  classifyPublication,
  currentPublication,
  currentVersionOf,
  holderInFlight,
  normalizeCoordination,
  publicationOf,
  requireCanvas,
  type WaitOptions,
} from "./publication.js";
import { normalizeEntryPath } from "./validate.js";

export type { CommitOutcome } from "./publication.js";

export interface DeployResult {
  /** `published` when this call activated a new version; `already_current` when the
   *  requested release was live already and nothing was created (R3). */
  outcome: "published" | "already_current";
  url: string;
  version: number;
  /** The immutable id of the version this result describes (new, or the live one). */
  versionId: string;
  /** The release identity on that version, when one was supplied (R1 / R2). */
  releaseId: string | null;
  /** The canvas's publication token after this call (R6 / R8). */
  publicationToken: string;
  fileCount: number;
  totalBytes: number;
  warnings: string[];
}

export interface DeployCommitOptions {
  /** Recheck a long upload at the last cancellable boundary and atomically
   * constrain the live-pointer write to the same authority. */
  signal?: AbortSignal;
  authority?: { kind: "key" } | { kind: "editor"; scope: EditorScope; actor: string };
  checkAccess?: () => Promise<void>;
  /** Replace the normal live-pointer swap with a caller-owned atomic activation. */
  activateVersion?: (versionId: string) => Promise<void>;
  /** Optional deployment coordination: release identity + expected token (KTD3–KTD5). */
  coordination?: CoordinationInput;
}

export interface DeployEngineDeps {
  config: Config;
  canvases: CanvasesRepository;
  versions: VersionsRepository;
  drafts: DraftsRepository;
  storage: StorageDriver;
  log: Logger;
  /** In-flight upload sessions (plan 003) — joins the blob-GC live set + pruned on sweep. */
  uploadSessions?: UploadSessionsRepository;
  /** Screenshot capture trigger (plan 004 / U13) — effective-gated + best-effort; a
   *  deploy schedules a preview of the new version. Optional (absent in tests/when off). */
  screenshots?: import("../screenshots/trigger.js").ScreenshotTrigger;
  /** The KTD4 wait's clock, injectable for deterministic tests (defaults: 20 × 100 ms). */
  waitOptions?: WaitOptions;
}

// KEEP_VERSIONS now lives in ./constants.js (neutral home shared with the draft
// service); re-exported here for the existing import surface.
export { KEEP_VERSIONS };

/** Attempts to remove a candidate that lost its conditional activation before the orphan is logged. */
const CLEANUP_ATTEMPTS = 3;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * How many file uploads run concurrently within one deploy. Each storage `put`
 * is a network round-trip on S3; uploading in parallel turns an N-round-trip
 * deploy into ~N/this. Capped so peak memory stays bounded (at most this many
 * file buffers in flight — the streaming zip reader still pulls one at a time;
 * see ingest `fromZip` / KTD-2) and so one deploy can't monopolize the client's
 * S3 connection pool.
 */
const PUT_CONCURRENCY = 8;

/** R4: the release exists on a kept version that is not live. Names that version + the current publication. */
function releaseNotCurrent(
  c: Extract<Classification, { kind: "release_not_current" }>,
  timedOut = false,
): PublicationConflictError {
  const where = c.current ? `version ${c.current.number} is live` : "the canvas is unpublished";
  return new PublicationConflictError(
    "RELEASE_NOT_CURRENT",
    `Release ${c.holder.releaseId} exists as version ${c.holder.number} but is not live (${where}${
      timedOut ? "; its publisher never activated it" : ""
    }); roll back to it or publish a new release.`,
    publicationOf(c.canvas, c.current),
    { versionId: c.holder.id, version: c.holder.number },
  );
}

/** R9: the token the caller observed no longer matches the publication. */
function publicationChanged(
  current: import("./errors.js").CurrentPublication,
  expected: string | undefined,
): PublicationConflictError {
  const seen = expected ? `token ${expected.slice(0, 8)}…` : "the observed publication";
  return new PublicationConflictError(
    "PUBLICATION_CHANGED",
    `Publication changed since ${seen} was read; reassess before retrying.`,
    current,
  );
}

/**
 * The deploy engine (§9.5, KTD-3/4). Turns a stream of entries (from any of the
 * three ingestion adapters) into a new immutable version with an atomic pointer
 * swap and async pruning. Validate and hash entries in order and flush small
 * batches under a byte budget. Large entries are written individually.
 */
export function deployEngine(deps: DeployEngineDeps) {
  return {
    /**
     * Schedule a fresh preview capture of the canvas's live version. Called when a
     * canvas returns to `auto` (a custom cover removed, or auto turned back on) so it
     * gets a current screenshot now instead of at the next publish. Gated and
     * best-effort inside the trigger (auto mode + pipeline on); no-op when unpublished.
     */
    async recapture(canvas: Canvas): Promise<void> {
      if (!canvas.currentVersionId) return;
      await deps.screenshots?.enqueue(canvas, canvas.currentVersionId);
    },

    async deploy(
      canvas: Canvas,
      source: DeploySource,
      entries: AsyncIterable<DeployEntry> | Iterable<DeployEntry>,
      actorId: string,
      commitOptions?: DeployCommitOptions,
    ): Promise<DeployResult> {
      // Deployment coordination (KTD4 / KTD6 / R12): validate the optional fields and
      // answer the cheap cases BEFORE any bytes are ingested — a release that is live
      // already, a release that only exists in history, or a token that is already
      // stale. The atomic activation below remains authoritative for every outcome.
      const coordination = normalizeCoordination(commitOptions?.coordination);
      commitOptions?.signal?.throwIfAborted();
      const early = await this.precheck(canvas, coordination);
      if (early) return this.toResult(canvas, early);
      const options: DeployCommitOptions = { ...commitOptions, coordination };

      // Concurrent deploys to one canvas can race nextNumber; the unique index on
      // (canvas_id, number) makes a collision a constraint error — retry rather
      // than surface a raw 500.
      const version = await this.createVersionWithRetry(
        canvas.id,
        actorId,
        source,
        coordination.releaseId,
      );

      const manifest: Manifest = {};
      const warnings: string[] = [];
      let fileCount = 0;
      let totalBytes = 0;
      // Content hashes already enqueued/written this deploy — identical bytes (same
      // path or different) upload at most once (content-addressed dedup, KTD-1).
      const seen = new Set<string>();

      // Uploads run in bounded-concurrency batches: validation stays sequential
      // (the running totals gate zip-bombs in order), but the slow part — the
      // storage round-trips — fans out PUT_CONCURRENCY at a time. Each blob is
      // written only if absent (content-addressed: an identical blob from a prior
      // version is reused, so a one-file edit writes one blob, AE1). `flush` waits
      // for the whole batch to SETTLE before surfacing any error, so no upload can
      // still be in flight when the failure path runs.
      // Large files flush alone. Never hold eight full-size media entries
      // while the ZIP iterator inflates the next one.
      const batchLimit = 8 * 1024 * 1024;
      let queuedBytes = 0;
      let batch: Array<{ key: string; bytes: Uint8Array }> = [];
      const putBlobIfAbsent = async (key: string, bytes: Uint8Array): Promise<void> => {
        if (await deps.storage.exists(key)) return;
        await deps.storage.put(key, bytes);
      };
      const flush = async (): Promise<void> => {
        if (batch.length === 0) return;
        const current = batch;
        batch = [];
        queuedBytes = 0;
        const results = await Promise.allSettled(
          current.map((f) => putBlobIfAbsent(f.key, f.bytes)),
        );
        const failed = results.find((r) => r.status === "rejected");
        if (failed) throw (failed as PromiseRejectedResult).reason;
      };

      try {
        for await (const entry of entries) {
          const path = normalizeEntryPath(entry.path); // throws on zip-slip / traversal
          if (path === null) continue; // dotfile / directory marker — stripped

          const size = entry.bytes.byteLength;
          if (size > deps.config.deployLimits.maxFileBytes) {
            throw new DeployError(
              "FILE_TOO_LARGE",
              `${path} exceeds ${formatLimitBytes(deps.config.deployLimits.maxFileBytes)}`,
              path,
            );
          }
          totalBytes += size;
          if (totalBytes > deps.config.deployLimits.maxCanvasBytes) {
            throw new DeployError(
              "CANVAS_TOO_LARGE",
              `deploy exceeds ${formatLimitBytes(deps.config.deployLimits.maxCanvasBytes)} total`,
            );
          }
          fileCount++;
          if (fileCount > deps.config.deployLimits.maxFiles) {
            throw new DeployError(
              "TOO_MANY_FILES",
              `deploy exceeds ${deps.config.deployLimits.maxFiles} files`,
            );
          }

          const mime = mimeFor(path);
          if (mime.downgraded) warnings.push(`${path} will be served as text/plain`);
          // Warn (don't block) if a text file appears to embed a canvas API key
          // (§12.1.2 — keys are server-side only, never in canvas files).
          const scan = isTextContentType(mime.contentType);
          const digest = createHash("sha256");
          const step = 2 * 1024 * 1024;
          let warned = false;
          for (let offset = 0; offset < size; offset += step) {
            if (offset) await setImmediate();
            options.signal?.throwIfAborted();
            digest.update(entry.bytes.subarray(offset, offset + step));
            // Include the previous possible 46-byte credential and its boundary.
            if (scan && !warned)
              warned = looksLikeApiKey(
                decodeText(entry.bytes.subarray(Math.max(0, offset - 64), offset + step)),
              );
          }
          if (warned) {
            warnings.push(`${path} may contain a canvas API key — remove it before deploying`);
          }

          const hash = digest.digest("hex");
          manifest[path] = { size, hash, mime: mime.contentType };
          if (!seen.has(hash)) {
            seen.add(hash);
            if (queuedBytes + size > batchLimit) await flush();
            batch.push({ key: blobKey(canvas.id, hash), bytes: entry.bytes });
            queuedBytes += size;
            if (batch.length >= PUT_CONCURRENCY || queuedBytes >= batchLimit) await flush();
          }
        }
        await flush();
        await options.checkAccess?.();
        options.signal?.throwIfAborted();

        if (fileCount === 0) {
          throw new DeployError("EMPTY_DEPLOY", "no deployable files");
        }
        // Use the same entry rules as the public route, including standalone media.
        if (!rootEntry(manifest).path) {
          warnings.push(
            "No index.html — visitors to the canvas root will get a 404. Name your entry file index.html.",
          );
        }
      } catch (err) {
        // Validation/storage failure: the pointer is untouched, so the live
        // version is unaffected. Blobs are content-addressed and may be shared
        // with the live version, so they are NEVER deleted inline — any blob this
        // failed attempt wrote that nothing references is reclaimed by the next GC
        // (KTD-4). The pending version row stays `pending` (not ready, not served).
        deps.log.warn(
          { err, canvasId: canvas.id },
          "deploy failed before publish (live unaffected)",
        );
        // Clean up the `pending` row this failed attempt created. `pruneBeyond`
        // only collects `ready` rows, so without this an abandoned pending row
        // lingers forever AND permanently burns its version number. Best-effort:
        // a cleanup failure must never mask the original deploy error.
        await deps.versions
          .deletePending(version.id)
          .catch((e) =>
            deps.log.warn({ err: e, canvasId: canvas.id }, "pending version cleanup failed"),
          );
        throw err;
      }

      const committed = await this.commitReadyVersion(
        canvas,
        version,
        manifest,
        fileCount,
        totalBytes,
        options,
      );
      return this.toResult(canvas, committed, warnings);
    },

    /**
     * Build the machine-readable result (§9.5.4 + KTD5). An `already_current` result
     * describes the version that is live — its counts, release and the current token —
     * with no warnings, because nothing of the caller's was ingested or kept.
     */
    toResult(canvas: Canvas, committed: CommitOutcome, warnings: string[] = []): DeployResult {
      const v = committed.version;
      return {
        outcome: committed.outcome,
        url: canvasUrl(deps.config, canvas.slug),
        version: v.number,
        versionId: v.id,
        releaseId: v.releaseId ?? null,
        publicationToken: committed.publicationToken,
        fileCount: v.fileCount,
        totalBytes: v.totalBytes,
        warnings: committed.outcome === "published" ? warnings : [],
      };
    },

    /**
     * The pre-check (KTD4, R12). Returns an `already_current` outcome when the release is
     * live, throws `RELEASE_NOT_CURRENT` when it exists only in history, throws
     * `PUBLICATION_CHANGED` when the expected token is already stale, and returns null
     * when the deploy should proceed. When the release sits on an in-flight holder
     * (ready, newer than the live version) it waits per KTD4 first, so a publisher racing
     * a winner that is between its markReady and its swap sees `already_current` rather
     * than a misleading conflict.
     */
    async precheck(canvas: Canvas, coordination: Coordination): Promise<CommitOutcome | null> {
      const { releaseId, expectedPublicationToken } = coordination;
      if (releaseId === undefined && expectedPublicationToken === undefined) return null;
      // Every read here is fresh: the caller's `canvas` object may predate an intervening
      // publish, and the pre-check must judge the pointer and token as they are now.
      let classification: Classification | null = null;
      if (releaseId !== undefined) {
        classification = await classifyPublication(deps, canvas.id, releaseId);
        const w = deps.waitOptions;
        if (holderInFlight(classification, w?.now?.() ?? Date.now(), w?.inFlightWindowMs)) {
          classification = (await awaitHolder(deps, canvas.id, releaseId, deps.waitOptions))
            .classification;
        }
        if (classification.kind === "already_current") return alreadyCurrentOutcome(classification);
        if (classification.kind === "release_not_current") {
          throw releaseNotCurrent(classification);
        }
      }
      if (expectedPublicationToken !== undefined) {
        const fresh = classification?.canvas ?? (await requireCanvas(deps, canvas.id));
        if (fresh.publicationToken !== expectedPublicationToken) {
          const current = classification
            ? classification.current
            : await currentVersionOf(deps.versions, fresh);
          throw publicationChanged(publicationOf(fresh, current), expectedPublicationToken);
        }
      }
      return null;
    },

    /**
     * Commit a `pending` version that already has its blobs in storage: mark it
     * ready, swap the live pointer, reconcile the draft, and kick async prune.
     * Shared by `deploy()` (blobs written inline) and the two-channel upload
     * finalize (blobs pre-staged, plan 003) — one commit tail, no parallel logic.
     *
     * Deployment coordination (KTD3 / KTD4 / KTD7): `markReady` may hit the partial
     * unique index when another publisher won the same release — the candidate then
     * stays pending while we wait on the holder, and either the winner lands
     * (`already_current`), withdraws (we retry), or proves historical / crashed
     * (`RELEASE_NOT_CURRENT`). The swap itself is the conditional `activateVersion`;
     * when it matches nothing the candidate is deleted and the caller gets
     * `already_current` or `PUBLICATION_CHANGED`. Side effects run only after a swap.
     */
    async commitReadyVersion(
      canvas: Canvas,
      version: Version,
      manifest: Manifest,
      fileCount: number,
      totalBytes: number,
      commitOptions?: DeployCommitOptions,
    ): Promise<CommitOutcome> {
      const coordination = normalizeCoordination(commitOptions?.coordination);
      const { releaseId, expectedPublicationToken } = coordination;
      if (commitOptions?.activateVersion && expectedPublicationToken !== undefined) {
        // The hook performs its own swap, so the token cannot be compared inside that
        // statement; refuse loudly rather than silently drop the compare-and-swap promise.
        throw new Error(
          "expectedPublicationToken cannot be enforced through a caller-owned activateVersion hook",
        );
      }

      // 1. Mark ready — the partial unique index is where a same-release race is decided.
      let ready: Version = version;
      for (let attempt = 0; ; attempt++) {
        try {
          ready = await deps.versions.markReady(version.id, { fileCount, totalBytes, manifest });
          break;
        } catch (err) {
          if (releaseId === undefined || !isUniqueViolation(err, RELEASE_READY_UNIQUE)) throw err;
          // A ready holder here appeared after our own pre-check found none, so it is a
          // racing publisher by construction: wait for it regardless of how long its
          // ingest took (the pending row's `createdAt` predates its storage writes). The
          // in-flight age gate belongs to the pre-check alone.
          const { classification, timedOut } = await awaitHolder(deps, canvas.id, releaseId, {
            ...deps.waitOptions,
            inFlightWindowMs: Number.POSITIVE_INFINITY,
          });
          if (classification.kind === "already_current") {
            await this.discardPending(canvas.id, version.id);
            return alreadyCurrentOutcome(classification);
          }
          if (classification.kind === "absent" && attempt < 3) continue; // the winner withdrew
          await this.discardPending(canvas.id, version.id);
          if (classification.kind === "release_not_current") {
            throw releaseNotCurrent(classification, timedOut);
          }
          throw err; // absent yet still violating after retries — surface the real error
        }
      }

      // 2. Activate — one conditional UPDATE is the commit (a crash before it leaves the
      // old version live). A caller-owned hook (the authoring route) performs its own
      // atomic swap and rotates the token through the repository; we re-read for it.
      let publicationToken: string;
      if (commitOptions?.activateVersion) {
        await commitOptions.activateVersion(version.id);
        publicationToken = (await requireCanvas(deps, canvas.id)).publicationToken;
      } else {
        if (commitOptions?.signal?.aborted) {
          await this.removeLostCandidate(canvas.id, version.id);
          commitOptions.signal.throwIfAborted();
        }
        const authority = commitOptions?.authority;
        const token = await deps.canvases.activateVersion(canvas.id, version.id, {
          check: authority?.kind === "editor" ? authority : undefined,
          expectedApiKeyHash: authority?.kind === "key" ? canvas.apiKeyHash : undefined,
          expectedToken: expectedPublicationToken,
        });
        if (token === null) {
          // Nothing matched: the token moved, the canvas is being purged, or the row is
          // gone. The candidate is ready-but-never-current — remove it (its blobs may be
          // shared with the live version, so they are left to GC) and classify (R9).
          await this.removeLostCandidate(canvas.id, version.id);
          await commitOptions?.checkAccess?.();
          if (releaseId !== undefined) {
            const c = await classifyPublication(deps, canvas.id, releaseId);
            if (c.kind === "already_current") return alreadyCurrentOutcome(c);
            throw publicationChanged(publicationOf(c.canvas, c.current), expectedPublicationToken);
          }
          throw publicationChanged(
            await currentPublication(deps, canvas.id),
            expectedPublicationToken,
          );
        }
        publicationToken = token;
      }

      // Schedule a preview capture of the freshly deployed version (plan 004 / U13).
      // Effective-gated + best-effort inside the trigger — never fails the deploy.
      await deps.screenshots?.enqueue(canvas, version.id);

      // Reconcile the in-browser draft with this direct publish (deploy API / folder
      // / ZIP / paste / upload). The editor must end up showing what was just deployed
      // UNLESS the owner has genuine unpublished edits to protect. We decide that by
      // what the draft holds RELATIVE TO ITS BASE VERSION, not merely whether it is
      // non-empty: the editor seeds a draft from the current version on open, so a
      // draft that still matches its base is an untouched working copy with nothing to
      // lose — the earlier "non-empty ⇒ held edits" heuristic wrongly flagged those
      // stale, so an API/agent deploy left the editor stuck on "a newer version was
      // published" with phantom unpublished changes (the reported bug). Now:
      //   - no draft yet            → seed it to the just-published version
      //   - draft == its base       → no real edits → sync to the new version
      //   - draft diverges from base → genuine held edits → preserve + flag stale
      //     so the editor shows the "a newer version was published" notice (R15/F3/AE5)
      // Best-effort — never fail the deploy over draft bookkeeping.
      try {
        const draft = await deps.drafts.getByCanvas(canvas.id);
        // The refreshed entries are stamped with the deploying actor (editor-roles plan,
        // KTD8) so an editor's stale save against the pre-deploy hash is refused.
        const stamped = stampAll(manifest, version.createdBy, Date.now());
        if (!draft) {
          await deps.drafts.create({
            canvasId: canvas.id,
            manifest: stamped,
            baseVersionId: version.id,
          });
        } else if (await this.draftHasUnpublishedEdits(draft)) {
          await deps.drafts.markStale(canvas.id);
        } else if (
          !(await deps.drafts.resetToBase(canvas.id, stamped, version.id, draft.updatedAt))
        ) {
          // The draft moved on while we deployed (review #4): those are held edits over
          // the new version — flag stale rather than erase them.
          await deps.drafts.markStale(canvas.id);
        }
      } catch (err) {
        deps.log.warn({ err, canvasId: canvas.id }, "post-deploy draft sync failed");
      }

      // Prune old version rows + reclaim unreferenced blobs, asynchronously —
      // never block or fail the deploy. `.catch` guards against an unhandled
      // rejection if prune throws synchronously.
      this.prune(canvas.id).catch((err) => deps.log.error({ err }, "prune dispatch failed"));

      return { outcome: "published", version: ready, publicationToken };
    },

    /** The KTD4 classifier for callers without their own versions repository (the upload service). */
    classifyRelease(canvasId: string, releaseId: string): Promise<Classification> {
      return classifyPublication(deps, canvasId, releaseId);
    },

    /** Remove a candidate that lost a same-release race while still pending (best-effort). */
    async discardPending(canvasId: string, versionId: string): Promise<void> {
      await deps.versions
        .deletePending(versionId)
        .catch((e) => deps.log.warn({ err: e, canvasId }, "pending candidate cleanup failed"));
    },

    /**
     * Remove a ready candidate that lost the conditional activation. Best-effort but
     * retried: a candidate left behind is a ready row still carrying its release identity,
     * so a later deploy of that release would read RELEASE_NOT_CURRENT naming a cleanup
     * artifact. A transient failure is retried a bounded number of times; the final
     * failure is logged at error level naming the orphan so an operator can delete it
     * (`delete_version` / `DELETE …/versions/{n}`). The conflict is thrown regardless.
     */
    async removeLostCandidate(canvasId: string, versionId: string): Promise<void> {
      const sleep = deps.waitOptions?.sleep ?? defaultSleep;
      for (let attempt = 1; ; attempt++) {
        try {
          await deps.versions.deleteReadyNonCurrentById(canvasId, versionId);
          return;
        } catch (err) {
          if (attempt < CLEANUP_ATTEMPTS) {
            await sleep(deps.waitOptions?.intervalMs ?? 100);
            continue;
          }
          deps.log.error(
            { err, canvasId, versionId, attempts: attempt },
            "candidate cleanup failed; a ready orphan still holds its release id — delete the version manually",
          );
          return;
        }
      }
    },

    /** Create the pending version, retrying on a (canvas_id, number) collision. */
    createVersionWithRetry(
      canvasId: string,
      actorId: string,
      source: DeploySource,
      releaseId?: string | null,
    ): Promise<Version> {
      // Delegates to the shared helper (review server-canvas-10) so the draft
      // service's publish path runs the exact same collision-retry policy.
      return createPendingVersionWithRetry(deps.versions, canvasId, actorId, source, releaseId);
    },

    /**
     * Whether the draft holds genuine unpublished edits relative to the version it
     * was derived from — the signal for whether a direct publish must preserve it.
     *   - empty draft               → no edits (nothing to lose)
     *   - no/unknown base version    → treat as edits (author had no version to
     *     diverge from, or the base was pruned — preserve rather than risk clobbering)
     *   - manifest == base manifest  → untouched working copy → no edits
     *   - manifest != base manifest  → real held edits
     */
    async draftHasUnpublishedEdits(draft: Draft): Promise<boolean> {
      const draftManifest = (draft.manifest as Manifest | null) ?? {};
      if (Object.keys(draftManifest).length === 0) return false;
      if (!draft.baseVersionId) return true;
      const base = await deps.versions.findById(draft.baseVersionId);
      const baseManifest = base?.manifest as Manifest | null;
      if (!baseManifest) return true;
      return !manifestsEqual(draftManifest, baseManifest);
    },

    /**
     * Prune old version *rows* (keep the newest N), then reclaim blobs no
     * surviving version or the draft still references (per-canvas mark-sweep,
     * KTD-4). Log-and-continue on failure — the live version is never affected.
     */
    async prune(canvasId: string): Promise<void> {
      try {
        // pruneBeyond re-reads the live pointer atomically inside its DELETE, so a
        // concurrent rollback's current version is never pruned (prune-vs-rollback
        // race); no pre-read snapshot needed here. It deletes ROWS only.
        await deps.versions.pruneBeyond(canvasId, KEEP_VERSIONS);
      } catch (err) {
        deps.log.error({ err, canvasId }, "version row prune failed (live version unaffected)");
      }
      // Safety net for abandoned `pending` rows — a deploy/finalize that never
      // reached `markReady` (pruneBeyond only collects `ready` rows). Bounded by
      // age so an in-flight attempt is never swept; best-effort + idempotent.
      await deps.versions
        .deletePendingBefore(canvasId, Date.now() - PENDING_VERSION_TTL_MS)
        .catch((err) => deps.log.error({ err, canvasId }, "stale pending-version prune failed"));
      // Reclaim expired upload-session rows BEFORE the sweep so their (now dead)
      // manifests drop out of the live set and their orphan blobs are reclaimed in
      // this same pass (plan 003 U7). Best-effort; global + idempotent.
      if (deps.uploadSessions) {
        await deps.uploadSessions
          .deleteExpired(Date.now())
          .catch((err) => deps.log.error({ err, canvasId }, "expired upload-session prune failed"));
      }
      // Blob GC runs after row-pruning so dropped versions are out of the live set.
      // Best-effort and self-contained (logs its own failures).
      await this.collectGarbage(canvasId);
    },

    /**
     * Reclaim blobs no surviving ready version, draft, or active upload session
     * references. Kept separate from row pruning so an explicit historical
     * version deletion can sweep only the bytes it orphaned without pruning any
     * additional history.
     */
    async collectGarbage(canvasId: string): Promise<void> {
      await collectBlobGarbage(
        {
          versions: deps.versions,
          drafts: deps.drafts,
          storage: deps.storage,
          log: deps.log,
          uploadSessions: deps.uploadSessions,
        },
        canvasId,
      );
    },
  };
}

export type DeployEngine = ReturnType<typeof deployEngine>;
