import { createHash } from "node:crypto";
import type { Canvas } from "@canvas-drop/shared/db";
import { liveManifest } from "../canvas/manifest.js";
import { DeployError } from "../deploy/errors.js";
import type { FileInput } from "../deploy/ingest.js";
import { normalizeCoordination } from "../deploy/publication.js";
import type { DraftService } from "../draft/service.js";
import type { UploadService } from "../upload/service.js";
import type { McpToolDeps } from "./server.js";
import type { InlineDraft } from "./tool-descriptors.js";

export const INLINE_BYTES = 2 * 1024 * 1024;

/** Small, single-call uploads use the exact same content-addressed sessions as
 * larger transfers. The model supplies bytes once, never a self-computed digest. */
function prepare(files: FileInput[], maxFileBytes: number) {
  let total = 0;
  const blobs = new Map<string, string>();
  const entries = files.map(({ path, content, encoding }) => {
    const encoded = encoding === "base64";
    const remaining = Math.min(INLINE_BYTES - total, maxFileBytes);
    if (content.length > (encoded ? 4 * Math.ceil(remaining / 3) : remaining))
      throw new DeployError("FILE_TOO_LARGE", "Use staged upload for larger files or batches.");
    const bytes = Buffer.from(content, encoded ? "base64" : "utf8");
    if (bytes.length > remaining)
      throw new DeployError("FILE_TOO_LARGE", "Use staged upload for larger files or batches.");
    const base64 = bytes.toString("base64");
    if ((encoded ? base64 : bytes.toString("utf8")) !== content)
      throw new DeployError("INVALID_ENCODING", "Expected valid UTF-8 or canonical base64.");
    total += bytes.length;
    const hash = createHash("sha256").update(bytes).digest("hex");
    blobs.set(hash, base64);
    return { path, hash, size: bytes.length };
  });
  return {
    entries,
    missing(hashes: string[]) {
      return hashes.map((hash) => {
        const base64 = blobs.get(hash);
        if (base64 === undefined)
          throw new DeployError(
            "UPLOAD_MISSING_BLOB",
            "Missing unchanged file. Review the live version before a full deployment.",
          );
        return { hash, base64 };
      });
    },
  };
}

export async function inlineDraft(
  deps: { upload: UploadService; drafts: DraftService; config: McpToolDeps["config"] },
  canvas: Canvas,
  actorId: string,
  files: InlineDraft["files"],
  stageOnly = false,
) {
  const { entries, missing } = prepare(files, deps.config.deployLimits.maxFileBytes);
  const started = await deps.upload.importDraft(
    canvas,
    actorId,
    { action: "begin", files: entries },
    deps.drafts,
  );
  if (!("uploadId" in started) || !started.uploadId || !started.missingHashes)
    throw new DeployError("UPLOAD_HANDLE_INVALID", "Could not start draft import.");
  const { uploadId, missingHashes } = started;
  const replacements = files.flatMap((f) =>
    f.expectedHash ? [{ path: f.path, hash: f.expectedHash }] : [],
  );
  if (missingHashes.length)
    await deps.upload.importDraft(
      canvas,
      actorId,
      { action: "batch", uploadId, blobs: missing(missingHashes) },
      deps.drafts,
    );
  if (stageOnly) return { ...started, missingHashes: [], files: entries };
  const result = await deps.upload.importDraft(
    canvas,
    actorId,
    { action: "commit", uploadId, replacements },
    deps.drafts,
  );
  return { ...result, files: entries };
}

/** The live pointer and publication token must refer to the SAME base. A
 * publisher racing this read is checked again by begin and by atomic activation.
 * Omitted paths come only from the ready version, never an editor's draft. */
export async function publishChanges(
  deps: Pick<McpToolDeps, "config" | "versions" | "engine" | "upload">,
  canvas: Canvas,
  actorId: string,
  files: FileInput[],
  coordination: { expectedPublicationToken: string; releaseId?: string },
) {
  if (coordination.expectedPublicationToken !== canvas.publicationToken) {
    // Preserve the existing release replay contract even with the original token.
    const existing = await deps.engine.precheck(canvas, normalizeCoordination(coordination));
    if (existing) return deps.engine.toResult(canvas, existing);
    throw new DeployError("PUBLICATION_CHANGED", "Review the live version before retrying.");
  }
  const live = await liveManifest(deps.versions, canvas.currentVersionId);
  if (!live)
    throw new DeployError(
      "VERSION_UNAVAILABLE",
      "No live version to update. Use import_draft or deploy_canvas.",
    );
  const { entries, missing } = prepare(files, deps.config.deployLimits.maxFileBytes);
  const changed = new Set(entries.map((f) => f.path));
  const kept = Object.entries(live.manifest)
    .filter(([path]) => !changed.has(path))
    .map(([path, { hash, size }]) => ({ path, hash, size }));
  // Fail closed on duplicate or ambiguous paths. Never normalize a patch into
  // a replacement of another file or silently drop a path from the live set.
  const started = await deps.upload.begin(canvas, actorId, [...kept, ...entries], coordination, {
    strictPaths: true,
  });
  if (started.alreadyCurrent) return started.alreadyCurrent;
  if (started.missingHashes.length)
    await deps.upload.stageDeployBatch(
      started.uploadId,
      actorId,
      canvas.id,
      missing(started.missingHashes),
    );
  return deps.upload.finalize(started.uploadId, actorId, canvas.id);
}
