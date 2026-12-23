import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";
import { lazy } from "react";
import { AppLayout } from "./app-layout.js";
import { DashboardNotFoundState, DashboardRouteErrorState } from "./components/ErrorState.js";
import type {
  AccessFilter,
  AdminCanvasContextFilter,
  AdminCanvasExpiryFilter,
  AdminCanvasSort,
  AdminCanvasStatus,
} from "./lib/api.js";

// Route components are lazy-loaded so the initial bundle stays small (§13.4
// LCP / route-transition budgets — area E, U2).
const IndexRoute = lazy(() => import("./routes/index.js"));
const SharedRoute = lazy(() => import("./routes/shared.js"));
const GalleryRoute = lazy(() => import("./routes/gallery.js"));
const TeamsRoute = lazy(() => import("./routes/teams.js"));
const UploadRoute = lazy(() => import("./routes/upload.js"));
const NewRoute = lazy(() => import("./routes/new.js"));
const OnboardingRoute = lazy(() => import("./routes/onboarding.js"));
const CanvasLayout = lazy(() => import("./routes/canvas.js"));
const OverviewRoute = lazy(() => import("./routes/canvas.overview.js"));
const EditorRoute = lazy(() => import("./routes/canvas.editor.js"));
const ShareRoute = lazy(() => import("./routes/canvas.share.js"));
const VersionsRoute = lazy(() => import("./routes/canvas.versions.js"));
const SettingsRoute = lazy(() => import("./routes/canvas.settings.js"));
const CapabilitiesRoute = lazy(() => import("./routes/canvas.capabilities.js"));
const UsageRoute = lazy(() => import("./routes/canvas.usage.js"));
const AdminRoute = lazy(() => import("./routes/admin.js"));
// Dev-only acceptance harness for the full-bleed preview card (UX-sweep). Mounted only
// under import.meta.env.DEV, so it never ships in a production build.
const CardDemoRoute = lazy(() => import("./routes/card-demo.js"));
const AdminCanvasesRoute = lazy(() => import("./routes/admin.canvases.js"));
const AdminActivityRoute = lazy(() => import("./routes/admin.activity.js"));
const AdminUsersRoute = lazy(() => import("./routes/admin.users.js"));
const AdminConnectionsRoute = lazy(() => import("./routes/admin.connections.js"));
const AdminSettingsRoute = lazy(() => import("./routes/admin.settings.js"));

const rootRoute = createRootRoute({
  component: AppLayout,
  errorComponent: DashboardRouteErrorState,
  notFoundComponent: DashboardNotFoundState,
});

/** Your-canvases filter/search/sort params (plan 004). Filtering, search, and sort
 *  are server-side: each param change fires a new /api/canvases request (plan 005).
 *  The state lives in the URL so a filtered view
 *  is shareable and back-button-able. The index route is left UN-validated on
 *  purpose: typing a fourth search route tips TanStack's un-anchored `navigate`
 *  inference into whole-router union mode (which breaks the gallery's updaters), so
 *  the view reads `useSearch` loosely and coerces these params itself. */
export type CanvasesSortParam = "updated" | "created" | "title" | "popular";
export interface CanvasesSearch {
  q?: string;
  sort?: CanvasesSortParam;
  /** Access-rung filter (D4); `shared` stays as the legacy coarse boolean chip. */
  access?: AccessFilter;
  shared?: boolean;
  protected?: boolean;
  listed?: boolean;
  template?: boolean;
  undeployed?: boolean;
  /** Multi-tag any-match filter (UX sweep U9). Serialized as repeated `?tag=a&tag=b`
   *  so the filtered view is shareable. A single `?tag=a` arrives as a string from
   *  TanStack's loose parser, so the index view coerces it to an array itself. */
  tag?: string[];
  /** Lifecycle scope: absent = active list; `archived` = the Active/Archived toggle's
   *  archived view (replaces the standalone /archived route). */
  scope?: "archived";
  /** Owned-or-edited narrowing (editor-roles plan, R16): absent = both. */
  role?: "owned" | "edited";
  /** Display mode override for the visit. Absent = fall back to the per-device
   *  stored choice, then the `grid` default. `grid`|`list` pins the layout for a
   *  shareable/deep-link visit and wins over the stored preference. */
  view?: "grid" | "list";
  /** 1-based page for server-side pagination (plan 005). */
  page?: number;
  /** The single "focused" canvas for the detail rail (plan rebrand P4). Distinct
   *  from the multi-select checkbox set; clicking a row/card body sets it. */
  selected?: string;
}
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  // No validateSearch by design: the index route reads its params loosely (the
  // default search parser already coerces `?page=2`→2, `?shared=true`→true), and
  // adding a typed schema here would widen the router-wide search union (e.g. the
  // `created` sort axis) and break the other routes' typed navigate reducers.
  component: IndexRoute,
});
// The standalone Archived view folded into the Your-canvases Active/Archived
// toggle. Keep the path as a redirect so old links/bookmarks land on the toggle.
const archivedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/archived",
  beforeLoad: () => {
    throw redirect({ to: "/", search: { scope: "archived" } });
  },
});

