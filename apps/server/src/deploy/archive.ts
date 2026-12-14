import { createWriteStream } from "node:fs";
import { type FileHandle, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Manifest } from "@canvas-drop/shared/db";
import { ZipFile } from "yazl";
import { blobKey } from "../canvas/storage-keys.js";
import type { StorageDriver } from "../storage/driver.js";

// Temporary output must stay bounded even if several clients download slowly.
// Two jobs cover a simultaneous import/export on a small single-process host.
let active = 0;
const MAX_JOBS = 2;
export class ArchiveBusy extends Error {}
export function acquireArchive() {
  if (active >= MAX_JOBS) throw new ArchiveBusy("Two archives already in progress. Retry shortly.");
  active++;
  let released = false;
  return () => {
    if (!released) {
      released = true;
      active--;
    }
  };
}

export async function spoolUpload<T>(
  req: Request,
  limit: number,
  use: (path: string, signal: AbortSignal) => Promise<T>,
) {
  const release = acquireArchive();
  try {
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(10 * 60 * 1000)]);
    signal.throwIfAborted();
    if (!req.body) throw new EmptyArchive();
    const dir = await mkdtemp(join(tmpdir(), "cd-zip-in-"));
    try {
      const file = join(dir, "input");
      let length = 0;
      await pipeline(
        Readable.fromWeb(req.body),
        async function* (chunks) {
          for await (const chunk of chunks) {
            length += chunk.byteLength;
            if (length > limit) throw new ArchiveTooLarge();
            yield chunk;
          }
        },
        createWriteStream(file, { flags: "wx", mode: 0o600 }),
        { signal },
      );
      if (!length) throw new EmptyArchive();
      signal.throwIfAborted();
      return await use(file, signal);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } finally {
    release();
  }
}
export class EmptyArchive extends Error {}
export class ArchiveTooLarge extends Error {}

const stored =
  /\.(?:mp4|webm|mov|m4v|mp3|m4a|ogg|opus|flac|aac|webp|png|jpe?g|gif|avif|woff2?|zip|gz|br|pdf)$/i;

export async function archiveStream(
  storage: StorageDriver,
  canvasId: string,
  manifest: Manifest,
  missing: (name: string) => Error,
  requestSignal?: AbortSignal,
) {
  const release = acquireArchive();
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(10 * 60 * 1000),
    ...(requestSignal ? [requestSignal] : []),
  ]);
  let handedOff = false;
  try {
    signal.throwIfAborted();
    const dir = await mkdtemp(join(tmpdir(), "cd-zip-out-"));
    const file = join(dir, "data");
    try {
      const zip = new ZipFile();
      const output = zip.outputStream as Readable;
      const fail = (err: Error) => output.destroy(err);
      zip.on("error", fail);
      const done = pipeline(output, createWriteStream(file, { flags: "wx", mode: 0o600 }), {
        signal,
      });
      try {
        // The writer requests one source at a time. zlib runs compression in its
        // native worker pool. Stored entries still receive CRC and length checks.
        for (const [path, entry] of Object.entries(manifest)) {
          zip.addReadStreamLazy(
            path,
            { size: entry.size, compressionLevel: stored.test(path) ? 0 : 4 },
            (ready) => {
              const input = Readable.from(
                (async function* () {
                  signal.throwIfAborted();
                  const body = await storage.openStream(
                    blobKey(canvasId, entry.hash),
                    entry.size,
                    undefined,
                    signal,
                  );
                  if (!body) throw missing(path);
                  const reader = body.getReader();
                  const stop = () => {
                    void reader.cancel().catch(() => {});
                  };
                  signal.addEventListener("abort", stop, { once: true });
                  try {
                    if (signal.aborted) stop();
                    for (;;) {
                      const chunk = await reader.read();
                      signal.throwIfAborted();
                      if (chunk.done) break;
                      yield chunk.value;
                    }
                  } finally {
                    signal.removeEventListener("abort", stop);
                    await reader.cancel().catch(() => {});
                    reader.releaseLock();
                  }
                })(),
                { objectMode: false, signal },
              );
              input.on("error", fail);
              ready(null, input);
            },
          );
        }
        zip.end();
      } catch (error) {
        output.destroy(error instanceof Error ? error : new Error("Cannot write archive"));
      }
      await done;
      signal.throwIfAborted();
      const handle = await open(file, "r");
      try {
        const { size } = await handle.stat();
        // Keep only an open descriptor. No named archive survives a canceled
        // response, a process restart or a client that never starts reading.
        await rm(dir, { recursive: true, force: true });
        signal.throwIfAborted();
        const body = download(handle, size, signal, release);
        handedOff = true;
        return { size, body };
      } catch (error) {
        await handle.close();
        throw error;
      }
    } finally {
      if (!handedOff) await rm(dir, { recursive: true, force: true });
    }
  } finally {
    if (!handedOff) {
      controller.abort();
      release();
    }
  }
}

// Own the descriptor until EOF, cancellation or abort. In particular await
// close before a canceled caller immediately retries with the same capacity.
function download(file: FileHandle, size: number, signal: AbortSignal, release: () => void) {
  let offset = 0;
  let closing: Promise<void> | undefined;
  let cancel: () => void;
  function close() {
    signal.removeEventListener("abort", cancel);
    closing ??= file.close().finally(release);
    return closing;
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      cancel = () => {
        controller.error(signal.reason);
        void close().catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    },
    async pull(controller) {
      try {
        const data = new Uint8Array(Math.min(256 * 1024, size - offset));
        const { bytesRead } = await file.read(data);
        if (closing) return;
        if (!bytesRead && offset < size) throw new Error("Truncated archive");
        offset += bytesRead;
        if (bytesRead) controller.enqueue(data.subarray(0, bytesRead));
        if (offset === size) {
          await close();
          controller.close();
        }
      } catch (error) {
        await close();
        throw error;
      }
    },
    cancel: close,
  });
}
