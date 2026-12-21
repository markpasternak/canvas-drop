import {
  Archive,
  ArrowSquareOut,
  Copy,
  CopySimple,
  Rows,
  SquaresFour,
  Trash,
  X,
} from "@phosphor-icons/react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CreateCanvasButton } from "../app-layout.js";
import { ActionMenu, ActionMenuItem } from "../components/ActionMenu.js";
import { ACCESS_FILTER_OPTIONS } from "../components/Badge.js";
import { BulkActionBar } from "../components/BulkActionBar.js";
import { Button } from "../components/Button.js";
import {
  CanvasCard,
  CanvasListHeader,
  CanvasRow,
  canvasTitle,
  GridSkeleton,
  ListSkeleton,
} from "../components/CanvasList.js";
import { CloneDialog } from "../components/CloneDialog.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";
import { type Concept, conceptColor } from "../components/concept-colors.js";
import { DetailDrawer } from "../components/DetailDrawer.js";
import { DetailPanel } from "../components/DetailPanel.js";
import {
  archivedEmptyState,
  EmptyState,
  filteredEmptyState,
  searchEmptyState,
} from "../components/EmptyState.js";
import { FilterBar, FilterChip, FilterSelect } from "../components/Filters.js";
import { FinishStrip, pickFinishCanvas } from "../components/FinishStrip.js";
import { PinMenuItem, PrivatePins } from "../components/PrivatePins.js";
import { SearchInput } from "../components/SearchInput.js";
import { SegmentedControl } from "../components/SegmentedControl.js";
import { PageHeader } from "../components/Surface.js";
import { TagFilter } from "../components/TagFilter.js";
import { useToast } from "../components/Toast.js";
import {
  type AccessFilter,
  ApiError,
  CANVASES_PAGE_SIZE,
  type CanvasListItem,
  type CanvasOwnerSummary,
} from "../lib/api.js";
import { useClipboardCopy } from "../lib/clipboard.js";
import { cn } from "../lib/cn.js";
import { useArchiveCanvas, useDeleteCanvas, useUnarchiveCanvas } from "../lib/mutations.js";
import { type CanvasView, persistOwnerView, resolveOwnerView } from "../lib/owner-view.js";
import { useCanvases, useCanvasTags, useMe, useSharedCanvases } from "../lib/queries.js";
import { rowPrimaryActionClass } from "../lib/row-styles.js";
import { useIndexLayout } from "../lib/skin.js";
import { useDebouncedUrlSearch } from "../lib/use-debounced-url-search.js";
import { useMediaQuery } from "../lib/use-media-query.js";
import { usePagination } from "../lib/use-pagination.js";
import type { CanvasesSearch } from "../router.js";
import Onboarding from "./onboarding.js";

const EMPTY_SUMMARY: CanvasOwnerSummary = {
  active: 0,
  archived: 0,
  shared: 0,
  protected: 0,
  listed: 0,
  templates: 0,
  neverDeployed: 0,
  owned: 0,
  edited: 0,
};

const STATE_CHIPS: Array<{
  key: keyof CanvasesSearch;
  label: string;
  countKey: keyof CanvasOwnerSummary;
  concept: Concept;
}> = [
  { key: "shared", label: "Shared", countKey: "shared", concept: "shared" },
  { key: "protected", label: "Protected", countKey: "protected", concept: "protected" },
  { key: "listed", label: "Listed", countKey: "listed", concept: "listed" },
  { key: "template", label: "Templates", countKey: "templates", concept: "templates" },
  {
    key: "undeployed",
    label: "Never published",
    countKey: "neverDeployed",
    concept: "neverDeployed",
  },
];

const CANVASES_SORT_OPTIONS = [
  { value: "updated", label: "Recently updated" },
  { value: "created", label: "Newest" },
  { value: "title", label: "Title A–Z" },
  { value: "popular", label: "Most popular" },
];

interface RowSelectionProps {
  selectable: boolean;
  selected: boolean;
  onSelectChange: (next: boolean) => void;
  /** Which presentation to render — the list row or the grid card. */
  view: CanvasView;
  register: boolean;
  /** Focus this canvas in the detail rail (body click / Enter); distinct from the
   *  multi-select checkbox above. */
  onActivate: () => void;
}

const MENU_ICON_SIZE = 15;

function DetailsAction({ title, onActivate }: { title: string; onActivate: () => void }) {
  return (
    <button
      type="button"
      onClick={onActivate}
      className={rowPrimaryActionClass}
      aria-label={`Show details for ${title}`}
    >
      Details
    </button>
  );
}

/** Active-list row: keep the primary work visible and tuck secondary/destructive
 * actions into the shared overflow menu. Never-deployed canvases route to setup
 * instead of pretending there is a useful public link to copy. */
