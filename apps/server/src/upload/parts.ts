import { createHash } from "node:crypto";
import type { Manifest, UploadSession } from "@canvas-drop/shared/db";
import { z } from "zod";
import { looksLikeApiKey } from "../canvas/api-key.js";
import { isTextContentType } from "../canvas/mime.js";
import { DeployError } from "../deploy/errors.js";
import type { Logger } from "../log/logger.js";
import type { StorageDriver } from "../storage/driver.js";

// S3 multipart requires every non-final part to be at least 5 MiB.
export const PART_BYTES = 8 * 1024 * 1024;
const hash = z.string().regex(/^[0-9a-f]{64}$/);
export const partActions = [
  z.object({ action: z.literal("parts"), hash }),
  z.object({
    action: z.literal("part"),
    hash,
    index: z.number().int().nonnegative(),
    base64: z.string().max(4 * Math.ceil(PART_BYTES / 3)),
  }),
  z.object({ action: z.literal("assemble"), hash }),
] as const;
export const partOperation = z.discriminatedUnion("action", partActions);
export type PartOperation =
  | z.infer<typeof partOperation>
  | { action: "part"; hash: string; index: number; bytes: Uint8Array };

export function importPrefix(canvasId: string) {
  return `draft-imports/${canvasId}/`;
}

// Only the same actor can pick up an interrupted transfer on a fresh handle.
// Never mix draft bytes with the live publication channel.
export function partPrefix(s: UploadSession, file: Manifest[string]) {
  const who = createHash("sha256").update(s.actorId).digest("hex");
  const kind = s.handleHash.startsWith("draft:") ? "draft" : "live";
  return `${importPrefix(s.canvasId)}parts/${kind}/${who}/${file.hash}-${file.size}/`;
}

export async function transferPart(
  storage: StorageDriver,
  session: UploadSession,
  file: Manifest[string],
  destination: string,
  op: PartOperation,
  checkAccess: () => Promise<void>,
  log?: Logger,
) {
  const prefix = partPrefix(session, file);
  const count = Math.ceil(file.size / PART_BYTES);
  if (count > 10000) throw new DeployError("FILE_TOO_LARGE", "Too many multipart segments.");
  const length = (index: number) => Math.min(PART_BYTES, file.size - index * PART_BYTES);
  if (!count) throw new DeployError("INVALID_REQUEST", "Send empty files in a regular batch.");
  if (op.action === "parts") {
    const received = (await storage.list(prefix))
      .map((key) => Number(key.slice(prefix.length)))
      .filter((i) => Number.isSafeInteger(i) && i >= 0 && i < count)
      .sort((a, b) => a - b);
    return { partBytes: PART_BYTES, received };
  }
  if (op.action === "part") {
    const { index } = op;
    if (!Number.isSafeInteger(index) || index < 0 || index >= count)
      throw new DeployError("INVALID_REQUEST", "Part index is outside the declared file.");
    const bytes = "bytes" in op ? op.bytes : Buffer.from(op.base64, "base64");
    if (bytes.length !== length(index))
      throw new DeployError("BLOB_HASH_MISMATCH", "Unexpected part length.");
    if ("base64" in op && Buffer.from(bytes).toString("base64") !== op.base64)
      throw new DeployError("INVALID_ENCODING", "Invalid part encoding.");
    await storage.put(prefix + index, bytes);
    return { acceptedIndex: index };
  }

  const keys = Array.from({ length: count }, (_, i) => prefix + i);
  async function* verifiedParts() {
    const sum = createHash("sha256");
    let tail = "";
    let warned = false;
    for (const [index, key] of keys.entries()) {
      const bytes = await storage.get(key);
      if (!bytes || bytes.length !== length(index))
        throw new DeployError(
          "UPLOAD_MISSING_BLOB",
          `Missing part ${index}. Check received parts and resume.`,
        );
      sum.update(bytes);
      if (!warned && isTextContentType(file.mime)) {
        const text = tail + new TextDecoder().decode(bytes);
        if (looksLikeApiKey(text)) {
          warned = true;
          log?.warn(
            { canvasId: session.canvasId, hash: file.hash },
            "staged file may contain a canvas API key — remove it before deploying",
          );
        }
        tail = text.slice(-64);
      }
      yield bytes;
    }
    if (sum.digest("hex") !== file.hash) {
      await storage.deleteMany(keys);
      throw new DeployError(
        "BLOB_HASH_MISMATCH",
        "File checksum failed. Reselect the original file and retry.",
      );
    }
    // Both storage drivers commit only once this iterator returns normally.
    await checkAccess();
  }
  if ((await storage.size(destination)) !== file.size)
    await storage.putParts(destination, verifiedParts());
  // A lost response is safe to retry. Expiry collection handles cleanup failures.
  await storage
    .deleteMany(keys)
    .catch(() => log?.warn({ canvasId: session.canvasId }, "part cleanup deferred"));
  return { assembled: true };
}
