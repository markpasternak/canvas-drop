import { Link, useMatchRoute, useRouterState } from "@tanstack/react-router";
import { cn } from "../lib/cn.js";
import { useMediaQuery } from "../lib/use-media-query.js";
import { NavDisclosure } from "./NavDisclosure.js";

/**
 * One tab in a {@link TabNav}. These are navigation links (not ARIA `tab`s): each
 * one routes and the current one is marked with `aria-current="page"`, the correct
 * pattern for nav-style links.
 */
export interface TabNavItem {
  /** TanStack route path (e.g. `/admin/canvases` or `/canvases/$id/editor`). */
  to: string;
  /** Route params when `to` is parameterised (e.g. `{ id }`). */
  params?: Record<string, string>;
  label: string;
  /**
   * Match the route exactly (TanStack `activeOptions.exact`). Use for an index/parent
   * tab (e.g. Overview) so it isn't also "active" on its children.
   */
  end?: boolean;
}

export interface TabNavProps {
  items: ReadonlyArray<TabNavItem>;
  /** Accessible name for the whole nav (required — this is a `<nav>` landmark). */
  "aria-label": string;
  className?: string;
  phoneLimit?: number;
}

/** Show the active destination even when it would normally be under More.
 * Keep actual router links so deep links, Back and unsaved guards still work. */
export function TabNav({ items, "aria-label": ariaLabel, className, phoneLimit = 3 }: TabNavProps) {
  const match = useMatchRoute();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const phone = useMediaQuery("(width < 40rem)");
  const narrow = useMediaQuery("(width < 23rem)");
  const limit = phone ? phoneLimit - (narrow ? 1 : 0) : items.length;
  const primary = items.slice(0, limit);
  const current = items.find((item) =>
    match({ to: item.to, params: item.params, fuzzy: !item.end, includeSearch: false }),
  );
  if (current && !primary.includes(current)) primary[primary.length - 1] = current;
  const additional = items.filter((item) => !primary.includes(item));
  const link = (item: TabNavItem, close?: () => void) => (
    <Link
      key={item.to}
      to={item.to}
      params={item.params}
      activeOptions={{ exact: item.end, includeSearch: false }}
      activeProps={{ "aria-current": "page" }}
      onClick={close}
      className={cn(
        "flex min-h-11 items-center text-sm font-medium text-muted transition-colors hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
        close
          ? "rounded-md px-3 py-2 hover:bg-surface-hover"
          : "relative max-sm:grow max-sm:justify-center -mb-px border-b-2 border-transparent px-1 py-2 sm:px-3 aria-[current=page]:border-accent aria-[current=page]:text-fg",
      )}
    >
      {item.label}
    </Link>
  );
  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-x-1 sm:justify-start",
        className,
      )}
    >
      {primary.map((item) => link(item))}
      {additional.length > 0 && (
        <div className="ml-auto">
          <NavDisclosure key={pathname} label="More">
            {(close) => additional.map((item) => link(item, close))}
          </NavDisclosure>
        </div>
      )}
    </nav>
  );
}
