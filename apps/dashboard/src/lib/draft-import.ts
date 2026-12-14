import { ApiError, api, type DraftView, type StageAction } from "./api.js";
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
  path?: string;
  reused?: number;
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
export const BATCH_BYTES = 2 * 1024 * 1024;
type Update = (progress: ImportProgress) => void;

export async function inspectFiles(files: ImportFile[], signal: AbortSignal, update?: Update) {
  const total = files.reduce((sum, f) => sum + f.body.size, 0);
  let bytes = 0;
  const entries = [];
  for (const { path, body } of files) {
    signal.throwIfAborted();
    let digest: string;
    if (body.size > BATCH_BYTES) {
      const { sha256 } = await import("@noble/hashes/sha2.js");
      const sum = sha256.create();
      for (let pos = 0; pos < body.size; pos += BATCH_BYTES) {
        signal.throwIfAborted();
        const chunk = new Uint8Array(await body.slice(pos, pos + BATCH_BYTES).arrayBuffer());
        signal.throwIfAborted();
        sum.update(chunk);
        update?.({
          phase: "Checking",
          path,
          total,
          count: entries.length,
          bytes: bytes + pos + chunk.length,
        });
      }
      digest = Array.from(sum.digest(), (b) => b.toString(16).padStart(2, "0")).join("");
    } else digest = await hash(await body.arrayBuffer());
    bytes += body.size;
    entries.push({ path, hash: digest, size: body.size, body });
    if (entries.length % 32 === 0)
      update?.({ phase: "Checking", path, total, count: entries.length, bytes });
  }
  const manifest = entries
    .map(({ path, hash, size }) => ({ path, hash, size }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const digest = await hash(new TextEncoder().encode(JSON.stringify(manifest)).buffer);
  return { entries, manifest, digest };
}

type Run = <T>(fn: () => Promise<T>) => Promise<T>;
type Project = Awaited<ReturnType<typeof inspectFiles>>;
interface Options {
  signal: AbortSignal;
  update: Update;
  run: Run;
  // Undefined for legacy instances. A lower raw file cap still requires parts.
  partThreshold?: number;
}

// Only retry idempotent numbered writes. An ambiguous publication or commit
// needs reconciliation, never an unconditional replay.
async function sendPart(
  send: () => Promise<{ acceptedIndex: number }>,
  index: number,
  signal: AbortSignal,
) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const answer = await send();
      if (answer.acceptedIndex !== index)
        throw new Error("Missing part confirmation. Retry to recheck the file.");
      return;
    } catch (error) {
      signal.throwIfAborted();
      if (
        attempt >= 2 ||
        !(error instanceof ApiError) ||
        !(error.code === "network_error" || (error.status ?? 0) >= 500)
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
    }
  }
}

