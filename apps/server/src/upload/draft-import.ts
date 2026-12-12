import type { Manifest } from "@canvas-drop/shared/db";
import { z } from "zod";
import type { UploadSessionsRepository } from "../db/repositories/upload-sessions.js";
import type { StorageDriver } from "../storage/driver.js";

import { importPrefix, partActions, partPrefix } from "./parts.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const uploadId = z.string().min(1).max(256);
const begin = z.object({
  action: z.literal("begin"),
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(4096),
        hash: digest,
        size: z.number().int().nonnegative(),
      }),
    )
    .min(1),
});
const batch = z.object({
  action: z.literal("batch"),
  uploadId,
  blobs: z
    .array(z.object({ hash: digest, base64: z.string() }))
    .min(1)
    .max(128),
});
const checkParts = partActions[0].extend({ uploadId });
const assemble = partActions[2].extend({ uploadId });
export const stagedPublishRequest = z.discriminatedUnion("action", [
  begin.extend({ expectedPublicationToken: z.string().max(512) }),
  batch,
  checkParts,
  assemble,
  z.object({ action: z.literal("finalize"), uploadId }),
]);
const dimension = z.number().int().positive().max(8192);
const coordinate = z.number().int().min(0).max(16_000_000);
export const draftImportRequest = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("image"),
    path: z.string().min(1).max(4096),
    expectedHash: digest,
    output: z
      .string()
      .max(4096)
      .regex(/\.(png|jpe?g|webp|avif)$/i),
    crop: z
      .object({ left: coordinate, top: coordinate, width: dimension, height: dimension })
      .optional(),
    width: dimension.optional(),
    rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
    quality: z.number().int().min(1).max(100).optional(),
  }),
  begin,
  batch,
  checkParts,
  assemble,
  partActions[1].extend({ uploadId }),
  z.object({ action: z.literal("inspect"), uploadId }),
  z.object({
    action: z.literal("commit"),
    uploadId,
    expectedHash: z.union([digest, z.literal("none")]).optional(),
    replacements: z.array(z.object({ path: z.string().min(1).max(4096), hash: digest })).optional(),
  }),
  z.object({ action: z.literal("cancel"), uploadId }),
]);
export type DraftImportRequest = z.infer<typeof draftImportRequest>;

// Older editor builds sweep canvases/{id}/blobs without consulting sessions.
// Uncommitted imports are kept separately until the final verified copy.
const root = "draft-imports/";

export { importPrefix };

/** List candidates first. A concurrent begin therefore protects any matching
 * pre-existing bytes in the following read. Clients can reconcile missing
 * bytes on inspect or restart. Expired staging is never the draft's only copy. */
export async function collectImports(
  storage: StorageDriver,
  sessions: UploadSessionsRepository,
  now = Date.now(),
) {
  const candidates = new Map<string, string[]>();
  for (const key of await storage.list(root)) {
    const canvasId = key.slice(root.length).split("/")[0];
    if (!canvasId) continue;
    const group = candidates.get(canvasId) ?? [];
    group.push(key);
    candidates.set(canvasId, group);
  }
  for (const [id, keys] of candidates) {
    const active = await sessions.listActiveByCanvas(id, now);
    const live = new Set(
      active.flatMap((s) =>
        Object.values(s.manifest as Manifest).map((f) => importPrefix(id) + f.hash),
      ),
    );
    const parts = new Set(
      active.flatMap((s) => Object.values(s.manifest as Manifest).map((f) => partPrefix(s, f))),
    );
    const garbage = keys.filter(
      (k) => !live.has(k) && !parts.has(k.slice(0, k.lastIndexOf("/") + 1)),
    );
    if (garbage.length) await storage.deleteMany(garbage);
  }
  await sessions.deleteExpired(now);
}
