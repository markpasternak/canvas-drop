import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { animatedPng, makeImageCopy } from "./image-copy.js";

const edit = {
  action: "image" as const,
  path: "tile.png",
  expectedHash: "a".repeat(64),
  output: "copy.webp",
};

describe("image copy boundaries", () => {
  it("only identifies the animation control chunk before image data", () => {
    const chunk = (type: string, data: string) => {
      const size = Buffer.alloc(4);
      size.writeUInt32BE(Buffer.byteLength(data));
      return Buffer.concat([size, Buffer.from(type + data), Buffer.alloc(4)]);
    };
    const start = Buffer.concat([Buffer.alloc(8), chunk("IHDR", ""), chunk("tEXt", "acTL")]);
    expect(animatedPng(Buffer.concat([start, chunk("IDAT", "acTL")]))).toBe(false);
    expect(animatedPng(Buffer.concat([start, chunk("acTL", "12345678")]))).toBe(true);
  });
  it("refuses oversized inputs before fetching and renamed active files before decoding", async () => {
    const data = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>");
    const read = vi.fn(async () => data);
    await expect(makeImageCopy(edit, 24 * 1024 * 1024 + 1, read)).rejects.toMatchObject({
      code: "FILE_TOO_LARGE",
    });
    expect(read).not.toHaveBeenCalled();
    await expect(makeImageCopy(edit, data.length, read)).rejects.toThrow("Use a still PNG");
  });
  it("resolves EXIF orientation before cropping and drops metadata", async () => {
    const original = await sharp({
      create: { width: 8, height: 4, channels: 3, background: "red" },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const result = await makeImageCopy(
      { ...edit, crop: { left: 1, top: 4, width: 2, height: 4 }, rotate: 90 },
      original.length,
      async () => original,
    );
    const info = await sharp(result.data).metadata();
    expect([info.width, info.height, info.exif]).toEqual([4, 2, undefined]);
  });
});
