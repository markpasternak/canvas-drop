import { ArrowSquareOut, Buildings, LockSimple } from "@phosphor-icons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { CanvasListItem } from "../lib/api.js";
import { fullTime, relativeTime } from "../lib/format.js";
import { useMe } from "../lib/queries.js";
import { rowPrimaryActionClass } from "../lib/row-styles.js";
import {
  AccessBadge,
  accessRungLabel,
  Badge,
  ConceptBadge,
  PublicationBadge,
  ScopeBadge,
} from "./Badge.js";
import { previewCoverUrl } from "./CanvasCover.js";
import { CanvasGridCard, cardNameLinkClass } from "./CanvasGridCard.js";
import { CanvasListRow, rowNameLinkClass } from "./CanvasListRow.js";
import { CopyButton } from "./CopyButton.js";
import { conceptColor } from "./concept-colors.js";
import { coverType } from "./GenerativeCover.js";
import { Skeleton } from "./Skeleton.js";
import { Tag } from "./Tag.js";

const MAX_ROW_TAGS = 3;

/** Display title: the trimmed title, or the slug as a stable fallback. Shared so
 * the Your-canvases route renders identical titles to the list rows. */
export function canvasTitle(canvas: CanvasListItem): string {
  return canvas.title?.trim() || canvas.slug;
}

function canvasTags(canvas: CanvasListItem): string[] {
  return Array.isArray(canvas.tags)
    ? canvas.tags.filter((t): t is string => typeof t === "string")
    : [];
}

function RowBadges({ canvas, register }: { canvas: CanvasListItem; register?: boolean }) {
  const me = useMe().data;
  return (
    <>
      {canvas.starterExample && <Badge tone="accent">Example</Badge>}
      {/* Surface the lifecycle near the title only when it's not the happy
          Published state — the Publication column carries the full detail. */}
      {(register || canvas.publicationState !== "published") && (
        <span className="cd-state">
          <PublicationBadge state={canvas.publicationState} />
        </span>
      )}
      {/* Home tenant (plan 002): Personal vs the org workspace. Only shows for org members. */}
      <ScopeBadge canvas={canvas} orgs={me?.orgs ?? []} />
      {!register && <Audience canvas={canvas} />}
      {canvas.hasPassword && (
        <ConceptBadge concept="protected">
          <LockSimple size={12} weight="bold" aria-hidden />
          Protected
        </ConceptBadge>
      )}
    </>
  );
}

function RowTags({ tags }: { tags: string[] }) {
  if (tags.length === 0) {
    return <span className="text-subtle">No tags</span>;
  }
  const shown = tags.slice(0, MAX_ROW_TAGS);
  const extra = tags.length - shown.length;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {shown.map((tag) => (
        <Tag key={tag} size="xs">
          {tag}
        </Tag>
      ))}
      {extra > 0 && (
        <Tag size="xs" tone="subtle" title={`${extra} more tags`}>
          +{extra}
        </Tag>
      )}
    </span>
  );
}

/** Keep public exposure distinct. Routine audience and gallery facts share
 *  one quiet line, leaving badges for lifecycle, workspace and protection. */
function Audience({ canvas }: { canvas: CanvasListItem }) {
  const gallery = canvas.galleryTemplatable ? "templates" : canvas.galleryListed ? "listed" : null;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1 text-[0.8125rem] text-muted">
      {canvas.access === "public_link" ? (
        <AccessBadge access={canvas.access} />
      ) : (
        <span className="inline-flex items-center gap-1">
          {canvas.access === "whole_org" ? (
            <Buildings size={14} aria-hidden />
          ) : (
            <LockSimple size={14} aria-hidden />
          )}
          {accessRungLabel(canvas.access)}
        </span>
      )}
      {gallery && (
        <span>
          ·{" "}
          <span data-concept={gallery} className={conceptColor(gallery).text}>
            {gallery === "templates" ? "Template" : "Listed"}
          </span>
        </span>
      )}
    </span>
  );
}

/** Most recent activity on a canvas: the later of its last edit (settings/deploy
 *  bump `updatedAt`) and its last publish. Drives the "Edited …" row hint. Exported
 *  so the detail rail (DetailPanel) shares the exact same recency logic. */
