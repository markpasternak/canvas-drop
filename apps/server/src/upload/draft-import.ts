import type { Manifest } from "@canvas-drop/shared/db";
import { z } from "zod";
import type { UploadSessionsRepository } from "../db/repositories/upload-sessions.js";
import type { StorageDriver } from "../storage/driver.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const uploadId = z.string().min(1).max(256);
export const draftImportRequest = z.discriminatedUnion("action", [
  z.object({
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
  }),
  z.object({
    action: z.literal("batch"),
    uploadId,
    blobs: z
      .array(z.object({ hash: digest, base64: z.string() }))
      .min(1)
      .max(128),
  }),
  z.object({ action: z.literal("inspect"), uploadId }),
  z.object({ action: z.literal("commit"), uploadId }),
  z.object({ action: z.literal("cancel"), uploadId }),
]);
export type DraftImportRequest = z.infer<typeof draftImportRequest>;

// Older editor builds sweep canvases/{id}/blobs without consulting sessions.
// Uncommitted imports are kept separately until the final verified copy.
const root = "draft-imports/";
export function importPrefix(canvasId: string) {
  return `${root}${canvasId}/`;
}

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
    const garbage = keys.filter((k) => !live.has(k));
    if (garbage.length) await storage.deleteMany(garbage);
  }
  await sessions.deleteExpired(now);
}
