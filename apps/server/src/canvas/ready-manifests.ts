import type { Manifest } from "@canvas-drop/shared/db";
import type { VersionsRepository } from "../db/repositories/versions.js";

/** Only immutable ready payloads. The caller must authorize and resolve the
 * current pointer for every request. Never retain principals or mutable rows.
 * Bound both serialized bytes and version count per application instance. */
export function readyManifests(
  versions: Pick<VersionsRepository, "findById">,
  maxEntries = 128,
  maxBytes = 8 * 1024 * 1024,
) {
  const cache = new Map<string, { manifest: Manifest; bytes: number }>();
  let total = 0;
  return async (canvasId: string, versionId: string) => {
    const key = JSON.stringify([canvasId, versionId]);
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.manifest;
    }
    const row = await versions.findById(versionId);
    if (!row || row.canvasId !== canvasId || row.status !== "ready" || !row.manifest) return null;
    const manifest = row.manifest as Manifest;
    if (cache.has(key) || maxEntries < 1) return manifest;
    const bytes = Buffer.byteLength(JSON.stringify(manifest));
    if (bytes > maxBytes) return manifest;
    for (const [id, entry] of cache) {
      if (total + bytes <= maxBytes && cache.size < maxEntries) break;
      cache.delete(id);
      total -= entry.bytes;
    }
    cache.set(key, { manifest, bytes });
    total += bytes;
    return manifest;
  };
}