function ActiveRow({
  canvas,
  register,
  selectable,
  selected,
  onSelectChange,
  view,
  onActivate,
}: { canvas: CanvasListItem } & RowSelectionProps) {
  const toast = useToast();
  const copy = useClipboardCopy();
  const archive = useArchiveCanvas(canvas.id);
  const del = useDeleteCanvas(canvas.id);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const title = canvasTitle(canvas);
  const navigate = useNavigate();
  const compact = view === "grid" || register;
  const deployed = canvas.publicationState === "published" && canvas.lastDeploy !== null;
  const RowComponent = view === "grid" ? CanvasCard : CanvasRow;

  if (canvas.status === "disabled") {
    return (
      <RowComponent
        canvas={canvas}
        register={register}
        actions={<DetailsAction title={title} onActivate={onActivate} />}
      />
    );
  }

  async function doArchive() {
    try {
      await archive.mutateAsync();
      toast("Canvas archived");
    } catch (err) {
      toast(err instanceof ApiError ? err.hint : "Couldn't archive", "error");
    }
  }

  async function doDelete() {
    try {
      await del.mutateAsync();
      setDeleteOpen(false);
      toast("Canvas deleted");
    } catch (err) {
      toast(err instanceof ApiError ? err.hint : "Couldn't delete", "error");
    }
  }

  return (
    <RowComponent
      canvas={canvas}
      selectable={selectable}
      selected={selected}
      onSelectChange={onSelectChange}
      register={register}
      coverAction={
        compact &&
        (deployed ? (
          <a
            className="cd-cover-action"
            href={canvas.url}
            target="_blank"
            rel="noreferrer"
            title={`Open ${title} in a new tab`}
            aria-label={`Open ${title}`}
          >
            <span>
              Open <ArrowSquareOut size={15} aria-hidden />
            </span>
          </a>
        ) : (
          <Link
            className="cd-cover-action cd-setup"
            to="/canvases/$id/editor"
            params={{ id: canvas.id }}
            aria-label={`Continue setup for ${title}`}
          >
            <span>Continue setup</span>
          </Link>
        ))
      }
      actions={
        <>
          {!compact && (
            <>
              {deployed ? (
                <a
                  href={canvas.url}
                  target="_blank"
                  rel="noreferrer"
                  className={rowPrimaryActionClass}
                  aria-label={`Open ${title}`}
                >
                  Open
                  <ArrowSquareOut size={13} weight="bold" aria-hidden />
                </a>
              ) : (
                <Link
                  to="/canvases/$id/editor"
                  params={{ id: canvas.id }}
                  className={rowPrimaryActionClass}
                  aria-label={`Continue setup for ${title}`}
                >
                  Continue setup
                </Link>
              )}
              <DetailsAction title={title} onActivate={onActivate} />
            </>
          )}
          <ActionMenu label={`More actions for ${title}`}>
            {compact && (
              <>
                {deployed ? (
                  <ActionMenuItem
                    href={canvas.url}
                    rel="noreferrer"
                    target="_blank"
                    icon={<ArrowSquareOut size={MENU_ICON_SIZE} aria-hidden />}
                  >
                    Open canvas
                  </ActionMenuItem>
                ) : (
                  <ActionMenuItem
                    onSelect={() =>
                      navigate({ to: "/canvases/$id/editor", params: { id: canvas.id } })
                    }
                  >
                    Continue setup
                  </ActionMenuItem>
                )}
                <ActionMenuItem restoreFocus onSelect={onActivate}>
                  Details
                </ActionMenuItem>
              </>
            )}
            {deployed && (
              <ActionMenuItem
                icon={<Copy size={MENU_ICON_SIZE} aria-hidden />}
                onSelect={() => copy(canvas.url, "Link copied")}
              >
                Copy link
              </ActionMenuItem>
            )}
            <ActionMenuItem
              icon={<CopySimple size={MENU_ICON_SIZE} aria-hidden />}
              onSelect={() => setCloneOpen(true)}
            >
              Duplicate
            </ActionMenuItem>
            <PinMenuItem id={canvas.id} />
            <ActionMenuItem
              icon={<Archive size={MENU_ICON_SIZE} aria-hidden />}
              onSelect={doArchive}
            >
              Archive
            </ActionMenuItem>
            {canvas.role !== "editor" && (
              <ActionMenuItem
                danger
                icon={<Trash size={MENU_ICON_SIZE} aria-hidden />}
                onSelect={() => setDeleteOpen(true)}
              >
                Delete
              </ActionMenuItem>
            )}
          </ActionMenu>
          <CloneDialog
            open={cloneOpen}
            onClose={() => setCloneOpen(false)}
            sourceId={canvas.id}
            sourceTitle={canvas.title}
            keepsPassword={canvas.hasPassword}
          />
          <ConfirmDialog
            open={deleteOpen && canvas.role !== "editor"}
            onClose={() => setDeleteOpen(false)}
            onConfirm={doDelete}
            title={`Delete “${title}”?`}
            actionLabel="Delete canvas"
            destructive
            holdToConfirm
            loading={del.isPending}
          >
            It goes offline and leaves your list. Recoverable for 30 days, then purged. Hold the
            button to confirm.
          </ConfirmDialog>
        </>
      }
    />
  );
}

/** Archived-list row: the live URL 404s while archived, so the trailing actions are
 * Unarchive (restore it) + Copy (the slug stays reserved) / Delete, not Open/Archive. */
