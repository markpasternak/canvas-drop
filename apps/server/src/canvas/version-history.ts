import {
  changedLines,
  compareHistory,
  referencedFiles,
  structuredReview,
} from "@canvas-drop/shared";
import type { Canvas, Manifest, Version } from "@canvas-drop/shared/db";
import type { AuditLog } from "../audit/audit-log.js";
import type { DraftsRepository } from "../db/repositories/drafts.js";
import type { UploadSessionsRepository } from "../db/repositories/upload-sessions.js";
import type { UsersRepository } from "../db/repositories/users.js";
import type { VersionsRepository } from "../db/repositories/versions.js";
import { archiveStream } from "../deploy/archive.js";
import type { DeployEngine } from "../deploy/engine.js";
import type { StorageDriver } from "../storage/driver.js";
import { rootEntry } from "./manifest.js";
import { mimeFor } from "./mime.js";
import { blobKey } from "./storage-keys.js";

export type VersionHistoryErrorCode = "VERSION_NOT_FOUND" | "BLOB_MISSING";

/** Stable domain failure for version archive assembly. */
export class VersionHistoryError extends Error {
  constructor(
    readonly code: VersionHistoryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "VersionHistoryError";
  }
}

export type DeleteHistoricalResult =
  | { kind: "deleted"; version: Version }
  | { kind: "current" }
  | { kind: "not_found" }
  | { kind: "unavailable" };

export interface VersionHistoryDeps {
  versions: VersionsRepository;
  drafts: Pick<DraftsRepository, "getByCanvas">;
  uploadSessions?: Pick<UploadSessionsRepository, "listActiveByCanvas">;
  storage: StorageDriver;
  engine: Pick<DeployEngine, "collectGarbage">;
  audit: AuditLog;
}

export interface PruneResult {
  deleted: number[];
  skipped: Array<{ version: number; reason: "current" | "not_found" | "unavailable" }>;
}

export interface PrunePreview {
  versions: number[];
  expectedVersionIds: Record<string, string>;
  skipped: PruneResult["skipped"];
  /** Manifest estimate, not a promise that the storage driver has reclaimed bytes. */
  estimatedReclaimableBytes: number;
}

/**
 * Shared owner-facing version-history operations. Transport layers retain their
 * own owner/mutability gates; this service keeps archive and row-deletion
 * semantics identical across dashboard HTTP and MCP.
 */
/**
 * Who created each version (editor-roles plan U8, R18): one batched lookup of the
 * creators' display identity, shared by the management versions route and the MCP
 * `list_versions` tool. Every version already records `createdBy`; a creator whose
 * account is gone resolves to no entry (the caller shows the id / nothing).
 */
export async function resolveVersionCreators(
  users: Pick<UsersRepository, "findByIds">,
  versions: readonly Pick<Version, "createdBy">[],
): Promise<Map<string, { name: string; email: string }>> {
  const ids = [...new Set(versions.map((v) => v.createdBy))];
  if (ids.length === 0) return new Map();
  return new Map((await users.findByIds(ids)).map((u) => [u.id, { name: u.name, email: u.email }]));
}

