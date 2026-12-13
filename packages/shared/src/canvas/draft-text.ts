/** Largest file we'll open in the text editor (bigger text still downloads/replaces). */
export const EDITABLE_MAX_BYTES = 2 * 1024 * 1024; // 2 MB

/** Extensions we open in CodeMirror. Allowlist — unknown types are never editable. */
const EDITABLE_EXT = new Set([
  "html",
  "htm",
  "xhtml",
  "css",
  "scss",
  "sass",
  "less",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "json",
  "jsonc",
  "json5",
  "md",
  "markdown",
  "mdx",
  "txt",
  "text",
  "log",
  "svg",
  "xml",
  "rss",
  "atom",
  "webmanifest",
  "map",
  "yaml",
  "yml",
  "toml",
  "ini",
  "conf",
  "csv",
  "tsv",
  "env",
  "sh",
  "bash",
  "zsh",
  "gitignore",
  "htaccess",
]);

/** Filenames (no extension) we still treat as editable text. */
const EDITABLE_NAMES = new Set([
  "readme",
  "license",
  "licence",
  "changelog",
  "authors",
  "dockerfile",
  "makefile",
  "procfile",
  ".gitignore",
  ".env",
  "llms.txt",
]);

function extOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).toLowerCase();
}

/** True when the file should open in the text editor (small + recognized text). */
export function isEditableFile(file: { path: string; mime: string; size: number }): boolean {
  if (file.size > EDITABLE_MAX_BYTES) return false;
  const ext = extOf(file.path);
  if (ext) return EDITABLE_EXT.has(ext);
  // No extension: trust a real text/* MIME, or a known texty filename. We do NOT
  // trust a bare `text/plain` on a file WITH an unknown extension (that's the
  // server's downgrade default for binaries), which is why the ext check is first.
  return file.mime.toLowerCase().startsWith("text/") || EDITABLE_NAMES.has(baseName(file.path));
}

export interface LineMatch {
  path: string;
  line: number;
  excerpt: string;
}
export function findLines(path: string, text: string, query: string, max = 100): LineMatch[] {
  const term = query.toLowerCase(),
    hits: LineMatch[] = [];
  if (!term || max <= 0) return hits;
  let line = 0,
    start = 0;
  for (const match of text.matchAll(/\r\n?|\n|$/g)) {
    line++;
    const raw = text.slice(start, match.index);
    start = match.index + match[0].length;
    const pos = raw.toLowerCase().indexOf(term);
    if (pos === -1) continue;
    hits.push({ path, line, excerpt: raw.slice(Math.max(0, pos - 38), pos + 100) });
    if (hits.length >= max) break;
  }
  return hits;
}

export const VIEW_PATH = "canvas-view.json";

/** A sibling view definition does not displace a standalone document or media URL. */
export function standaloneCandidate<T extends { path: string }>(files: readonly T[]) {
  if (files.length === 1) return files[0];
  return files.length === 2 && files.some((f) => f.path === VIEW_PATH)
    ? files.find((f) => f.path !== VIEW_PATH)
    : undefined;
}

/** A standalone asset can be linked at the canvas root without an HTML page. */
export function isStandaloneAsset(path: string) {
  return /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg|pdf|zip|woff2?|otf|ttf|csv|tsv|md|txt|json)$/i.test(
    path,
  );
}
