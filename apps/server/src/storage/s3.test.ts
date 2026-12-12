import { Readable } from "node:stream";
import type { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import { storageContract } from "./contract.js";
import { StorageError } from "./driver.js";
import { S3Driver } from "./s3.js";

/**
 * In-memory S3 fake exercising the real {@link S3Driver} logic without a live
 * backend. CI runs the same driver against SeaweedFS (U12); this gives fast,
 * deterministic local coverage of the command mapping.
 */
function fakeS3Client(): S3Client {
  const store = new Map<string, Uint8Array>();
  let parts: Uint8Array[] = [];
  const send = async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
    const name = cmd.constructor.name;
    const key = cmd.input.Key as string | undefined;
    switch (name) {
      case "CreateMultipartUploadCommand":
        parts = [];
        return { UploadId: "upload" };
      case "UploadPartCommand":
        expect(cmd.input.PartNumber).toBe(parts.length + 1);
        parts.push(cmd.input.Body as Uint8Array);
        return { ETag: String(parts.length) };
      case "AbortMultipartUploadCommand":
        parts = [];
        return {};
      case "CompleteMultipartUploadCommand":
        expect(cmd.input.MultipartUpload).toEqual({
          Parts: parts.map((_, i) => ({ PartNumber: i + 1, ETag: String(i + 1) })),
        });
        store.set(key as string, Buffer.concat(parts));
        return {};
      case "PutObjectCommand":
        store.set(key as string, cmd.input.Body as Uint8Array);
        return {};
      case "CopyObjectCommand": {
        // CopySource is `bucket/enc/seg/.../key`; drop the bucket, decode each segment.
        const parts = (cmd.input.CopySource as string).split("/");
        parts.shift();
        const srcKey = parts.map(decodeURIComponent).join("/");
        const bytes = store.get(srcKey);
        if (!bytes) {
          throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
        }
        store.set(key as string, bytes);
        return {};
      }
      case "GetObjectCommand": {
        const bytes = store.get(key as string);
        if (!bytes) {
          throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
        }
        const range = cmd.input.Range as string | undefined;
        const offsets = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : null;
        const data = offsets ? bytes.subarray(Number(offsets[1]), Number(offsets[2]) + 1) : bytes;
        return {
          ContentLength: data.length,
          ContentRange: offsets ? `bytes ${offsets[1]}-${offsets[2]}/${bytes.length}` : undefined,
          Body: Object.assign(Readable.from([data]), { transformToByteArray: async () => data }),
        };
      }
      case "HeadObjectCommand":
        if (!store.has(key as string)) {
          throw Object.assign(new Error("NotFound"), { name: "NotFound" });
        }
        return { ContentLength: (store.get(key as string) as Uint8Array).byteLength };
      case "DeleteObjectCommand":
        store.delete(key as string);
        return {};
      case "DeleteObjectsCommand": {
        const del = cmd.input.Delete as { Objects: { Key: string }[] };
        for (const o of del.Objects) store.delete(o.Key);
        return { Deleted: del.Objects, Errors: [] };
      }
      case "ListObjectsV2Command": {
        const prefix = (cmd.input.Prefix as string) ?? "";
        const keys = [...store.keys()].filter((k) => k.startsWith(prefix));
        return { Contents: keys.map((Key) => ({ Key })), IsTruncated: false };
      }
      default:
        throw new Error(`unhandled command: ${name}`);
    }
  };
  return { send } as unknown as S3Client;
}

describe("S3Driver (in-memory fake)", () => {
  storageContract(() => new S3Driver(fakeS3Client(), "test-bucket"));
});

it("aborts pending S3 reads before response headers arrive", async () => {
  const controller = new AbortController();
  const client = {
    send(_command: unknown, { abortSignal }: { abortSignal: AbortSignal }) {
      expect(abortSignal).toBe(controller.signal);
      return new Promise((_resolve, reject) =>
        abortSignal.addEventListener("abort", () => reject(abortSignal.reason), { once: true }),
      );
    },
  } as unknown as S3Client;
  const driver = new S3Driver(client, "test");
  const get = driver.openStream("clip", 64, { start: 30, end: 31 }, controller.signal);
  const head = driver.size("clip", controller.signal);
  controller.abort();
  await expect(get).rejects.toBe(controller.signal.reason);
  await expect(head).rejects.toBe(controller.signal.reason);
});

it("requests only the seek and releases an incompatible response", async () => {
  const body = Readable.from([Buffer.alloc(64)]);
  const client = {
    send: async ({ input }: { input: { Range: string } }) => {
      expect(input.Range).toBe("bytes=40-41");
      return { Body: body, ContentLength: 64 };
    },
  } as unknown as S3Client;
  const driver = new S3Driver(client, "test");
  await expect(driver.openStream("movie", 64, { start: 40, end: 41 })).rejects.toMatchObject({
    code: "invalid_read",
  });
  expect(body.destroyed).toBe(true);
});

describe("S3Driver copy error mapping", () => {
  it("maps a NoSuchCopySource error to a typed StorageError not_found", async () => {
    const client: S3Client = {
      send: async (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === "CopyObjectCommand") {
          throw Object.assign(new Error("NoSuchCopySource"), { name: "NoSuchCopySource" });
        }
        return {};
      },
    } as unknown as S3Client;
    const driver = new S3Driver(client, "test-bucket");
    await expect(driver.copy("missing", "dst")).rejects.toBeInstanceOf(StorageError);
    await expect(driver.copy("missing", "dst")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("S3Driver deleteMany error handling", () => {
  it("rejects with StorageError when S3 returns per-key Errors in the response", async () => {
    const errorClient: S3Client = {
      send: async (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === "DeleteObjectsCommand") {
          return {
            Deleted: [],
            Errors: [{ Key: "k/1", Code: "AccessDenied", Message: "Access Denied" }],
          };
        }
        return {};
      },
    } as unknown as S3Client;

    const driver = new S3Driver(errorClient, "test-bucket");
    await expect(driver.deleteMany(["k/1"])).rejects.toBeInstanceOf(StorageError);
    await expect(driver.deleteMany(["k/1"])).rejects.toMatchObject({
      code: "delete_failed",
      message: expect.stringContaining("k/1"),
    });
    await expect(driver.deleteMany(["k/1"])).rejects.toMatchObject({
      message: expect.stringContaining("AccessDenied"),
    });
  });
});