export function lastActivity(canvas: CanvasListItem): number {
  return Math.max(canvas.updatedAt, canvas.lastDeploy?.createdAt ?? 0);
}

/**
 * The owner marker for a canvas the viewer EDITS but does not own (editor-roles plan,
 * R15): "owned by <name> · editor", falling back to the owner's email, then a neutral
 * label. Null for the viewer's own canvases so their rows read exactly as before.
 */
export function ownerMarker(canvas: Pick<CanvasListItem, "role" | "owner">): string | null {
  if (canvas.role !== "editor") return null;
  return `owned by ${ownerName(canvas)} · editor`;
}

/** The compact card form of {@link ownerMarker} ("editor · Ada") — a grid card has no room
 *  for the row's sentence, so the role leads and the owner's name follows. */
export function ownerBadge(canvas: Pick<CanvasListItem, "role" | "owner">): string | null {
  if (canvas.role !== "editor") return null;
  return `editor · ${ownerName(canvas)}`;
}

function ownerName(canvas: Pick<CanvasListItem, "owner">): string {
  return canvas.owner?.name?.trim() || canvas.owner?.email || "someone else";
}

function metaLine(canvas: CanvasListItem): string {
  return [
    ownerMarker(canvas) ?? (canvas.role === "owner" ? "Owner" : null),
    `Edited ${relativeTime(lastActivity(canvas))}`,
  ]
    .filter((part): part is string => !!part)
    .join(" · ");
}

/** Popularity summary (plan 004), shared by the row + card so the two never drift.
 *  `recentViews` is the trending 30-day count the "Most popular" sort ranks by; the
 *  tooltip adds the all-time total. `lastViewed` is a relative "Viewed Nd ago" line,
 *  or null when the canvas has never been viewed. */
function viewsSummary(canvas: CanvasListItem): {
  count: number;
  lastViewed: string | null;
  title: string;
} {
  const lastViewed = canvas.lastViewedAt ? `Viewed ${relativeTime(canvas.lastViewedAt)}` : null;
  const allTime = `${canvas.viewCount} all-time ${canvas.viewCount === 1 ? "view" : "views"}`;
  return {
    count: canvas.recentViews,
    lastViewed,
    title: `${canvas.recentViews} in the last 30 days · ${allTime}`,
  };
}

/** A right-aligned secondary stat (Published / Created) that fills the list row's
 *  wide-screen gutter without re-introducing the old dense column grid. */
function StatCol({
  label,
  primary,
  secondary,
  title,
}: {
  label: string;
  primary: string;
  secondary?: string | null;
  title?: string;
}) {
  return (
    <div className="w-32 text-right" title={title}>
      <div className="text-[0.6875rem] font-medium text-subtle">{label}</div>
      <div className="mt-0.5 truncate text-xs font-medium text-fg">{primary}</div>
      {secondary && <div className="truncate text-[0.6875rem] text-subtle">{secondary}</div>}
    </div>
  );
}

export function CanvasListHeader({
  register = false,
  selectable = false,
  allSelected = false,
  someSelected = false,
  onSelectAll,
}: {
  selectable?: boolean;
  register?: boolean;
  allSelected?: boolean;
  someSelected?: boolean;
  onSelectAll?: (next: boolean) => void;
} = {}) {
  const title = (
    <div className="flex items-center gap-3 border-border border-b text-xs font-medium text-muted lg:px-4 lg:py-2">
      {selectable && (
        <label className="flex min-h-11 cursor-pointer items-center gap-2 lg:min-h-0">
          <input
            type="checkbox"
            checked={allSelected}
            ref={(el) => {
              if (el) el.indeterminate = someSelected;
            }}
            onChange={(event) => onSelectAll?.(event.target.checked)}
            aria-label="Select all canvases on this page"
            className="size-4 shrink-0 cursor-pointer accent-accent max-sm:size-5"
          />
          <span className="lg:hidden">Select all</span>
        </label>
      )}
      <span className="hidden lg:block">Canvas</span>
    </div>
  );
  if (!register) return title;
  return (
    <div className="cd-register cd-register-head">
      {title}
      <span>Access</span>
      <span>Updated</span>
    </div>
  );
}

