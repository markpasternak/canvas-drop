import { previewResponse } from "./api.js";
import { fileLabel } from "./file-kind.js";

export function textView(path: string) {
  switch (fileLabel({ path })) {
    case "SVG":
      return "Image";
    case "CSV":
    case "TSV":
      return "Table";
    case "JSON":
    case "WEBMANIFEST":
      return "Tree";
    case "MD":
    case "MARKDOWN":
      return "Read";
    default:
      return null;
  }
}

export function binaryView(path: string) {
  switch (fileLabel({ path })) {
    case "WOFF":
    case "WOFF2":
    case "TTF":
    case "OTF":
      return "Font";
    case "PDF":
      return "Document";
    case "ZIP":
      return "Archive";
    default:
      return null;
  }
}

/** A window into a delimited file. Empty and quoted cells are literal strings,
 * including spreadsheet formulas. Stop before allocating the rest of the table. */
export function tableWindow(value: string, separator: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false,
    clipped = false;
  const field = () => {
    if (row.length < 48) row.push(cell);
    else clipped = true;
    cell = "";
  };
  const record = () => {
    field();
    rows.push(row);
    row = [];
  };
  const text = value.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && (quoted || !cell)) {
      if (quoted && text[i + 1] === '"') {
        if (cell.length < 2048) cell += '"';
        else clipped = true;
        i++;
      } else quoted = !quoted;
    } else if (!quoted && char === separator) field();
    else if (!quoted && (char === "\r" || char === "\n")) {
      if (char === "\r" && text[i + 1] === "\n") i++;
      record();
      if (rows.length === 201) return { rows, clipped: clipped || i < text.length - 1 };
    } else if (cell.length < 2048) cell += char;
    else clipped = true;
  }
  if (quoted) throw new Error("Unclosed quotation mark. Check the source.");
  if (row.length || cell || text.endsWith(separator)) record();
  return { rows, clipped };
}

// Read only ZIP central-directory metadata. Never inflate, follow paths or
// turn entry names into links. Unsupported multi-volume and ZIP64 archives
// are still downloadable in full.
export function zipDirectory(data: ArrayBuffer) {
  const view = new DataView(data);
  const u16 = (i: number) => view.getUint16(i, true);
  const u32 = (i: number) => view.getUint32(i, true);
  const invalid = () =>
    new Error("This archive can’t be listed here. Download it to inspect the contents.");
  let end = data.byteLength - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== data.byteLength))
    end--;
  if (end < min || u16(end + 4) || u16(end + 6)) throw invalid();
  const count = u16(end + 10);
  let i = u32(end + 16);
  if (count === 65535 || count !== u16(end + 8) || i + u32(end + 12) !== end) throw invalid();
  const decoder = new TextDecoder();
  const entries: { path: string; size: number; packed: number; encrypted: boolean }[] = [];
  while (entries.length < Math.min(1000, count)) {
    if (i + 46 > end || u32(i) !== 0x02014b50) throw invalid();
    const length = u16(i + 28),
      size = u32(i + 24),
      packed = u32(i + 20);
    const next = i + 46 + length + u16(i + 30) + u16(i + 32);
    if (next > end || length > 4096 || [size, packed].includes(0xffffffff)) throw invalid();
    const path = decoder.decode(new Uint8Array(data, i + 46, length));
    entries.push({ path, packed, size, encrypted: !!(u16(i + 8) & 1) });
    i = next;
  }
  return { count, entries };
}

export async function previewBytes(src: string, max: number, signal: AbortSignal) {
  const response = await previewResponse(src, signal);
  if (!response.ok || !response.body) throw new Error("Couldn’t open this revision.");
  const reader = response.body.getReader(),
    chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > max) throw new Error("Too large to preview.");
      chunks.push(new Uint8Array(value));
    }
  } finally {
    await reader.cancel();
  }
  return new Blob(chunks).arrayBuffer();
}