function ArchivedRow({
  canvas,
  selectable,
  selected,
  onSelectChange,
  view,
  onActivate,
}: { canvas: CanvasListItem } & RowSelectionProps) {
  const toast = useToast();
  const copy = useClipboardCopy();
  const unarchive = useUnarchiveCanvas(canvas.id);
  const del = useDeleteCanvas(canvas.id);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const title = canvasTitle(canvas);
  const RowComponent = view === "grid" ? CanvasCard : CanvasRow;

  async function doDelete() {
    try {
      await del.mutateAsync();
      setDeleteOpen(false);
      toast("Canvas deleted");
    } catch (err) {
      toast(err instanceof ApiError ? err.hint : "Couldn't delete", "error");
    }
  }

  return (
    <RowComponent
      canvas={canvas}
      selectable={selectable}
      selected={selected}
      onSelectChange={onSelectChange}
      actions={
        <>
          {/* Body click navigates to the canvas detail page; "Details" opens the rail. */}
          <DetailsAction title={title} onActivate={onActivate} />
          <Button
            size="sm"
            variant="secondary"
            loading={unarchive.isPending}
            onClick={async () => {
              try {
                await unarchive.mutateAsync();
                toast("Canvas unarchived");
              } catch (err) {
                toast(err instanceof ApiError ? err.hint : "Couldn't unarchive", "error");
              }
            }}
          >
            Restore
          </Button>
          <ActionMenu label={`More actions for ${title}`}>
            <ActionMenuItem
              icon={<Copy size={MENU_ICON_SIZE} aria-hidden />}
              onSelect={() => copy(canvas.url, "Link copied")}
            >
              Copy reserved URL
            </ActionMenuItem>
            {canvas.role !== "editor" && (
              <ActionMenuItem
                danger
                icon={<Trash size={MENU_ICON_SIZE} aria-hidden />}
                onSelect={() => setDeleteOpen(true)}
              >
                Delete
              </ActionMenuItem>
            )}
          </ActionMenu>
          <ConfirmDialog
            open={deleteOpen && canvas.role !== "editor"}
            onClose={() => setDeleteOpen(false)}
            onConfirm={doDelete}
            title={`Delete “${title}”?`}
            actionLabel="Delete canvas"
            destructive
            holdToConfirm
            loading={del.isPending}
          >
            It leaves your list for good after 30 days. Recoverable until then. Hold the button to
            confirm.
          </ConfirmDialog>
        </>
      }
    />
  );
}

/** Active/Archived lifecycle switch. Archived canvases stay offline-but-kept (files,
 * settings, reserved URL) until restored or deleted — they live one tab away from the
 * active list here, replacing the old standalone Archived nav section. */
function ScopeToggle({
  value,
  onChange,
  summary,
}: {
  value: "active" | "archived";
  onChange: (s: "active" | "archived") => void;
  summary: CanvasOwnerSummary;
}) {
  return (
    <SegmentedControl
      aria-label="Canvas scope"
      value={value}
      onChange={onChange}
      items={[
        { value: "active", label: "Active", count: summary.active },
        { value: "archived", label: "Archived", count: summary.archived },
      ]}
    />
  );
}

/** List ⇄ grid layout switch. Mirrors the segmented styling of the scope toggle;
 *  the choice lives in the URL (`?view=grid`) so a layout is shareable + sticky. */
function ViewToggle({ value, onChange }: { value: CanvasView; onChange: (v: CanvasView) => void }) {
  return (
    <SegmentedControl
      aria-label="Canvas layout"
      className="sm:order-3"
      iconOnly
      value={value}
      onChange={onChange}
      items={[
        { value: "list", label: "List view", icon: Rows },
        { value: "grid", label: "Grid view", icon: SquaresFour },
      ]}
    />
  );
}

/** Shown when the owner has NO active canvases at all (not merely a filtered-empty
 * view). A brand-new user gets the onboarding first-run page; a user whose canvases
 * are ALL archived gets a pointer to the Archived view instead (showing "get
 * started" would wrongly imply they have nothing). The archived count comes from the
 * list response's inventory summary — already loaded here — so no extra request fires. */
function EmptyHome({ archivedCount }: { archivedCount: number }) {
  if (archivedCount > 0) {
    return (
      <EmptyState
        title="No active canvases"
        description={`All your canvases are archived (${archivedCount}). Restore one to bring it back live, or create a new canvas.`}
        action={
          <Link to="/" search={{ scope: "archived" }}>
            <Button variant="secondary" size="sm">
              View archived
            </Button>
          </Link>
        }
      />
    );
  }
  return <Onboarding />;
}

/** My-canvases-first (§6.9.1). Server-side filter/search/sort + offset pagination
 * (plan 005), all URL-driven so a filtered view is shareable and back-button-able.
 * Zero active canvases → onboarding, or a pointer to the Archived view when every
 * canvas is archived (see EmptyHome). Archived canvases live in their own view. */
