import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type DraftFile, type DraftView } from "../lib/api.js";
import { draftAssetUrl, isEditableFile } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import { changedLines } from "../lib/history-diff.js";
import { imageFile } from "./Gallery.js";

type Change = NonNullable<DraftView["changes"]>[number];
type Props = {
  id: string;
  change: Change;
  file?: DraftFile;
  liveId: string | null;
  jump?: (path: string, line?: number) => void;
};
const labels = { added: "Added", modified: "Changed", deleted: "Removed" };
const small = (f: DraftFile) => isEditableFile(f) && f.size <= 128 * 1024;
async function compare(
  { id, change: { path, kind }, file, liveId }: Props,
  signal: AbortSignal,
  qc: QueryClient,
) {
  let before: DraftFile | undefined;
  let version = 0;
  if (kind !== "added") {
    const manifest = await qc.fetchQuery({
      queryKey: ["review-manifest", id, liveId],
      queryFn: () => api.getPublishedFiles(id),
      staleTime: 15000,
      gcTime: 30000,
      retry: false,
    });
    before = manifest.files.find((f) => f.path === path);
    if (!before?.hash || !manifest.version || manifest.versionId !== liveId || !liveId)
      throw Error();
    version = manifest.version;
  }
  if (kind !== "deleted" && !file?.hash) throw Error();
  if ((!before || small(before)) && (!file || small(file))) {
    const [a, b] = await Promise.all([
      before
        ? api
            .versionText(id, { number: version, versionId: liveId ?? "" }, path, signal)
            .then((r) => (r.versionId === liveId ? r.text : undefined))
        : "",
      file ? api.getDraftFile(id, path, signal, file.hash) : "",
    ]);
    if (a !== undefined)
      return {
        before,
        lines: changedLines(a, b)?.filter(
          (l) =>
            !((kind === "added" && l.symbol === "-") || (kind === "deleted" && l.symbol === "+")),
        ),
      };
  }
  return { before, lines: undefined };
}
function Detail(props: Props) {
  const {
    file,
    id,
    change: { path },
    liveId,
    jump,
  } = props;
  const qc = useQueryClient();
  const { data, isError } = useQuery({
    queryKey: ["review-lines", id, liveId, file?.hash, path],
    queryFn: ({ signal }) => compare(props, signal, qc),
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  if (isError)
    return (
      <p role="status">Couldn't compare these files. Refresh the review to check for changes.</p>
    );
  if (!data) return <p role="status">Comparing…</p>;
  const { before, lines } = data;
  const item = file ?? before,
    picture = item && imageFile(item);
  return (
    <div className="space-y-2 pb-2">
      <div className="flex items-start gap-2">
        {before && (
          <div className="min-w-0 flex-1 text-muted">
            Live · {formatBytes(before.size)}
            {picture && before.size <= 2 * 1024 * 1024 && (
              <img
                className="h-24 w-full object-contain"
                src={`/api/canvases/${id}/published-image?path=${encodeURIComponent(path)}&hash=${before.hash}`}
                alt="Live version"
              />
            )}
          </div>
        )}
        {file && (
          <div className="min-w-0 flex-1 text-muted">
            Draft · {formatBytes(file.size)}
            {picture && file.size <= 2 * 1024 * 1024 && (
              <img
                className="h-24 w-full object-contain"
                src={draftAssetUrl(id, file, 0)}
                alt="Draft version"
              />
            )}
          </div>
        )}
        {file && jump && (
          <button
            type="button"
            className="font-medium text-accent hover:underline"
            onClick={() => jump(path)}
          >
            Open file
          </button>
        )}
      </div>
      {lines?.length ? (
        <div className="rounded bg-surface-sunken font-mono">
          {lines.slice(0, 200).map((l) => {
            const key = l.symbol + l.number;
            return (
              <div
                key={key}
                className={`flex gap-2 px-2 py-0.5 ${l.symbol === "+" ? "text-fg bg-accent-subtle" : "text-danger"}`}
              >
                {l.symbol === "+" && jump ? (
                  <button
                    className="shrink-0 self-start underline"
                    type="button"
                    aria-label={`Open line ${l.number}`}
                    onClick={() => jump(path, l.number)}
                  >
                    {key}
                  </button>
                ) : (
                  <span className="shrink-0">{key}</span>
                )}
                <code className="break-all whitespace-pre-wrap">{l.value}</code>
              </div>
            );
          })}
          {lines.length > 200 && <p>Showing the first 200 changed lines.</p>}
        </div>
      ) : (
        !picture && (
          <p className="text-muted">
            No inline diff for this file. Check the original before publishing.
          </p>
        )
      )}
    </div>
  );
}
export function ReviewChange(props: Props) {
  const { change } = props,
    [expanded, setExpanded] = useState(false);
  return (
    <li className="px-3 text-xs">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-start justify-between gap-3 py-2 text-left hover:text-accent"
      >
        <code className="min-w-0 break-all">{change.path}</code>
        <span className="shrink-0 text-muted">
          <span>{labels[change.kind]}</span> <span aria-hidden>{expanded ? "−" : "+"}</span>
        </span>
      </button>
      {expanded && <Detail {...props} />}
    </li>
  );
}
