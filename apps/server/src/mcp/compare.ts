import { Buffer } from "node:buffer";
import { changedLines, tableWindow } from "@canvas-drop/shared";
import type { ManifestEntry } from "@canvas-drop/shared/db";
import sharp from "sharp";
import { isTextContentType, mimeFor } from "../canvas/mime.js";
import type { StorageDriver } from "../storage/driver.js";

type File = { entry: ManifestEntry; key: string };
type Sample = {
  hash: string;
  size: number;
  mime: string;
  image?: string;
  width?: number;
  height?: number;
  media?: string;
  text?: string;
};
// Never execute an uploaded document or embed a canvas in the app. Server-render
// stills and limit text, compressed bytes, decoded pixels and compared lines.
export async function sample(
  storage: StorageDriver,
  path: string,
  f?: File,
  thumbnail = false,
): Promise<Sample | null> {
  if (!f) return null;
  const { size, hash } = f.entry;
  const mime = mimeFor(path).contentType.split(";")[0] ?? "";
  const base = { hash, size, mime };
  const image = /^image\/(png|jpeg|webp|avif|gif)$/.test(mime);
  const media = /^(video\/(mp4|webm)|audio\/(mpeg|wav|ogg|mp4))$/.test(mime);
  const limit = image
    ? 12 * 1024 * 1024
    : media
      ? 1024 * 1024
      : isTextContentType(mime)
        ? 128 * 1024
        : 0;
  if (!limit || size > limit) return base;
  const input = await storage.get(f.key);
  if (!input || input.byteLength !== size) return base;
  if (media)
    return { ...base, media: `data:${mime};base64,${Buffer.from(input).toString("base64")}` };
  if (image) {
    try {
      const source = sharp(input, { limitInputPixels: 20_000_000, failOn: "error" });
      const meta = await source.metadata();
      if (!["jpeg", "png", "webp", "heif", "gif"].includes(meta.format ?? "")) return base;
      const bytes = await source
        .autoOrient()
        .resize({
          width: thumbnail ? 260 : 840,
          height: thumbnail ? 180 : 600,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 76 })
        .toBuffer();
      return {
        ...base,
        width: meta.autoOrient?.width ?? meta.width,
        height: meta.autoOrient?.height ?? meta.height,
        image: `data:image/webp;base64,${bytes.toString("base64")}`,
      };
    } catch {
      return base;
    }
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(input);
    return text.includes("\0") ? base : { ...base, text };
  } catch {
    return base;
  }
}
function columns(before: string, after: string, separator: string) {
  const a = tableWindow(before, separator),
    b = tableWindow(after, separator);
  const ah = a.rows[0] ?? [],
    bh = b.rows[0] ?? [];
  const columns = Array.from({ length: Math.max(ah.length, bh.length) }, (_, i) => i);
  const changed = columns
    .filter(
      (i) =>
        ah[i] !== bh[i] ||
        a.rows.some((r, j) => r[i] !== b.rows[j]?.[i]) ||
        b.rows.some((r, j) => r[i] !== a.rows[j]?.[i]),
    )
    .map((i) => (bh[i] ?? ah[i] ?? "").slice(0, 100));
  const view = (t: typeof a) => ({
    rows: Math.max(0, t.rows.length - 1),
    clipped: t.clipped,
    sample: t.rows.slice(0, 6).map((r) => r.slice(0, 8).map((s) => s.slice(0, 80))),
  });
  return { before: view(a), after: view(b), changed };
}
export async function compareFiles(
  storage: StorageDriver,
  path: string,
  live?: File,
  proposed?: File,
) {
  const [a, b] = await Promise.all([sample(storage, path, live), sample(storage, path, proposed)]);
  const meta = (s: Sample | null) =>
    s && { hash: s.hash, size: s.size, mime: s.mime, width: s.width, height: s.height };
  const summary = { before: meta(a), after: meta(b) };
  const previews = { before: a?.image ?? a?.media, after: b?.image ?? b?.media };
  if ((a && a.text === undefined) || (b && b.text === undefined)) return { summary, previews };
  const before = a?.text ?? "",
    after = b?.text ?? "";
  const lines = changedLines(before, after);
  let table: ReturnType<typeof columns> | undefined;
  if (/\.[ct]sv$/i.test(path)) {
    try {
      table = columns(before, after, /\.tsv$/i.test(path) ? "\t" : ",");
    } catch {
      /* malformed tables still get a source comparison */
    }
  }
  return {
    summary: {
      ...summary,
      table,
      lines: lines?.slice(0, 40).map((l) => ({ ...l, value: l.value.slice(0, 220) })),
      truncated: !lines || lines.length > 40 || lines.some((l) => l.value.length > 220),
    },
    previews,
  };
}