export default function CanvasList() {
  const search = useSearch({ strict: false }) as CanvasesSearch;
  const navigate = useNavigate();
  // At `2xl` the detail rail is the inline sticky column; below it, the slide-in
  // drawer. Tracking the breakpoint here keeps the drawer's focus-trap +
  // body-scroll-lock from firing while the inline rail is the one on screen.
  const isXl = useMediaQuery("(min-width: 1536px)");

  const q = search.q?.trim() || undefined;
  const sort = search.sort ?? "updated";
  // Tag filter (U9): repeated `?tag=` serializes to an array, but TanStack's loose
  // parser hands a single `?tag=a` back as a bare string — normalize both shapes to
  // a clean string[] (drop blanks).
  const selectedTags = (
    Array.isArray(search.tag) ? search.tag : search.tag ? [search.tag] : []
  ).filter((t): t is string => typeof t === "string" && t.length > 0);
  const isPhone = useMediaQuery("(width < 40rem)");
  // The skin suggests a starting layout. Explicit views and saved choices still win.
  const indexLayout = useIndexLayout();
  const view = resolveOwnerView(search.view, indexLayout ? "list" : "grid");
  // Lifecycle scope: the active list (default) or the archived set. The attribute
  // chips (Shared/Listed/…) are active-only, so the archived view drops them.
  const archivedView = search.scope === "archived";
  // The access-rung filter, like the attribute chips, applies to the live set only.
  const access = archivedView ? undefined : search.access;
  // Tags, like the attribute chips + access filter, apply to the live set only.
  const tags = archivedView ? [] : selectedTags;
  // This route intentionally has no validateSearch (see router.tsx), so `page` can
  // arrive as a non-numeric string from a hand-edited/stale URL. Coerce defensively
  // — a junk `?page=` falls back to 1 rather than letting NaN wedge the pager.
  const rawPage = Number(search.page ?? 1);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const offset = (page - 1) * CANVASES_PAGE_SIZE;
  // Active NON-search filters (tags/access/state chips) — separate from `q` so the
  // empty-state selector can tell a search-empty from a filter-empty.
  const role = search.role === "owned" || search.role === "edited" ? search.role : undefined;
  const hasNonSearchFilters = archivedView
    ? false
    : Boolean(
        access ||
          tags.length > 0 ||
          role ||
          search.shared ||
          search.protected ||
          search.listed ||
          search.template ||
          search.undeployed,
      );
  const filtering = Boolean(q) || hasNonSearchFilters;
  const activeFilterCount = archivedView
    ? 0
    : Number(Boolean(access)) +
      tags.length +
      Number(Boolean(role)) +
      STATE_CHIPS.filter((chip) => Boolean(search[chip.key])).length;
  const [filtersOpen, setFiltersOpen] = useState(hasNonSearchFilters);
  // Reveal a newly narrowed view; a manually collapsed view still shows the count.
  useEffect(() => {
    if (hasNonSearchFilters) setFiltersOpen(true);
  }, [hasNonSearchFilters]);

  // Search box ⇆ URL `q`, debounced (shared with the admin canvases/users lists).
  const [text, setText] = useDebouncedUrlSearch(q, "/");

  const { data, isLoading, isError, isPlaceholderData, refetch } = useCanvases({
    q,
    access,
    tag: tags.length > 0 ? tags : undefined,
    shared: archivedView ? undefined : search.shared,
    protected: archivedView ? undefined : search.protected,
    listed: archivedView ? undefined : search.listed,
    template: archivedView ? undefined : search.template,
    undeployed: archivedView ? undefined : search.undeployed,
    scope: archivedView ? "archived" : "active",
    role: archivedView ? undefined : role,
    sort,
    limit: CANVASES_PAGE_SIZE,
    offset,
  });
  // The owner's complete tag vocabulary (across ALL their canvases, every page/
  // filter), for the TagFilter control — symmetric to the gallery's facets.
  const canvasTags = useCanvasTags();
  const sharedPeek = useSharedCanvases({ limit: 1 });

  // A refetch that drops below the current page (e.g. a canvas was archived while
  // on the last page) snaps back to page 1 rather than showing an empty page.
  // Gated on !isPlaceholderData so a stale keepPreviousData total can't trigger a
  // spurious reset mid-navigation.
  useEffect(() => {
    if (!isPlaceholderData && data && data.total > 0 && offset >= data.total) {
      navigate({ to: "/", search: (prev) => ({ ...prev, page: 1 }) });
    }
  }, [data, isPlaceholderData, offset, navigate]);

  // Bulk selection (Your-canvases multi-edit). Selection is per-view: any change of
  // page, scope, search, or filter clears it, since selecting then navigating to a
  // different result set would act on ids the user can no longer see. Keyed on the
  // scalar filter inputs so it resets exactly when the visible set can change.
  const accountId = useMe().data?.id;
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional reset on any filter/scope/page change, not on `selected` identity.
  useEffect(() => {
    setSelected(new Set());
    setSelecting(false);
  }, [
    accountId,
    archivedView,
    page,
    q,
    access,
    role,
    // Joined into a stable string so a tag add/remove resets selection without an
    // array-identity dependency.
    tags.join(","),
    sort,
    search.shared,
    search.protected,
    search.listed,
    search.template,
    search.undeployed,
  ]);

  function toggleSelected(id: string, next: boolean) {
    setSelected((prev) => {
      const copy = new Set(prev);
      if (next) copy.add(id);
      else copy.delete(id);
      return copy;
    });
  }

  function toggle(key: keyof CanvasesSearch) {
    const nextOn = !search[key];
    navigate({
      to: "/",
      search: (prev) => ({ ...prev, [key]: nextOn ? true : undefined, page: 1 }),
    });
  }
  /** The owned / edited chips are mutually exclusive: clicking the active one clears it. */
  function setRole(next: "owned" | "edited") {
    navigate({
      to: "/",
      search: (prev) => ({ ...prev, role: role === next ? undefined : next, page: 1 }),
    });
  }
  function setSort(next: string) {
    navigate({
      to: "/",
      search: (prev) => ({
        ...prev,
        sort: next === "updated" ? undefined : (next as CanvasesSearch["sort"]),
        page: 1,
      }),
    });
  }
  function setView(next: CanvasView) {
    // An explicit toggle persists the per-device choice across visits. Also set `?view=`
    // for the current visit so the layout reflects immediately and the URL stays
    // shareable. Layout is a pure view concern — preserve filters/scope/page.
    persistOwnerView(next);
    navigate({
      to: "/",
      search: (prev) => ({ ...prev, view: next }),
    });
  }
  function setAccess(next: string) {
    navigate({
      to: "/",
      search: (prev) => ({
        ...prev,
        access: next === "all" ? undefined : (next as AccessFilter),
        page: 1,
      }),
    });
  }
  function setTags(next: string[]) {
    navigate({
      to: "/",
      search: (prev) => ({ ...prev, tag: next.length > 0 ? next : undefined, page: 1 }),
    });
  }
  // The search-empty action clears ONLY `q`, preserving every other active filter
  // (tags/access/state chips/scope). setText("") fires the immediate-clear path in
  // useDebouncedUrlSearch, which patches `q: undefined` while keeping the rest.
  function clearSearch() {
    setText("");
  }
  function clearFilters() {
    setText("");
    // Preserve the scope and the layout from a shared link for this visit.
    navigate({
      to: "/",
      search: { scope: archivedView ? "archived" : undefined, view: search.view },
    });
  }
  function setScope(next: "active" | "archived") {
    navigate({
      to: "/",
      search: (prev) => ({
        ...prev,
        scope: next === "archived" ? "archived" : undefined,
        // Attribute chips + the access filter are active-only — drop on entering the archive.
        ...(next === "archived"
          ? {
              access: undefined,
              shared: undefined,
              protected: undefined,
              listed: undefined,
              template: undefined,
              undeployed: undefined,
              role: undefined,
            }
          : {}),
        page: 1,
      }),
    });
  }
  function goToPage(next: number) {
    navigate({ to: "/", search: (prev) => ({ ...prev, page: next }) });
  }
  // The detail-rail focus (plan rebrand P4): a single "focused" canvas in the URL
  // (`?selected=<id>`), distinct from the multi-select checkbox set. Patch search,
  // preserving view/scope/filters/page so a focus survives every other axis.
  function setFocused(id: string | undefined) {
    navigate({ to: "/", search: (prev) => ({ ...prev, selected: id }) });
  }
  // Duplicate from the detail rail (P4 / U4): opens the SAME shared CloneDialog the
  // rows use, for the focused canvas. Any owned canvas can be cloned (the rows clone
  // unconditionally), so this is offered for every focused canvas — not gated on
  // templatable the way the gallery is (that gate is for OTHER people's canvases).
  // (State + the "reset on focus change" effect live below `focusedId`.)

  const total = data?.total ?? 0;
  // An old page is never an actionable selection in the new scope.
  const items = isPlaceholderData ? [] : (data?.canvases ?? []);
  const summary = data?.summary ?? EMPTY_SUMMARY;
  // U11 task-first sparse strip: surface ONE unfinished/most-recent canvas above the
  // list when the library is sparse. Only on the active scope's first, unfiltered page
  // — a filtered/searched/paged/archived view is a deliberate query, not the "what
  // should I finish?" home. The picker decides sparseness + which canvas; null hides it.
  // The zero-state is handled separately (pristineEmpty → Onboarding), so the strip
  // never competes with onboarding.
  const finishCanvas =
    !archivedView && !filtering && page === 1 ? pickFinishCanvas(items, summary.active) : null;
  // Distinct tags to offer in the TagFilter — the owner's COMPLETE tag vocabulary
  // across all their canvases (the server-side `/api/canvases/tags` facet via
  // useCanvasTags), not just the tags on the current page. So a tag on a canvas off
  // the current page/filter is still offered. Union in the already-selected tags so an
  // active selection stays listed (and removable) even when its own filter narrows the
  // page to no carriers, or if the facet hasn't loaded yet.
  const availableTags = [...new Set([...(canvasTags.data?.tags ?? []), ...selectedTags])].sort(
    (a, b) => a.localeCompare(b),
  );
  // The focused canvas for the detail rail (U3 consumes this). Validate against the
  // visible page so a stale/unknown `?selected=` is simply ignored rather than
  // pointing the rail at a canvas that isn't here.
  const focusedId =
    typeof search.selected === "string" && items.some((c) => c.id === search.selected)
      ? search.selected
      : undefined;
  // The focused canvas object for the detail rail (U3), looked up from the
  // already-loaded page items — no extra request. `null` → DetailPanel's empty state.
  const focusedCanvas = focusedId ? (items.find((c) => c.id === focusedId) ?? null) : null;
  // Duplicate from the detail rail (P4 / U4): opens the SAME shared CloneDialog the
  // rows use, for the focused canvas. Reset whenever the focus changes (or clears)
  // so the dialog never points at a canvas other than the one it was opened for.
  const [cloneOpen, setCloneOpen] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on focus change, not on `cloneOpen`.
  useEffect(() => {
    setCloneOpen(false);
  }, [focusedId]);
  const { from, to, hasPrev, hasNext } = usePagination({
    total,
    offset,
    itemCount: items.length,
    page,
  });
  // Select-all operates on the visible page only (selection is per-view).
  const eligible = items.filter((c) => c.status !== "disabled");
  const selectedOnPage = eligible.filter((c) => selected.has(c.id));
  const selectable = eligible.length > 0 && (!isPhone || selecting || selectedOnPage.length > 0);
  function endSelection() {
    setSelected(new Set());
    setSelecting(false);
  }
  const allSelected = eligible.length > 0 && selectedOnPage.length === eligible.length;
  const someSelected = selectedOnPage.length > 0 && !allSelected;
  function toggleSelectAll(next: boolean) {
    setSelected(next ? new Set(eligible.map((c) => c.id)) : new Set());
  }
  const resultLabel =
    total === 0
      ? archivedView
        ? "No archived canvases"
        : "No canvases"
      : `Showing ${from}–${to} of ${total}`;

  // The owner has no active canvases at all (not a filtered-empty view) → the
  // onboarding / all-archived pointer, with no filter controls over it. Keyed on
  // an empty result with no active filter (and a zero total), so a populated page
  // always shows its rows.
  const pristineEmpty =
    !isPlaceholderData &&
    !archivedView &&
    Boolean(data) &&
    items.length === 0 &&
    total === 0 &&
    !filtering;

  useEffect(() => {
    if (pristineEmpty && summary.archived === 0 && (sharedPeek.data?.total ?? 0) > 0) {
      navigate({ to: "/shared", replace: true });
    }
  }, [navigate, pristineEmpty, sharedPeek.data?.total, summary.archived]);

  // Whether to render the inline (xl) detail rail: only when a canvas is focused
  // AND we're showing the library (the pristine onboarding view has no rail). When
  // nothing is focused the library spans full width and the page looks as it did
  // before the rail existed (the grid collapses to a single column).
  const showRail = !pristineEmpty && focusedCanvas !== null;

  // Inline rail (xl) dismissal: unlike the drawer it has no scrim, so wire its own
  // outside-click + Escape to clear the focus. An outside click clears only when it
  // lands on truly-empty space — NOT on the rail itself, NOT on a canvas row/card
  // (clicking another row reselects via its own handler), and NOT on an interactive
  // control (links/buttons/menus keep their behavior). Escape always clears. Gated on
  // the inline rail being the one on screen (`isXl`) so it never fights the drawer's
  // own Escape/scrim handling below xl.
  // biome-ignore lint/correctness/useExhaustiveDependencies: setFocused only delegates to the identity-stable router navigate, so the listener closure stays correct across focus changes; re-bind only when the inline rail toggles.
  useEffect(() => {
    if (!showRail || !isXl) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target;
      if (!(target instanceof Element)) return;
      // Inside the rail, on a row/card, or on any interactive control → leave the
      // selection alone (those have their own click semantics).
      if (
        target.closest("[data-detail-rail]") ||
        target.closest("[data-canvas-item]") ||
        // Also skip an overlay's own dismiss backdrop (a dialog/drawer opened FROM
        // the rail, e.g. Duplicate): its scrim is role="presentation", so clicking
        // it to close the dialog must not also clear the rail focus underneath.
        target.closest(
          "a, button, input, select, textarea, summary, [role='button'], [role='dialog'], [role='presentation']",
        )
      ) {
        return;
      }
      setFocused(undefined);
    }
    function onKey(e: KeyboardEvent) {
      // Yield to any higher-level overlay that already handled Escape (e.g. the
      // account menu calls preventDefault on its own Escape) so closing a popover
      // doesn't also clear the rail selection underneath.
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector('[aria-modal="true"]:not([data-state="closed"])')
      )
        setFocused(undefined);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showRail, isXl]);

  const register = indexLayout && !archivedView && view === "list";
  const Row = archivedView ? ArchivedRow : ActiveRow;
  const rows = items.map((canvas) => (
    <Row
      key={canvas.id}
      canvas={canvas}
      view={view}
      register={register}
      selectable={selectable}
      selected={selected.has(canvas.id)}
      onSelectChange={(next) => toggleSelected(canvas.id, next)}
      onActivate={() => setFocused(canvas.id)}
    />
  ));

  return (
    // The focused canvas (detail rail, U3) rides as a data attribute so route tests
    // (and U1) can assert the focus without depending on the rail's DOM.
    <div
      className="cd-library space-y-3 sm:space-y-6"
      data-selected-canvas={focusedId ?? undefined}
    >
      {/* Index moves Create from the desktop rail to the title. Phones keep it in the toolbar. */}
      <PageHeader
        title="Your canvases"
        className="max-sm:flex-row max-sm:items-center max-sm:justify-between border-none"
        actions={
          indexLayout && !isPhone ? (
            <CreateCanvasButton className="max-lg:hidden" />
          ) : (
            isPhone &&
            eligible.length > 0 && (
              <button
                type="button"
                className="min-h-11 rounded-md px-1 text-sm font-medium text-accent hover:underline"
                onClick={selectable ? endSelection : () => setSelecting(true)}
              >
                {selectable ? "Done" : "Select"}
              </button>
            )
          )
        }
      />

      {pristineEmpty && <PrivatePins />}
      {/* Two-pane layout (U3): the library + an additive right rail. At `2xl` the rail
          is an inline sticky column (~340px) shown only when a canvas is focused;
          below `2xl` it becomes the slide-in DetailDrawer further down. When nothing
          is focused the library is full width and nothing else changes. */}
      <div
        className={cn(
          "gap-6",
          showRail ? "2xl:grid 2xl:grid-cols-[minmax(0,1fr)_320px] 2xl:items-start" : "",
        )}
      >
        <div className="min-w-0 space-y-2 sm:space-y-4">
          {pristineEmpty ? (
            <EmptyHome archivedCount={summary.archived} />
          ) : (
            <>
              {/* U11 — additive task-first strip above the stats + filters + list.
                  Condition-driven (no dismiss); absent on a dense or filtered view. */}
              {finishCanvas && <FinishStrip canvas={finishCanvas} />}

              <div className="cd-scope flex flex-wrap items-center justify-between gap-x-3 border-b border-border">
                <ScopeToggle
                  value={archivedView ? "archived" : "active"}
                  onChange={setScope}
                  summary={summary}
                />
                {!archivedView && <PrivatePins />}
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <div className="flex w-full items-center gap-2 sm:contents">
                  <SearchInput
                    value={text}
                    onChange={setText}
                    className="max-sm:min-w-0 sm:mr-auto sm:max-w-md"
                    placeholder={isPhone ? "Search" : "Search canvases"}
                    aria-label="Search your canvases"
                    title="Search is forgiving — it matches names, descriptions, tags, and slugs (case-, accent-, and spacing-insensitive)."
                  />
                  {!archivedView && (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="max-sm:min-h-11 max-sm:px-4 sm:order-2"
                      aria-expanded={filtersOpen}
                      aria-controls="canvas-library-filters"
                      onClick={() => setFiltersOpen((open) => !open)}
                    >
                      Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
                    </Button>
                  )}
                </div>
                <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:contents">
                  <FilterSelect
                    label="Sort your canvases"
                    align={isPhone ? "start" : "end"}
                    className="max-sm:min-h-11 max-sm:min-w-0 max-sm:gap-1.5 max-sm:border-0 max-sm:bg-transparent max-sm:px-0 max-sm:font-medium"
                    options={CANVASES_SORT_OPTIONS}
                    value={sort}
                    onValueChange={setSort}
                  />
                  <ViewToggle value={view} onChange={setView} />
                </div>
              </div>

              {/* Attribute filters apply to the live set only. */}
              {!archivedView && (
                <div id="canvas-library-filters" hidden={!filtersOpen}>
                  <div className="grid gap-4 border-y border-border py-4 sm:grid-cols-2 2xl:grid-cols-3">
                    {summary.edited > 0 && (
                      <fieldset className="min-w-0 space-y-2">
                        <legend className="mb-2 text-sm font-medium text-muted">Your role</legend>
                        <FilterBar>
                          <FilterChip active={role === "owned"} onClick={() => setRole("owned")}>
                            <span>Owned by me</span>
                            <span className="text-xs tabular-nums text-subtle" aria-hidden>
                              {summary.owned}
                            </span>
                          </FilterChip>
                          <FilterChip active={role === "edited"} onClick={() => setRole("edited")}>
                            <span>Editing</span>
                            <span className="text-xs tabular-nums text-subtle" aria-hidden>
                              {summary.edited}
                            </span>
                          </FilterChip>
                        </FilterBar>
                      </fieldset>
                    )}
                    {[
                      { label: "Access", keys: ["shared", "protected"] },
                      { label: "Discovery", keys: ["listed", "template"] },
                      { label: "Publication", keys: ["undeployed"] },
                    ].map((group) => (
                      <fieldset key={group.label} className="min-w-0 space-y-2">
                        <legend className="mb-2 text-sm font-medium text-muted">
                          {group.label}
                        </legend>
                        <FilterBar>
                          {group.label === "Access" && (
                            <FilterSelect
                              label="Filter by access"
                              align="start"
                              options={ACCESS_FILTER_OPTIONS}
                              value={access ?? "all"}
                              onValueChange={setAccess}
                            />
                          )}
                          {STATE_CHIPS.filter((chip) => group.keys.includes(chip.key)).map(
                            (chip) => (
                              <FilterChip
                                key={chip.key}
                                active={Boolean(search[chip.key])}
                                onClick={() => toggle(chip.key)}
                                dotClassName={conceptColor(chip.concept).dot}
                              >
                                <span>{chip.label}</span>
                                <span className="text-xs tabular-nums text-subtle" aria-hidden>
                                  {summary[chip.countKey]}
                                </span>
                              </FilterChip>
                            ),
                          )}
                        </FilterBar>
                      </fieldset>
                    ))}
                    {availableTags.length > 0 && (
                      <fieldset className="min-w-0">
                        <legend className="mb-2 text-sm font-medium text-muted">Tags</legend>
                        <TagFilter
                          availableTags={availableTags}
                          selected={tags}
                          onChange={setTags}
                        />
                      </fieldset>
                    )}
                  </div>
                </div>
              )}

              <div
                className={cn(
                  "flex flex-wrap items-center justify-between gap-3",
                  !filtering &&
                    !isLoading &&
                    !isPlaceholderData &&
                    !hasPrev &&
                    !hasNext &&
                    !(selectable && view === "grid") &&
                    "sr-only",
                )}
              >
                {selectable && view === "grid" && items.length > 0 && (
                  <label className="flex min-h-11 w-fit cursor-pointer sm:min-h-0 items-center gap-2 text-xs font-medium text-muted">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someSelected;
                      }}
                      onChange={(event) => toggleSelectAll(event.target.checked)}
                      aria-label="Select all canvases on this page"
                      className="size-4 cursor-pointer accent-accent"
                    />
                    Select all
                  </label>
                )}
                <p className="text-xs text-subtle">
                  {isLoading || isPlaceholderData ? "Loading canvases..." : resultLabel}
                </p>
                {filtering && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="h-8 rounded-md px-2 text-xs font-medium text-subtle transition-colors hover:bg-surface-hover hover:text-fg"
                  >
                    Clear all
                  </button>
                )}
              </div>

              {(isLoading || isPlaceholderData) &&
                (view === "grid" ? <GridSkeleton /> : <ListSkeleton />)}

              {isError && (
                <EmptyState
                  title="Couldn't load your canvases"
                  description="We couldn't reach your canvases just now. Try again."
                  action={
                    <Button variant="secondary" size="sm" onClick={() => refetch()}>
                      Try again
                    </Button>
                  }
                />
              )}

              {/* Per-state empty (U9, U7 variants). A pristine no-canvas list never
                  reaches here (it short-circuits to EmptyHome/Onboarding above). The
                  variant is chosen by context, search before non-search filters so
                  "Clear search" preserves any other active filters:
                    • a search term present  → searchEmptyState   (clears only `q`)
                    • active non-search filters → filteredEmptyState (clears all)
                    • archived scope, nothing  → archivedEmptyState  (→ active list) */}
              {data &&
                !isPlaceholderData &&
                items.length === 0 &&
                (q ? (
                  <EmptyState {...searchEmptyState({ term: q, onClearSearch: clearSearch })} />
                ) : hasNonSearchFilters ? (
                  <EmptyState {...filteredEmptyState({ onClearFilters: clearFilters })} />
                ) : archivedView ? (
                  <EmptyState
                    {...archivedEmptyState({
                      action: (
                        <Link to="/" search={{}}>
                          <Button variant="secondary" size="sm">
                            View active canvases
                          </Button>
                        </Link>
                      ),
                    })}
                  />
                ) : null)}

              {items.length > 0 && (
                <>
                  {selectedOnPage.length > 0 && (
                    <BulkActionBar
                      selectedIds={selectedOnPage.map((row) => row.id)}
                      canDelete={selectedOnPage.every((row) => row.role !== "editor")}
                      scope={archivedView ? "archived" : "active"}
                      onClear={endSelection}
                      onResult={(result) => {
                        if (result.failed.length) setSelected(new Set(result.failed));
                        else endSelection();
                      }}
                    />
                  )}
                  {view === "grid" ? (
                    <div className="space-y-3">
                      <ul
                        className={cn(
                          "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3",
                          // When the inline detail rail is showing at xl (alongside
                          // the 15rem left nav), a 4-col grid crushes cards to ~140px
                          // on 1280–1440px. Cap at 3 cols while the rail occupies the
                          // row; only go to 4 when the library spans full width.
                          !(showRail && isXl) && "xl:grid-cols-3 2xl:grid-cols-4",
                        )}
                      >
                        {rows}
                      </ul>
                    </div>
                  ) : (
                    <div>
                      <CanvasListHeader
                        register={register}
                        selectable={selectable}
                        allSelected={allSelected}
                        someSelected={someSelected}
                        onSelectAll={toggleSelectAll}
                      />
                      <ul className="divide-y divide-border max-lg:border-b max-lg:border-border">
                        {rows}
                      </ul>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <p className="text-xs text-subtle">{resultLabel}</p>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!hasPrev}
                        onClick={() => goToPage(page - 1)}
                      >
                        Previous
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!hasNext}
                        onClick={() => goToPage(page + 1)}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>

        {/* Inline rail — `2xl` and up only; the drawer below covers narrower widths.
            Pinned full-height (sticky + viewport height) so it stays in place while the
            library scrolls, with its own internal scroll for long detail. A flat
            hairline divides it from the library (no boxy card — the DetailPanel is
            chrome-less). Gated on `isXl` (not just a `hidden 2xl:flex` CSS class) so
            below `2xl` only the drawer renders the DetailPanel — one details region. */}
        {showRail && isXl && (
          <div
            className="sticky top-6 hidden h-[calc(100dvh-3rem)] flex-col border-border border-l pl-6 2xl:flex"
            data-detail-rail
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <span className="text-sm font-medium text-muted">Canvas details</span>
              <button
                type="button"
                aria-label="Close canvas details"
                onClick={() => setFocused(undefined)}
                className="cd-touch-target grid size-9 place-items-center rounded-md text-muted hover:bg-surface-hover hover:text-fg"
              >
                <X size={18} aria-hidden />
              </button>
            </div>
            <DetailPanel canvas={focusedCanvas} onDuplicate={() => setCloneOpen(true)} />
          </div>
        )}
      </div>

      {/* Slide-in drawer — below `2xl`. Opens when a canvas is focused; Escape, the
          scrim, or the close button all clear the selection. Hidden at `2xl` (the
          inline rail takes over) via the drawer's own `2xl:hidden`. */}
      <DetailDrawer
        open={focusedCanvas !== null && !isXl}
        onClose={() => setFocused(undefined)}
        label="Canvas details"
      >
        <DetailPanel canvas={focusedCanvas} onDuplicate={() => setCloneOpen(true)} />
      </DetailDrawer>

      {/* One shared CloneDialog for the rail's Duplicate (both the inline + drawer
          DetailPanel route through it). Mounted once at the route level — keyed to
          the focused canvas — so the inline and drawer instances don't each carry a
          dialog. Confirming clones + navigates to the new canvas's editor. */}
      {focusedCanvas && (
        <CloneDialog
          open={cloneOpen}
          onClose={() => setCloneOpen(false)}
          sourceId={focusedCanvas.id}
          sourceTitle={focusedCanvas.title}
          keepsPassword={focusedCanvas.hasPassword}
        />
      )}
    </div>
  );
}
