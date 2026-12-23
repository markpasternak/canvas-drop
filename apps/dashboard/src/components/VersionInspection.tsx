import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { api, type HistoryFile, type VersionInfo } from "../lib/api.js";
import { mediaKind } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import { changedLines, compareHistory } from "../lib/history-diff.js";
import { Button } from "./Button.js";
import { CodeEditor } from "./CodeEditor.js";
import { NativeSelect } from "./NativeSelect.js";
import { ReadError } from "./ReadError.js";
import { RestoreFile } from "./RestoreFile.js";

function useVersionSource(
  id: string,
  version: VersionInfo | undefined,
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
/** Viewing a release never writes. A separate confirmation restores a single file. */
export function VersionInspection({
  canvasId,
  version,
  current,
  canRestore,
  onPlay,
  onClose,
}: {
  canvasId: string;
  version: VersionInfo;
  current?: VersionInfo;
  canRestore?: boolean;
  onPlay: (path: string) => void;
  onClose: () => void;
}) {
  const fileSelectId = useId();
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    section.current?.focus();
    return () => {
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);
  const [path, setPath] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  const manifest = async (v: VersionInfo | undefined, signal: AbortSignal) => {
    if (!v?.versionId) throw new Error("Reload version history to verify this release.");
    const result = await api.versionManifest(canvasId, v, signal);
    if (result.versionId !== v.versionId) throw new Error("The selected version changed.");
    return result.files;
  };
  const old = useQuery({
    queryKey: ["version-inspection", canvasId, version.versionId],
    queryFn: ({ signal }) => manifest(version, signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const live = useQuery({
    queryKey: ["version-inspection", canvasId, current?.versionId],
    queryFn: ({ signal }) => manifest(current, signal),
    enabled: compare && !!current && current.versionId !== version.versionId,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const changes = useMemo(
    () => (old.data && live.data ? compareHistory(old.data, live.data) : []),
    [old.data, live.data],
  );
  const selected = path;
  const file = old.data?.find((f) => f.path === selected);
  const currentFile =
    compare && !live.isError ? live.data?.find((f) => f.path === selected) : undefined;
  const left = useVersionSource(canvasId, version, file);
  const right = useVersionSource(canvasId, current, currentFile);
  const source = left.isError ? null : (left.data ?? null);
  const currentSource = right.isError ? null : (right.data ?? null);
  const lines = useMemo(
    () =>
      source !== null && currentSource !== null ? changedLines(source, currentSource) : undefined,
    [source, currentSource],
  );
  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label={`Inspect version ${version.number}`}
      className="min-w-0 space-y-4 border-y border-border py-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-h2 text-fg">Inspect v{version.number}</h2>
          <p className="mt-1 text-sm text-muted">
            While you inspect, your working draft and current version stay unchanged.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={onClose}>
          Close inspection
        </Button>
      </div>
      {old.isPending && (
        <p role="status" className="text-sm text-muted">
          Loading protected version files…
        </p>
      )}
      {old.isError && (
        <ReadError title="Couldn't inspect this version" onRetry={() => void old.refetch()}>
          {old.error.message} You can also download the ZIP.
        </ReadError>
      )}
      {old.data && !old.isError && (
        <>
          <div className="flex flex-wrap items-end gap-4">
            <label htmlFor={fileSelectId} className="min-w-0 flex-1 basis-56 space-y-1 text-sm">
              <span className="block text-muted">File in this version</span>
              <NativeSelect
                id={fileSelectId}
                aria-label="Version file"
                wrapperClassName="w-full"
                value={selected ?? ""}
                onChange={(event) => setPath(event.target.value || null)}
                className="min-h-11"
              >
                <option value="">Choose a file to read</option>
                {(compare && !live.isError && live.data ? changes : old.data).map((file) => (
                  <option key={file.path} value={file.path}>
                    {file.path}
                    {"kind" in file ? ` · ${file.kind}` : ""}
                  </option>
                ))}
              </NativeSelect>
            </label>
            {current && current.number !== version.number && (
              <Button
                variant="secondary"
                onClick={() => {
                  if (!file) setPath(null);
                  setCompare(!compare);
                }}
                aria-pressed={compare}
              >
                {compare ? "Hide comparison" : `Compare with current v${current.number}`}
              </Button>
            )}
          </div>
          {file && mediaKind(file.path) && (
            <Button variant="secondary" onClick={() => onPlay(file.path)}>
              Play recording
            </Button>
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
          {compare && live.isPending && (
            <p role="status" className="text-sm text-muted">
              Loading current version for comparison…
            </p>
          )}
          {compare && live.isError && (
            <ReadError
              title="Couldn't load the current version"
              onRetry={() => void live.refetch()}
            >
              {live.error.message}
            </ReadError>
          )}
          {compare && !live.isError && live.data && (
            <p role="status" className="text-sm text-muted">
              From v{version.number} to current v{current?.number}:{" "}
              {changes.filter((file) => file.kind === "added").length} added,{" "}
              {changes.filter((file) => file.kind === "changed").length} changed,{" "}
              {changes.filter((file) => file.kind === "removed").length} removed,{" "}
              {changes.filter((file) => file.kind === "unchanged").length} unchanged.
            </p>
          )}
          {selected && (left.isFetching || right.isFetching) && (
            <p role="status">Reading the selected file…</p>
          )}
          {selected && (left.isError || right.isError) && (
            <ReadError
              title="Couldn't read the selected file"
              onRetry={() => {
                if (left.isError) void left.refetch();
                if (right.isError) void right.refetch();
              }}
            >
              Refresh the version list if access changed or the release was removed.
            </ReadError>
          )}
          {compare && lines === null && (
            <p>No inline diff for this many changes. Review the full source below.</p>
          )}
          {compare && lines && lines.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">Changed lines</h3>
              <p className="text-xs text-muted">
                Minus shows the selected version. Plus shows the current file.
              </p>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">
                {lines.map((line) => (
                  <span
                    key={line.symbol + line.number}
                    className={line.symbol === "+" ? "text-success" : "text-danger"}
                  >
                    {line.symbol} {line.number} {line.value}
                    {"\n"}
                  </span>
                ))}
              </pre>
              <details>
                <summary className="cursor-pointer text-sm">Plain text changes</summary>
                <pre className="whitespace-pre-wrap break-all text-xs">
                  {lines
                    .map(
                      (line) =>
                        `${line.symbol === "+" ? "Added" : "Removed"} line ${line.number}  ${line.value}`,
                    )
                    .join("\n")}
                </pre>
              </details>
            </div>
          )}
          {selected && !left.isFetching && !right.isFetching && !left.isError && !right.isError && (
            <div
              className={`grid min-w-0 gap-4 ${compare && !live.isError && live.data ? "xl:grid-cols-2" : ""}`}
            >
              <div className="min-w-0">
                <h3 className="mb-2 text-sm font-medium">
                  v{version.number} · {file ? formatBytes(file.size) : "File absent"}
                </h3>
                <div className="h-80 min-w-0 overflow-hidden rounded-lg border border-border">
                  {source !== null && selected ? (
                    <CodeEditor
                      key={`${version.versionId}:${selected}`}
                      label={`Version ${version.number} source for ${selected}`}
                      path={selected}
                      value={source}
                      readOnly
                      onChange={() => {}}
                    />
                  ) : (
                    <p className="p-4 text-sm text-muted">
                      {file
                        ? mediaKind(file.path)
                          ? "Choose Play recording to watch or listen to this version."
                          : "This file is binary, has invalid text or exceeds 128 KiB. Download the ZIP to inspect it locally."
                        : "This file is not in this version."}
                    </p>
                  )}
                </div>
              </div>
              {compare && !live.isError && live.data && (
                <div className="min-w-0">
                  <h3 className="mb-2 text-sm font-medium">
                    Current v{current?.number} ·{" "}
                    {currentFile ? formatBytes(currentFile.size) : "File absent"}
                  </h3>
                  <div className="h-80 min-w-0 overflow-hidden rounded-lg border border-border">
                    {currentSource !== null && selected ? (
                      <CodeEditor
                        key={`current:${current?.versionId}:${selected}`}
                        label={`Current version ${current?.number} source for ${selected}`}
                        path={selected}
                        value={currentSource}
                        readOnly
                        onChange={() => {}}
                      />
                    ) : (
                      <p className="p-4 text-sm text-muted">
                        {currentFile
                          ? "Download the ZIP to inspect this binary or large file locally."
                          : "This file is not in the current version."}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