/** Keep historical reads small enough for display and agent responses. */
function previewKind(file: { size: number; mime: string }): "text" | "oversize" | "binary" {
  const mime = file.mime.split(";")[0]?.toLowerCase().trim() ?? "";
  if (
    !/^(?:text\/[^/]+|application\/(?:json|javascript|ecmascript|xml|[\w.+-]+\+(?:json|xml))|image\/svg\+xml)$/.test(
      mime,
    )
  )
    return "binary";
  return file.size > 128 * 1024 ? "oversize" : "text";
}
/** Files a browser can show from their bytes alone. SVG is text, and can hold scripts. */
function isStreamable(contentType: string) {
  return /^(?:video|audio|image)\//.test(contentType) && !contentType.startsWith("image/svg");
}
export function versionHistoryService(deps: VersionHistoryDeps) {
  async function snapshot(canvasId: string, number: number, versionId: string) {
    if (!Number.isSafeInteger(number) || number < 1 || !versionId)
      throw new VersionHistoryError("VERSION_NOT_FOUND", "Invalid version.");
    const version = await deps.versions.findReadyByNumber(canvasId, number);
    if (!version?.manifest || version.id !== versionId)
      throw new VersionHistoryError("VERSION_NOT_FOUND", "This version is no longer available.");
    return version.manifest as Manifest;
  }

  async function draftSnapshot(canvasId: string, ref: string) {
    const row = await deps.drafts.getByCanvas(canvasId);
    if (!row || !(ref === "draft" || ref === "draft-" + row.updatedAt))
      throw new VersionHistoryError(
        "VERSION_NOT_FOUND",
        "The saved draft changed or is unavailable.",
      );
    return { number: 0, versionId: "draft-" + row.updatedAt, manifest: row.manifest as Manifest };
  }
  async function side(canvasId: string, ref: string) {
    if (ref === "draft" || ref.startsWith("draft-")) return draftSnapshot(canvasId, ref);
    const v = await deps.versions.findById(ref);
    if (!v || v.canvasId !== canvasId || v.status !== "ready" || !v.manifest)
      throw new VersionHistoryError("VERSION_NOT_FOUND", "This version is no longer available.");
    return { number: v.number, versionId: ref, manifest: v.manifest as Manifest };
  }
  function list(manifest: Manifest) {
    return Object.entries(manifest)
      .map(([path, { hash, size }]) => {
        const mime = mimeFor(path).contentType;
        return { path, hash, size, mime, preview: previewKind({ size, mime }) };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  }
  async function inspectFile(
    canvasId: string,
    versionId: string,
    manifest: Manifest,
    path?: string,
  ) {
    if (path === undefined)
      return {
        versionId,
        files: list(manifest),
      };
    const file = Object.hasOwn(manifest, path) ? manifest[path] : undefined;
    if (!file) throw new VersionHistoryError("VERSION_NOT_FOUND", "This file is unavailable.");
    const preview = previewKind({ size: file.size, mime: mimeFor(path).contentType });
    if (preview !== "text") return { versionId, path, preview };
    const bytes = await deps.storage.get(blobKey(canvasId, file.hash));
    if (!bytes || bytes.length !== file.size)
      throw new VersionHistoryError("BLOB_MISSING", "The selected file could not be read.");
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (!text.includes("\0")) return { versionId, path, preview, text };
    } catch {
      /* Invalid UTF-8 is never rendered as source. */
    }
    return { versionId, path, preview: "binary" as const };
  }
  // Number zero is reserved for revision-pinned preview reads only.
  // Never admit the mutable draft alias to a browser subresource request.
  async function previewSnapshot(canvasId: string, number: number, versionId: string) {
    if (number === 0 && /^draft-\d+$/.test(versionId))
      return (await draftSnapshot(canvasId, versionId)).manifest;
    return snapshot(canvasId, number, versionId);
  }
  return {
    snapshot,
    previewSnapshot,
    async preview(canvasId: string, number: number, versionId: string, path?: string) {
      const manifest = await previewSnapshot(canvasId, number, versionId);
      const selected = path ?? rootEntry(manifest).path;
      const file = selected && Object.hasOwn(manifest, selected) ? manifest[selected] : undefined;
      if (
        path === undefined &&
        selected &&
        file &&
        mimeFor(selected).contentType.startsWith("text/html")
      )
        return { kind: "site" as const, versionId, path: selected, file };
      if (
        path &&
        file &&
        /^(application\/(pdf|zip)|font\/(woff2?|ttf|otf))$/.test(mimeFor(path).contentType)
      )
        return { kind: "document" as const, versionId, path, file };
      if (!selected || !file || !isStreamable(mimeFor(selected).contentType))
        throw new VersionHistoryError("VERSION_NOT_FOUND", "This preview is unavailable.");
      return { kind: "media" as const, versionId, path: selected, file };
    },
    async previewPrune(
      canvas: Pick<Canvas, "id" | "currentVersionId">,
      selection: number[] | "previous",
    ): Promise<PrunePreview> {
      const versions = await deps.versions.listByCanvas(canvas.id);
      const numbers =
        selection === "previous"
          ? versions
              .filter((v) => v.status === "ready" && v.id !== canvas.currentVersionId)
              .map((v) => v.number)
          : [...new Set(selection)];
      const preview: PrunePreview = {
        versions: [],
        expectedVersionIds: {},
        skipped: [],
        estimatedReclaimableBytes: 0,
      };
      const selected = new Set<string>();
      for (const number of numbers) {
        const v = versions.find((v) => v.number === number && v.status === "ready");
        if (!v || v.id === canvas.currentVersionId) {
          preview.skipped.push({ version: number, reason: v ? "current" : "not_found" });
        } else {
          preview.versions.push(number);
          preview.expectedVersionIds[String(number)] = v.id;
          selected.add(v.id);
        }
      }
      const draft = await deps.drafts.getByCanvas(canvas.id);
      const uploads = (await deps.uploadSessions?.listActiveByCanvas(canvas.id, Date.now())) ?? [];
      const retained = new Set<string>();
      const manifests = [
        ...versions
          .filter((v) => v.status === "ready" && !selected.has(v.id))
          .map((v) => v.manifest),
        draft?.manifest,
        ...uploads.map((u) => u.manifest),
      ];
      for (const manifest of manifests) {
        for (const entry of Object.values((manifest ?? {}) as Manifest)) retained.add(entry.hash);
      }
      const candidates = new Map<string, number>();
      for (const version of versions.filter((v) => selected.has(v.id))) {
        for (const entry of Object.values((version.manifest ?? {}) as Manifest)) {
          if (!retained.has(entry.hash)) candidates.set(entry.hash, entry.size);
        }
      }
      preview.estimatedReclaimableBytes = [...candidates.values()].reduce(
        (sum, size) => sum + size,
        0,
      );
      return preview;
    },

    async prune(
      canvasId: string,
      numbers: number[],
      actorId: string,
      expectedVersionIds: Record<string, string>,
    ): Promise<PruneResult> {
      const result: PruneResult = { deleted: [], skipped: [] };
      try {
        for (const number of new Set(numbers)) {
          const expectedId = expectedVersionIds[String(number)];
          const deleted = expectedId
            ? await deps.versions.deleteReadyNonCurrent(canvasId, number, expectedId)
            : null;
          if (deleted) {
            result.deleted.push(number);
            deps.audit.recordAudit({
              action: "version_delete",
              actorId,
              targetId: canvasId,
              meta: { version: number },
            });
          } else {
            const surviving = await deps.versions.findReadyByNumber(canvasId, number);
            result.skipped.push({
              version: number,
              reason: surviving
                ? surviving.id === expectedId
                  ? "current"
                  : "unavailable"
                : "not_found",
            });
          }
        }
      } finally {
        if (result.deleted.length) await deps.engine.collectGarbage(canvasId);
      }
      return result;
    },

    /** Read metadata before bytes. A reused display number never selects
     * a different release. Never infer text eligibility from the request. */
    async inspect(canvasId: string, number: number, versionId: string, path?: string) {
      return inspectFile(canvasId, versionId, await snapshot(canvasId, number, versionId), path);
    },
    async inspectDraft(canvasId: string, ref: string, path?: string) {
      const { manifest, versionId } = await draftSnapshot(canvasId, ref);
      return {
        ...(await inspectFile(canvasId, versionId, manifest, path)),
        entry: rootEntry(manifest),
      };
    },
    async compare(canvasId: string, from: string, to: string, path?: string, rowKey?: string) {
      const [a, b] = await Promise.all([side(canvasId, from), side(canvasId, to)]);
      if (a.versionId === b.versionId)
        throw new VersionHistoryError("VERSION_NOT_FOUND", "Choose two different versions.");
      const files = compareHistory(list(a.manifest), list(b.manifest));
      const refs = { from: a.versionId, to: b.versionId };
      if (path === undefined) return { ...refs, files };
      const selected = files.find((f) => f.path === path || f.before?.path === path);
      if (!selected)
        throw new VersionHistoryError("VERSION_NOT_FOUND", "This file is unavailable.");
      const read = async (v: typeof a, file?: typeof selected.before) =>
        file ? (await inspectFile(canvasId, v.versionId, v.manifest, file.path)).text : "";
      const [before, after] = await Promise.all([
        read(a, selected.before),
        read(b, selected.after),
      ]);
      const raw =
        before !== undefined && after !== undefined ? changedLines(before, after) : undefined;
      const lines =
        raw?.filter((line) => (line.symbol === "+" ? !!selected.after : !!selected.before)) ?? raw;
      const recording = (v: typeof a, file?: typeof selected.before) =>
        file && /^(audio|video)\//.test(mimeFor(file.path).contentType)
          ? { number: v.number, versionId: v.versionId, path: file.path }
          : undefined;
      const left = recording(a, selected.before),
        right = recording(b, selected.after);
      return {
        ...refs,
        selected,
        recordings: left || right ? { before: left, after: right } : undefined,
        structured:
          before !== undefined && after !== undefined && selected.before && selected.after
            ? structuredReview(path, before, after, rowKey)
            : undefined,
        references: /\.html?$/i.test(path)
          ? {
              before: referencedFiles(
                selected.before?.path ?? path,
                before ?? "",
                new Set(Object.keys(a.manifest)),
              ).slice(0, 100),
              after: referencedFiles(
                selected.after?.path ?? path,
                after ?? "",
                new Set(Object.keys(b.manifest)),
              ).slice(0, 100),
            }
          : undefined,
        lines: lines?.slice(0, 100).map((l) => ({ ...l, value: l.value.slice(0, 300) })),
        truncated:
          lines === null ||
          (!!lines && (lines.length > 100 || lines.some((l) => l.value.length > 300))),
      };
    },
    /** Build an all-or-nothing ZIP for one ready version. */
    async archive(canvas: Pick<Canvas, "id" | "slug">, number: number, signal?: AbortSignal) {
      const version = await deps.versions.findReadyByNumber(canvas.id, number);
      if (!version?.manifest) {
        throw new VersionHistoryError("VERSION_NOT_FOUND", `no ready version ${number}`);
      }

      const archive = await archiveStream(
        deps.storage,
        canvas.id,
        version.manifest as Manifest,
        (path) => new VersionHistoryError("BLOB_MISSING", `Missing bytes for ${path}`),
        signal,
      );
      return { ...archive, filename: `${canvas.slug}-v${number}.zip` };
    },

    /**
     * Delete one ready non-current row, then sweep blobs against the fresh live
     * set. A null guarded delete is classified with a second read: a surviving
     * row became current; a vanished row became unavailable concurrently.
     */
    async deleteHistorical(
      canvasId: string,
      number: number,
      actorId: string,
    ): Promise<DeleteHistoricalResult> {
      const target = await deps.versions.findReadyByNumber(canvasId, number);
      if (!target) return { kind: "not_found" };

      const deleted = await deps.versions.deleteReadyNonCurrent(canvasId, number);
      if (!deleted) {
        const surviving = await deps.versions.findReadyByNumber(canvasId, number);
        return surviving ? { kind: "current" } : { kind: "unavailable" };
      }

      deps.audit.recordAudit({
        action: "version_delete",
        actorId,
        targetId: canvasId,
        meta: { version: number },
      });
      await deps.engine.collectGarbage(canvasId);
      return { kind: "deleted", version: deleted };
    },
  };
}

export type VersionHistoryService = ReturnType<typeof versionHistoryService>;
