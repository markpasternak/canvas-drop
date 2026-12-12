/**
 * Stable, machine-readable deploy error codes (§9.5.4) — agents repair from
 * these, so they are part of the API contract. Don't rename without versioning.
 */
export type DeployErrorCode =
  | "EMPTY_DEPLOY"
  | "TOO_MANY_FILES"
  | "FILE_TOO_LARGE"
  | "CANVAS_TOO_LARGE"
  | "ZIP_SLIP_REJECTED"
  | "ZIP_BOMB_REJECTED"
  | "INVALID_ZIP"
  | "INVALID_PATH"
  | "DRAFT_CONFLICT"
  // A create/rename targeted a path that already exists in the draft, which would
  // silently overwrite (and destroy) the file already there. The editor refuses it
  // so the operation is non-destructive — pick a different path or replace the file.
  | "PATH_EXISTS"
  | "DRAFT_BUSY"
  | "DRAFT_GONE"
  // Rollback target was pruned between selection and the pointer swap (a
  // concurrent deploy's prune won the race); the client should refresh + retry.
  | "VERSION_UNAVAILABLE"
  // --- Two-channel upload flow (plan 003) ---
  // Unknown / wrong-owner / wrong-canvas upload handle. Deliberately one code for
  // all three so a non-owner can't distinguish "no such handle" from "not yours"
  // (no existence leak, §12.0). Maps to 404.
  | "UPLOAD_HANDLE_INVALID"
  // The upload session passed its TTL before finalize.
  | "UPLOAD_EXPIRED"
  // The handle was already finalized (terminal); a fresh `begin` is required.
  | "UPLOAD_ALREADY_FINALIZED"
  // Another finalize attempt currently holds the in-progress lease; retry shortly.
  | "UPLOAD_IN_PROGRESS"
  // Finalize referenced a manifest hash whose blob was never staged / is absent.
  | "UPLOAD_MISSING_BLOB"
  // A staged blob's hash is not referenced by the session's begin-manifest, so it
  // could never be finalized — rejecting it keeps unreferenced bytes out of
  // storage and keeps the aggregate size cap authoritative at stage time.
  | "UPLOAD_UNEXPECTED_BLOB"
  // A staged blob's sha256 did not match the hash it was uploaded under.
  | "BLOB_HASH_MISMATCH"
  // A `files[]` entry declared an encoding other than utf8/base64.
  | "INVALID_ENCODING"
  // The begin manifest was empty or malformed.
  | "INVALID_MANIFEST"
  // --- Deployment coordination (release identity + publication token) ---
  // The publication changed since the caller read its `expectedPublicationToken`
  // (a deploy, publish, rollback or unpublish landed in between); the live version is
  // unchanged and the body names the current publication. Reassess — do not blindly retry.
  | "PUBLICATION_CHANGED"
  // The requested `releaseId` exists on a kept ready version that is NOT current. Nothing
  // is reactivated; rollback is the way to make it live again.
  | "RELEASE_NOT_CURRENT"
  // `releaseId` is not 1–200 characters of text without control characters.
  | "INVALID_RELEASE_ID"
  // A staged finalize supplied a `releaseId` different from the one captured at begin.
  | "RELEASE_ID_MISMATCH"
  // A coordination field or optional JSON body was malformed (not JSON, wrong type).
  | "INVALID_REQUEST";

/** What is live right now — attached to every coordination conflict (R9 / KTD5). */
export interface CurrentPublication {
  publicationToken: string;
  versionId: string | null;
  version: number | null;
  releaseId: string | null;
}

export class DeployError extends Error {
  constructor(
    public readonly code: DeployErrorCode,
    message: string,
    public readonly path?: string,
  ) {
    super(message);
    this.name = "DeployError";
  }
}

/**
 * A stale draft-file save (editor-roles plan, KTD8/R17): the client's view of `path` is
 * behind the draft. Carries the entry's CURRENT hash and last writer so a retry is one
 * call — HTTP maps it to 409 `{ code: "DRAFT_CONFLICT", path, currentHash, updatedBy,
 * updatedByName, updatedAt }`; MCP to the `DRAFT_CONFLICT:` prefix with the same fields.
 */
export class DraftConflictError extends DeployError {
  constructor(
    public readonly conflict: {
      path: string;
      /** The entry's current hash, or `none` when the path is absent from the draft. */
      currentHash: string;
      updatedBy: string | null;
      updatedByName: string | null;
      updatedAt: number | null;
    },
  ) {
    super("DRAFT_CONFLICT", describeConflict(conflict), conflict.path);
    this.name = "DraftConflictError";
  }
}

function describeConflict(c: DraftConflictError["conflict"]): string {
  const who = c.updatedByName || c.updatedBy || "someone else";
  const when = c.updatedAt ? new Date(c.updatedAt).toISOString() : "an unknown time";
  return c.currentHash === "none"
    ? `${c.path} was removed from the draft since you loaded it; reload the draft before saving.`
    : `${c.path} was changed by ${who} at ${when}; reload it before saving again.`;
}

export function resumableLimit(limits: DeployLimits) {
  return limits.maxResumableFileBytes ?? limits.maxFileBytes;
}

/** Deploy size limits (§6.1.18): the shape of `config.deployLimits`. */
export interface DeployLimits {
  readonly maxCanvasBytes: number;
  readonly maxFileBytes: number;
  readonly maxResumableFileBytes?: number;
  readonly maxFiles: number;
}

/**
 * The default deploy limits, matching the config defaults for
 * `CANVAS_DROP_MAX_CANVAS_BYTES` / `_MAX_FILE_BYTES` / `_MAX_FILES`. Enforcement always
 * reads the effective values from `config.deployLimits`; this constant exists for
 * tests and the dashboard parity check.
 */
export const DEFAULT_DEPLOY_LIMITS: DeployLimits = {
  maxCanvasBytes: 100 * 1024 * 1024, // 100 MB total
  maxFileBytes: 25 * 1024 * 1024, // 25 MB / file
  maxFiles: 2000,
};

/** Human-readable size for a limit message, e.g. `100 MB` or `2.5 MB`. */
export function formatLimitBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) ? mb : Number(mb.toFixed(1))} MB`;
}

/**
 * A deployment-coordination conflict (R4 / R9): the live site is unchanged and the caller
 * must reassess. `PUBLICATION_CHANGED` carries the current publication; `RELEASE_NOT_CURRENT`
 * additionally names the kept version that holds the requested release. HTTP maps both to
 * 409 `{ code, message, current, release? }`; MCP to the `CODE:` prefix plus the same JSON.
 */
export class PublicationConflictError extends DeployError {
  constructor(
    code: "PUBLICATION_CHANGED" | "RELEASE_NOT_CURRENT",
    message: string,
    public readonly current: CurrentPublication,
    public readonly release?: { versionId: string; version: number },
  ) {
    super(code, message);
    this.name = "PublicationConflictError";
  }
}

/** The `{ current, release? }` body every transport attaches to a coordination conflict. */
export function conflictDetail(e: PublicationConflictError): {
  current: CurrentPublication;
  release?: { versionId: string; version: number };
} {
  return { current: e.current, ...(e.release ? { release: e.release } : {}) };
}
