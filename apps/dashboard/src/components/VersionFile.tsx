import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type HistoryFile, type VersionInfo } from "../lib/api.js";

import { binaryView } from "../lib/asset-preview.js";
import { fileLabel, isImage, mediaKind } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import { BinaryAsset } from "./BinaryAsset.js";

import { CodeEditor } from "./CodeEditor.js";
import { FileKindIcon } from "./FileTree.js";
import { MediaPreview } from "./MediaPreview.js";
import { ReadError } from "./ReadError.js";
import { RestoreFile } from "./RestoreFile.js";
import { SegmentedControl } from "./SegmentedControl.js";

export function useSource(
  id: string,
  version: Pick<VersionInfo, "versionId" | "number"> | undefined,
  file: HistoryFile | undefined,
) {
  return useQuery({
    refetchOnReconnect: false,
    queryKey: ["historical-text", id, version?.versionId, file?.path],
    queryFn: async ({ signal }) => {
      if (!version || !file) throw new Error("Missing file");
      const result = await api.versionText(id, version, file.path, signal);
      if (result.versionId !== version.versionId || result.path !== file.path)
        throw new Error("The selected version changed.");
      return result.text ?? null;
    },
    enabled: !!version && file?.preview === "text",
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** One saved file and the way to copy it to the draft. */
export function VersionFile({
  canvasId,
  version,
  path,
  file,
  loading,
  failed,
  canRestore,
  href,
  view,
  onView,
}: {
  canvasId: string;
  version: Pick<VersionInfo, "versionId" | "number">;
  path: string;
  file?: HistoryFile;
  loading: boolean;
  failed: boolean;
  canRestore: boolean;
  /** This file in the dashboard. */
  href: string;
  /** A page can be read as source or shown in the saved site. */
  view?: "page" | "source";
  onView: (view: "page" | "source") => void;
}) {
  const left = useSource(canvasId, version, file);
  const source = left.isError ? null : (left.data ?? null);
  const reading = left.isFetching;
  return (
    <>
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border bg-surface px-4 py-2">
        <div className="min-w-0">
          <h3 className="font-mono text-xs font-medium text-fg [overflow-wrap:anywhere]">{path}</h3>
          <p className="text-xs tabular-nums text-muted">
            {file
              ? `${fileLabel(file)} · ${formatBytes(file.size)}`
              : loading
                ? "Loading file…"
                : failed
                  ? "File list unavailable"
                  : "Not in this version"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {view && (
            <SegmentedControl
              aria-label="Page view"
              size="sm"
              value={view}
              onChange={onView}
              items={[
                { value: "page", label: "Page" },
                { value: "source", label: "Source" },
              ]}
            />
          )}
          {canRestore && file && version.versionId && !left.isError && !left.isFetching && (
            <RestoreFile
              key={file.path}
              canvasId={canvasId}
              version={version}
              file={file}
              source={source}
            />
          )}
        </div>
      </div>
      {view !== "page" &&
        (loading ? (
          <p role="status" className="m-auto p-6 text-sm text-muted">
            Loading file…
          </p>
        ) : !file ? (
          <p role={failed ? undefined : "alert"} className="m-auto p-6 text-sm text-muted">
            {failed
              ? "Couldn’t load the file list. Try again from Files."
              : "This file is not in this version."}
          </p>
        ) : left.isError ? (
          <div className="m-auto p-4">
            <ReadError
              title="Couldn't read the selected file"
              onRetry={() => {
                if (left.isError) void left.refetch();
              }}
            >
              Refresh the version list if your access changed or the version was removed.
            </ReadError>
          </div>
        ) : reading ? (
          <p role="status" className="m-auto p-6 text-sm text-muted">
            Reading the selected file…
          </p>
        ) : (
          <Contents canvasId={canvasId} version={version} file={file} source={source} />
        ))}
      {file && mediaKind(path) && (
        // Keep a link after the player. As the last stop in the dialog, the player
        // would hand Tab back to the start before its own controls get focus.
        <p className="border-t border-border bg-surface px-4 py-2 text-right">
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-8 items-center text-xs font-medium text-accent hover:underline"
          >
            Open in new tab
          </a>
        </p>
      )}
    </>
  );
}

export function Contents({
  canvasId,
  version,
  file,
  source,
}: {
  canvasId: string;
  version: Pick<VersionInfo, "versionId" | "number">;
  file?: HistoryFile;
  source: string | null;
}) {
  if (!file)
    return <p className="m-auto p-4 text-sm text-muted">This file is not in this version.</p>;
  if (source !== null)
    return (
      <div className="min-h-0 flex-1 overflow-hidden">
        <CodeEditor
          key={`${version.versionId}:${file.path}`}
          label={`${version.number === 0 ? "Saved draft" : `Version ${version.number}`} source for ${file.path}`}
          path={file.path}
          value={source}
          readOnly
          onChange={() => {}}
        />
      </div>
    );
  if (mediaKind(file.path) || isImage(file) || binaryView(file.path))
    return (
      <Asset
        key={version.versionId + ":" + file.path}
        canvasId={canvasId}
        version={version}
        file={file}
      />
    );
  return (
    <div className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center text-sm text-muted">
      <FileKindIcon file={file} size={18} />
      <p>
        {file.preview === "oversize"
          ? "This file is larger than 128 KiB, so its text is not shown here."
          : "This file type has no preview here."}{" "}
        Download the ZIP to open it.
      </p>
    </div>
  );
}

/** Bytes load only for the chosen file, from a URL pinned to the version. */
function Asset({
  canvasId,
  version,
  file,
}: {
  canvasId: string;
  version: Pick<VersionInfo, "versionId" | "number">;
  file: HistoryFile;
}) {
  const [attempt, setAttempt] = useState(0);
  const [broken, setBroken] = useState(false);
  const target = useQuery({
    queryKey: ["version-preview", canvasId, version.number, version.versionId, file.path],
    queryFn: async ({ signal }) => {
      const result = await api.versionPreview(
        canvasId,
        version.number,
        version.versionId ?? "",
        file.path,
        signal,
      );
      if (
        result.versionId !== version.versionId ||
        result.path !== file.path ||
        result.kind !== (binaryView(file.path) ? "document" : "media")
      )
        throw Error("Version changed");
      return result;
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const retry = async () => {
    if ((await target.refetch()).isSuccess) {
      setBroken(false);
      setAttempt((n) => n + 1);
    }
  };
  if (target.isError || broken)
    return (
      <div className="m-auto p-4">
        <ReadError title="This preview is unavailable" onRetry={() => void retry()}>
          Check your access and refresh version history.
        </ReadError>
      </div>
    );
  if (!target.data)
    return (
      <p className="m-auto p-4 text-sm text-muted" role="status">
        Opening preview…
      </p>
    );
  return (
    <div className="flex min-h-0 flex-1 overflow-auto bg-surface-sunken p-4">
      <div className="m-auto w-full max-w-7xl">
        {binaryView(file.path) ? (
          <BinaryAsset src={target.data.src} path={file.path} size={file.size} />
        ) : mediaKind(file.path) ? (
          <MediaPreview
            key={attempt}
            expanded
            path={file.path}
            src={target.data.src}
            onFailure={() => void target.refetch()}
            onRetry={() => void retry()}
          />
        ) : (
          <img
            key={attempt}
            src={target.data.src}
            alt={file.path}
            onError={() => setBroken(true)}
            className="mx-auto max-h-[72dvh] max-w-full rounded-md object-contain"
          />
        )}
      </div>
    </div>
  );
}
