import type { Canvas, DeploySource } from "@canvas-drop/shared/db";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AuditLog } from "../audit/audit-log.js";
import { ArchiveBusy, ArchiveTooLarge, EmptyArchive, spoolUpload } from "../deploy/archive.js";
import type { DeployCommitOptions, DeployEngine } from "../deploy/engine.js";
import {
  conflictDetail,
  DeployError,
  type DeployErrorCode,
  type DeployLimits,
  PublicationConflictError,
} from "../deploy/errors.js";
import { type DeployEntry, fromZip } from "../deploy/ingest.js";
import type { AppEnv } from "../http/types.js";
import { PART_BYTES } from "../upload/parts.js";
import type { UploadService } from "../upload/service.js";

/** The route reuses its ordinary authorization response if authority changes. */
export class UploadRefused extends Error {
  constructor(readonly response: Response) {
    super("Upload authorization changed");
  }
}

/** Stream ZIP bodies directly, including chunked uploads. Hono's generic
 * request limit buffers chunked bodies, so count actual bytes here instead. */
export async function zipDeploy(
  c: Context<AppEnv>,
  limits: DeployLimits,
  apply: (files: AsyncIterable<DeployEntry>, signal: AbortSignal) => Promise<Response>,
) {
  const max = limits.maxCanvasBytes + DEPLOY_BODY_HEADROOM_BYTES;
  try {
    if (Number(c.req.header("content-length")) > max) throw new ArchiveTooLarge();
    return await spoolUpload(c.req.raw, max, (path, signal) =>
      apply(fromZip(path, limits.maxFileBytes, signal), signal),
    );
  } catch (error) {
    if (error instanceof UploadRefused) return error.response;
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))
      return c.json(
        { code: "UPLOAD_INTERRUPTED", message: "Archive processing was interrupted." },
        408,
      );
    if (error instanceof ArchiveTooLarge)
      return c.json(
        { code: "CANVAS_TOO_LARGE", message: "deploy body exceeds the size limit" },
        413,
      );
    if (error instanceof EmptyArchive)
      return c.json({ code: "EMPTY_DEPLOY", message: "empty body" }, 400);
    if (error instanceof ArchiveBusy) {
      c.header("Retry-After", "5");
      return c.json({ code: "ARCHIVE_BUSY", message: error.message }, 503);
    }
    throw error;
  }
}
/** Framing headroom above the canvas cap for ZIP/multipart overhead. */
export const DEPLOY_BODY_HEADROOM_BYTES = 10 * 1024 * 1024;

/**
 * Reject oversized deploy bodies BEFORE buffering them into memory (the engine's
 * limits only apply after the full body is read). Headroom above the configured
 * canvas cap covers ZIP/multipart overhead. Returns the stable error shape.
 */
export const deployBodyLimit = (limits: DeployLimits) =>
  bodyLimit({
    maxSize: limits.maxCanvasBytes + DEPLOY_BODY_HEADROOM_BYTES,
    onError: (c) =>
      c.json({ code: "CANVAS_TOO_LARGE", message: "deploy body exceeds the size limit" }, 413),
  });

/**
 * Per-blob body limit for the staging upload channel (plan 003): one blob is one
 * file, so the configured per-file cap + small framing headroom applies — far tighter
 * than the whole-archive `deployBodyLimit`.
 */
export const partBodyLimit = bodyLimit({
  maxSize: PART_BYTES,
  onError: (c) =>
    c.json({ code: "FILE_TOO_LARGE", message: "Part exceeds the upload limit." }, 413),
});

export async function receivePart(
  c: Context<AppEnv>,
  upload: UploadService,
  kind: "draft" | "deploy",
  id: string,
) {
  const index = c.req.header("Upload-Index") ?? "";
  if (!/^(0|[1-9]\d*)$/.test(index))
    return c.json({ code: "INVALID_REQUEST", message: "Invalid part index." }, 400);
  try {
    return c.json(
      await upload.stagePart(kind, c.req.header("Upload-Id") ?? "", c.get("user").id, id, {
        action: "part",
        index: Number(index),
        hash: c.req.header("Upload-Hash") ?? "",
        bytes: new Uint8Array(await c.req.arrayBuffer()),
      }),
    );
  } catch (err) {
    if (err instanceof DeployError) return deployErrorResponse(c, err);
    throw err;
  }
}

export const blobBodyLimit = (maxFileBytes: number) =>
  bodyLimit({
    maxSize: maxFileBytes + 1024 * 1024,
    onError: (c) =>
      c.json({ code: "FILE_TOO_LARGE", message: "blob exceeds the per-file limit" }, 413),
  });

