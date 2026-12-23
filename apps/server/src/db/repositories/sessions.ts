import { createHash, randomBytes } from "node:crypto";
import { pgSchema, type Session, sqliteSchema } from "@canvas-drop/shared/db";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type { DbClient } from "../factory.js";

/**
 * SHA-256 hex of a high-entropy token — only the hash is ever stored (§12.1.3).
 *
 * A fast digest is the right primitive here, not an oversight. Code scanning
 * reports `js/insufficient-password-hash` against this line because callers name
 * their argument `apiKey`, but these are never user-chosen passwords: every input
 * is a 256-bit `randomBytes` value (see {@link generateSessionToken}), so there is
 * no guessable keyspace for a slow KDF to protect. Putting a deliberate-cost hash
 * here would instead run argon2 on *every* authenticated request — a DoS lever.
 * Real user passwords are argon2-hashed in `canvas/password.ts`.
 *
 * The alert is dismissed in the Security tab ("won't fix"); CodeQL honours no
 * in-source suppression comment, so this note is the only durable record of why.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Generate a high-entropy opaque session token (URL-safe). */
export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export interface CreateSessionInput {
  userId: string;
  /** Raw token; only its hash is persisted. */
  token: string;
  expiresAt: number;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Sessions repository (oidc/dev app-managed sessions, KTD-5). Postgres `proxy`
 * mode is sessionless — the IAP owns the session.
 *
 * Dual-dialect seam typed `any` as in {@link usersRepository}; row shape stays
 * {@link Session}.
 */
export function sessionsRepository(client: DbClient) {
  // biome-ignore lint/suspicious/noExplicitAny: dual-dialect db seam
  const db = client.db as any;
  const t = client.dialect === "sqlite" ? sqliteSchema.sessions : pgSchema.sessions;

  return {
    async create(input: CreateSessionInput): Promise<Session> {
      const inserted = await db
        .insert(t)
        .values({
          id: uuidv7(),
          userId: input.userId,
          tokenHash: hashToken(input.token),
          createdAt: Date.now(),
          expiresAt: input.expiresAt,
          ip: input.ip ?? null,
          userAgent: input.userAgent ?? null,
          revokedAt: null,
        })
        .returning();
      return inserted[0] as Session;
    },

    /** Live = exists, not revoked, not expired. */
    async findLiveByToken(token: string, now: number = Date.now()): Promise<Session | null> {
      const rows = await db
        .select()
        .from(t)
        .where(and(eq(t.tokenHash, hashToken(token)), isNull(t.revokedAt), gt(t.expiresAt, now)))
        .limit(1);
      return (rows[0] as Session | undefined) ?? null;
    },

    /** Only after verifying the signed, version-scoped preview cookie. */
    async livePreviewUser(sessionId: string): Promise<string | null> {
      const [row] = await db
        .select({ userId: t.userId })
        .from(t)
        .where(and(eq(t.id, sessionId), isNull(t.revokedAt), gt(t.expiresAt, Date.now())))
        .limit(1);
      return row?.userId ?? null;
    },

    async revokeByToken(token: string): Promise<void> {
      await db
        .update(t)
        .set({ revokedAt: Date.now() })
        .where(eq(t.tokenHash, hashToken(token)));
    },

    async revokeAllForUser(userId: string): Promise<void> {
      await db
        .update(t)
        .set({ revokedAt: Date.now() })
        .where(and(eq(t.userId, userId), isNull(t.revokedAt)));
    },

    /** Roll the rolling-expiry forward (called on authenticated use). */
    async touchExpiry(token: string, expiresAt: number): Promise<void> {
      await db
        .update(t)
        .set({ expiresAt })
        .where(
          and(
            eq(t.tokenHash, hashToken(token)),
            isNull(t.revokedAt),
            gt(t.expiresAt, Date.now()),
            lt(t.expiresAt, expiresAt),
          ),
        );
    },

    /**
     * Retention prune (KTD-7): hard-delete sessions that expired before `cutoffMs`.
     * Sessions carry IP + User-Agent (PII); an already-expired session is dead
     * weight, so dropping it past the window honors the limited-retention promise
     * in the privacy policy. Returns the number of rows removed.
     */
    async pruneExpiredBefore(cutoffMs: number): Promise<number> {
      const rows = (await db
        .delete(t)
        .where(lt(t.expiresAt, cutoffMs))
        .returning({ id: t.id })) as Array<{ id: string }>;
      return rows.length;
    },
  };
}

export type SessionsRepository = ReturnType<typeof sessionsRepository>;
