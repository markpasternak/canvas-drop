import { useEffect, useRef, useState } from "react";
import { ApiError } from "../lib/api.js";
import { BATCH_BYTES, type ImportProgress, type UploadControls } from "../lib/draft-import.js";
import { formatBytes } from "../lib/format.js";
import { useMe } from "../lib/queries.js";
import { Button } from "./Button.js";

export type RunTransfer = <T>(
  files: Blob[],
  send: (controls?: UploadControls) => Promise<T>,
  mode?: "draft",
) => Promise<T>;

export function useFileTransfer() {
  const { data: me } = useMe();
  const controller = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const run: RunTransfer = async (files, send, mode) => {
    if (controller.current) throw new ApiError("busy", "A file transfer is already in progress.");
    const cap = me?.resumableUploads;
    const threshold = Math.min(BATCH_BYTES, me?.deployLimits?.maxFileBytes ?? BATCH_BYTES);
    const batch = mode === "draft" && me?.draftImports && files.length > 1;
    const large = files.some((f) => f.size > threshold);
    // Older servers advertised draftImports before they understood per-path
    // replacements. The resumable release introduced both capabilities together.
    if (!cap || !globalThis.crypto?.subtle || (!large && !batch)) return send();
    if (files.some((f) => f.size > cap.maxFileBytes))
      throw new ApiError("large_file", `Choose files up to ${formatBytes(cap.maxFileBytes)} each.`);
    const current = new AbortController();
    controller.current = current;
    const { signal } = current;
    try {
      return await send({ signal, update: setProgress, partThreshold: threshold });
    } catch (err) {
      if (signal.aborted)
        throw new ApiError("paused", "Upload paused. Select the same files again to resume.");
      throw err;
    } finally {
      controller.current = null;
      setProgress(null);
    }
  };
  return { run, progress, pause: () => controller.current?.abort() };
}

export function TransferStatus({
  progress,
  pause,
}: {
  progress: ImportProgress;
  pause: () => void;
}) {
  const pct = progress.total ? Math.floor((100 * progress.bytes) / progress.total) : 0;
  return (
    <section aria-label="File transfer" className="space-y-2 min-w-0">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="min-w-0 flex-1 text-sm">
          <p className="truncate font-medium" title={progress.path}>
            {progress.phase} {progress.path}
          </p>
          <p className="text-xs text-muted tabular-nums">
            {formatBytes(progress.bytes)} of {formatBytes(progress.total)}
            {progress.count
              ? ` · ${progress.count}${progress.count === 1 ? " file" : " files"}`
              : ""}
            {progress.retryAt && (
              <span role="status">
                {" "}
                · Upload resumes at {new Date(progress.retryAt).toLocaleTimeString()}
              </span>
            )}
            {progress.reused ? ` · ${formatBytes(progress.reused)} resumed` : ""}
          </p>
        </div>
        {progress.phase !== "Finishing" && (
          <Button size="sm" variant="secondary" onClick={pause}>
            Pause upload
          </Button>
        )}
      </div>
      <progress
        className="w-full h-1.5 accent-accent"
        aria-label={progress.phase}
        max={100}
        value={pct}
      />
    </section>
  );
}
