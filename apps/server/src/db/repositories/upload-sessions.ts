import {
  type Json,
  type Manifest,
  pgSchema,
  sqliteSchema,
  type UploadSession,
} from "@canvas-drop/shared/db";
import { and, eq, gt, isNull, lte, or } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type { DbClient } from "../factory.js";

export interface CreateUploadSessionInput {
  canvasId: string;
  /** The actor (owner or editor) opening the session; the only caller who may use it. */
  actorId: string;
  handleHash: string;
  manifest: Manifest;
  stagedHashes: string[];
  transfer?: Json;
  expiresAt: number;
  /** Release identity captured at begin (deployment-coordination plan, KTD5); null when none. */
  releaseId?: string | null;
  /** Publication token the caller observed, captured at begin; finalize may replace it. */
  expectedPublicationToken?: string | null;
}

/**
 * How long a CONSUMED session stays in the blob-GC live set (deployment-coordination
 * plan, KTD11). A publication conflict un-consumes the handle so the caller can finalize
 * again without re-staging; the staged blobs must stay covered across that window. Sized
 * to the finalize lease.
 */
export const CONSUMED_GRACE_MS = 60 * 1000;

/**
 * Upload-sessions repository (plan 003). The staging side of the two-channel
 * upload flow. Dual-dialect seam typed `any` (KTD-1).
 *
 * Lifecycle: `create` (at begin, with the full target manifest) → `setStaged`
 * (per blob landed) → `claimForFinalize`/`markConsumed`/`clearFinalizing`
 * (idempotent single-use finalize). `listActiveByCanvas` feeds the blob-GC live
 * set (U7); `deleteExpired` reclaims abandoned sessions.
 */