export interface SharedSearch {
  q?: string;
  sort?: "updated" | "title" | "owner";
  view?: "grid" | "list";
  page?: number;
}
const sharedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/shared",
  component: SharedRoute,
});

/** Gallery browse search params (shared with the gallery view). Filters + sort
 *  (plan 004) live here too so a filtered view is shareable and back-button-able. */
/** Mirrors `GallerySort` in `lib/api.ts` (the backend-supported axes). `featured`/
 *  `trending`/`recent` were added in the UX sweep (U3 backend, U17 dropdown). */
export type GallerySortParam =
  | "published"
  | "recent"
  | "updated"
  | "title"
  | "featured"
  | "trending";
const GALLERY_SORTS: readonly GallerySortParam[] = [
  "published",
  "recent",
  "updated",
  "title",
  "featured",
  "trending",
];
export interface GallerySearch {
  q?: string;
  /** Multi-tag any-match filter. Serialized as repeated `?tag=a&tag=b` so a filtered
   *  view is shareable. `validateSearch` normalizes both shapes (a single bare-string
   *  `?tag=a` and a repeated array) to a clean `string[]`, so the view consumes it
   *  directly (mirrors `CanvasesSearch.tag`). */
  tag?: string[];
  owner?: string;
  templatable?: boolean;
  sort?: GallerySortParam;
  /** Layout for the visit (grid|list); the view resolves URL > localStorage > grid. */
  view?: "grid" | "list";
  page?: number;
}
const galleryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/gallery",
  validateSearch: (s: Record<string, unknown>): GallerySearch => ({
    q: typeof s.q === "string" && s.q.length > 0 ? s.q : undefined,
    // Repeated `?tag=` arrives as an array; a single `?tag=a` as a bare string.
    // Normalize BOTH to a clean string[] (drop blanks) so the view always reads an
    // array — mirrors CanvasesSearch.tag. Empty → undefined (keeps a bare URL).
    tag: ((): string[] | undefined => {
      const list = Array.isArray(s.tag) ? s.tag : typeof s.tag === "string" ? [s.tag] : [];
      const clean = list.filter((t): t is string => typeof t === "string" && t.length > 0);
      return clean.length > 0 ? clean : undefined;
    })(),
    owner: typeof s.owner === "string" && s.owner.length > 0 ? s.owner : undefined,
    // Only the literal `true` flips it on, so a junk value just means "off".
    templatable: s.templatable === true || s.templatable === "true" || undefined,
    sort: GALLERY_SORTS.includes(s.sort as GallerySortParam)
      ? (s.sort as GallerySortParam)
      : undefined,
    view: s.view === "grid" || s.view === "list" ? s.view : undefined,
    page: typeof s.page === "number" ? s.page : Number(s.page) || undefined,
  }),
  component: GalleryRoute,
});
const teamsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/teams",
  component: TeamsRoute,
});
const uploadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/upload",
  validateSearch: (s: Record<string, unknown>) => ({
    canvas: typeof s.canvas === "string" ? s.canvas : "",
    transfer: typeof s.transfer === "string" ? s.transfer : "",
  }),
  component: UploadRoute,
});
const newRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/new",
  validateSearch: (s: Record<string, unknown>): { method?: string } => ({
    method: typeof s.method === "string" ? s.method : undefined,
  }),
  component: NewRoute,
});
const onboardingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/onboarding",
  component: OnboardingRoute,
});

/** Admin canvas-list search params (plan 006), URL-driven so a filtered/drill-down
 *  view is shareable and back-button-able. Read loosely (no validateSearch on the
 *  route) and coerced in the view, mirroring the Your-canvases list. Lives here with
 *  the other route search types so views don't import it across sibling route files. */
