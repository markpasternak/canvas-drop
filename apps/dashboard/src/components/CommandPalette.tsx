import {
  BookOpen,
  Files,
  Keyboard,
  MagnifyingGlass,
  Monitor,
  MoonStars,
  Plus,
  ShareNetwork,
  ShieldCheck,
  SquaresFour,
  Sun,
  UsersThree,
  X,
} from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ComponentType, ReactNode } from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiError, api, type SearchCanvas } from "../lib/api.js";
import { cn } from "../lib/cn.js";
import { useMe } from "../lib/queries.js";
import { relationshipLabel } from "../lib/relationship.js";
import { useTheme } from "../lib/theme.js";
import { useExitTransition } from "../lib/use-exit-transition.js";
import { useModalLayer } from "../lib/use-modal-layer.js";
import { CloneDialog } from "./CloneDialog.js";
import { openShortcuts } from "./Shortcuts.js";
import { useToast } from "./Toast.js";

const OPEN_EVENT = "canvas-drop:command-search";
export function openCommandPalette() {
  document.dispatchEvent(new Event(OPEN_EVENT));
}

/**
 * Case-insensitive subsequence match: every character of `query` appears in
 * `text` in order (not necessarily contiguous). Empty query matches everything.
 * Local, dependency-free — the palette's filter is small (a handful of commands +
 * the owner's canvases), so a real fuzzy library would be overkill.
 */
export function fuzzyMatch(text: string, query: string): boolean {
  if (query === "") return true;
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  let i = 0;
  for (const ch of t) {
    if (ch === q[i]) i++;
    if (i === q.length) return true;
  }
  return i === q.length;
}

interface Command {
  id: string;
  /** The label shown in the list and matched against the query. */
  label: string;
  /** Extra searchable text (kept out of the visible label). */
  keywords?: string;
  hint?: string;
  icon: ComponentType<{
    size?: number;
    weight?: "regular" | "bold" | "fill";
    "aria-hidden"?: boolean;
  }>;
  run: () => void;
}

/**
 * Command palette (⌘K / Ctrl-K). A keyboard-first overlay for navigation and a
 * few quick actions. Mounted once app-wide in the shell; owns its own open/close
 * keyboard shortcut. Reuses the Dialog focus-trap conventions (focus moves in on
 * open, Tab is trapped, Escape closes, focus restored on close) and the
 * `cd-anim-*` enter/exit motion via `useExitTransition`.
 *
 * a11y: a combobox/listbox pattern — the input owns `role=combobox` with
 * `aria-controls` pointing at the `role=listbox`; each result is a `role=option`
 * with `aria-selected` on the highlighted row.
 */
export function CommandPalette() {
  const me = useMe();
  return (
    <AccountCommands me={me} key={me.isError ? "unavailable" : (me.data?.id ?? "signed-out")} />
  );
}

