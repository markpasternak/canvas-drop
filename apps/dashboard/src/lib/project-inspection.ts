import { standaloneCandidate } from "../../../../packages/shared/src/canvas/draft-text.js";
import {
  archivePath,
  formatMb,
  readUploadArchive,
  type UploadLimits,
  uploadArchiveMaxBytes,
} from "./canvas-archive.js";
import type { SelectedUpload } from "./create-recovery.js";
import { mediaKind } from "./file-kind.js";

export type ImportFile = { path: string; body: Blob };
export function checkPaths(entries: ImportFile[], limits: UploadLimits) {
  const paths = new Set<string>();
  let total = 0;
  const files: ImportFile[] = [];
  for (const entry of entries) {
    const path = archivePath(entry.path);
    if (!path) continue;
    if (Array.from(path).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
      throw new Error("A file name contains a control character.");
    if (paths.has(path)) throw new Error(`Two files resolve to ${path}. Rename one of them.`);
    paths.add(path);
    files.push({ path, body: entry.body });
    total += entry.body.size;
    if (files.length > limits.maxFiles)
      throw new Error(
        `Choose at most ${limits.maxFiles} files. Try selecting just your built folder.`,
      );
    if (entry.body.size > limits.maxFileBytes)
      throw new Error(`${path} exceeds the file limit of ${formatMb(limits.maxFileBytes)}.`);
    if (total > limits.maxCanvasBytes)
      throw new Error(
        `The project exceeds ${formatMb(limits.maxCanvasBytes)}. Choose a smaller folder.`,
      );
  }
  if (!files.length) throw new Error("Choose at least one usable canvas file.");
  return files;
}

export async function expandUpload(upload: SelectedUpload, limits: UploadLimits) {
  const first = upload.files[0];
  if (upload.kind === "zip" && first) {
    if (first.size > uploadArchiveMaxBytes(limits))
      throw new Error(
        "ZIP uploads are limited to " +
          formatMb(uploadArchiveMaxBytes(limits)) +
          ", with " +
          formatMb(limits.maxCanvasBytes) +
          " of expanded canvas files.",
      );
    const entries = readUploadArchive(new Uint8Array(await first.arrayBuffer()), limits);
    return checkPaths(
      entries.map(({ path, bytes }) => ({ path, body: new Blob([bytes]) })),
      limits,
    );
  }
  return checkPaths(
    upload.files.map((body, i) => ({ path: upload.paths[i] ?? body.name, body })),
    limits,
  );
}

// Best-effort static diagnostics. No document parser, network or script execution.
// Bound work independently from the upload limits, including on malformed input.
export function checkLocalReferences(
  path: string,
  text: string,
  paths: Set<string>,
  pathMode: boolean,
  servedPath = path,
) {
  const issues = new Set<string>();
  const byCase = new Map(Array.from(paths, (p) => [p.toLowerCase(), p]));
  const matches = text
    .slice(0, 262144)
    .matchAll(/(?:\b(?:src|href|poster)\s*=\s*["']|url\(\s*["']?)([^"')\s<>]{1,2048})/gi);
  for (const [, value] of matches) {
    if (!value || /^(?:[a-z][\w+.-]*:|\/\/|#|\?)/i.test(value)) continue;
    if (pathMode && value.startsWith("/"))
      issues.add(`${value} starts at the host root. Use a relative path.`);
    else {
      try {
        const url = new URL(
          value,
          `https://canvas.invalid/${servedPath.split("/").map(encodeURIComponent).join("/")}`,
        );
        const target = decodeURIComponent(url.pathname.slice(1)).replace(/(^|\/)$/, "$1index.html");
        if (!paths.has(target)) {
          const exact = byCase.get(target.toLowerCase());
          issues.add(
            exact
              ? `Check capitalization. Found ${exact} instead of ${target}.`
              : `Couldn’t find ${target} referenced by ${path}.`,
          );
        }
      } catch {
        issues.add(`Check the path ${value}.`);
      }
    }
    if (issues.size >= 6) break;
  }
  return Array.from(issues);
}
export function inspectProject(input: ImportFile[], prefix: string) {
  const choices = new Set<string>();
  for (const { path } of input) {
    if (path.endsWith("/index.html")) choices.add(path.slice(0, -10));
    const build = path.match(/^(.+\/)?(?:dist|build|out)\//)?.[0];
    if (build) choices.add(build);
  }
  const files = prefix
    ? input
        .filter((f) => f.path.startsWith(prefix))
        .map((f) => ({ ...f, path: f.path.slice(prefix.length) }))
    : input;
  const html = files.filter((f) => /\.html?$/i.test(f.path));
  const entry =
    html.find((f) => f.path === "index.html") ?? (html.length === 1 ? html[0] : undefined);
  const candidate = standaloneCandidate(files);
  const source = files.some((f) =>
    /(^|\/)(?:package\.json|node_modules\/|vite\.config\.|src\/[^/]+\.(?:jsx|tsx|ts)$)/.test(
      f.path,
    ),
  );
  return {
    choices: Array.from(choices).sort(),
    files,
    entry: entry?.path,
    media: candidate && mediaKind(candidate.path) ? candidate : undefined,
    source,
    total: files.reduce((sum, f) => sum + f.body.size, 0),
  };
}
export async function scanProject(files: ImportFile[], pathMode: boolean) {
  const paths = new Set(files.map((f) => f.path));
  const results = new Set<string>();
  const entry = inspectProject(files, "").entry;
  let remaining = 524288;
  let inspected = 0;
  for (const { path, body } of files) {
    if (!/\.(?:html?|css)$/i.test(path)) continue;
    if (inspected++ >= 16 || remaining <= 0) {
      results.add("Only the first part of this project was checked.");
      break;
    }
    if (!body.text) continue;
    const prefix = body.slice(0, Math.min(remaining, 262144));
    if (prefix.size < body.size) results.add(`Only the first part of ${path} was checked.`);
    remaining -= prefix.size;
    for (const issue of checkLocalReferences(
      path,
      await prefix.text(),
      paths,
      pathMode,
      path === entry ? "index.html" : path,
    ))
      results.add(issue);
    if (results.size >= 6) break;
  }
  return Array.from(results).slice(0, 6);
}
