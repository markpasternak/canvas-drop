import type { UploadLimits } from "./canvas-archive.js";
import type { ImportFile } from "./project-inspection.js";

export type Job = { kind: "hash"; file: Blob } | { kind: "zip"; file: Blob; limits: UploadLimits };
export type Reply =
  | { kind: "progress"; bytes: number }
  | { kind: "hash"; digest: string }
  | { kind: "zip"; files: ImportFile[] }
  | { kind: "error"; message: string };

export function prepareFile(
  job: Extract<Job, { kind: "hash" }>,
  signal: AbortSignal,
  progress: (bytes: number) => void,
): Promise<string>;
export function prepareFile(
  job: Extract<Job, { kind: "zip" }>,
  signal: AbortSignal,
): Promise<ImportFile[]>;
export async function prepareFile(
  job: Job,
  signal: AbortSignal,
  progress?: (bytes: number) => void,
) {
  signal.throwIfAborted();
  const fallback = async () => {
    const { processFile } = await import("./prepare-file-task.js");
    signal.throwIfAborted();
    const result = await processFile(job, (bytes) => progress?.(bytes), signal);
    signal.throwIfAborted();
    return result.kind === "hash" ? result.digest : result.files;
  };
  if (typeof Worker === "undefined") return fallback();
  let worker: Worker;
  try {
    worker = new Worker(new URL("./prepare-file.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return fallback();
  }
  // Structured clone sends a Blob reference, not a second file-sized buffer.
  // Termination interrupts synchronous inflate even while the worker is busy.
  try {
    return await new Promise<string | ImportFile[]>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      const done = () => signal.removeEventListener("abort", abort);
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (data.kind === "progress") {
          progress?.(data.bytes);
          return;
        }
        done();
        if (data.kind === "error") reject(new Error(data.message));
        else if (data.kind !== job.kind) reject(new Error("Unexpected file preparation result."));
        else resolve(data.kind === "hash" ? data.digest : data.files);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        done();
        reject(new Error("File preparation failed. Retry or select a smaller file."));
      };
      worker.onmessageerror = () => {
        done();
        reject(new Error("Could not read the file."));
      };
      try {
        worker.postMessage(job);
      } catch (error) {
        done();
        reject(error);
      }
    });
  } finally {
    worker.terminate();
  }
}
