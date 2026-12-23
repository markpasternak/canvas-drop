import { Globe } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, type HistoryFile, type VersionInfo } from "../lib/api.js";
import { cn } from "../lib/cn.js";
import { isHtmlFile } from "../lib/file-kind.js";
import { fullTime } from "../lib/format.js";
import { compareHistory } from "../lib/history-diff.js";
import { useMediaQuery } from "../lib/use-media-query.js";
import { useModalLayer } from "../lib/use-modal-layer.js";
import { Badge } from "./Badge.js";
import { Button } from "./Button.js";
import { FileTree } from "./FileTree.js";
import { ReadError } from "./ReadError.js";
import { SearchInput } from "./SearchInput.js";
import { SegmentedControl } from "./SegmentedControl.js";
import { PreviewWidth, SitePreview } from "./SitePreview.js";
import { VersionFile } from "./VersionFile.js";

export const hasSite = (v?: VersionInfo) =>
  v?.entry?.reason === "index" || v?.entry?.reason === "single";

type Props = {
  id: string;
  number: number;
  versionId: string;
  path?: string;
  /** Show the chosen page in the saved site instead of its source. */
  rendered: boolean;
  version?: VersionInfo;
  current?: VersionInfo;
  canRestore: boolean;
  /** Commands for the whole version. */
  actions?: ReactNode;
  /** Undefined returns to the whole site. */
  onSelect: (path?: string, rendered?: boolean) => void;
  /** A site frame can add browser-history entries of its own. */
  onSiteShown: () => void;
  onClose: () => void;
  /** Dialogs opened from here. They must stack above this one. */
  children?: ReactNode;
};

/** A saved version in the shape of the editor: its files beside a preview. Looking at
 * it never writes. Each restore has its own review. */
