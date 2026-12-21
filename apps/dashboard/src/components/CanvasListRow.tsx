import type { ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { isInteractiveTarget, rowHoverClass } from "../lib/row-styles.js";
import { CanvasCover } from "./CanvasCover.js";
import { type CoverType, coverType } from "./GenerativeCover.js";

/**
 * The ONE shared list row, used by BOTH the owner list (Your-canvases list view)
 * and the public gallery list mode (UX-sweep R2). The two are near-identical: a
 * hero thumbnail, the name link + badges, a quiet meta line, a description, tag
 * pills, an optional wide-screen stat gutter, and a trailing actions cluster. The
 * only gallery-specific differentiator is the template ("Use template") affordance,
 * which the caller passes into the `actions` slot.
 *
 * Accessibility mirrors the grid card: the cover is `aria-hidden` (decorative), the
 * caller's `nameLink` (router <Link> or external <a>) is the single labelled
 * affordance, and the whole-row click is a convenience layer that ignores clicks on
 * interactive controls.
 */

export { coverType };

export const rowNameLinkClass =
  "min-w-0 max-w-full basis-full max-sm:line-clamp-2 max-sm:[overflow-wrap:anywhere] sm:truncate rounded-sm font-semibold text-card tracking-[-0.012em] leading-snug text-fg underline-offset-2 outline-none transition-colors hover:text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent/50";

export interface CanvasListRowProps {
  /** Stable seed for the generative fallback cover (the canvas id). */
  seed: string;
  /** Real screenshot preview URL (thumb rendition), or undefined for the fallback. */
  previewUrl?: string;
  /** Cover content axis — drives the (aria-hidden) fallback marker. */
  coverType?: CoverType;
  /** Index keeps the same management link and activation behavior in a register. */
  register?: { coverAction?: ReactNode; address: string; access: ReactNode; updated: ReactNode };
  /** A router <Link> or external <a>. */
  nameLink: ReactNode;
  /** Whole-row navigation (mirrors the name link target). */
  onActivate: () => void;
  /** Status / access / template badges shown by the title. */
  badges?: ReactNode;
  /** A quiet identity/meta line under the title (slug, visibility, edited-time, …). */
  meta?: ReactNode;
  /** One-line description; truncated with a tooltip (title attr) on overflow. */
  description?: string | null;
  /** Tag pills row. */
  tags?: ReactNode;
  /** Wide-screen (lg) right-aligned stat gutter (owner: Published/Views/Created). */
  stats?: ReactNode;
  /** Owner rows also show the full description and tags in Details. */
  hasDetails?: boolean;
  /** Leading bulk-select checkbox (owner only). */
  leading?: ReactNode;
  /** Trailing actions cluster (owner: Details/Open/menu; gallery: Use-template/menu). */
  actions?: ReactNode;
  /** Selected (owner bulk-select) tint. */
  selected?: boolean;
}

export function CanvasListRow({
  seed,
  previewUrl,
  coverType: type,
  nameLink,
  register,
  onActivate,
  badges,
  meta,
  description,
  tags,
  stats,
  hasDetails = false,
  leading,
  actions,
  selected = false,
}: CanvasListRowProps) {
  const desc = description?.trim() || undefined;
  return (
    // The <li> stays non-interactive (no role/tabIndex) per biome's a11y rules; the
    // name link is the keyboard affordance. The whole-row pointer-click (and
    // Enter/Space when focus is on the row, not a control) navigates.
    <li
      data-canvas-item
      className={cn(
        "relative cursor-pointer py-2.5 sm:py-3 sm:px-2 lg:px-4 lg:py-2",
        rowHoverClass,
        selected && "bg-accent-subtle",
      )}
      onClick={(event) => {
        if (isInteractiveTarget(event.target)) return;
        onActivate();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (isInteractiveTarget(event.target)) return;
        event.preventDefault();
        onActivate();
      }}
    >
      {register ? (
        <div className="cd-register">
          <div className="cd-identity flex min-w-0 items-center gap-3 lg:gap-4">
            {leading}
            <div
              className={cn(
                "cd-thumb relative shrink-0 overflow-hidden rounded-md",
                !!leading && "max-sm:hidden",
              )}
            >
              <CanvasCover seed={seed} previewUrl={previewUrl} type={type} plain />
              {register.coverAction}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {nameLink}
                {badges}
              </div>
              <p className="mt-1 truncate font-mono text-xs text-muted" title={register.address}>
                {register.address}
              </p>
              {meta && <p className="truncate text-xs text-muted">{meta}</p>}
            </div>
          </div>
          <div className="cd-access flex min-w-0 flex-wrap items-center gap-1.5">
            {register.access}
          </div>
          <div className="cd-updated text-muted text-xs">{register.updated}</div>
          <div className="cd-commands">{actions}</div>
        </div>
      ) : (
        <>
          {/* On a phone the menu sits by the title. Keep its touch target clear of
          the title link, including on rows with long project or workspace names. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:gap-x-4">
            <div className="flex min-w-0 grow basis-full items-start gap-3 sm:items-center sm:gap-4 lg:basis-0">
              {leading}
              {/* Hero thumbnail (decorative; the name is the affordance). The row thumb is
              too small to legibly overlay a title, so it stays the plain seeded mesh —
              pure background, no baked-in text — the row's own columns carry the labels. */}
              <div
                className={cn(
                  "aspect-[3/2] w-[4.625rem] shrink-0 overflow-hidden rounded-md border border-border/60 max-sm:mt-1 sm:w-20",
                  !!leading && "max-sm:hidden",
                )}
              >
                <CanvasCover seed={seed} previewUrl={previewUrl} type={type} plain />
              </div>
              <div className="min-w-0 flex-1 max-sm:pr-10">
                <div className="flex min-w-0 flex-wrap items-center gap-1 sm:gap-1.5">
                  {nameLink}
                  {badges && (
                    <span className="flex min-w-0 flex-wrap items-center gap-1">{badges}</span>
                  )}
                </div>
                {meta && (
                  <div
                    data-row-meta
                    className="mt-0.5 text-xs text-subtle max-sm:[overflow-wrap:anywhere] sm:truncate"
                  >
                    {meta}
                  </div>
                )}
                {desc && (
                  <div
                    className={cn(
                      "mt-1 truncate text-xs text-muted",
                      hasDetails && "max-sm:hidden",
                    )}
                    title={desc}
                  >
                    {desc}
                  </div>
                )}
                {tags && <div className={cn("mt-1.5", hasDetails && "max-sm:hidden")}>{tags}</div>}
              </div>
            </div>

            {stats && <div className="hidden shrink-0 items-center gap-8 lg:flex">{stats}</div>}

            {actions && (
              <div
                className={cn(
                  "flex max-w-full flex-wrap items-center gap-1 max-sm:gap-4 sm:ml-auto lg:shrink-0 max-sm:[&_[data-action-menu]]:absolute max-sm:[&_[data-action-menu]]:right-0 max-sm:[&_[data-action-menu]]:top-1",
                  leading ? "max-sm:ml-14" : "max-sm:ml-[5.375rem]",
                )}
              >
                {actions}
              </div>
            )}
          </div>
        </>
      )}
    </li>
  );
}
