import { access } from "node:fs/promises";
import { unzipSync, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { blobKey } from "../canvas/storage-keys.js";
import { memStorage } from "../storage/mem.js";
import {
  ArchiveBusy,
  ArchiveTooLarge,
  archiveStream,
  EmptyArchive,
  spoolUpload,
} from "./archive.js";
import { fromZip } from "./ingest.js";

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { resolve, promise };
}
const bytes = new TextEncoder().encode("testing media");
const manifest = { "clip.mp4": { hash: "media", size: bytes.length, mime: "video/mp4" } };
const request = (data: Uint8Array<ArrayBuffer>) =>
  new Request("http://localhost/", { method: "POST", body: data });
describe("bounded archives", () => {
  it("streams each input into private storage and removes it on success and failure", async () => {
    const archive = zipSync({ "clip.mp4": bytes });
    let path = "";
    await spoolUpload(request(new Uint8Array(archive)), archive.length, async (file, signal) => {
      path = file;
      const entries = [];
      for await (const entry of fromZip(file, bytes.length, signal)) entries.push(entry);
      expect([...(entries[0]?.bytes ?? [])]).toEqual([...bytes]);
    });
    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      spoolUpload(request(bytes), bytes.length, async (file) => {
        path = file;
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(spoolUpload(request(bytes), bytes.length - 1, vi.fn())).rejects.toBeInstanceOf(
      ArchiveTooLarge,
    );
    await expect(
      spoolUpload(request(new Uint8Array()), bytes.length, vi.fn()),
    ).rejects.toBeInstanceOf(EmptyArchive);
  });

  it("rejects malformed deflate on disk and releases the spool", async () => {
    const archive = Buffer.from(zipSync({ "clip.mp4": bytes }));
    const start = 30 + archive.readUInt16LE(26) + archive.readUInt16LE(28);
    archive[start] = 7; // invalid DEFLATE block type
    let path = "";
    await expect(
      spoolUpload(request(new Uint8Array(archive)), archive.length, async (file, signal) => {
        path = file;
        await fromZip(file, bytes.length, signal).next();
      }),
    ).rejects.toMatchObject({ code: "INVALID_ZIP" });
    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("skips hidden entries before inflation", async () => {
    const archive = Buffer.from(zipSync({ ".hidden": bytes, "index.html": bytes }));
    const start = 30 + archive.readUInt16LE(26) + archive.readUInt16LE(28);
    archive[start] = 7;
    const items = [];
    for await (const entry of fromZip(archive, bytes.length)) items.push(entry.path);
    expect(items).toEqual(["index.html"]);
  });

  it("stores compressed media without recompressing and streams a byte-exact archive", async () => {
    const storage = memStorage();
    await storage.put(blobKey("a", "media"), bytes);
    const out = await archiveStream(storage, "a", manifest, () => new Error("missing"));
    const data = new Uint8Array(await new Response(out.body).arrayBuffer());
    expect(out.size).toBe(data.length);
    expect(new DataView(data.buffer).getUint16(8, true)).toBe(0);
    expect(unzipSync(data)["clip.mp4"]).toEqual(bytes);
  });

  it("cancels a slow source and releases capacity without exposing a partial result", async () => {
    const storage = memStorage();
    const sourceCanceled = vi.fn();
    const caller = new AbortController();
    const opened = barrier();
    storage.openStream = async () =>
      new ReadableStream<Uint8Array>({
        pull() {
          opened.resolve();
        },
        cancel() {
          sourceCanceled();
        },
      });
    const slow = archiveStream(storage, "a", manifest, () => new Error("missing"), caller.signal);
    await opened.promise;
    caller.abort();
    await expect(slow).rejects.toThrow();
    await vi.waitFor(() => expect(sourceCanceled).toHaveBeenCalledTimes(1));
  });

  it("rejects a corrupt checksum even when the file size is unchanged", async () => {
    const archive = Buffer.from(zipSync({ "clip.mp4": bytes }, { level: 0 }));
    const i = archive.indexOf(bytes);
    expect(i).toBeGreaterThan(0);
    archive[i] = 0;
    await expect(fromZip(archive, bytes.length).next()).rejects.toMatchObject({
      code: "INVALID_ZIP",
    });
  });

  it("does not reserve export capacity after an interrupted download", async () => {
    const storage = memStorage();
    const media = new Uint8Array(1024 * 1024);
    await storage.put(blobKey("a", "media"), media);
    const make = () =>
      archiveStream(
        storage,
        "a",
        { "clip.mp4": { ...manifest["clip.mp4"], size: media.length } },
        () => new Error("missing"),
      );
    const a = await make(),
      b = await make();
    try {
      await expect(make()).rejects.toBeInstanceOf(ArchiveBusy);
    } finally {
      await Promise.all([a.body.cancel(), b.body.cancel()]);
    }
    const out = await make();
    await out.body.cancel();
  });

  it("bounds overlapping jobs and frees the slots after rejected inputs", async () => {
    const wait = barrier();
    const produce = () => spoolUpload(request(bytes), bytes.length, () => wait.promise);
    const one = produce(),
      two = produce();
    try {
      await expect(produce()).rejects.toBeInstanceOf(ArchiveBusy);
    } finally {
      wait.resolve();
      await Promise.all([one, two]);
    }
    await produce();
  });
});
