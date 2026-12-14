/**
 * Storage abstraction (BUILD_BRIEF.md D17, §6.5.7). One interface, two drivers
 * (local disk / S3-compatible). This unit proves the interface with generic
 * blobs; canvas-asset semantics (MIME, versioning, caching) arrive in area C.
 */
export interface PutOptions {
  contentType?: string;
}

/** Inclusive offsets in one immutable, content-addressed object. */
export interface ByteRange {
  start: number;
  end: number;
}

export interface StorageDriver {
  /** Write bytes at `key`, creating intermediate structure as needed. */
  put(key: string, bytes: Uint8Array, opts?: PutOptions): Promise<void>;
  /** Commit only after the iterator finishes successfully, including its final digest check.
   * Each yield is a multipart unit (at least 5 MiB except the last). */
  putParts(key: string, parts: AsyncIterable<Uint8Array>): Promise<void>;
  /** Read bytes at `key`, or `null` if it does not exist. */
  get(key: string): Promise<Uint8Array | null>;
  /** Stream a blob or a contiguous portion. Null on absence. A mismatch with
   * the manifest size is a storage error. Canceling the stream releases the read. */
  openStream(
    key: string,
    size: number,
    range?: ByteRange,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array> | null>;
  /** Remove `key`; a no-op if it does not exist. */
  delete(key: string): Promise<void>;
  /**
   * Remove many keys, batching where the backend supports it (S3 deletes up to
   * 1000 per request; local/memory loop). A no-op on an empty list. Missing keys
   * are ignored, matching {@link delete}.
   */
  deleteMany(keys: string[]): Promise<void>;
  /**
   * Copy the object at `srcKey` to `dstKey`, creating intermediate structure as
   * needed and overwriting any existing object at `dstKey`. Throws a
   * {@link StorageError} with code `not_found` when `srcKey` does not exist — a
   * manifest referencing an absent blob is corruption, not something to skip.
   * S3 does this server-side (CopyObject, no download); local copies the file;
   * mem copies the bytes. Used by the canvas clone path to duplicate blobs into a
   * new per-canvas namespace (plan 002).
   */
  copy(srcKey: string, dstKey: string): Promise<void>;
  /** Whether an object exists at `key`. */
  exists(key: string): Promise<boolean>;
  /** Byte length of the object at `key`, or `null` if it does not exist. */
  size(key: string, signal?: AbortSignal): Promise<number | null>;
  /** Optional cheap stats for a small batch of immutable hashes in a flat prefix. */
  probeHashes?(prefix: string, hashes: string[]): Promise<Map<string, number>>;
  /** Keys beginning with `prefix`. */
  list(prefix: string, options?: { includePendingWrites?: boolean }): Promise<string[]>;
}

/** The closed set of {@link StorageError} codes. A typo on a throw site, or a
 *  caller switching on a non-existent code, is now a compile-time error. */
export type StorageErrorCode =
  | "not_found"
  | "delete_failed"
  | "invalid_key"
  | "list_failed"
  | "invalid_read";

export class StorageError extends Error {
  constructor(
    message: string,
    public readonly code: StorageErrorCode,
  ) {
    super(message);
    this.name = "StorageError";
  }
}