export function uploadSessionsRepository(client: DbClient) {
  // biome-ignore lint/suspicious/noExplicitAny: dual-dialect db seam
  const db = client.db as any;
  const t = client.dialect === "sqlite" ? sqliteSchema.uploadSessions : pgSchema.uploadSessions;

  return {
    async create(input: CreateUploadSessionInput): Promise<UploadSession> {
      const rows = await db
        .insert(t)
        .values({
          id: uuidv7(),
          canvasId: input.canvasId,
          actorId: input.actorId,
          handleHash: input.handleHash,
          // biome-ignore lint/suspicious/noExplicitAny: Manifest is a Json subtype; cast at the dual-dialect seam (KTD-1)
          manifest: input.manifest as any as Json,
          // biome-ignore lint/suspicious/noExplicitAny: string[] is a Json subtype; cast at the dual-dialect seam (KTD-1)
          stagedHashes: input.stagedHashes as any as Json,
          transfer: input.transfer ?? null,
          expiresAt: input.expiresAt,
          finalizingAt: null,
          consumedAt: null,
          releaseId: input.releaseId ?? null,
          expectedPublicationToken: input.expectedPublicationToken ?? null,
          createdAt: Date.now(),
        })
        .returning();
      return rows[0] as UploadSession;
    },

    /** First browser selection fixes the manifest. A retry can only
     * reselect these same paths and hashes. */
    async bindTransfer(id: string, manifest: Manifest, stamp: number) {
      const rows = await db
        .update(t)
        .set({ manifest })
        .where(
          and(
            eq(t.id, id),
            eq(t.manifest, {}),
            isNull(t.consumedAt),
            isNull(t.finalizingAt),
            gt(t.expiresAt, stamp),
          ),
        )
        .returning({ id: t.id });
      return rows.length === 1;
    },
    async findByHandleHash(handleHash: string): Promise<UploadSession | null> {
      const rows = await db.select().from(t).where(eq(t.handleHash, handleHash)).limit(1);
      return (rows[0] as UploadSession | undefined) ?? null;
    },

    // A slow but active multipart transfer can outlast the initial window.
    // Never resurrect a cancelled, consumed or expired handle.
    async touchPart(id: string, now: number, expiresAt: number) {
      await db
        .update(t)
        .set({ expiresAt })
        .where(
          and(
            eq(t.id, id),
            isNull(t.consumedAt),
            gt(t.expiresAt, now),
            lte(t.expiresAt, expiresAt),
          ),
        );
    },

    /** Replace the staged-hash set (the subset of manifest hashes physically written). */
    async setStaged(id: string, stagedHashes: string[]): Promise<void> {
      await db
        .update(t)
        // biome-ignore lint/suspicious/noExplicitAny: string[] is a Json subtype; cast at the dual-dialect seam (KTD-1)
        .set({ stagedHashes: stagedHashes as any as Json })
        .where(eq(t.id, id));
    },

    /**
     * Atomically claim a session for finalize: set `finalizing_at` only when the
     * session is not yet consumed AND not already being finalized by a live
     * attempt (`finalizing_at` null or older than the lease). Returns the claimed
     * row or null when another live finalize holds it or it's already consumed —
     * the caller re-reads to distinguish "in progress" from "already finalized".
     * The lease lets a legitimate retry resume after a crashed/transient attempt.
     *
     * `stamp` is the lease value written, from the same clock as `staleBefore`. A
     * re-claim only succeeds once the old stamp is at or before `staleBefore`, so each
     * successive stamp is strictly newer — the property `unconsume`'s fence relies on.
     */
    async claimForFinalize(
      handleHash: string,
      staleBefore: number,
      stamp: number = Date.now(),
    ): Promise<UploadSession | null> {
      const rows = await db
        .update(t)
        .set({ finalizingAt: stamp })
        .where(
          and(
            eq(t.handleHash, handleHash),
            isNull(t.consumedAt),
            or(isNull(t.finalizingAt), lte(t.finalizingAt, staleBefore)),
          ),
        )
        .returning();
      return (rows[0] as UploadSession | undefined) ?? null;
    },

    async cancelImport(id: string, stamp: number) {
      const rows = await db
        .update(t)
        .set({ consumedAt: stamp })
        .where(and(eq(t.id, id), isNull(t.finalizingAt), isNull(t.consumedAt)))
        .returning({ id: t.id });
      return rows.length === 1;
    },
    /** Terminal: mark a session consumed after a successful pointer swap. */
    async markConsumed(id: string, lease?: number | null): Promise<boolean> {
      const rows = await db
        .update(t)
        .set({ consumedAt: Date.now() })
        .where(
          and(
            eq(t.id, id),
            isNull(t.consumedAt),
            lease === undefined
              ? undefined
              : lease === null
                ? isNull(t.finalizingAt)
                : eq(t.finalizingAt, lease),
          ),
        )
        .returning({ id: t.id });
      return rows.length === 1;
    },

    /** Release the in-progress lease so a legitimate retry can re-claim (transient failure). */
    async clearFinalizing(id: string, lease?: number | null): Promise<void> {
      await db
        .update(t)
        .set({ finalizingAt: null })
        .where(
          and(
            eq(t.id, id),
            lease === undefined
              ? undefined
              : lease === null
                ? isNull(t.finalizingAt)
                : eq(t.finalizingAt, lease),
          ),
        );
    },

    /**
     * Reopen a consumed session after a publication conflict (deployment-coordination
     * plan, KTD11): the pointer never moved, so the handle may finalize again once the
     * caller has reassessed. Clears the consumed marker AND the finalize lease.
     *
     * Fenced on `leaseStamp`, the `finalizingAt` this attempt received from
     * `claimForFinalize`: a finalize that outlived `FINALIZE_LEASE_MS` and lost its lease
     * to a retry must not reopen a handle that retry already consumed and published (the
     * newer claim carries a newer stamp, so the stale attempt matches nothing). Returns
     * whether the handle was reopened.
     */
    async unconsume(id: string, leaseStamp: number | null): Promise<boolean> {
      const rows = await db
        .update(t)
        .set({ consumedAt: null, finalizingAt: null })
        .where(
          and(
            eq(t.id, id),
            leaseStamp === null ? isNull(t.finalizingAt) : eq(t.finalizingAt, leaseStamp),
          ),
        )
        .returning({ id: t.id });
      return rows.length === 1;
    },

    /**
     * Sessions whose staged blobs must stay live for a canvas — the blob-GC live set
     * unions these sessions' recorded manifests so a pending finalize's blobs are never
     * swept (U7). Unexpired or still leased, and unconsumed or consumed within the last
     * `consumedGraceMs` (a handle a conflict may still un-consume, KTD11).
     */
    async listActiveByCanvas(
      canvasId: string,
      now: number,
      consumedGraceMs: number = CONSUMED_GRACE_MS,
    ): Promise<UploadSession[]> {
      return (await db
        .select()
        .from(t)
        .where(
          and(
            eq(t.canvasId, canvasId),
            or(gt(t.expiresAt, now), gt(t.finalizingAt, now - 3600000)),
            or(isNull(t.consumedAt), gt(t.consumedAt, now - consumedGraceMs)),
          ),
        )) as UploadSession[];
    },

    /** Reclaim sessions past their expiry (abandoned or long-since consumed). */
    async deleteExpired(cutoff: number): Promise<void> {
      await db
        .delete(t)
        .where(
          and(
            lte(t.expiresAt, cutoff),
            or(isNull(t.finalizingAt), lte(t.finalizingAt, cutoff - 3600000)),
          ),
        );
    },

    /** Hard-delete every session row for a canvas (purge, before the canvas FK clears). */
    async deleteByCanvas(canvasId: string): Promise<void> {
      await db.delete(t).where(eq(t.canvasId, canvasId));
    },
  };
}

export type UploadSessionsRepository = ReturnType<typeof uploadSessionsRepository>;