export function DefaultRowActions({ canvas }: { canvas: CanvasListItem }) {
  const title = canvasTitle(canvas);
  if (!canvas.lastDeploy) {
    return (
      <Link
        to="/canvases/$id/editor"
        params={{ id: canvas.id }}
        className={rowPrimaryActionClass}
        aria-label={`Continue setup for ${title}`}
      >
        Continue setup
      </Link>
    );
  }
  return (
    <>
      <a
        href={canvas.url}
        target="_blank"
        rel="noreferrer"
        aria-label={`Open ${title}`}
        className={rowPrimaryActionClass}
      >
        Open
        <ArrowSquareOut size={13} weight="bold" aria-hidden />
      </a>
      <CopyButton
        value={canvas.url}
        label="Copy link"
        ariaLabel={`Copy link for ${title}`}
        toastMessage="Link copied"
      />
    </>
  );
}

export function CanvasRow({
  register,
  canvas,
  actions,
  coverAction,
  selectable = false,
  selected = false,
  onSelectChange,
}: {
  canvas: CanvasListItem;
  actions?: ReactNode;
  coverAction?: ReactNode;
  /** Opt-in bulk-selection mode: renders a leading checkbox (Your-canvases). */
  selectable?: boolean;
  selected?: boolean;
  onSelectChange?: (next: boolean) => void;
  register?: boolean;
  /** The row's "Details" action (opening the inline detail rail) is wired by the
   *  caller directly to the Details button in the `actions` slot — the body click no
   *  longer routes through this component, so there is no `onActivate` body handler. */
}) {
  const title = canvasTitle(canvas);
  const tags = canvasTags(canvas);
  // The canvas's unified description (the field the overview edits, also shown in the
  // gallery — U21) so the line on the row matches what populates when you open it.
  const views = viewsSummary(canvas);
  const navigate = useNavigate();
  // The whole-row body click (and keyboard Enter/Space) opens the canvas's detail /
  // management page (`/canvases/$id` — Overview/Editor/Share/…). This is independent
  // of `onActivate`, which the explicit "Details" button uses to open the inline rail.
  const openDetail = () => navigate({ to: "/canvases/$id", params: { id: canvas.id } });

  return (
    <CanvasListRow
      hasDetails
      seed={canvas.id}
      previewUrl={
        canvas.hasPreview
          ? `${previewCoverUrl(canvas.url, "thumb")}&v=${canvas.updatedAt}`
          : undefined
      }
      selected={selected}
      onActivate={openDetail}
      nameLink={
        <Link
          to="/canvases/$id"
          params={{ id: canvas.id }}
          className={rowNameLinkClass}
          aria-label={`View details for ${title}`}
        >
          {title}
        </Link>
      }
      register={
        register
          ? {
              coverAction,
              address: canvas.url.replace(/^https?:\/\//, ""),
              access: <Audience canvas={canvas} />,
              updated: (
                <time
                  dateTime={new Date(lastActivity(canvas)).toISOString()}
                  title={fullTime(lastActivity(canvas))}
                >
                  {relativeTime(lastActivity(canvas))}
                </time>
              ),
            }
          : undefined
      }
      badges={<RowBadges canvas={canvas} register={register} />}
      meta={
        register ? (
          ownerMarker(canvas)
        ) : (
          <span className="mt-0.5 block sm:truncate" title={fullTime(lastActivity(canvas))}>
            {metaLine(canvas)}
          </span>
        )
      }
      description={canvas.description}
      tags={tags.length > 0 ? <RowTags tags={tags} /> : undefined}
      leading={
        selectable ? (
          <label className="grid cursor-pointer place-items-center max-sm:size-11">
            <input
              type="checkbox"
              checked={selected}
              onChange={(event) => onSelectChange?.(event.target.checked)}
              aria-label={`Select ${title}`}
              className="size-4 max-sm:size-5 shrink-0 cursor-pointer accent-accent"
            />
          </label>
        ) : undefined
      }
      stats={
        <StatCol
          label="Views"
          primary={`${views.count}`}
          secondary={views.lastViewed}
          title={views.title}
        />
      }
      actions={actions ?? <DefaultRowActions canvas={canvas} />}
    />
  );
}

export function ListSkeleton() {
  return (
    <ul className="divide-y divide-border max-lg:border-y max-lg:border-border" aria-hidden>
      {[0, 1, 2].map((i) => (
        <li key={i} className="flex items-center gap-3 py-5 sm:gap-4 sm:px-4">
          <Skeleton className="aspect-[3/2] w-[4.625rem] shrink-0 rounded-md sm:w-20" />
          <div className="min-w-0 flex-1 space-y-2 [&>*]:max-w-full">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-3 w-40" />
          </div>
          <Skeleton className="hidden h-8 w-24 shrink-0 sm:block" />
        </li>
      ))}
    </ul>
  );
}

/** Grid card — the preview-and-caption presentation behind the list/grid toggle, built
 *  on the shared {@link CanvasGridCard} so the owner grid and the public gallery read
 *  the same. Same data + same `actions` slot as {@link CanvasRow}; the preview stays
 *  clear and the caption groups identity, status and always-visible actions.
 *  The ONLY owner-vs-gallery
 *  difference is which slots get filled (here: lifecycle actions + bulk-select). */
export function CanvasCard({
  canvas,
  actions,
  coverAction,
  selectable = false,
  selected = false,
  onSelectChange,
}: {
  canvas: CanvasListItem;
  actions?: ReactNode;
  coverAction?: ReactNode;
  selectable?: boolean;
  selected?: boolean;
  onSelectChange?: (next: boolean) => void;
  /** See {@link CanvasRow}: the card body click navigates to the canvas detail page;
   *  the "Details" action (inline rail) is wired by the caller to the Details button
   *  in the `actions` slot, not to the body. */
}) {
  const title = canvasTitle(canvas);
  const navigate = useNavigate();
  const me = useMe().data;
  // Body click / Enter navigates to the canvas detail page (`/canvases/$id`); the
  // "Details" button in the actions slot opens the inline rail instead.
  const openDetail = () => navigate({ to: "/canvases/$id", params: { id: canvas.id } });

  return (
    <CanvasGridCard
      coverAction={coverAction}
      seed={canvas.id}
      title={title}
      description={canvas.starterExample ? canvas.description : undefined}
      previewUrl={
        canvas.hasPreview
          ? `${previewCoverUrl(canvas.url, "card")}&v=${canvas.updatedAt}`
          : undefined
      }
      coverType={coverType({
        templatable: canvas.galleryTemplatable,
        listed: canvas.galleryListed,
        protectedByPassword: canvas.hasPassword,
      })}
      status={canvas.publicationState}
      selected={selected}
      onActivate={openDetail}
      nameLink={
        <Link
          to="/canvases/$id"
          params={{ id: canvas.id }}
          className={cardNameLinkClass}
          aria-label={`View details for ${title}`}
        >
          {title}
        </Link>
      }
      badges={
        <>
          <span className="cd-state">
            <PublicationBadge state={canvas.publicationState} />
          </span>
          <Audience canvas={canvas} />
          {canvas.hasPassword && (
            <ConceptBadge concept="protected">
              <LockSimple size={12} weight="bold" aria-hidden /> Protected
            </ConceptBadge>
          )}
          {canvas.starterExample && <Badge tone="accent">Example</Badge>}
          {/* A canvas you edit but don't own is marked with its owner (editor-roles plan
              F1/R15) — the grid card's counterpart to the list row's meta line. */}
          {ownerBadge(canvas) && <ConceptBadge concept="shared">{ownerBadge(canvas)}</ConceptBadge>}
          <ScopeBadge canvas={canvas} orgs={me?.orgs ?? []} />
        </>
      }
      topLeft={
        selectable ? (
          <label className="grid cursor-pointer place-items-center max-sm:size-11">
            <input
              type="checkbox"
              checked={selected}
              onChange={(event) => onSelectChange?.(event.target.checked)}
              aria-label={`Select ${title}`}
              className="size-4 max-sm:size-5 cursor-pointer rounded accent-accent shadow-[var(--shadow-sm)]"
            />
          </label>
        ) : undefined
      }
      actions={actions ?? <DefaultRowActions canvas={canvas} />}
    />
  );
}

export function GridSkeleton() {
  return (
    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <li key={i} className="overflow-hidden rounded-xl border border-border bg-surface">
          <Skeleton className="aspect-[3/2] w-full rounded-none" />
          <div className="space-y-2 p-3">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-40" />
            <Skeleton className="h-8 w-full" />
          </div>
        </li>
      ))}
    </ul>
  );
}
