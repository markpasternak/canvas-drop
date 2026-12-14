import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  access,
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { type ByteRange, type PutOptions, type StorageDriver, StorageError } from "./driver.js";

/**
 * Local filesystem storage driver. Keys map to files under a single root; any
 * key that would escape the root (e.g. `../`, absolute paths) is rejected.
 */
export class LocalDriver implements StorageDriver {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  /** Resolve a key to an absolute path, rejecting anything outside the root. */
  private pathFor(key: string): string {
    const target = resolve(this.root, key);
    if (target !== this.root && !target.startsWith(this.root + sep)) {
      throw new StorageError(`key escapes storage root: ${key}`, "invalid_key");
    }
    return target;
  }

  // Duplicate batches and commit copies may race on the same content hash.
  // Never expose a truncating write or copy to another reader.
  private async replace(
    target: string,
    write: (temporary: string) => Promise<void>,
    linked = false,
  ) {
    const dir = dirname(target);
    await mkdir(dir, { recursive: true });
    const temporary = join(dir, `.canvas-write-${randomUUID()}`);
    try {
      await write(temporary);
      await rename(temporary, target);
      // POSIX rename is a successful no-op for names of the same inode.
      if (linked) await rm(temporary, { force: true });
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async put(key: string, bytes: Uint8Array, _opts?: PutOptions): Promise<void> {
    const target = this.pathFor(key);
    await this.replace(target, (temp) => writeFile(temp, bytes, { flag: "wx" }));
  }

  async putParts(key: string, parts: AsyncIterable<Uint8Array>) {
    await this.replace(this.pathFor(key), (temp) => writeFile(temp, parts, { flag: "wx" }));
  }

  async copy(srcKey: string, dstKey: string): Promise<void> {
    const src = this.pathFor(srcKey);
    const dst = this.pathFor(dstKey);
    try {
      const match = /^draft-imports\/([a-zA-Z0-9_-]+)\/([a-f0-9]{64})$/.exec(srcKey);
      // Only verified immutable bytes of exactly the same canvas and digest.
      // All LocalDriver writes use atomic replacement. Neither unlink nor a
      // racing new staging write can change the bytes behind the live name.
      if (match && dstKey === `canvases/${match[1]}/blobs/${match[2]}`) {
        await this.replace(
          dst,
          async (temp) => {
            if (!(await lstat(src)).isFile())
              throw new StorageError("Invalid staged file", "invalid_read");
            try {
              await link(src, temp);
            } catch (error) {
              if (
                !["EXDEV", "EMLINK", "ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS", "EACCES"].includes(
                  (error as NodeJS.ErrnoException).code ?? "",
                )
              )
                throw error;
              await copyFile(src, temp);
            }
          },
          true,
        );
      } else await this.replace(dst, (temp) => copyFile(src, temp));
    } catch (err) {
      if (isNotFound(err)) {
        throw new StorageError(`source key does not exist: ${srcKey}`, "not_found");
      }
      throw err;
    }
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return await readFile(this.pathFor(key));
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async openStream(key: string, size: number, range?: ByteRange, signal?: AbortSignal) {
    signal?.throwIfAborted();
    // Open once. A concurrent rename cannot change the file between stat and read.
    const handle = await open(this.pathFor(key), "r").catch((err) => {
      if (isNotFound(err)) return null;
      throw err;
    });
    if (!handle) return null;
    try {
      if ((await handle.stat()).size !== size) {
        throw new StorageError("Local blob size does not match manifest", "invalid_read");
      }
      // The Web adapter counts chunks, not bytes. Bound its queue even for
      // a full response and let cancel() destroy the auto-closing read stream.
      return Readable.toWeb(handle.createReadStream({ ...range, signal }), {
        strategy: { highWaterMark: 1 },
      }) as ReadableStream<Uint8Array>;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    const target = this.pathFor(key);
    await rm(target, { force: true });
    // Prune now-empty parent directories up to (never including) the root, so
    // reclaiming a version's files leaves no empty dir skeletons behind. S3 has
    // no directories; this keeps the local driver's on-disk state equivalent.
    // `rmdir` throws ENOTEMPTY on a dir that still holds files — that's the
    // signal to stop walking up.
    let dir = dirname(target);
    while (dir !== this.root && dir.startsWith(this.root + sep)) {
      try {
        await rmdir(dir);
      } catch {
        break;
      }
      dir = dirname(dir);
    }
  }

  async deleteMany(keys: string[]): Promise<void> {
    // Local disk has no batch primitive; loop through delete so each removal
    // also prunes its now-empty parent dirs.
    for (const key of keys) await this.delete(key);
  }

  async exists(key: string): Promise<boolean> {
    try {
      await access(this.pathFor(key));
      return true;
    } catch (err) {
      // Only a missing file means "doesn't exist". EACCES/EIO etc. are real
      // failures a caller must not mistake for absence (which would drive a wrong
      // fork decision). Aligns with get()/copy()'s isNotFound handling.
      if (isNotFound(err)) return false;
      throw err;
    }
  }

  async size(key: string): Promise<number | null> {
    try {
      return (await stat(this.pathFor(key))).size;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  // Check every component before jumping into a subtree. A prefix is a
  // literal object-key prefix, never a path to normalize or a symlink to follow.
  private async directory(parts: string[]) {
    let dir = this.root;
    for (const part of parts) {
      if (
        !part ||
        part === "." ||
        part === ".." ||
        part.includes("\0") ||
        (sep !== "/" && part.includes(sep))
      )
        return null;
      dir = join(dir, part);
      try {
        if (!(await lstat(dir)).isDirectory()) return null;
      } catch (err) {
        if (isNotFound(err)) return null;
        throw new StorageError("Cannot inspect storage directory", "list_failed");
      }
    }
    return dir;
  }

  async probeHashes(prefix: string, hashes: string[]) {
    const sizes = new Map<string, number>();
    if (!prefix.endsWith("/") || hashes.some((h) => !/^[a-f0-9]{64}$/.test(h)))
      throw new StorageError("Invalid blob lookup", "invalid_key");
    const dir = await this.directory(prefix.split("/").slice(0, -1));
    if (dir)
      await Promise.all(
        hashes.map(async (hash) => {
          try {
            const info = await lstat(join(dir, hash));
            if (info.isFile()) sizes.set(hash, info.size);
          } catch (err) {
            if (!isNotFound(err)) throw err;
          }
        }),
      );
    return sizes;
  }

  async list(prefix: string, options?: { includePendingWrites?: boolean }): Promise<string[]> {
    const out: string[] = [];
    const parts = prefix.split("/");
    const leaf = parts.pop() ?? "";
    const dir = await this.directory(parts);
    if (!dir) return out;
    for await (const full of this.walk(dir, options?.includePendingWrites ?? false, leaf)) {
      const key = relative(this.root, full).split(sep).join("/");
      if (key.startsWith(prefix)) out.push(key);
    }
    return out.sort();
  }

  private async *walk(dir: string, includePending: boolean, leaf = ""): AsyncGenerator<string> {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      // A missing directory is genuinely empty (the storage root or a pruned
      // subtree) — yield nothing. Any other error (EACCES, EIO, ENOTDIR) would
      // silently truncate the key list, making GC/purge sweeps treat present
      // blobs as absent; surface it as a typed, loggable failure instead.
      if (isNotFound(err)) return;
      throw new StorageError(`readdir failed for ${dir}: ${(err as Error).message}`, "list_failed");
    }
    for (const entry of entries) {
      if (!entry.name.startsWith(leaf)) continue;
      if (!includePending && entry.isFile() && /^\.canvas-write-[a-f0-9-]{36}$/.test(entry.name))
        continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        yield* this.walk(full, includePending);
      } else {
        yield full;
      }
    }
  }
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "ENOENT";
}