/**
 * The optional finalize body carries at most two short strings (deployment-coordination
 * plan, KTD11); cap it like the sibling deploy routes so a key holder cannot make the
 * server buffer an arbitrary body before the handler reads it.
 */
export const coordinationBodyLimit = bodyLimit({
  maxSize: 16 * 1024,
  onError: (c) =>
    c.json({ code: "INVALID_REQUEST", message: "finalize body exceeds the size limit" }, 413),
});

/**
 * Map a stable {@link DeployErrorCode} to its HTTP status (plan 003 F4). The
 * legacy `deployResponse` path keeps its blanket 400; the upload routes use this
 * richer mapping so size caps surface as 413, an invalid/foreign handle as 404
 * (no existence leak), and finalize-lifecycle conflicts as 409.
 */
export function deployErrorStatus(code: DeployErrorCode): 400 | 404 | 409 | 413 {
  switch (code) {
    case "CANVAS_TOO_LARGE":
    case "TOO_MANY_FILES":
    case "FILE_TOO_LARGE":
      return 413;
    case "UPLOAD_HANDLE_INVALID":
      return 404;
    case "UPLOAD_ALREADY_FINALIZED":
    case "UPLOAD_IN_PROGRESS":
    // Deployment coordination (KTD5): the live site is unchanged; the caller reassesses.
    case "PUBLICATION_CHANGED":
    case "RELEASE_NOT_CURRENT":
      return 409;
    default:
      return 400;
  }
}

/** The coordination codes every deploy path maps through {@link deployErrorStatus}, even the
 *  legacy ZIP route that otherwise keeps its blanket 400 (KTD5). */
const COORDINATION_CODES: ReadonlySet<DeployErrorCode> = new Set([
  "PUBLICATION_CHANGED",
  "RELEASE_NOT_CURRENT",
  "INVALID_RELEASE_ID",
  "RELEASE_ID_MISMATCH",
  "INVALID_REQUEST",
]);

/**
 * Render a {@link DeployError} as the stable `{ code, message, path? }` shape at its mapped
 * status. A {@link PublicationConflictError} additionally carries `current` (the live
 * publication: token, version id/number, release) and, for `RELEASE_NOT_CURRENT`, the
 * `release` it names — the reassess signal of R9 / R4.
 */
export function deployErrorResponse(c: Context<AppEnv>, err: DeployError): Response {
  if (err instanceof PublicationConflictError) {
    return c.json(
      { code: err.code, message: err.message, ...conflictDetail(err) },
      deployErrorStatus(err.code),
    );
  }
  return c.json(
    { code: err.code, message: err.message, path: err.path },
    deployErrorStatus(err.code),
  );
}

/**
 * Run a deploy and produce the stable machine-readable response (§9.5.4): the
 * success shape `{ url, version, fileCount, totalBytes, warnings }`, or
 * `{ code, message, path? }` on a {@link DeployError}. Shared by the management
 * routes and the Bearer-key API. Audits the deploy with attribution.
 */
export async function deployResponse(
  c: Context<AppEnv>,
  engine: DeployEngine,
  audit: AuditLog,
  canvas: Canvas,
  source: DeploySource,
  entries: AsyncIterable<DeployEntry> | Iterable<DeployEntry>,
  actorId: string,
  commitOptions?: DeployCommitOptions,
): Promise<Response> {
  try {
    const result = await engine.deploy(canvas, source, entries, actorId, commitOptions);
    // An `already_current` result created and activated nothing (R3 / KTD7): no audit event.
    if (result.outcome === "published") {
      audit.recordAudit({
        action: "deploy",
        actorId,
        targetId: canvas.id,
        meta: { source, version: result.version, fileCount: result.fileCount },
      });
    }
    return c.json(result);
  } catch (err) {
    if (err instanceof DeployError) {
      if (COORDINATION_CODES.has(err.code)) return deployErrorResponse(c, err);
      // All other deploy validation errors are 400 — the client must fix the upload.
      return c.json({ code: err.code, message: err.message, path: err.path }, 400);
    }
    throw err;
  }
}

/**
 * Parse the optional coordination fields from a query string or a JSON object: each is
 * either absent or a string. Anything else is `INVALID_REQUEST` (400); the engine
 * validates the release identity's content (`INVALID_RELEASE_ID`) and treats any token
 * as a compare-and-swap value.
 */
export function coordinationFrom(source: Record<string, unknown> | undefined): {
  releaseId?: string;
  expectedPublicationToken?: string;
} {
  const out: { releaseId?: string; expectedPublicationToken?: string } = {};
  for (const key of ["releaseId", "expectedPublicationToken"] as const) {
    const value = source?.[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") {
      throw new DeployError("INVALID_REQUEST", `${key} must be a string`);
    }
    out[key] = value;
  }
  return out;
}
