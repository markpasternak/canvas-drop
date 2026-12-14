import { sha256 } from "@noble/hashes/sha2.js";
import { readUploadArchive } from "./canvas-archive.js";
import type { Job } from "./prepare-file.js";

export async function processFile(
  job: Job,
  progress: (bytes: number) => void,
  signal?: AbortSignal,
) {
  const { file } = job;
  if (job.kind === "zip") {
    const input = await file.arrayBuffer();
    signal?.throwIfAborted();
    const entries = readUploadArchive(new Uint8Array(input), job.limits);
    return {
      kind: "zip" as const,
      files: entries.map(({ path, bytes }) => ({ path, body: new Blob([bytes]) })),
    };
  }
  const step = 2 * 1024 * 1024;
  const sum = sha256.create();
  for (let pos = 0; pos < file.size; pos += step) {
    signal?.throwIfAborted();
    const chunk = new Uint8Array(await file.slice(pos, pos + step).arrayBuffer());
    signal?.throwIfAborted();
    sum.update(chunk);
    progress(pos + chunk.length);
  }
  return {
    kind: "hash" as const,
    digest: Array.from(sum.digest(), (b) => b.toString(16).padStart(2, "0")).join(""),
  };
}
