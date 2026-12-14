import type { ManifestEntry } from "@canvas-drop/shared/db";
import type { HonoRequest } from "hono";
import type { ByteRange, StorageDriver } from "../storage/driver.js";
import { blobKey } from "./storage-keys.js";

/** Only call after authorization and manifest lookup. Use the same immutable
 * blob for the validator, length and read, including for a mutable draft. */
export async function assetResponse(
  req: HonoRequest,
  storage: StorageDriver,
  canvasId: string,
  entry: ManifestEntry,
  headers: Headers,
): Promise<Response | null> {
  const etag = `"${entry.hash}"`;
  const size = entry.size;
  headers.set("ETag", etag);
  headers.set("Accept-Ranges", "bytes");
  const type = headers.get("Content-Type") ?? "";
  if (type.startsWith("video/") || type.startsWith("audio/")) {
    headers.set("Content-Disposition", "inline");
    headers.append("Cache-Control", "no-transform");
  }

  if (ifNoneMatchHits(req.header("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  const key = blobKey(canvasId, entry.hash);
  const signal = req.raw.signal;
  signal.throwIfAborted();
  // A HEAD describes the complete representation, even with a Range header.
  // Never open a stream that the HTTP adapter will discard without consuming.
  if (req.method === "HEAD") {
    if ((await storage.size(key, signal)) !== size) return null;
    headers.set("Content-Length", String(size));
    return new Response(null, { headers });
  }

  const range = byteRange(req.header("range"), req.header("if-range"), etag, size);
  if (range === "unsatisfiable") {
    headers.delete("Content-Type");
    headers.set("Content-Range", `bytes */${size}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  const stream = await storage.openStream(key, size, range ?? undefined, signal);
  if (!stream) return null;
  if (range) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  headers.set("Content-Length", String(range ? range.end - range.start + 1 : size));
  return new Response(stream, { status: range ? 206 : 200, headers });
}

/**
 * The single byte range a request asks for (inclusive `start`–`end`), `"unsatisfiable"`
 * for a range that starts past the end of the file, or `null` to serve the whole file.
 * Whole file too when the header is absent, malformed, asks for several ranges (a
 * server may ignore Range, RFC 9110 §14.2), or carries an `If-Range` that does not
 * match our strong ETag (the client's cached part is stale).
 */
export function byteRange(
  header: string | undefined,
  ifRange: string | undefined,
  etag: string,
  size: number,
): ByteRange | "unsatisfiable" | null {
  if (!header) return null;
  if (ifRange !== undefined && ifRange.trim() !== etag) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!m) return null;
  const [, first = "", last = ""] = m;
  if (first === "" && last === "") return null;
  if (first === "") {
    // Suffix range: the last N bytes.
    const n = Number(last);
    if (n === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(first);
  if (start >= size) return "unsatisfiable";
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  if (end < start) return null;
  return { start, end };
}

/**
 * True when an `If-None-Match` request header validates against our (strong) ETag.
 * Tolerates a weak (`W/"…"`) validator and a comma-separated list, both of which an
 * intermediary CDN may produce, by comparing on the opaque-tag value alone. (We never
 * serve `*`, and a strong/weak distinction is irrelevant for a content-hash ETag, so a
 * value match is a content match.)
 */
export function ifNoneMatchHits(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const want = etagValue(etag);
  return header.split(",").some((candidate) => etagValue(candidate) === want);
}

/** Strip an optional `W/` weakness marker and surrounding whitespace from an ETag. */
function etagValue(raw: string): string {
  return raw.trim().replace(/^W\//, "");
}