export interface AdminCanvasesSearch {
  purge?: "eligible" | "retained" | "incomplete" | "complete";
  inspect?: string;
  status?: AdminCanvasStatus;
  /** Access-rung governance filter (e.g. find every `public_link`). */
  access?: AccessFilter;
  public?: boolean;
  password?: boolean;
  expiry?: AdminCanvasExpiryFilter;
  context?: AdminCanvasContextFilter;
  external?: boolean;
  pending?: boolean;
  /** Gallery facet: only clone-able templates. */
  templatable?: boolean;
  /** Gallery facet: only gallery-listed canvases. */
  listed?: boolean;
  q?: string;
  sort?: AdminCanvasSort;
  /** Drill-down: restrict to a single owner by user id ("see what they have"). */
  owner?: string;
  /** Drill-down: restrict to canvases involving one canonical email. */
  person?: string;
  page?: number;
}

// Admin surface (§6.10, M7). Top-level routes (NOT under /c/, /api/, /v1/, /auth/
// — those are reserved, dashboard-spa-patterns). The server 404s non-admins; the
// nav entry is hidden for non-admins, but the routes exist for everyone.
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin",
  component: AdminRoute,
});
const adminCanvasesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/canvases",
  component: AdminCanvasesRoute,
});
const adminUsersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/users",
  component: AdminUsersRoute,
});
const adminActivityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/activity",
  component: AdminActivityRoute,
});
const adminSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/settings",
  component: AdminSettingsRoute,
});
const adminConnectionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/connections",
  component: AdminConnectionsRoute,
});

const canvasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/canvases/$id",
  component: CanvasLayout,
});
const overviewRoute = createRoute({
  getParentRoute: () => canvasRoute,
  path: "/",
  validateSearch: (s: Record<string, unknown>): { live?: boolean } => ({
    live: s.live === true || s.live === "1",
  }),
  component: OverviewRoute,
});
const editorRoute = createRoute({
  getParentRoute: () => canvasRoute,
  path: "/editor",
  component: EditorRoute,
});
const shareRoute = createRoute({
  getParentRoute: () => canvasRoute,
  path: "/share",
  validateSearch: (search: Record<string, unknown>): { file?: string } =>
    typeof search.file === "string" ? { file: search.file } : {},
  component: ShareRoute,
});
const versionsRoute = createRoute({
  getParentRoute: () => canvasRoute,
  path: "/versions",
  validateSearch: (
    q: Record<string, unknown>,
  ): {
    preview?: number;
    versionId?: string;
    path?: string;
    as?: "page";
    rowKey?: string;
    from?: string;
    to?: string;
  } =>
    typeof q.from === "string" && q.from && typeof q.to === "string" && q.to
      ? {
          from: q.from,
          to: q.to,
          rowKey:
            typeof q.rowKey === "string" && q.rowKey.startsWith("key-") && q.rowKey.length <= 2052
              ? q.rowKey
              : undefined,
          path: typeof q.path === "string" ? q.path : undefined,
        }
      : typeof q.preview === "number" &&
          Number.isSafeInteger(q.preview) &&
          q.preview > 0 &&
          typeof q.versionId === "string" &&
          q.versionId &&
          (q.path === undefined || typeof q.path === "string")
        ? {
            preview: q.preview,
            versionId: q.versionId,
            path: q.path,
            as: q.path && q.as === "page" ? "page" : undefined,
          }
        : {},
  component: VersionsRoute,
});
const settingsRoute = createRoute({
  getParentRoute: () => canvasRoute,
  path: "/settings",
  component: SettingsRoute,
});
const capabilitiesRoute = createRoute({
  getParentRoute: () => canvasRoute,
  path: "/capabilities",
  component: CapabilitiesRoute,
});
const usageRoute = createRoute({
  getParentRoute: () => canvasRoute,
  path: "/usage",
  component: UsageRoute,
});

// Dev-only: the card readability harness lives at /__card-demo. Defined unconditionally
// (so its types resolve) but only added to the tree under import.meta.env.DEV.
const cardDemoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/__card-demo",
  component: CardDemoRoute,
});

export const routeTree = rootRoute.addChildren([
  indexRoute,
  archivedRoute,
  sharedRoute,
  galleryRoute,
  teamsRoute,
  uploadRoute,
  newRoute,
  onboardingRoute,
  ...(import.meta.env.DEV ? [cardDemoRoute] : []),
  adminRoute,
  adminCanvasesRoute,
  adminUsersRoute,
  adminActivityRoute,
  adminConnectionsRoute,
  adminSettingsRoute,
  canvasRoute.addChildren([
    overviewRoute,
    editorRoute,
    shareRoute,
    versionsRoute,
    settingsRoute,
    capabilitiesRoute,
    usageRoute,
  ]),
]);

export const router = createRouter({
  scrollRestoration: true,
  routeTree,
  defaultPreload: "intent",
  defaultErrorComponent: DashboardRouteErrorState,
  defaultNotFoundComponent: DashboardNotFoundState,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
