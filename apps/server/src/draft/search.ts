import { findLines, isEditableFile, type LineMatch } from "@canvas-drop/shared";
import type { Draft, Manifest } from "@canvas-drop/shared/db";
import { z } from "zod";
import { blobKey } from "../canvas/storage-keys.js";
import type { StorageDriver } from "../storage/driver.js";

export const searchDraftInput = z.object({
  query: z
    .string()
    .max(256)
    .refine((q) => q.trim() !== ""),
  excludePath: z.string().max(4096).optional(),
  offset: z.number().int().nonnegative().optional(),
  revision: z.number().int().nonnegative().optional(),
});

// One immutable manifest per page. Never turn a large project into thousands of
// management requests, or allow the caller to choose what storage keys we read.
export async function searchFiles(
  storage: StorageDriver,
  id: string,
  draft: Draft,
  input: z.infer<typeof searchDraftInput>,
  signal?: AbortSignal,
) {
  const revision = draft.updatedAt;
  if (input.revision !== undefined && revision !== input.revision)
    return { changed: true as const, revision };
  const paths = Object.entries(draft.manifest as Manifest)
    .filter(([path, entry]) => path !== input.excludePath && isEditableFile({ path, ...entry }))
    .sort(([a], [b]) => (a < b ? -1 : b < a ? 1 : 0));
  let bytes = 0,
    failed = 0;
  const start = input.offset ?? 0;
  let i = start;
  const hits: LineMatch[] = [];
  while (i < paths.length && i - start < 100 && hits.length < 101) {
    const page = paths.slice(i, Math.min(i + 4, start + 100));
    const reads = [];
    for (const [, entry] of page) {
      if (bytes + entry.size > 8 * 1024 * 1024) break;
      signal?.throwIfAborted();
      bytes += entry.size;
      reads.push(
        storage
          .get(blobKey(id, entry.hash))
          .then((data) => (data ? new TextDecoder().decode(data) : null))
          .catch(() => null),
      );
    }
    if (!reads.length) break;
    const texts = await Promise.all(reads);
    for (const [j, body] of texts.entries()) {
      const pair = page[j];
      if (!pair) break;
      if (body === null) failed++;
      else hits.push(...findLines(pair[0], body, input.query, 101 - hits.length));
      i++;
      if (hits.length > 100) break;
    }
  }
  return {
    changed: false as const,
    revision,
    hits: hits.slice(0, 100),
    failed,
    limited: hits.length > 100,
    nextOffset: i < paths.length ? i : null,
    total: paths.length,
  };
}