export async function transferProject(
  project: Awaited<ReturnType<typeof inspectFiles>>,
  marker: ImportMarker,
  opts: Options & {
    started: (marker: ImportMarker, uploadId: string) => void;
    expectedHash?: string;
    replacements?: { path: string; hash: string }[];
  },
): Promise<DraftView> {
  const { id } = marker;
  const { run, signal } = opts;
  const { manifest } = project;
  const readAndVerify = async () => {
    const draft = await run(() => api.getDraft(id));
    const present = new Map(draft.files.map((f) => [f.path, f.hash]));
    const mismatch = manifest.find((f) => present.get(f.path) !== f.hash);
    if (mismatch)
      throw new ApiError(
        "draft_changed",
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
  await stageMissing(id, "draft/import", project, uploadId, session.missingHashes, opts);
  signal.throwIfAborted();
  await run(() =>
    api.importDraft(id, {
      action: "commit",
      uploadId,
      expectedHash: opts.expectedHash,
      replacements: opts.replacements,
    }),
  );
  return readAndVerify();
}

// A paused deployment must not silently adopt a later live version as its
// baseline. The publication token is a public version precondition, not a key.
const pendingPublications = new Map<string, string>();
function publicationMarker(key: string, value?: string | null) {
  if (value !== undefined) {
    if (value === null) pendingPublications.delete(key);
    else pendingPublications.set(key, value);
  }
  try {
    if (value === null) sessionStorage.removeItem(key);
    else if (value !== undefined) sessionStorage.setItem(key, value);
    return sessionStorage.getItem(key) ?? pendingPublications.get(key);
  } catch {
    return pendingPublications.get(key);
  }
}
export async function publishProject(
  id: string,
  files: ImportFile[],
  opts: Options,
  actorId: string,
) {
  const { publicationToken } = await opts.run(() => api.getCanvas(id));
  if (publicationToken === undefined) throw new Error("Reload to check the latest live version.");
  const project = await inspectFiles(files, opts.signal, opts.update);
  opts.signal.throwIfAborted();
  const key = `canvas-drop:publish:${actorId}:${id}:${project.digest}`;
  const expectedPublicationToken = publicationMarker(key) ?? publicationToken;
  publicationMarker(key, expectedPublicationToken);
  try {
    const session = await opts.run(() =>
      api.stagePublication(id, {
        action: "begin",
        files: project.manifest,
        expectedPublicationToken,
      }),
    );
    if (!session.uploadId || !session.missingHashes) throw new Error("Missing upload details.");
    await stageMissing(id, "deploy/staged", project, session.uploadId, session.missingHashes, opts);
    opts.signal.throwIfAborted();
    const result = await api.finishPublication(id, session.uploadId);
    publicationMarker(key, null);
    return result;
  } catch (err) {
    // Show an explicit conflict. The next selection is a new publication.
    if (err instanceof ApiError && err.code === "PUBLICATION_CHANGED") publicationMarker(key, null);
    throw err;
  }
}

export async function stageMissing(
  id: string,
  channel: "draft/import" | "deploy/staged",
  project: Project,
  uploadId: string,
  missingHashes: string[],
  opts: Options,
) {
  const { entries, manifest } = project;
  const { signal, run } = opts;
  const control = (op: StageAction) =>
    run(() =>
      channel === "draft/import" ? api.importDraft(id, op) : api.stagePublication(id, op),
    );
  const missing = new Set(missingHashes);
  const total = manifest.reduce((sum, f) => sum + f.size, 0);
  let reused = 0;
  const show = (phase: ImportProgress["phase"], partial = 0, path?: string) => {
    const done = manifest.filter((f) => !missing.has(f.hash));
    opts.update({
      phase,
      total,
      count: done.length,
      bytes: done.reduce((sum, f) => sum + f.size, partial),
      ...(path ? { path } : {}),
      ...(reused ? { reused } : {}),
    });
  };
  show("Uploading");
  const unique = new Map(entries.map((f) => [f.hash, f]));
  let blobs: Array<{ hash: string; base64: string }> = [];
  let bytes = 0;
  const flush = async () => {
    if (!blobs.length) return;
    signal.throwIfAborted();
    const reply = await control({ action: "batch", uploadId, blobs });
    for (const hash of reply.accepted ?? []) missing.delete(hash);
    show("Uploading");
    bytes = 0;
    blobs = [];
  };
  for (const [hash, { body, path }] of unique) {
    if (!missing.has(hash)) continue;
    if (blobs.length >= 128 || bytes + body.size > BATCH_BYTES) await flush();
    signal.throwIfAborted();
    if (opts.partThreshold !== undefined && body.size > opts.partThreshold) {
      await flush();
      const { partBytes, received } = await control({ action: "parts", uploadId, hash });
      if (!partBytes || partBytes < 1 || !received) throw new Error("Cannot check received parts.");
      const known = new Set(received);
      const slice = (index: number) => body.slice(index * partBytes, (index + 1) * partBytes);
      let confirmed = 0;
      for (const index of known) confirmed += slice(index).size;
      reused += confirmed;
      show("Uploading", confirmed, path);
      for (let i = 0; i * partBytes < body.size; i++) {
        if (known.has(i)) continue;
        const part = slice(i);
        await sendPart(
          () => run(() => api.uploadPart(id, channel, uploadId, hash, i, part, signal)),
          i,
          signal,
        );
        confirmed += part.size;
        show("Uploading", confirmed, path);
      }
      signal.throwIfAborted();
      await control({ action: "assemble", uploadId, hash });
      missing.delete(hash);
      show("Uploading");
      continue;
    }
    signal.throwIfAborted();
    blobs.push({ hash, base64: await base64(body) });
    bytes += body.size;
  }
  await flush();
  if (missing.size) throw new Error("Some files are still missing. Retry to recheck the project.");
  signal.throwIfAborted();
  show("Finishing");
}

export interface UploadControls {
  signal: AbortSignal;
  update: Update;
  partThreshold: number;
}

export function uploadOptions(controls: UploadControls): Options {
  return {
    ...controls,
    run: async <T>(fn: () => Promise<T>) => {
      controls.signal.throwIfAborted();
      try {
        return await fn();
      } catch (err) {
        if (!(err instanceof ApiError) || !err.retryAfterSeconds) throw err;
        const delay = err.retryAfterSeconds * 1000;
        await new Promise<void>((resolve, reject) => {
          const stop = () => {
            clearTimeout(timer);
            reject(new Error("Upload paused."));
          };
          const timer = setTimeout(() => {
            controls.signal.removeEventListener("abort", stop);
            resolve();
          }, delay);
          controls.signal.addEventListener("abort", stop, { once: true });
          if (controls.signal.aborted) stop();
        });
        controls.signal.throwIfAborted();
        return fn();
      }
    },
  };
}

type DraftInput = { path: string; file: Blob; expectedHash?: string };
export async function sendDraftSelection(
  id: string,
  files: DraftInput[],
  controls?: UploadControls,
) {
  const paths = new Set<string>();
  for (const { path } of files) {
    if (paths.has(path))
      throw new ApiError(
        "duplicate_path",
        "Two files have the same path. Rename one and try again.",
        path,
      );
    paths.add(path);
  }
  if (!controls) {
    let draft: DraftView | undefined;
    for (const f of files) draft = await sendDraftFile(id, f);
    return draft;
  }
  const project = await inspectFiles(
    files.map((f) => ({ path: f.path, body: f.file })),
    controls.signal,
    controls.update,
  );
  const replacements = files.flatMap((f) =>
    f.expectedHash && f.expectedHash !== "none" ? [{ path: f.path, hash: f.expectedHash }] : [],
  );
  return transferProject(
    project,
    { id, digest: project.digest },
    { ...uploadOptions(controls), started: () => {}, replacements },
  );
}

export async function sendDraftFile(id: string, input: DraftInput, controls?: UploadControls) {
  const { path, file, expectedHash } = input;
  controls?.signal.throwIfAborted();
  if (!controls || file.size <= controls.partThreshold)
    return api.uploadDraftFile(id, path, file, expectedHash);
  const project = await inspectFiles([{ path, body: file }], controls.signal, controls.update);
  return transferProject(
    project,
    { id, digest: project.digest },
    { ...uploadOptions(controls), started: () => {}, expectedHash: expectedHash ?? "none" },
  );
}
