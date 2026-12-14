import { mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { storageContract } from "./contract.js";
import { StorageError } from "./driver.js";
import { LocalDriver } from "./local.js";

describe("LocalDriver", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-storage-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  storageContract(() => new LocalDriver(dir));

  it("matches complete and partial literal prefixes without following symlinks", async () => {
    const d = new LocalDriver(dir);
    const hash = "a".repeat(64);
    await d.put(`canvases/a/blobs/${hash}`, new Uint8Array(0));
    await d.put("canvases/b/file", new Uint8Array(9));
    await symlink(join(dir, "canvases/a"), join(dir, "alias"));
    expect(await d.list("canvases/a/blobs/aaa")).toEqual([`canvases/a/blobs/${hash}`]);
    expect(await d.list("canvases/b")).toEqual(["canvases/b/file"]);
    for (const prefix of [
      "alias/blobs/",
      "canvases/b/file/",
      "canvases/b/../a/",
      "/canvases/",
      "canvases//",
      "absent/",
    ]) {
      expect(await d.list(prefix)).toEqual([]);
    }
    expect(await d.probeHashes("alias/blobs/", [hash])).toEqual(new Map());
    expect(await d.probeHashes("canvases/a/blobs/", [hash, "b".repeat(64)])).toEqual(
      new Map([[hash, 0]]),
    );
    await expect(d.probeHashes("canvases/a/blobs/", ["../file"])).rejects.toMatchObject({
      code: "invalid_key",
    });
  });

  it("promotes a verified local blob without copying or aliasing later writes", async () => {
    const d = new LocalDriver(dir);
    const hash = "a".repeat(64),
      staged = `draft-imports/a/${hash}`,
      live = `canvases/a/blobs/${hash}`;
    const bytes = new Uint8Array([5, 6]);
    await d.put(staged, bytes);
    await Promise.all([d.copy(staged, live), d.copy(staged, live)]);
    const inode = (key: string) => stat(join(dir, key)).then((value) => value.ino);
    expect(await inode(live)).toBe(await inode(staged));
    expect(await d.list("", { includePendingWrites: true })).toEqual([live, staged]);
    await d.copy(staged, `canvases/b/blobs/${hash}`);
    expect(await inode(`canvases/b/blobs/${hash}`)).not.toBe(await inode(live));
    await d.put(staged, new Uint8Array([42]));
    await d.delete(staged);
    expect([...((await d.get(live)) ?? [])]).toEqual([...bytes]);
  });

  it("never exposes a truncated staged file while another session commits the same bytes", async () => {
    const d = new LocalDriver(dir);
    const bytes = new Uint8Array(1024 * 1024).fill(42);
    const staged = "draft-imports/example/hash";
    const live = "canvases/example/blobs/hash";
    await d.put(staged, bytes);
    await d.copy(staged, live);
    await Promise.all(
      Array.from({ length: 10 }, async () => {
        await Promise.all([
          d.put(staged, bytes),
          d.copy(staged, live),
          d.get(live).then((data) => expect(data?.length).toBe(bytes.length)),
        ]);
      }),
    );
    expect((await d.list("")).sort()).toEqual([live, staged]);
    expect(await d.size(live)).toBe(bytes.length);
  });
  it("includes files left by a crashed writer during permanent purge only", async () => {
    const d = new LocalDriver(dir);
    const key = ".canvas-write-994e5228-75ef-44a8-a094-ec15e9b5b947";
    await writeFile(join(dir, key), "unfinished");
    expect(await d.list("")).toEqual([]);
    await d.deleteMany(await d.list("", { includePendingWrites: true }));
    expect(await readdir(dir)).toEqual([]);
  });
  it("rejects keys that escape the storage root", async () => {
    const d = new LocalDriver(dir);
    await expect(d.put("../escape.txt", new Uint8Array([1]))).rejects.toBeInstanceOf(StorageError);
    await expect(d.get("../../etc/passwd")).rejects.toBeInstanceOf(StorageError);
    await expect(d.put("/etc/passwd", new Uint8Array([1]))).rejects.toBeInstanceOf(StorageError);
  });

  it("allows nested keys within the root", async () => {
    const d = new LocalDriver(dir);
    await d.put("deep/nested/path/file.bin", new Uint8Array([9]));
    expect(await d.exists("deep/nested/path/file.bin")).toBe(true);
  });

  it("prunes now-empty parent dirs on delete, but keeps dirs with siblings", async () => {
    const d = new LocalDriver(dir);
    await d.put("versions/v1/index.html", new Uint8Array([1]));
    await d.put("versions/v1/assets/app.js", new Uint8Array([2]));

    // Deleting one of two files leaves the still-occupied dirs in place.
    await d.delete("versions/v1/assets/app.js");
    expect(await readdir(dir)).toContain("versions");
    expect(await readdir(join(dir, "versions/v1"))).toEqual(["index.html"]);

    // Deleting the last file collapses the whole empty chain up to the root.
    await d.delete("versions/v1/index.html");
    expect(await readdir(dir)).toEqual([]);
  });
});