export function VersionWorkspace(props: Props) {
  const { number, version, current, actions, onClose, children } = props;
  const panelRef = useRef<HTMLDivElement>(null);
  useModalLayer({ open: true, panelRef, onClose });
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      aria-labelledby="version-preview-title"
      ref={panelRef}
      className="fixed inset-0 z-50 flex flex-col bg-canvas text-fg"
    >
      <header className="flex items-center justify-between gap-x-3 border-b border-border bg-surface px-4 py-2 sm:py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-h2 font-semibold" id="version-preview-title">
              Version {number}
            </h2>
            {version && version.versionId === current?.versionId && (
              <Badge tone="accent">Current</Badge>
            )}
          </div>
          {version && (
            <p className="text-xs tabular-nums text-muted [overflow-wrap:anywhere]">
              {fullTime(version.createdAt)}
              {(version.createdByName || version.createdByEmail) &&
                ` · ${version.createdByName || version.createdByEmail}`}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          {version && actions}
          <Button size="sm" variant="secondary" onClick={onClose} data-autofocus>
            Close preview
          </Button>
        </div>
      </header>
      {version ? (
        <Workspace {...props} version={version} />
      ) : (
        <p className="m-auto p-4" role="alert">
          This preview is unavailable. Check your access and refresh version history.
        </p>
      )}
      {children}
    </div>,
    document.body,
  );
}

function Workspace({
  id,
  number,
  versionId,
  path,
  rendered,
  version,
  current,
  canRestore,
  onSelect,
  onSiteShown,
}: Props & { version: VersionInfo }) {
  const href = useLocation({ select: (l) => l.href });
  const site = hasSite(version);
  const selected = path ?? (site ? undefined : (version.entry?.path ?? undefined));
  // Below this width one pane shows at a time. Without anything to view, start on the list.
  const wide = useMediaQuery("(min-width: 64rem)");
  const [pane, setPane] = useState<"files" | "view">(site || selected ? "view" : "files");
  const [comparing, setComparing] = useState(false);
  const [unchanged, setUnchanged] = useState(false);
  const [find, setFind] = useState("");

  const files = useQuery({
    queryKey: ["version-inspection", id, versionId],
    queryFn: ({ signal }) => manifest(id, version, signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const comparable = current && current.versionId !== versionId ? current : undefined;
  const compare = comparing && !!comparable;
  const live = useQuery({
    queryKey: ["version-inspection", id, comparable?.versionId],
    queryFn: ({ signal }) => manifest(id, comparable, signal),
    enabled: compare,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // Once a read is refused, stop showing what an earlier one returned.
  const own = files.isError ? undefined : files.data;
  const theirs = live.isError ? undefined : live.data;
  const changes = useMemo(
    () => (compare && own && theirs ? compareHistory(own, theirs) : null),
    [compare, own, theirs],
  );
  const marks = useMemo(
    () => changes && new Map(changes.map((c) => [c.path, MARK[c.kind] ?? c.kind])),
    [changes],
  );
  const listed = useMemo(() => {
    const mine = own ?? [];
    const paths = new Set(mine.map((f) => f.path));
    const all = changes ? [...mine, ...(theirs ?? []).filter((f) => !paths.has(f.path))] : mine;
    const same = new Set(changes?.filter((c) => c.kind === "unchanged").map((c) => c.path));
    const text = find.trim().toLowerCase();
    return all.filter(
      (f) => (unchanged || !same.has(f.path)) && (!text || f.path.toLowerCase().includes(text)),
    );
  }, [own, theirs, changes, unchanged, find]);

  const file = own?.find((f) => f.path === selected);
  const currentFile = changes ? theirs?.find((f) => f.path === selected) : undefined;
  const page = !!file && isHtmlFile(file) && site;
  const showSite = site && (!selected || (page && rendered && !compare));

  const viewRef = useRef<HTMLElement>(null);
  const picked = useRef<{ path?: string } | null>(null);
  const pick = (next?: string) => {
    if (!wide && pane === "files") picked.current = { path: next };
    setPane("view");
    onSelect(next);
  };
  // The list closes when it shares the screen, so take focus along. Wait for the
  // chosen file to arrive, or a screen reader announces the one before it.
  useEffect(() => {
    if (!picked.current || pane !== "view" || picked.current.path !== selected) return;
    picked.current = null;
    viewRef.current?.focus();
  }, [pane, selected]);
  const count = (kind: string) => changes?.filter((c) => c.kind === kind).length ?? 0;

  return (
    <>
      <div className="border-b border-border bg-surface px-4 py-2 lg:hidden">
        <SegmentedControl
          aria-label="Version view"
          size="sm"
          value={pane}
          onChange={setPane}
          items={[
            { value: "files", label: "Files", count: own?.length },
            { value: "view", label: selected ? "File" : site ? "Site" : "Preview" },
          ]}
        />
      </div>
      <div className="grid min-h-0 flex-1 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <aside
          aria-label={`Files in version ${number}`}
          className={cn(
            "min-h-0 min-w-0 flex-col border-border bg-surface lg:flex lg:border-r",
            pane === "files" ? "flex" : "hidden",
          )}
        >
          <div className="space-y-2 border-b border-border p-3">
            {(own?.length ?? 0) > 8 && (
              <SearchInput
                className="min-w-0"
                aria-label="Find a file in this version"
                placeholder="Find a file"
                value={find}
                onChange={setFind}
              />
            )}
            {comparable && (
              <Button
                variant="secondary"
                size="sm"
                className="w-full"
                aria-pressed={compare}
                onClick={() => setComparing(!compare)}
              >
                {compare ? "Hide comparison" : `Compare with current v${comparable.number}`}
              </Button>
            )}
            {compare && live.isPending && (
              <p role="status" className="text-xs text-muted">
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
            {changes && (
              <>
                <p role="status" className="text-xs tabular-nums text-muted">
                  In current v{comparable?.number}: {count("added")} added, {count("changed")}{" "}
                  changed, {count("removed")} removed, {count("unchanged")} unchanged.
                </p>
                {count("unchanged") > 0 && (
                  <label className="cd-touch-target inline-flex items-center gap-2 text-xs text-muted">
                    <input
                      type="checkbox"
                      className="size-4 accent-accent"
                      checked={unchanged}
                      onChange={(e) => setUnchanged(e.target.checked)}
                    />
                    Show unchanged files
                  </label>
                )}
              </>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {site && (
              <button
                type="button"
                aria-current={!selected ? "true" : undefined}
                onClick={() => pick()}
                className={cn(
                  "mb-1 flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm font-medium transition-colors duration-100",
                  selected ? "text-fg hover:bg-surface-hover" : "bg-accent-subtle text-accent",
                )}
              >
                <span
                  aria-hidden
                  className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-surface-raised"
                >
                  <Globe size={18} weight="duotone" />
                </span>
                Whole site
              </button>
            )}
            {files.isPending && (
              <p role="status" className="p-2 text-sm text-muted">
                Loading files…
              </p>
            )}
            {files.isError && (
              <ReadError
                title="Couldn't load this version's files"
                onRetry={() => void files.refetch()}
              >
                {files.error.message} You can also download the ZIP.
              </ReadError>
            )}
            {own &&
              (listed.length ? (
                <FileTree
                  // Reopen folders for a new filter, then leave them to the reader.
                  key={`${find.trim()}:${!!changes}`}
                  label={`Version ${number} files`}
                  reveal={changes || find.trim() || own.length <= 30 ? "all" : "selected"}
                  files={listed}
                  marks={marks ?? undefined}
                  selected={selected ?? null}
                  onSelect={pick}
                />
              ) : (
                <p className="p-2 text-sm text-muted">
                  {find.trim()
                    ? "No files match."
                    : changes
                      ? "Both versions have the same files."
                      : "This version has no files."}
                </p>
              ))}
          </div>
          <p className="border-t border-border px-3 py-2 text-xs text-muted">
            Looking changes nothing.
            {canRestore && " Restoring copies a file to your draft, not the live canvas."}
          </p>
        </aside>
        <section
          ref={viewRef}
          tabIndex={-1}
          aria-label={selected ?? (site ? "Whole site" : "Preview")}
          className={cn(
            "min-h-0 min-w-0 flex-col outline-none lg:flex",
            pane === "view" ? "flex" : "hidden",
          )}
        >
          {selected && (
            <VersionFile
              key={selected}
              canvasId={id}
              version={version}
              path={selected}
              file={file}
              loading={files.isPending}
              failed={files.isError}
              current={changes ? comparable : undefined}
              currentFile={currentFile}
              canRestore={canRestore}
              href={href}
              view={page && !compare ? (rendered ? "page" : "source") : undefined}
              onView={(view) => onSelect(selected, view === "page")}
            />
          )}
          {showSite && (
            <HistoricalSite
              id={id}
              version={version}
              page={selected}
              href={href}
              onShown={onSiteShown}
            />
          )}
          {!selected && !site && (
            <p className="m-auto p-6 text-center text-sm text-muted">
              This version has no home page. Choose a file to look at it.
            </p>
          )}
        </section>
      </div>
    </>
  );
}

const MARK: Record<string, string> = {
  added: "Only in current",
  removed: "Not in current",
  changed: "Changed",
  unchanged: "Unchanged",
};

async function manifest(
  id: string,
  version: VersionInfo | undefined,
  signal: AbortSignal,
): Promise<HistoryFile[]> {
  if (!version?.versionId) throw new Error("Reload version history to verify this version.");
  const result = await api.versionManifest(id, version, signal);
  if (result.versionId !== version.versionId) throw new Error("The selected version changed.");
  return result.files;
}

function HistoricalSite({
  id,
  version,
  page,
  href,
  onShown,
}: {
  id: string;
  version: VersionInfo;
  page?: string;
  href: string;
  onShown: () => void;
}) {
  const [width, setWidth] = useState("fit");
  const [scripts, setScripts] = useState(false);
  const [reload, setReload] = useState(0);
  const target = useQuery({
    queryKey: ["version-preview", id, version.number, version.versionId, null],
    queryFn: async ({ signal }) => {
      const result = await api.versionPreview(
        id,
        version.number,
        version.versionId ?? "",
        undefined,
        signal,
      );
      if (
        result.versionId !== version.versionId ||
        result.path !== version.entry.path ||
        result.kind !== "site"
      )
        throw Error("Version changed");
      return result;
    },
    // Renew the short-lived cookie that sandboxed files need.
    refetchInterval: 10 * 60 * 1000,
    refetchOnWindowFocus: true,
    retry: false,
    gcTime: 0,
  });
  const src = target.isError ? undefined : target.data?.src;
  const shown = useRef(onShown);
  shown.current = onShown;
  useEffect(() => {
    if (src) shown.current();
  }, [src]);
  if (target.isError)
    return (
      <div className="m-auto p-4">
        <ReadError title="This preview is unavailable" onRetry={() => void target.refetch()}>
          Check your access, or choose a file to look at it on its own.
        </ReadError>
      </div>
    );
  if (!src)
    return (
      <p className="m-auto" role="status">
        Opening preview…
      </p>
    );
  // A separate run prefix keeps the policy on every page navigation.
  const source = scripts ? src.replace(/\/site(?=-|\/$)/, "/run") : src;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-surface px-4 py-2 text-sm">
        <PreviewWidth width={width} onChange={setWidth} />
        <Button variant="secondary" size="sm" onClick={() => setScripts((enabled) => !enabled)}>
          {scripts ? "Stop scripts" : "Run scripts"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            if ((await target.refetch()).isSuccess) setReload((n) => n + 1);
          }}
        >
          Refresh preview
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <SitePreview
          frameKey={`${source}:${page ?? ""}:${reload}`}
          history
          title="Version site"
          src={source}
          page={page}
          width={width}
          scripts={scripts}
        />
      </div>
      {/* Keep a link after the frame. The dialog cannot see inside it, so with nothing
          to follow, Tab would return to the start and skip the site. */}
      <div className="flex items-center justify-between gap-4 border-t border-border bg-surface px-4 py-2 text-xs text-muted">
        <p>
          Saved files only · {scripts ? "Scripts on" : "Scripts off"} · No signed-in access or
          external data, so some features may not work.
        </p>
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-8 shrink-0 items-center font-medium text-accent hover:underline"
        >
          Open in new tab
        </a>
      </div>
    </>
  );
}