function AccountCommands({ me }: { me: ReturnType<typeof useMe> }) {
  const toast = useToast();
  const [copy, setCopy] = useState<SearchCanvas | null>(null);
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const { setChoice } = useTheme();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 180);
    return () => clearTimeout(timer);
  }, [query]);
  const canvases = useInfiniteQuery({
    queryKey: ["command-canvases", me.data?.id, search],
    gcTime: 0,
    staleTime: 0,
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => {
      if (!me.data?.id || me.isError) throw new Error("Missing account");
      try {
        return await api.searchCanvases(search, pageParam, signal, me.data.id);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) void me.refetch();
        throw err;
      }
    },
    getNextPageParam: (last) => {
      const next = last.offset + last.canvases.length;
      return last.canvases.length > 0 && next < last.total ? next : undefined;
    },
    enabled: open && !me.isError && !!me.data?.id && search.length > 0 && query.trim() === search,
  });
  const [active, setActive] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const labelId = useId();
  const { mounted, state } = useExitTransition(open);

  const close = () => setOpen(false);
  const { isTop } = useModalLayer({ open, panelRef, onClose: close });

  // Global ⌘K / Ctrl-K toggles the palette. Lives at the shell so it works from
  // any route. An active modal owns the interaction until it closes, especially
  // during a protected write; command navigation must not bypass that boundary.
  useEffect(() => {
    const anotherModalIsOpen = () =>
      Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
        (element) =>
          element !== panelRef.current && element.getAttribute("data-state") !== "closed",
      );
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        setOpen((value) => (value ? false : !anotherModalIsOpen()));
      }
    }
    document.addEventListener("keydown", onKey);
    const show = () => {
      if (!anotherModalIsOpen()) setOpen(true);
    };
    document.addEventListener(OPEN_EVENT, show);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener(OPEN_EVENT, show);
    };
  }, []);

  // The shared modal layer owns focus, Escape and the body scroll lock.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
  }, [open]);

  const themeCommands: Command[] = useMemo(
    () => [
      {
        id: "theme-light",
        label: "Switch to light theme",
        keywords: "theme appearance light",
        icon: Sun,
        run: () => setChoice("light"),
      },
      {
        id: "theme-dark",
        label: "Switch to dark theme",
        keywords: "theme appearance dark",
        icon: MoonStars,
        run: () => setChoice("dark"),
      },
      {
        id: "theme-system",
        label: "Use system theme",
        keywords: "theme appearance system auto",
        icon: Monitor,
        run: () => setChoice("system"),
      },
    ],
    [setChoice],
  );

  const navCommands: Command[] = useMemo(() => {
    const list: Command[] = [
      {
        id: "nav-canvases",
        label: "Go to Canvases",
        keywords: "home library your canvases",
        icon: Files,
        run: () => void navigate({ to: "/" }),
      },
      {
        id: "nav-shared",
        label: "Go to Shared",
        keywords: "shared with you people",
        icon: ShareNetwork,
        run: () => void navigate({ to: "/shared" }),
      },
      {
        id: "nav-teams",
        label: "Go to Teams",
        keywords: "teams members people",
        icon: UsersThree,
        run: () => void navigate({ to: "/teams" }),
      },
      {
        id: "nav-gallery",
        label: "Go to Gallery",
        keywords: "browse explore gallery",
        icon: SquaresFour,
        run: () => void navigate({ to: "/gallery" }),
      },
    ];
    if (me.data?.isAdmin) {
      list.push({
        id: "nav-admin",
        label: "Go to Admin",
        keywords: "admin settings users",
        icon: ShieldCheck,
        run: () => void navigate({ to: "/admin" }),
      });
    }
    list.push({
      id: "nav-start",
      label: "Get started",
      keywords: "MCP agent setup quickstart",
      icon: BookOpen,
      run: () => void navigate({ to: "/onboarding" }),
    });
    list.push({
      id: "nav-docs",
      label: "Open Docs",
      keywords: "documentation help docs",
      icon: BookOpen,
      // Docs are server-rendered outside the SPA — a real navigation, not a Link.
      run: () => {
        window.location.href = "/docs";
      },
    });
    list.push({
      id: "create-canvas",
      label: "Create canvas",
      keywords: "new add canvas",
      icon: Plus,
      run: () => void navigate({ to: "/new" }),
    });
    list.push({
      id: "shortcuts",
      label: "Keyboard shortcuts",
      keywords: "shortcuts keyboard cheatsheet help",
      icon: Keyboard,
      run: () => openShortcuts(),
    });
    return list;
  }, [navigate, me.data?.isAdmin]);

  // "Jump to a canvas…" — only contributes results once the query is non-empty,
  // so an empty palette stays a short command list rather than the whole library.
  const canvasCommands: Command[] = useMemo(() => {
    if (query.trim() === "" || query.trim() !== search) return [];
    if (
      !open ||
      me.isError ||
      canvases.isError ||
      (canvases.isFetching && !canvases.isFetchingNextPage)
    )
      return [];
    const rows = new Map(
      (canvases.data?.pages.flatMap((page) => page.canvases) ?? []).map((c) => [c.id, c]),
    );
    const out: Command[] = [];
    for (const c of rows.values()) {
      const context = relationshipLabel(c);
      out.push({
        id: `canvas-${c.id}`,
        label: c.title,
        hint: c.url ? `${context} · ${c.slug}` : `${context} · File link needed`,
        icon: c.manage ? Files : ShareNetwork,
        run: () => {
          if (c.manage) void navigate({ to: "/canvases/$id", params: { id: c.id } });
          else if (c.url) window.open(c.url, "_blank", "noopener,noreferrer");
          else toast("Ask the sender for the exact file link.");
        },
      });
      if (!c.manage && c.canClone)
        out.push({
          id: `copy-${c.id}`,
          label: `Make a copy of ${c.title}`,
          hint: c.slug,
          icon: Plus,
          run: () => setCopy(c),
        });
    }
    return out;
  }, [
    query,
    search,
    open,
    canvases.data,
    me.isError,
    canvases.isError,
    canvases.isFetching,
    canvases.isFetchingNextPage,
    toast,
    navigate,
  ]);

  const allCommands = useMemo(
    () => [...navCommands, ...themeCommands],
    [navCommands, themeCommands],
  );

  const results = useMemo(
    () => [
      ...allCommands.filter(
        (c) => fuzzyMatch(c.label, query.trim()) || fuzzyMatch(c.keywords ?? "", query.trim()),
      ),
      ...canvasCommands,
    ],
    [allCommands, query, canvasCommands],
  );

  // Keep the highlight in bounds as the filtered list shrinks/grows.
  useEffect(() => {
    setActive((a) => (results.length === 0 ? 0 : Math.min(a, results.length - 1)));
  }, [results.length]);

  // Keep the active row visible: the "Jump to a canvas…" results can exceed the
  // height-capped listbox, so arrow-key movement past the visible window must
  // scroll the highlighted option into view. Optional-chained for jsdom (which
  // doesn't implement scrollIntoView), mirroring TabNav.
  const resultCount = results.length;
  useEffect(() => {
    if (resultCount === 0) return;
    // Index into the rendered options (they mirror `results` order) — avoids
    // escaping the composite useId()-derived option id in a selector.
    const el = listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[active];
    el?.scrollIntoView?.({ block: "nearest" });
  }, [active, resultCount]);

  const runAt = (index: number) => {
    const cmd = results[index];
    if (!cmd) return;
    cmd.run();
    close();
  };

  function onPanelKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown" && e.target === inputRef.current) {
      e.preventDefault();
      setActive((a) => (results.length === 0 ? 0 : (a + 1) % results.length));
      return;
    }
    if (e.key === "ArrowUp" && e.target === inputRef.current) {
      e.preventDefault();
      setActive((a) => (results.length === 0 ? 0 : (a - 1 + results.length) % results.length));
      return;
    }
    if (e.key === "Enter" && e.target === inputRef.current) {
      e.preventDefault();
      runAt(active);
      return;
    }
  }

  if (!mounted)
    return copy ? (
      <CloneDialog open sourceId={copy.id} sourceTitle={copy.title} onClose={() => setCopy(null)} />
    ) : null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop click-to-dismiss; keyboard users dismiss via Escape
    <div
      className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[12vh]"
      role="presentation"
      onMouseDown={(e) => {
        if (isTop() && e.target === e.currentTarget) close();
      }}
    >
      <div
        className="cd-anim-scrim pointer-events-none absolute inset-0 bg-[var(--scrim)] backdrop-blur-[2px]"
        data-state={state}
        aria-hidden
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        data-state={state}
        tabIndex={-1}
        onKeyDown={onPanelKeyDown}
        className="cd-anim-pop relative flex w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-surface-raised shadow-[var(--shadow-popover)]"
      >
        <span id={labelId} className="sr-only">
          Command palette
        </span>
        <div className="flex items-center gap-2.5 border-border border-b px-4">
          <MagnifyingGlass size={18} weight="bold" aria-hidden className="shrink-0 text-muted" />
          <input
            ref={inputRef}
            data-autofocus
            type="text"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-labelledby={labelId}
            aria-activedescendant={results[active] ? `${listId}-${results[active].id}` : undefined}
            maxLength={512}
            placeholder="Search commands, your canvases, Shared and Gallery…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            className="h-12 w-full bg-transparent text-sm text-fg outline-none placeholder:text-subtle"
          />
          <button
            type="button"
            aria-label="Close command search"
            onClick={close}
            className="cd-touch-target grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-hover hover:text-fg"
          >
            <X size={18} aria-hidden />
          </button>
        </div>
        <ul
          ref={listRef}
          id={listId}
          // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the combobox/listbox pattern requires a listbox role on the options container
          role="listbox"
          aria-labelledby={labelId}
          className="max-h-[min(60vh,22rem)] overflow-y-auto p-1.5"
        >
          {results.length === 0 &&
          (!query.trim() || (search === query.trim() && canvases.isSuccess)) ? (
            <li className="px-3 py-6 text-center text-muted text-sm" role="presentation">
              No matching commands or canvases
            </li>
          ) : (
            results.map((cmd, i) => (
              <CommandRow
                key={cmd.id}
                id={`${listId}-${cmd.id}`}
                cmd={cmd}
                selected={i === active}
                onPointerEnter={() => setActive(i)}
                onClick={() => runAt(i)}
              />
            ))
          )}
        </ul>
        {query.trim() && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-sm text-muted">
            <p role={canvases.isError ? "alert" : "status"}>
              {query.trim() !== search || canvases.isLoading
                ? "Searching your canvases…"
                : canvases.isError
                  ? "Couldn't load canvas results."
                  : `${canvases.data?.pages[0]?.total ?? 0} matching canvases`}
            </p>
            {canvases.isError ? (
              <button
                type="button"
                className="rounded-md px-2 py-1 text-accent hover:bg-surface-hover"
                onClick={() => {
                  inputRef.current?.focus();
                  void (canvases.isFetchNextPageError
                    ? canvases.fetchNextPage()
                    : canvases.refetch());
                }}
              >
                Retry canvas search
              </button>
            ) : (
              canvases.hasNextPage && (
                <button
                  type="button"
                  disabled={canvases.isFetchingNextPage}
                  className="rounded-md px-2 py-1 text-accent hover:bg-surface-hover disabled:opacity-50"
                  onClick={() => {
                    inputRef.current?.focus();
                    void canvases.fetchNextPage();
                  }}
                >
                  {canvases.isFetchingNextPage ? "Loading…" : "Load more canvases"}
                </button>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function CommandRow({
  id,
  cmd,
  selected,
  onPointerEnter,
  onClick,
}: {
  id: string;
  cmd: Command;
  selected: boolean;
  onPointerEnter: () => void;
  onClick: () => void;
}): ReactNode {
  const Icon = cmd.icon;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard activation is handled by the combobox (Enter on the input); the click is a pointer affordance
    // biome-ignore lint/a11y/useFocusableInteractive: the combobox input owns focus; the active option is tracked via aria-activedescendant
    <li
      id={id}
      // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: combobox/listbox pattern — each result is a listbox option
      role="option"
      aria-selected={selected}
      onPointerEnter={onPointerEnter}
      onClick={onClick}
      className={cn(
        "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm",
        selected ? "bg-accent-subtle text-fg" : "text-muted",
      )}
    >
      <Icon size={16} weight="bold" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-fg">{cmd.label}</span>
      {cmd.hint && <span className="max-w-[40%] truncate text-subtle text-xs">{cmd.hint}</span>}
    </li>
  );
}
