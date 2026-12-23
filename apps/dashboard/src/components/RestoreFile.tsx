import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api, type HistoryFile, type VersionInfo } from "../lib/api.js";
import { isEditableFile } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import { changedLines } from "../lib/history-diff.js";
import { keys } from "../lib/queries.js";
import { Button } from "./Button.js";
import { Dialog } from "./Dialog.js";
import { useToast } from "./Toast.js";

export function RestoreFile({
  canvasId,
  version,
  file,
  source,
  label = "Restore this file to draft",
}: {
  label?: string;
  canvasId: string;
  version: Pick<VersionInfo, "number" | "versionId">;
  file: HistoryFile;
  source: string | null;
}) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const review = useQuery({
    queryKey: ["review-restore", canvasId, version.versionId, file.path],
    queryFn: async ({ signal }) => {
      const draft = await api.getDraft(canvasId);
      const found = draft.files.find((f) => f.path === file.path);
      if (!found) return null;
      if (!found.hash) throw new Error("Missing draft precondition");
      const text =
        source !== null &&
        found.mime &&
        found.size <= 128 * 1024 &&
        isEditableFile(found) &&
        found.hash !== file.hash
          ? await api.getDraftFile(canvasId, file.path, signal, found.hash)
          : null;
      return {
        hash: found.hash,
        size: found.size,
        text,
        changes: text !== null && source !== null ? changedLines(text, source) : null,
      };
    },
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const current = review.data;
  const save = useMutation({
    mutationFn: async (hash: string) =>
      api.restoreDraftFile(canvasId, version.number, version.versionId ?? "", file.path, hash),
    onSettled: () => {
      // A transport failure can follow a committed write. Never reopen the editor
      // with the prior source and a newer hash, even after an ambiguous response.
      qc.removeQueries({ queryKey: keys.draftFile(canvasId, file.path) });
      qc.removeQueries({ queryKey: keys.draft(canvasId) });
      void qc.invalidateQueries({ queryKey: ["compare-draft", canvasId] });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.versions(canvasId) });
      toast("File restored to draft. Live version unchanged.");
      setOpen(false);
    },
  });
  const error = save.error;
  const limitError =
    error instanceof ApiError &&
    ["FILE_TOO_LARGE", "TOO_MANY_FILES", "CANVAS_TOO_LARGE"].includes(error.code);
  const canSave = review.isSuccess && !review.isFetching && !error && current?.hash !== file.hash;
  return (
    <div className="space-y-2">
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          save.reset();
          setOpen(true);
        }}
      >
        {label}
      </Button>
      {open && (
        <Dialog
          open
          title="Review file restore"
          dismissable={!save.isPending}
          onClose={() => setOpen(false)}
        >
          <div className="space-y-4 text-sm">
            <p className="break-all font-mono">{file.path}</p>
            {review.isFetching ? (
              <p role="status">Reading the saved draft…</p>
            ) : review.isError ? (
              <p role="alert">Couldn’t read this draft. Check your access and retry.</p>
            ) : (
              <>
                <p>
                  {current?.hash === file.hash
                    ? "The draft already has this file."
                    : current
                      ? `Replace the saved draft file (${formatBytes(current.size)})`
                      : "Add this missing file"}
                  {current?.hash !== file.hash &&
                    ` with the copy from v${version.number} (${formatBytes(file.size)}).`}
                </p>
                {current && (
                  <p className="font-mono text-xs">
                    Draft {current.hash.slice(0, 12)} → v{version.number} {file.hash.slice(0, 12)}
                  </p>
                )}
                {current?.changes?.length ? (
                  <div>
                    <h3 className="font-semibold">Changes to the saved draft</h3>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-surface-sunken p-3 text-xs">
                      {current.changes
                        .map(
                          (line) =>
                            `${line.symbol === "-" ? "Remove" : "Add"} line ${line.number}  ${line.value}`,
                        )
                        .join("\n")}
                    </pre>
                  </div>
                ) : null}
                {current?.text != null && (
                  <details>
                    <summary className="cursor-pointer">Review saved draft file</summary>
                    <pre className="whitespace-pre-wrap break-all text-xs">{current.text}</pre>
                  </details>
                )}
                {source !== null && (
                  <details open={current?.text == null}>
                    <summary className="cursor-pointer">
                      Review replacement from v{version.number}
                    </summary>
                    <pre className="whitespace-pre-wrap break-all text-xs">{source}</pre>
                  </details>
                )}
                <p>
                  Other draft edits, the live link, KV records and uploads stay as they are. Publish
                  separately to change what visitors see.
                </p>
              </>
            )}
            {error && (
              <p role="alert">
                {limitError
                  ? error.message
                  : error instanceof ApiError && error.code === "DRAFT_CONFLICT"
                    ? "Someone changed this file. Check the latest draft before restoring."
                    : error instanceof ApiError &&
                        (error.status === 404 || error.code === "VERSION_UNAVAILABLE")
                      ? "The release or your edit access is no longer available. Reload version history."
                      : error instanceof ApiError && error.code === "DRAFT_BUSY"
                        ? "The draft is changing. Check it again before restoring."
                        : "Couldn’t confirm the restore. Check the latest draft before trying again."}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={save.isPending}
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              {limitError ? null : error || review.isError ? (
                <Button
                  size="sm"
                  disabled={review.isFetching}
                  onClick={() => {
                    save.reset();
                    void review.refetch();
                  }}
                >
                  Check latest draft
                </Button>
              ) : (
                <Button
                  size="sm"
                  loading={save.isPending}
                  disabled={!canSave || save.isPending}
                  onClick={() => save.mutate(current?.hash ?? "none")}
                >
                  Restore file
                </Button>
              )}
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
