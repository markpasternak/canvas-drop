import { api, type DraftView } from "./api.js";
import type { ImportFile } from "./project-inspection.js";

export interface ImportMarker {
  id: string;
  digest: string;
  revision?: number;
}
export interface ImportProgress {
  phase: "Checking" | "Uploading" | "Finishing";
  count: number;
  bytes: number;
  total: number;
}
const key = (actor: string) => `canvas-drop:import:${actor}`;

// One tab and account only. The marker has no file names, content, credentials,
// upload handles or audience. Re-selecting a matching project is mandatory.
export function readMarker(actor?: string): ImportMarker | null {
  try {
    if (!actor) return null;
    const value = JSON.parse(sessionStorage.getItem(key(actor)) ?? "null");
    return typeof value?.id === "string" &&
      /^[a-z0-9-]+$/i.test(value.id) &&
      /^[a-f0-9]{64}$/.test(value.digest) &&
      (value.revision === undefined || Number.isSafeInteger(value.revision))
      ? value
      : null;
  } catch {
    return null;
  }
}
export function saveMarker(actor: string | undefined, value: ImportMarker | null) {
  try {
    if (!actor) return;
    if (value)
      sessionStorage.setItem(
        key(actor),
        JSON.stringify({ id: value.id, digest: value.digest, revision: value.revision }),
      );
    else sessionStorage.removeItem(key(actor));
  } catch {
    /* Storage disabled. Same-page retries still work. */
  }
}
async function hash(data: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
async function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(blob);
  });
}
export async function inspectFiles(files: ImportFile[], signal: AbortSignal) {
  const entries = [];
  for (const { path, body } of files) {
    signal.throwIfAborted();
    entries.push({ path, hash: await hash(await body.arrayBuffer()), size: body.size, body });
  }
  const manifest = entries
    .map(({ path, hash, size }) => ({ path, hash, size }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const digest = await hash(new TextEncoder().encode(JSON.stringify(manifest)).buffer);
  return { entries, manifest, digest };
}

export async function transferProject(
  project: Awaited<ReturnType<typeof inspectFiles>>,
  marker: ImportMarker,
  opts: {
    signal: AbortSignal;
    run: <T>(fn: () => Promise<T>) => Promise<T>;
    started: (marker: ImportMarker, uploadId: string) => void;
    update: (progress: ImportProgress) => void;
  },
): Promise<DraftView> {
  const { id } = marker;
  const { run, signal } = opts;
  const { entries, manifest } = project;
  const readAndVerify = async () => {
    const draft = await run(() => api.getDraft(id));
    const present = new Map(draft.files.map((f) => [f.path, f.hash]));
    const mismatch = manifest.find((f) => present.get(f.path) !== f.hash);
    if (mismatch)
      throw new Error(
        `The saved draft changed at ${mismatch.path}. Open the draft and compare before making further changes.`,
      );
    return draft;
  };
  const session = await run(() => api.importDraft(id, { action: "begin", files: manifest }));
  if (!session.uploadId || !session.missingHashes || session.revision === undefined)
    throw new Error("Missing draft import details.");
  const { uploadId, revision } = session;
  if (marker.revision !== undefined && marker.revision !== revision) return readAndVerify();
  opts.started({ ...marker, revision }, uploadId);
  const missing = new Set(session.missingHashes);
  const total = manifest.reduce((sum, f) => sum + f.size, 0);
  const show = (phase: ImportProgress["phase"]) => {
    const done = manifest.filter((f) => !missing.has(f.hash));
    opts.update({
      phase,
      total,
      count: done.length,
      bytes: done.reduce((sum, f) => sum + f.size, 0),
    });
  };
  show("Uploading");
  const unique = new Map(entries.map((f) => [f.hash, f.body]));
  let blobs: Array<{ hash: string; base64: string }> = [];
  let bytes = 0;
  const flush = async () => {
    if (!blobs.length) return;
    const reply = await run(() => api.importDraft(id, { action: "batch", uploadId, blobs }));
    for (const hash of reply.accepted ?? []) missing.delete(hash);
    show("Uploading");
    bytes = 0;
    blobs = [];
  };
  for (const [hash, body] of unique) {
    if (!missing.has(hash)) continue;
    if (blobs.length >= 128 || bytes + body.size > 2 * 1024 * 1024) await flush();
    signal.throwIfAborted();
    blobs.push({ hash, base64: await base64(body) });
    bytes += body.size;
  }
  await flush();
  if (missing.size) throw new Error("Some files are still missing. Retry to recheck the project.");
  signal.throwIfAborted();
  show("Finishing");
  await run(() => api.importDraft(id, { action: "commit", uploadId }));
  return readAndVerify();
}
