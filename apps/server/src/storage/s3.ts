import { Readable } from "node:stream";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { type ByteRange, type PutOptions, type StorageDriver, StorageError } from "./driver.js";

/** S3 DeleteObjects accepts at most 1000 keys per request. */
const DELETE_BATCH = 1000;

/**
 * S3-compatible storage driver — AWS S3, Cloudflare R2, SeaweedFS, MinIO, or any
 * S3-compatible endpoint (endpoint-configurable). The {@link S3Client} is
 * injected so the factory owns endpoint/credential config and tests can supply
 * an in-memory fake.
 */
export class S3Driver implements StorageDriver {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {}

  async put(key: string, bytes: Uint8Array, opts?: PutOptions): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: bytes,
        ContentType: opts?.contentType,
      }),
    );
  }

  async putParts(key: string, parts: AsyncIterable<Uint8Array>) {
    const target = { Bucket: this.bucket, Key: key };
    const { UploadId } = await this.client.send(new CreateMultipartUploadCommand(target));
    if (!UploadId) throw new Error("Missing multipart upload ID");
    const upload = { ...target, UploadId };
    try {
      const completed: { PartNumber: number; ETag: string }[] = [];
      for await (const Body of parts) {
        const PartNumber = completed.length + 1;
        const { ETag } = await this.client.send(
          new UploadPartCommand({ ...upload, PartNumber, Body }),
        );
        if (!ETag) throw new Error("Missing multipart ETag");
        completed.push({ PartNumber, ETag });
      }
      await this.client.send(
        new CompleteMultipartUploadCommand({ ...upload, MultipartUpload: { Parts: completed } }),
      );
    } catch (error) {
      await this.client.send(new AbortMultipartUploadCommand(upload)).catch(() => {});
      throw error;
    }
  }

  async copy(srcKey: string, dstKey: string): Promise<void> {
    // CopySource is `bucket/key`; URL-encode each key segment (preserving the
    // path separators) so any non-ASCII/special chars in a key round-trip.
    const copySource = `${this.bucket}/${srcKey.split("/").map(encodeURIComponent).join("/")}`;
    try {
      await this.client.send(
        new CopyObjectCommand({ Bucket: this.bucket, Key: dstKey, CopySource: copySource }),
      );
    } catch (err) {
      if (isMissing(err)) {
        throw new StorageError(`source key does not exist: ${srcKey}`, "not_found");
      }
      throw err;
    }
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!res.Body) return null;
      return await res.Body.transformToByteArray();
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  async openStream(key: string, size: number, range?: ByteRange, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const offsets = range ? `${range.start}-${range.end}` : undefined;
    try {
      const res = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: offsets ? `bytes=${offsets}` : undefined,
        }),
        { abortSignal: signal },
      );
      if (!res.Body) return null;
      const body =
        res.Body instanceof Readable
          ? (Readable.toWeb(res.Body, {
              strategy: { highWaterMark: 1 },
            }) as ReadableStream<Uint8Array>)
          : res.Body.transformToWebStream();
      // Fail closed on endpoints that ignored Range. Never label the beginning
      // of a full response as a later slice of the object.
      const expectedRange = offsets ? `bytes ${offsets}/${size}` : undefined;
      if (
        res.ContentRange !== expectedRange ||
        res.ContentLength !== (range ? range.end - range.start + 1 : size)
      ) {
        await body.cancel();
        throw new StorageError("S3 response does not match requested bytes", "invalid_read");
      }
      return body;
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async deleteMany(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += DELETE_BATCH) {
      const chunk = keys.slice(i, i + DELETE_BATCH);
      const res = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      // S3 reports per-key failures in the body rather than throwing; surface
      // them so the caller (purge) treats the canvas as not fully reclaimed.
      if (res.Errors && res.Errors.length > 0) {
        const first = res.Errors[0];
        throw new StorageError(
          `failed to delete ${res.Errors.length} object(s); first: ${first?.Key} (${first?.Code})`,
          "delete_failed",
        );
      }
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  }

  async size(key: string, signal?: AbortSignal): Promise<number | null> {
    try {
      const head = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: signal },
      );
      // S3 always reports a length; a missing one must not read as an empty blob.
      if (head.ContentLength === undefined) throw new Error(`no ContentLength for ${key}`);
      return head.ContentLength;
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      for (const obj of res.Contents ?? []) {
        if (obj.Key) keys.push(obj.Key);
      }
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
    return keys.sort();
  }
}

/**
 * S3 "not found" surfaces as NoSuchKey (GET), NotFound / 404 (HEAD), or
 * NoSuchCopySource (CopyObject with a missing source — some S3 implementations
 * use this name instead of NoSuchKey).
 */
function isMissing(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    e.name === "NoSuchKey" ||
    e.name === "NotFound" ||
    e.name === "NoSuchCopySource" ||
    e.$metadata?.httpStatusCode === 404
  );
}
