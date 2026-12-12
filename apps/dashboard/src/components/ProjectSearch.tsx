import { MagnifyingGlass } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { findLines } from "../../../../packages/shared/src/canvas/draft-text.js";
import { api, type DraftFile } from "../lib/api.js";
import { Button } from "./Button.js";
import { Dialog } from "./Dialog.js";
import { SearchInput } from "./SearchInput.js";

type Result = { path: string; line?: number; excerpt?: string };
type Search = "files" | "text";
const PAGE = 100;

export function ProjectSearch({
  id,
  files,
  revision,
  refresh,
  current,
  choose,
}: {
  id: string;
  files: DraftFile[];
  revision: number;
  refresh: () => Promise<unknown>;
  current: (path: string) => string | undefined;
  choose: (path: string, line?: number) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<Search | null>(null);
  const [q, setQ] = useState("");
  const [result, setResult] = useState<Result[]>([]);
  const [notice, setNotice] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [nextPage, setNextPage] = useState<{ offset: number; revision: number }>();
  const [observed, setObserved] = useState<number>();
  const controller = useRef<AbortController | null>(null);
  const open = useCallback((next: Search | null) => {
    controller.current?.abort();
    setBusy(false);
    setResult([]);
    setNotice("");
    setMode(next);
    setLimit(PAGE);
    setNextPage(undefined);
    setQ("");
    setObserved(undefined);
  }, []);
  // Each search reads the saved manifest at the hashes shown to the user. Do not cache file bodies.
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        e.defaultPrevented ||
        document.querySelector('[role="dialog"]')
      )
        return;
      const k = e.key.toLowerCase();
      if ((k === "p" && !e.shiftKey) || (k === "f" && e.shiftKey)) {
        e.preventDefault();
        open(k === "p" ? "files" : "text");
      }
    }
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      controller.current?.abort();
    };
  }, [open]);
  useEffect(() => {
    if (observed === undefined || observed === revision || mode !== "text") return;
    controller.current?.abort();
    setObserved(undefined);
    setBusy(false);
    setResult([]);
    setNextPage(undefined);
    setNotice("Draft changed. Search again to refresh results.");
  }, [observed, revision, mode]);
  async function search(next?: { offset: number; revision: number }) {
    if (!q.trim()) return;
    if (q.length > 256) {
      setNotice("Use at most 256 characters.");
      return;
    }
    controller.current?.abort();
    const run = new AbortController();
    controller.current = run;
    setNotice("");
    setBusy(true);
    setNextPage(undefined);
    if (!next) setResult([]);
    try {
      const source = files.find((f) => current(f.path) !== undefined);
      const response = await api.searchDraft(
        id,
        { query: q, revision, excludePath: source?.path, ...next },
        run.signal,
      );
      if (run.signal.aborted) return;
      if (response.changed) {
        setObserved(undefined);
        await refresh();
        if (run.signal.aborted) return;
        setNotice("Draft changed. Search again to refresh results.");
        setResult([]);
        return;
      }
      setObserved(response.revision);
      const unsaved = source && !next ? findLines(source.path, current(source.path) ?? "", q) : [];
      const hits = [
        ...(next ? result : unsaved),
        ...response.hits.filter((hit) => hit.path !== source?.path),
      ];
      setResult(hits.slice(0, PAGE));
      const limited = hits.length >= PAGE || response.limited;
      if (response.nextOffset !== null && !limited)
        setNextPage({ offset: response.nextOffset, revision: response.revision });
      setNotice(
        [
          limited
            ? "Results limited to 100 lines. Refine your search."
            : `${hits.length} matching ${hits.length === 1 ? "line" : "lines"}.`,
          response.failed ? "Some files could not be checked." : "",
          response.nextOffset !== null && !limited
            ? `Checked ${response.nextOffset} of ${response.total} files.`
            : "",
        ].join(" "),
      );
    } catch {
      if (!run.signal.aborted)
        setNotice("Couldn’t complete this search. Check access and try again.");
    } finally {
      if (!run.signal.aborted) setBusy(false);
    }
  }
  const matches =
    mode === "files" ? files.filter((f) => f.path.toLowerCase().includes(q.toLowerCase())) : result;
  async function jump(r: Result) {
    if (r.line && observed !== revision) return;
    if (await choose(r.path, r.line)) open(null);
    else setNotice("Save or recover your changes before switching files.");
  }
  return (
    <>
      <button
        type="button"
        className="cd-touch-target inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-muted hover:bg-surface-hover"
        aria-label="Find files or text"
        title="Find files (⌘P / Ctrl+P) or search text (⌘⇧F / Ctrl+Shift+F)"
        onClick={() => open("files")}
      >
        <MagnifyingGlass size={17} aria-hidden />
        <span className="hidden sm:inline">Find</span>
      </button>
      <Dialog open={mode !== null} title="Find in draft" onClose={() => open(null)}>
        <div className="mb-3 flex gap-2">
          {(["files", "text"] as const).map((kind) => (
            <Button
              key={kind}
              aria-pressed={kind === mode}
              variant={mode === kind ? "secondary" : "ghost"}
              size="sm"
              onClick={() => open(kind)}
            >
              {kind === "files" ? "File names" : "Text in files"}
            </Button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (mode === "text") void search();
            else if (matches[0]) void jump(matches[0]);
          }}
          className="flex items-center gap-2"
        >
          <SearchInput
            className="min-w-0!"
            focusOnOpen
            aria-label="Search draft"
            value={q}
            placeholder={mode === "files" ? "File or folder name" : "Text in editable files"}
            onChange={(v) => {
              controller.current?.abort();
              setQ(v);
              setNextPage(undefined);
              setResult([]);
              setBusy(false);
              setLimit(PAGE);
              setNotice("");
            }}
          />
          {mode === "text" && (
            <Button type="submit" disabled={!q.trim()} loading={busy}>
              Search
            </Button>
          )}
        </form>
        <p className="my-3 text-xs text-muted" role="status">
          {busy
            ? "Checking editable files…"
            : mode === "files" && !notice
              ? `${matches.length} files`
              : notice ||
                "Search editable files up to 2 MB each. Results include your current unsaved source."}
        </p>
        <div className="max-h-[45dvh] overflow-y-auto">
          {matches.slice(0, limit).map((r: Result) => (
            <button
              type="button"
              key={JSON.stringify([r.path, r.line])}
              className="block w-full border-b border-border p-2 text-left font-mono text-xs break-all text-fg hover:bg-surface-hover"
              onClick={() => void jump(r)}
            >
              <b className="font-medium">
                {r.path}
                {r.line && ` · Line ${r.line}`}
              </b>
              {r.excerpt && (
                <span className="mt-1 block whitespace-pre-wrap text-muted">{r.excerpt}</span>
              )}
            </button>
          ))}
          {nextPage && (
            <Button variant="secondary" onClick={() => void search(nextPage)}>
              Search next files
            </Button>
          )}
          {matches.length > limit && (
            <Button onClick={() => setLimit((n) => n + PAGE)} variant="ghost">
              More files
            </Button>
          )}
        </div>
      </Dialog>
    </>
  );
}
