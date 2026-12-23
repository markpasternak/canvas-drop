import { ArrowsLeftRight, CaretLeft, CaretRight } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, type HistoryFile, type RootEntry, type VersionInfo } from "../lib/api.js";
import { binaryView, textView } from "../lib/asset-preview.js";
import { isImage, mediaKind } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import { compareHistory } from "../lib/history-diff.js";
import { useMediaQuery } from "../lib/use-media-query.js";
import { useModalLayer } from "../lib/use-modal-layer.js";
import { Button } from "./Button.js";
import { FileTree } from "./FileTree.js";
import { NativeSelect } from "./NativeSelect.js";
import { RestoreFile } from "./RestoreFile.js";
import { SearchInput } from "./SearchInput.js";
import { Contents, useSource } from "./VersionFile.js";

const RecordingCompare = lazy(() => import("./RecordingCompare.js"));
const DocumentCompare = lazy(() => import("./DocumentCompare.js"));
const BinaryCompare = lazy(() => import("./BinaryCompare.js"));
const PageCompare = lazy(() => import("./PageCompare.js"));
const ImageCompare = lazy(() => import("./ImageCompare.js"));
const SourceDiff = lazy(() => import("./SourceDiff.js"));

type Props = {
  id: string;
  versions: VersionInfo[];
  from: string;
  to: string;
  path?: string;
  rowKey?: string;
  change: (from: string, to: string, path?: string, rowKey?: string) => void;
  canRestore: boolean;
  onClose: () => void;
};
export type Side = {
  versionId: string;
  number: number;
  entry: RootEntry;
  files: HistoryFile[];
  label: string;
};
export type Change = ReturnType<typeof compareHistory<HistoryFile>>[number];
const draft = (ref: string) => /^draft(-\d+)?$/.test(ref);
const label = (v: VersionInfo) => "v" + v.number + (v.current ? " · Current" : "");
function useSide(id: string, versions: VersionInfo[], ref: string) {
  const v = versions.find((v) => v.versionId === ref && v.status === "ready");
  const result = useQuery({
    queryKey: [draft(ref) ? "compare-draft" : "compare-version", id, ref],
    queryFn: async ({ signal }) => {
      if (draft(ref)) {
        const d = await api.inspectSavedDraft(id, ref, signal);
        if (ref !== "draft" && ref !== d.versionId) throw Error();
        return d;
      }
      if (!v) throw Error();
      const r = await api.versionManifest(id, v, signal);
      if (r.versionId !== ref) throw Error();
      return r;
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const data = result.isError ? undefined : result.data;
  const side: Side | undefined =
    data && v
      ? { versionId: ref, number: v.number, entry: v.entry, files: data.files, label: label(v) }
      : data && draft(ref) && "entry" in data
        ? {
            versionId: data.versionId,
            number: 0,
            entry: data.entry as RootEntry,
            files: data.files,
            label: "Saved draft",
          }
        : undefined;
  return { side, failed: result.isError || (!v && !draft(ref)), retry: result.refetch };
}
const status = {
  changed: "Changed",
  added: "Added",
  removed: "Removed",
  unchanged: "Unchanged",
  renamed: "Renamed",
};
export function CompareWorkspace({
  id,
  versions,
  from,
  to,
  path,
  rowKey,
  change,
  canRestore,
  onClose,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  useModalLayer({ open: true, panelRef, onClose });
  const a = useSide(id, versions, from),
    b = useSide(id, versions, to);
  const left = a.side,
    right = b.side;
  const [unchanged, setUnchanged] = useState(false);
  const [find, setFind] = useState("");
  const wide = useMediaQuery("(min-width: 64rem)");
  const canShowPage = [left, right].every(
    (v) => v?.entry?.reason === "single" || v?.entry?.reason === "index",
  );
  const [list, setList] = useState(!path);
  const files = useMemo(
    () => (left?.files && right?.files ? compareHistory(left.files, right.files) : []),
    [left?.files, right?.files],
  );
  const selected = files.find(
    (f) => f.path === path || (f.kind === "renamed" && f.before?.path === path),
  );
  const counts = (kind: Change["kind"]) => files.filter((f) => f.kind === kind).length;
  const visible = files.filter(
    (f) =>
      (unchanged || f.kind !== "unchanged") &&
      [f.path, f.before?.path].some((p) => p?.toLowerCase().includes(find.trim().toLowerCase())),
  );
  const changed = visible.filter((f) => f.kind !== "unchanged");
  const invalid = from === to || (draft(from) && draft(to));
  useEffect(() => {
    if (!invalid && left && right && (from === "draft" || to === "draft"))
      change(left.versionId, right.versionId, path, rowKey);
  }, [invalid, left, right, from, to, path, change, rowKey]);
  function choose(next: string) {
    change(left?.versionId ?? from, right?.versionId ?? to, next);
    setList(false);
    requestAnimationFrame(() => main.current?.focus());
  }
  const i = changed.findIndex((f) => f.path === selected?.path);
  function step(direction: number) {
    const next =
      changed[
        ((i < 0 ? (direction < 0 ? 0 : -1) : i) + direction + changed.length) % changed.length
      ];
    if (next) choose(next.path);
  }
  const picker = (first: boolean) => {
    const value = first ? from : to,
      other = first ? to : from;
    return (
      <NativeSelect
        aria-label={first ? "From version" : "To version"}
        wrapperClassName="w-auto min-w-0"
        controlSize="sm"
        value={draft(value) ? "draft" : value}
        onChange={(e) => {
          const v = e.target.value;
          change(first ? v : other, first ? other : v);
          setList(true);
        }}
      >
        {!draft(value) && !versions.some((v) => v.versionId === value) && (
          <option value={value}>Unavailable</option>
        )}
        {versions
          .filter((v) => v.versionId && v.status === "ready")
          .map((v) => (
            <option key={v.versionId} value={v.versionId} disabled={v.versionId === other}>
              {label(v)}
            </option>
          ))}
        <option value="draft" disabled={draft(other)}>
          Saved draft
        </option>
      </NativeSelect>
    );
  };
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      aria-label="Compare versions"
      ref={panelRef}
      onKeyDown={(e) => {
        if (
          e.target instanceof HTMLElement &&
          e.target.closest(
            "input,textarea,select,video,audio,[contenteditable=true],[role=dialog] [role=dialog]",
          )
        )
          return;
        if (
          e.altKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          ["ArrowRight", "ArrowLeft"].includes(e.key) &&
          changed.length
        ) {
          e.preventDefault();
          step(e.key === "ArrowRight" ? 1 : -1);
        }
      }}
      className="fixed inset-0 z-50 flex flex-col overflow-auto bg-canvas text-fg"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2 sm:px-5 sm:py-3">
        <h2 className="text-h2 font-semibold">Compare versions</h2>
        <div className="order-last flex w-full flex-wrap items-center gap-1 sm:order-none sm:w-auto sm:gap-2">
          {picker(true)}
          <Button
            variant="ghost"
            size="sm"
            aria-label="Swap versions"
            onClick={() => change(to, from, selected?.before?.path ?? path)}
          >
            <ArrowsLeftRight aria-hidden size={16} />
          </Button>
          {picker(false)}
          {!invalid && !a.failed && !b.failed && (draft(from) || draft(to)) && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => change(draft(from) ? "draft" : from, draft(to) ? "draft" : to, path)}
            >
              Check latest draft
            </Button>
          )}
        </div>
        <Button size="sm" variant="secondary" onClick={onClose} data-autofocus>
          Close
        </Button>
      </header>
      {a.failed || b.failed || invalid ? (
        <div className="m-auto space-y-3 p-5 text-sm">
          <p role="alert">
            {invalid
              ? "Choose two different versions."
              : draft(from) || draft(to)
                ? "A version or the saved draft is unavailable or has changed."
                : "This comparison is unavailable. Check your access and refresh version history."}
          </p>
          {(draft(from) || draft(to)) && !invalid && (
            <Button
              variant="secondary"
              onClick={() => {
                if (from === "draft") void a.retry();
                else if (to === "draft") void b.retry();
                else change(draft(from) ? "draft" : from, draft(to) ? "draft" : to, path);
              }}
            >
              Check latest draft
            </Button>
          )}
        </div>
      ) : !left || !right ? (
        <p role="status" className="m-auto">
          Comparing files…
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2 text-xs sm:px-5">
            <p role="status">
              {counts("added")} added, {counts("changed")} changed, {counts("removed")} removed,{" "}
              {counts("unchanged")} unchanged
              {counts("renamed") ? `, ${counts("renamed")} renamed` : ""}
            </p>
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                className="lg:hidden"
                onClick={() => setList(!list)}
              >
                {list ? "View" : "Files"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!changed.length}
                aria-label="Previous file"
                title="Previous file (Alt + Left)"
                onClick={() => step(-1)}
              >
                <CaretLeft size={15} />
              </Button>
              <span>
                {i < 0 ? "Changes" : i + 1} / {changed.length}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={!changed.length}
                aria-label="Next file"
                title="Next file (Alt + Right)"
                onClick={() => step(1)}
              >
                <CaretRight size={15} />
              </Button>
            </div>
          </div>
          <div className="grid min-h-56 flex-1 lg:grid-cols-[18rem_minmax(0,1fr)]">
            <aside
              className={`min-h-0 min-w-0 flex-col gap-3 overflow-auto border-r border-border bg-surface p-3 lg:flex ${list ? "flex" : "hidden"}`}
            >
              {canShowPage && (
                <Button
                  size="sm"
                  variant={!path ? "primary" : "secondary"}
                  onClick={() => {
                    setList(false);
                    change(from, to);
                    requestAnimationFrame(() => main.current?.focus());
                  }}
                >
                  Whole site
                </Button>
              )}
              <div className="shrink-0">
                <SearchInput
                  aria-label="Find a changed file"
                  placeholder="Find a file"
                  value={find}
                  onChange={setFind}
                />
              </div>
              {!!counts("unchanged") && (
                <label className="inline-flex items-center gap-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={unchanged}
                    onChange={(e) => setUnchanged(e.target.checked)}
                  />{" "}
                  Show unchanged files
                </label>
              )}
              {visible.length ? (
                <FileTree
                  key={find}
                  label="Compared files"
                  reveal="all"
                  files={visible.flatMap((f) => f.after ?? f.before ?? [])}
                  marks={new Map(visible.map((f) => [f.path, status[f.kind]]))}
                  selected={selected?.path ?? null}
                  onSelect={choose}
                />
              ) : (
                <p className="text-sm text-muted">
                  {find ? "No files match." : "Both versions have the same files."}
                </p>
              )}
            </aside>
            <section
              ref={main}
              tabIndex={-1}
              aria-label="File comparison"
              className={`min-w-0 min-h-0 flex-col overflow-auto outline-none lg:flex ${list ? "hidden" : "flex"}`}
            >
              {!path && (wide || !list) && canShowPage ? (
                <Suspense fallback={<p role="status">Opening pages…</p>}>
                  <PageCompare
                    key={JSON.stringify([from, to])}
                    {...{ id, left, right, files, choose }}
                  />
                </Suspense>
              ) : selected && (wide || !list) ? (
                <CompareFile
                  rowKey={rowKey}
                  onKey={(key) => change(left.versionId, right.versionId, path, key)}
                  key={JSON.stringify([from, to, path])}
                  {...{ id, left, right, selected, canRestore }}
                />
              ) : (
                <div className="m-auto space-y-3 p-6 text-center text-sm text-muted">
                  {path ? (
                    <p role="alert">This file is unavailable in this comparison.</p>
                  ) : (
                    <p>
                      {changed.length
                        ? "Choose a file to see what changed."
                        : "No file changes to review."}
                    </p>
                  )}
                  {!!changed.length && (
                    <Button variant="secondary" onClick={() => step(1)}>
                      Review first change
                    </Button>
                  )}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}

export type CompareProps = {
  id: string;
  left: Side;
  right: Side;
  selected: Change;
  canRestore: boolean;
};
function CompareFile({
  id,
  left,
  right,
  selected,
  canRestore,
  rowKey,
  onKey,
}: CompareProps & { rowKey?: string; onKey: (key: string) => void }) {
  const { path, before, after, kind, delta } = selected;
  const a = useSource(id, left, before),
    b = useSource(id, right, after);
  const v = left.number ? left : right,
    file = left.number ? before : after,
    source = left.number ? a.data : b.data;
  const text = (!before || a.data != null) && (!after || b.data != null);
  const waiting = a.isFetching || b.isFetching;
  const failed = a.isError || b.isError;
  const info = (f?: HistoryFile) => (f ? formatBytes(f.size) : "Absent");
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-3">
        <div className="min-w-0 space-y-1">
          <h3 className="font-mono text-xs font-medium [overflow-wrap:anywhere]">
            {kind === "renamed" ? before?.path + " → " : ""}
            {path}
          </h3>
          <p className="text-xs text-muted">
            {status[kind]} · {info(before)} → {info(after)}
            {delta !== 0 ? " (" + (delta > 0 ? "+" : "−") + formatBytes(Math.abs(delta)) + ")" : ""}
          </p>
        </div>
        {canRestore && file && v.number > 0 && !waiting && !failed && (
          <RestoreFile
            label={`Restore v${v.number} file to draft`}
            canvasId={id}
            version={v}
            file={file}
            source={source ?? null}
          />
        )}
      </div>
      <div className="min-w-0 flex-1 p-4">
        {failed ? (
          <p role="alert">Couldn’t read this file. Check your access or choose the latest draft.</p>
        ) : waiting ? (
          <p role="status">Reading both files…</p>
        ) : (
          <>
            {before && after && mediaKind(path) && mediaKind(path) === mediaKind(before.path) ? (
              <Suspense fallback={<p>Loading players…</p>}>
                <RecordingCompare {...{ id, left, right, selected, canRestore }} />
              </Suspense>
            ) : before && after && isImage(before) && isImage(after) ? (
              <Suspense fallback={<p>Loading images…</p>}>
                <ImageCompare {...{ id, left, right, selected, canRestore }} />
              </Suspense>
            ) : before &&
              after &&
              binaryView(path) &&
              binaryView(path) === binaryView(before.path) ? (
              <Suspense fallback={<p>Loading files…</p>}>
                <BinaryCompare {...{ id, left, right, selected, canRestore }} />
              </Suspense>
            ) : text &&
              before &&
              after &&
              textView(path) &&
              textView(path) === textView(before.path) ? (
              <Suspense fallback={<p>Loading comparison…</p>}>
                <DocumentCompare
                  rowKey={rowKey}
                  onKey={onKey}
                  path={path}
                  before={a.data ?? ""}
                  after={b.data ?? ""}
                  left={left.label}
                  right={right.label}
                />
              </Suspense>
            ) : text && before && after ? (
              <Suspense fallback={<p>Preparing changes…</p>}>
                <SourceDiff
                  path={path}
                  before={a.data ?? ""}
                  after={b.data ?? ""}
                  left={left.label}
                  right={right.label}
                />
              </Suspense>
            ) : (
              <div className="grid min-w-0 gap-4 lg:grid-cols-2">
                {[left, right].map((side, i) => {
                  const f = i ? after : before;
                  return (
                    <div key={side.versionId} className="min-w-0">
                      <h4 className="mb-2 text-sm font-medium">{side.label}</h4>
                      <div className="flex h-80 flex-col overflow-hidden rounded-lg border border-border">
                        {!f ? (
                          <p className="m-auto text-sm text-muted">
                            {i ? "Not in the second version" : "Not in this version"}
                          </p>
                        ) : (
                          <Contents
                            canvasId={id}
                            file={f}
                            version={side}
                            source={(i ? b.data : a.data) ?? null}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <details className="mt-4 text-xs text-muted">
              <summary className="cursor-pointer">File details</summary>
              {[before, after].map(
                (f, i) =>
                  f && (
                    <p className="mt-2 break-all" key={i ? right.versionId : left.versionId}>
                      {i ? right.label : left.label} · {f.mime} · {f.size} bytes ·{" "}
                      <code>{f.hash}</code>
                    </p>
                  ),
              )}
            </details>
          </>
        )}
      </div>
    </>
  );
}
