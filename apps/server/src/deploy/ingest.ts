import { Buffer } from "node:buffer";
import { crc32 } from "node:zlib";
import type { Entry, ZipFile } from "yauzl";
import yauzl from "yauzl";
import { acquireArchive } from "./archive.js";
import { DeployError } from "./errors.js";
import { normalizeEntryPath } from "./validate.js";

/** A single file to deploy: its canvas-relative path and raw bytes. */
export interface DeployEntry {
  path: string;
  bytes: Uint8Array;
}

/** Paste-HTML: a single index.html. */
export function fromPasteHtml(html: string): DeployEntry[] {
  return [{ path: "index.html", bytes: new TextEncoder().encode(html) }];
}

/** One file in a `files[]` payload: path + content in the declared encoding. */
export interface FileInput {
  path: string;
  content: string;
  /** `utf8` (default) for text, `base64` for binary. */
  encoding?: "utf8" | "base64";
}

/**
 * Decode a `files[]` array into deploy entries (plan 003). Text travels as plain
 * UTF-8 (no base64 round-trip — the corruption-prone path for the common case),
 * binary as base64. Path safety (zip-slip / dotfile stripping) is applied
 * downstream: the inline `deploy_canvas` path runs entries through the engine's
 * `normalizeEntryPath`; the staging path validates manifest paths at `begin`.
 * `Buffer.from(str, "base64")` never throws (it drops invalid chars), so a bad
 * string just yields fewer bytes — no try/catch needed.
 */
export function fromFilesArray(files: FileInput[]): DeployEntry[] {
  return files.map((f) => {
    const encoding = f.encoding ?? "utf8";
    let bytes: Uint8Array;
    if (encoding === "utf8") {
      bytes = new TextEncoder().encode(f.content);
    } else if (encoding === "base64") {
      bytes = new Uint8Array(Buffer.from(f.content, "base64"));
    } else {
      throw new DeployError("INVALID_ENCODING", `unknown encoding: ${encoding}`, f.path);
    }
    return { path: f.path, bytes };
  });
}

/** yauzl rejects traversal/absolute entry names at the library level — map those
 *  to the stable ZIP_SLIP_REJECTED code; everything else is a malformed archive. */
function zipError(message: string, path?: string): DeployError {
  if (/invalid relative path|absolute path/i.test(message)) {
    return new DeployError("ZIP_SLIP_REJECTED", message, path);
  }
  return new DeployError("INVALID_ZIP", message, path);
}

function openZip(buffer: Buffer | string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    const done = (err: Error | null, zip?: ZipFile) => {
      if (err || !zip) {
        reject(zipError(err?.message ?? "could not open zip"));
        return;
      }
      resolve(zip);
    };
    if (typeof buffer === "string")
      yauzl.open(buffer, { lazyEntries: true, autoClose: false }, done);
    else yauzl.fromBuffer(buffer, { lazyEntries: true }, done);
  });
}

/** Read one entry's bytes, enforcing the per-file cap even if the header lied. */
function readEntryBytes(
  zip: ZipFile,
  entry: Entry,
  maxFileBytes: number,
  abort?: AbortSignal,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(new DeployError("INVALID_ZIP", err?.message ?? "could not read zip entry"));
        return;
      }
      const stop = () => stream.destroy(new Error("Archive upload stopped"));
      abort?.addEventListener("abort", stop, { once: true });
      const clean = () => abort?.removeEventListener("abort", stop);
      stream.once("close", clean);
      stream.once("end", clean);
      const bytes = Buffer.alloc(entry.uncompressedSize);
      let total = 0;
      let checksum = 0;
      stream.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxFileBytes || total > bytes.length) {
          stream.destroy();
          reject(
            new DeployError(
              "ZIP_BOMB_REJECTED",
              `entry exceeds ${maxFileBytes} bytes while inflating`,
              entry.fileName,
            ),
          );
          return;
        }
        checksum = crc32(chunk, checksum);
        bytes.set(chunk, total - chunk.length);
      });
      stream.on("end", () => {
        if (total !== bytes.length || checksum !== entry.crc32)
          reject(new DeployError("INVALID_ZIP", "Invalid length or checksum", entry.fileName));
        else resolve(bytes);
      });
      stream.on("error", (e) => {
        clean();
        // yauzl can forward inflater errors without destroying the underlying
        // fd-slicer stream. Explicitly drop its reference to the spool file.
        stream.destroy();
        reject(new DeployError("INVALID_ZIP", e.message, entry.fileName));
      });
      if (abort?.aborted) stop();
    });
  });
}

/**
 * Stream a ZIP archive entry-by-entry (KTD-2). Buffers at most one file at a
 * time and checks each entry's declared `uncompressedSize` BEFORE inflating, so
 * a zip-bomb is rejected before it can exhaust memory (a post-inflate cap is too
 * late). `lazyEntries` + pulling the next entry only after the consumer has
 * processed the current one keeps the memory bound to a single file. `maxFileBytes` is
 * the effective per-file deploy limit (`config.deployLimits.maxFileBytes`).
 */
export async function* fromZip(
  buffer: Buffer | string,
  maxFileBytes: number,
  abort?: AbortSignal,
): AsyncGenerator<DeployEntry> {
  if (typeof buffer === "string") {
    yield* inflate(buffer, maxFileBytes, abort);
    return;
  }
  // HTTP spoolers already hold a slot. Buffered authoring and inline MCP
  // payloads share the same admission limit while inflating.
  const release = acquireArchive();
  try {
    const timeout = AbortSignal.timeout(10 * 60 * 1000);
    yield* inflate(buffer, maxFileBytes, abort ? AbortSignal.any([abort, timeout]) : timeout);
  } finally {
    release();
  }
}

async function* inflate(
  buffer: Buffer | string,
  maxFileBytes: number,
  abort?: AbortSignal,
): AsyncGenerator<DeployEntry> {
  abort?.throwIfAborted();
  const zip = await openZip(buffer);
  const pending: Entry[] = [];
  let ended = false;
  let failure: Error | null = null;
  let wake: (() => void) | null = null;
  const signal = () => {
    if (wake) {
      const w = wake;
      wake = null;
      w();
    }
  };

  zip.on("entry", (e: Entry) => {
    pending.push(e);
    signal();
  });
  zip.on("end", () => {
    ended = true;
    signal();
  });
  zip.on("error", (e: Error) => {
    failure = e;
    signal();
  });
  zip.readEntry();

  try {
    while (true) {
      abort?.throwIfAborted();
      if (failure) throw zipError((failure as Error).message);
      if (pending.length === 0) {
        if (ended) break;
        await new Promise<void>((r) => {
          wake = r;
        });
        continue;
      }
      const entry = pending.shift() as Entry;
      if (entry.fileName.endsWith("/")) {
        zip.readEntry(); // directory marker — skip, pull next
        continue;
      }
      // Pre-inflate zip-bomb guard.
      if (entry.uncompressedSize > maxFileBytes) {
        throw new DeployError(
          "ZIP_BOMB_REJECTED",
          `declared size ${entry.uncompressedSize} exceeds the per-file cap`,
          entry.fileName,
        );
      }
      if (normalizeEntryPath(entry.fileName) === null) {
        zip.readEntry();
        continue;
      }
      const bytes = await readEntryBytes(zip, entry, maxFileBytes, abort);
      abort?.throwIfAborted();
      yield { path: entry.fileName, bytes };
      zip.readEntry(); // backpressure: pull the next only after this one is consumed
    }
  } finally {
    zip.close();
  }
}
