import { EDITABLE_MAX_BYTES } from "./file-kind.js";
/**
 * Typed client for the session-authenticated management API (§11.3). Same-origin,
 * cookie-credentialed. Two cross-cutting behaviours live here so no caller
 * re-derives them:
 *   1. Auth-expiry contract (KTD-8): a 401, or a response redirected to the login
 *      page / returning HTML instead of JSON, means the session expired — we do a
 *      full-page navigation to login rather than surfacing an in-SPA error.
 *   2. Stable error codes → a typed ApiError carrying a human/agent `hint`.
 */

/** Auth mode the instance runs in. `oidc`/`dev` own a revocable session, so the
 * shell offers in-app sign-out; `proxy` mode has the trusted proxy own identity
 * and no app session to revoke (UX only — never an authz signal).
 *
 * This is the browser-side mirror of the wire contract. The source of truth is
 * `AuthMode` in `@canvas-drop/shared` (derived from the `CANVAS_DROP_AUTH_MODE`
 * config enum), which `/api/me` serializes. The dashboard does NOT depend on the
 * shared/config package (it reads `process.env` and pulls in zod + the server
 * schema — server code must never enter the browser bundle), so this union is
 * intentionally restated here. Keep the two in lockstep if a mode is ever added. */
export type AuthMode = "proxy" | "oidc" | "dev";

/** Instance-wide design skin (the expression layer: accent, display type, radii).
 * Browser-side mirror of `SkinName` in `@canvas-drop/shared` — restated here for the
 * same reason as {@link AuthMode} (the dashboard must not pull the shared/config
 * package, and its zod schema, into the browser bundle). Keep in lockstep if a skin
 * is added. */
export type DesignSkin = "canvas" | "editorial" | "studio" | "workshop" | "index";

export type LinkPreviewDefault = "off" | "title" | "cover" | "automatic";
export type LinkPreviewChoice = boolean | "automatic" | "title" | null;

export type PinAction = "pin" | "unpin" | "up" | "down";
export interface PinsPage {
  accountId: string;
  canvases: SearchCanvas[];
}
export interface SearchCanvas {
  id: string;
  slug: string;
  title: string;
  url: string | null;
  relationship: "owner" | "editor" | "direct" | "team" | "organization" | "gallery";
  manage: boolean;
  canClone: boolean;
  requiresPassword: boolean;
}
export interface Me {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  isAdmin: boolean;
  /** Whether this account may publish public links (U10). */
  canPublishPublic: boolean;
  authMode: AuthMode;
  /** Instance URL shape (plan 004) — for previewing a custom slug's final URL. UX-only. */
  urlMode: "path" | "subdomain";
  /** Instance base URL (plan 004) — host/scheme for the slug URL preview. UX-only. */
  baseUrl: string;
  mcpEndpoint?: string | null;
  apiBaseUrl?: string;
  /** Active instance-wide design skin (presentation only). Optional on the wire for
   *  resilience; absent ⇒ the default `canvas`. The SPA applies it to <html data-skin>. */
  designSkin?: DesignSkin;
  /** The admin's link-preview default for whole-org canvases without their own choice:
   *  off, title (title + description) or cover (also the custom cover). Optional on the
   *  wire for resilience; absent ⇒ off. Presentation only. */
  linkPreviewDefault?: LinkPreviewDefault;
  /** The instance's deploy size limits (server config). Optional on the wire for
   *  resilience; absent ⇒ the defaults (100 MB / 25 MB / 2,000 files). UX only — the
   *  server enforces them on every deploy path. */
  draftImports?: boolean;
  resumableUploads?: { partBytes: number; maxFileBytes: number };
  deployLimits?: { maxCanvasBytes: number; maxFileBytes: number; maxFiles: number };
  /** The caller's orgs (plan 002 U6) for the Personal/Org workspace switcher. Server-
   *  resolved; empty ⇒ the caller has no org (Personal only). UX state — the server
   *  re-derives membership on every request, so the active workspace can never widen a
   *  query. Optional on the wire for resilience (older server ⇒ org-agnostic). */
  orgs?: Array<{ id: string; name: string }>;
  /** Signed in but a member of no org (active tenancy only). Guests see no org share
   *  options or org gallery. */
  isGuest?: boolean;
}

/** Another account signed in on this browser (multi-account switcher, oidc only). */
export interface SignedInAccount {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

/** The five toggleable backend features (plan 006 + authoring). Identity is implicit (no flag). */
export type FeatureCapability = "kv" | "files" | "ai" | "realtime" | "authoring";

/** Raw stored per-feature flags (independent of backend/global state). */
export type StoredCapabilities = Record<FeatureCapability, boolean>;

/** Effective on/off per capability after the server ANDs backend + flag + globals. */
export type EffectiveCapabilities = Record<FeatureCapability | "identity", boolean>;

/** Capability patch sent to PATCH /:id/capabilities (all optional). */
export interface CanvasCapabilitiesPatch {
  runtimePolicy?: import("./runtime-policy.js").RuntimePolicy;
  expectedRuntimePolicy?: string | null;
  aiAudience?: "editors" | "viewers";
  connectionsAudience?: "editors" | "viewers";
  authoringAudience?: "editors" | "viewers";
  backendEnabled?: boolean;
  kv?: boolean;
  files?: boolean;
  ai?: boolean;
  realtime?: boolean;
  authoring?: boolean;
}

/** Derived canvas lifecycle. Local mirror of `PublicationState` in
 *  `packages/shared/src/db/publication-state.ts` (the dashboard mirrors wire
 *  types locally to stay decoupled from the server package) — keep the two unions
 *  in lockstep. Precedence disabled > archived > published > draft; `deleted` is
 *  its own state (only the admin purge view surfaces it); computed server-side. */
export type PublicationState = "draft" | "published" | "archived" | "disabled" | "deleted";

/** Per-canvas access rung (D4 ladder). `public_link` is static-only for non-owners and
 *  effective only while the instance switch is on and the owner account is not revoked.
 *  `specific_people` and `team` are legacy aliases of `private` (restricted access model):
 *  still stored and returned by the API, shown as **Restricted** everywhere here. */
export type AccessRung = "private" | "specific_people" | "team" | "whole_org" | "public_link";
/** The Restricted family: nobody beyond the owner, the editors, and the people-and-teams list
 *  can open the canvas. The list itself applies at EVERY rung; General access only widens. */
export const RESTRICTED_RUNGS: readonly AccessRung[] = ["private", "specific_people", "team"];
export function isRestrictedRung(access: string): boolean {
  return (RESTRICTED_RUNGS as readonly string[]).includes(access);
}
/** A list-filter value: one rung, or `restricted` for the whole family. */
export type AccessFilter = AccessRung | "restricted";
/** Server-derived audience: who else can open the canvas beyond the people-and-teams list.
 *  Mirrors `accessModeOf` in the shared package (`private` + aliases = `restricted`). */
export type AccessMode = "restricted" | "whole_org" | "public_link";

/** Listing policy for Team/Whole-org canvases. It never changes URL access. */
export type CanvasDiscoverability = "link_only" | "listed";

/** Preview policy (plan 004): "auto" screenshots on publish, "off" uses a generative
 *  cover, "custom" is an owner-uploaded image that survives publishes. */
export type PreviewMode = "auto" | "off" | "custom";

/** Canvas lifecycle status (the raw stored state, distinct from the derived
 *  PublicationState). `disabled` is an admin takedown; `deleted` is the soft-delete
 *  recovery window. Shared by the owner Canvas and the admin canvas row. */
export type CanvasStatus = "active" | "disabled" | "archived" | "deleted";

export interface Canvas {
  runtimePolicy?: import("./runtime-policy.js").RuntimePolicy;
  runtimePolicyRevision?: string | null;
  id: string;
  slug: string;
  /** Whose canvas it is (editor-roles plan): the owner's account and display identity.
   *  Always sent by the server; optional here so older fixtures still type-check. */
  ownerId?: string;
  owner?: { id: string; name: string; email: string } | null;
  /** The CALLER's role on it. Owner-only controls key off `role !== "editor"`: a legacy
   *  payload without the field reads as owner-like and the server still enforces. */
  role?: "owner" | "editor" | null;
  /** True when the owner chose the slug (vs random). Drives the public+custom heads-up. */
  slugCustom: boolean;
  url: string;
  /** A captured screenshot preview exists (plan 004). Drives the cover: real shot vs
   *  GenerativeCover. False whenever the screenshot pipeline is off. */
  hasPreview: boolean;
  title: string;
  description: string | null;
  /** Access rung (D4). `shared` is the legacy boolean (access !== "private"). */
  access: AccessRung;
  /** Current instance + owner public-sharing policy. Single-canvas responses only.
   * Lifecycle, password and expiry apply separately; absent means unverified. */
  publicLinkEnabled?: boolean;
  /** Whether Team/Whole-org shares are findable in Shared. */
  discoverability: CanvasDiscoverability;
  /** Teams this canvas is shared with (plan 003) — populated only when access==='team'
   *  (and only on the single-canvas GET; list rows leave it []). Drives the share picker. */
  teamIds: string[];
  shared: boolean;
  /** Home tenant (plan 002): null = Personal, else the org id. Map to a name via
   *  `useMe().orgs` for the scope badge + to gate the org-only share controls. */
  orgId: string | null;
  /** Retained legacy guest-session AI opt-in (U9): off by default. */
  guestAiEnabled: boolean;
  /** Per-canvas guest-AI spend cap in USD (U9); 0 disables guest AI spend entirely. */
  guestAiCap: number;
  sharedExpiresAt: number | null;
  hasPassword: boolean;
  spaFallback: boolean;
  /** Preview policy (plan 004): "auto" screenshots on publish, "off" uses a generative
   *  cover, "custom" is an owner-uploaded image that survives publishes. */
  previewMode: PreviewMode;
  /** Legacy true allows custom covers only. Null uses the whole-org default. */
  linkPreview: LinkPreviewChoice;
  galleryListed: boolean;
  /** Opt-in "others may clone this as a template" flag (plan 002); only true when listed. */
  galleryTemplatable: boolean;
  tags: string[] | null;
  /** Lineage: the canvas this one was cloned from, or null (plan 002). */
  clonedFromCanvasId: string | null;
  /** Backend-group master switch (plan 006). */
  backendEnabled: boolean;
  /** Raw stored feature flags (what the toggles control). */
  aiAudience?: "editors" | "viewers";
  connectionsAudience?: "editors" | "viewers";
  /** Who may use page-driven authoring while it is on; absent on legacy payloads (= viewers). */
  authoringAudience?: "editors" | "viewers";
  capabilities: StoredCapabilities;
  /** Effective state after the server ANDs backend + flag + operator globals. */
  effective: EffectiveCapabilities;
  status: CanvasStatus;
  /** Server-derived audience (restricted access model). Absent on legacy payloads. */
  accessMode?: AccessMode;
  /** Single derived lifecycle the UI renders as the Publication chip (server-computed). */
  publicationState: PublicationState;
  /** Admin takedown reason (§6.10.2) — owner-only surface; null unless disabled. */
  disabledReason: string | null;
  currentVersionId: string | null;
  publicationToken?: string;
  /** All-time deduped view count (plan 004), denormalized for O(1) reads. */
  viewCount: number;
  /** Last counted-view timestamp (plan 004), or null if never viewed. */
  lastViewedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface LastDeploy {
  version: number;
  createdAt: number;
  fileCount: number;
  totalBytes: number;
}

export type CanvasListItem = Canvas & {
  /** Original untouched sample from a local development instance. */
  starterExample?: boolean;
  lastDeploy: LastDeploy | null;
  /** Trending views over the recent window (plan 004) — drives the per-row number and
   *  the `popular` sort order. Always present on the list (0 when none in-window). */
  recentViews: number;
};

export interface CanvasOwnerSummary {
  active: number;
  archived: number;
  shared: number;
  protected: number;
  listed: number;
  templates: number;
  neverDeployed: number;
  /** Active canvases you own / you edit but don't own (editor-roles plan, R16). */
  owned: number;
  edited: number;
}

/** What a version serves at the canvas root (computed server-side). Discriminated
 *  on the resolution: `index`/`single`/`media` resolve to a `path`; `ambiguous`/`none` have
 *  no path and 404 at the root. The union makes the path/reason pairing unrepresentable
 *  in an invalid combination (e.g. a non-null path with reason "none"). */
export type RootEntry =
  | { path: string; reason: "index" | "single" | "media" | "file" }
  | { path: null; reason: "ambiguous" | "none" };

export interface VersionPrunePreview {
  versions: number[];
  expectedVersionIds: Record<string, string>;
  estimatedReclaimableBytes: number;
  skipped: Array<{ version: number; reason: string }>;
}
export interface VersionPruneResult {
  deleted: number[];
  skipped: Array<{ version: number; reason: string }>;
}

export interface HistoryFile {
  path: string;
  size: number;
  hash: string;
  mime: string;
  preview: "text" | "oversize" | "binary";
}
export interface VersionInfo {
  versionId?: string;
  number: number;
  source: string;
  status: string;
  createdBy: string;
  /** The creator's display identity (editor-roles plan, R18); null when the account is gone. */
  createdByName?: string | null;
  createdByEmail?: string | null;
  createdAt: number;
  fileCount: number;
  totalBytes: number;
  current: boolean;
  entry: RootEntry;
}

export type StageAction =
  | {
      action: "begin";
      expectedPublicationToken?: string;
      files: { path: string; hash: string; size: number }[];
    }
  | { action: "batch"; uploadId: string; blobs: { hash: string; base64: string }[] }
  | { action: "parts" | "assemble"; uploadId: string; hash: string };
export interface ChatTransfer extends StageReply {
  reference: string;
  mode: "file" | "site";
  path: string;
  title: string;
  slug: string;
  replace: boolean;
  expiresAt: number;
  files?: { path: string; hash: string; size: number }[];
  state: "waiting" | "uploading" | "ready" | "saved" | "cancelled";
}
interface StageReply {
  uploadId?: string;
  missingHashes?: string[];
  revision?: number;
  accepted?: string[];
  received?: number[];
  partBytes?: number;
  added?: number;
}

export interface DeployResult {
  /** `already_current` when the release was live already and nothing was activated. */
  outcome: "published" | "already_current";
  url: string;
  version: number;
  versionId: string;
  releaseId: string | null;
  publicationToken: string;
  fileCount: number;
  totalBytes: number;
  warnings: string[];
}

/** One UTC-day bucket of the 30-day view sparkline (D24). */
export interface ViewDay {
  dayMs: number;
  count: number;
}

/** Per-canvas usage figures (D24) — views (all canvases), KV ops + file storage
 *  (M6), AI + realtime (M9). View fields are present regardless of backend. */
export interface CanvasUsage {
  totalViews: number;
  uniqueViewers: number;
  lastViewedAt: number | null;
  viewsByDay: ViewDay[];
  kvOps: number;
  fileOps: number;
  fileCount: number;
  fileBytes: number;
  aiCalls: number;
  aiTokens: number;
  aiCostUsd: number;
  realtimeConnects: number;
}

/** One file in the draft (no bytes — those load on demand via getDraftFile). */
export interface DraftFile {
  path: string;
  size: number;
  mime: string;
  /** Content hash + last writer (editor-roles plan, KTD8): the editor sends the hash it
   *  loaded as `If-Draft-File-Hash` on every save so two editors on one file can't
   *  silently overwrite each other. Optional so older fixtures still type-check. */
  hash?: string;
  updatedBy?: string | null;
  updatedByName?: string | null;
  updatedAt?: number | null;
}

/** Editor draft state (M5): file list + publish/stale flags. */
export interface DraftView {
  files: DraftFile[];
  stale: boolean;
  baseVersionId: string | null;
  updatedAt: number;
  /** The draft differs from the live published version (unpublished changes). */
  dirty: boolean;
  review?: {
    expectedCanvasUpdatedAt: number;
    expectedDraftUpdatedAt: number;
    expectedPublicationToken: string;
  };
  /** Saved file changes against the current live version, from the shared HTTP/MCP projection. */
  changes?: Array<{ path: string; kind: "added" | "modified" | "deleted" }>;
  /** The same home-page resolution used when serving the published canvas. */
  entry?: RootEntry;
}

export interface PublishResult {
  version: number;
  versionId: string;
  fileCount: number;
  totalBytes: number;
}

export interface CanvasSettings {
  title?: string;
  description?: string | null;
  /** Access rung (D4). `public_link` is accepted only while the global/user gates allow it. */
  access?: "private" | "specific_people" | "team" | "whole_org" | "public_link";
  /** Listing policy for Team/Whole-org canvases. Does not widen access. */
  discoverability?: CanvasDiscoverability;
  /** Teams to grant when access==='team' (plan 003). Owner may grant only teams they
   *  belong to in the canvas's org (validated server-side); ignored for other rungs. */
  teamIds?: string[];
  /** Guest-AI opt-in (U9). */
  guestAiEnabled?: boolean;
  /** Per-canvas guest-AI spend cap in USD (U9). */
  guestAiCap?: number;
  shared?: boolean;
  sharedExpiresAt?: number | null;
  password?: string | null;
  spaFallback?: boolean;
  /** Preview policy (plan 004). Only "auto"/"off" are settable here; "custom" is set
   *  by uploading an image via `uploadPreview`, never through settings. */
  previewMode?: "auto" | "off";
  /** true / false, or null to follow the admin default again. */
  linkPreview?: LinkPreviewChoice;
  galleryListed?: boolean;
  galleryTemplatable?: boolean;
  tags?: string[];
}

/**
 * One row of a canvas's people list (editor-roles plan, KTD5): the owner (pinned first),
 * members, legacy guest rows, pending auth-delegated invitees, and team grants — each
 * with a role and a stable id (`owner`, `member:<id>`, `guest:<id>`, `pending:<id>`,
 * `team:<teamId>`) the role / remove calls address.
 */
export type AccessRole = "viewer" | "editor";
export interface AllowlistEntry {
  id: string;
  kind: "owner" | "member" | "guest" | "pending" | "team";
  /** `owner` on the owner row; guests are always `viewer`. Absent on legacy payloads. */
  role?: "owner" | AccessRole;
  email: string | null;
  name: string | null;
  userId?: string | null;
  teamId?: string | null;
  /** The team's org on a team row (null = personal), so scope is labelled truthfully even
   *  for a team the caller isn't on. Absent on legacy payloads. */
  teamOrgId?: string | null;
  createdAt: number;
}

/** An effective editor the owner may transfer the canvas to (direct or through a team). */
export interface TransferCandidate {
  id: string;
  name: string;
  email: string;
}

export interface LinkCard
  extends Pick<
    Canvas,
    "status" | "updatedAt" | "access" | "hasPassword" | "sharedExpiresAt" | "publicLinkEnabled"
  > {
  versionId: string | null;
  url: string;
  files?: Array<{ path: string; url: string }>;
  source: "public" | "document" | "generic" | "gated" | "password" | "gateway";
  title?: string;
  description?: string;
  image: "none" | "cover" | "custom" | "brand";
  imageRevision?: string;
  linkPreview?: LinkPreviewChoice;
  previewMode?: Canvas["previewMode"];
}
export interface AccessExplanation {
  kind: AllowlistEntry["kind"];
  checkedAt: number;
  status: string;
  role: "owner" | AccessRole;
  access:
    | "offline"
    | "unavailable"
    | "allowed"
    | "public"
    | "unknown"
    | "expired"
    | "denied"
    | "pending"
    | "legacy";
  afterRemoval: AccessExplanation["access"] | null;
  hidden: boolean;
  afterPassword: boolean;
  password: boolean;
  expiresAt: number | null;
  paths: string[];
}

export interface AllowlistView {
  entries: AllowlistEntry[];
  /** Owner-only: present when the caller owns the canvas. */
  transferCandidates?: TransferCandidate[];
}

/** A team the caller can see (plan 003) — one of their org's teams, flagged with
 *  whether they're a member (`mine`). The share picker shows only `mine` teams. */
export interface Team {
  id: string;
  /** `null` for a PERSONAL team (plan 003 U6 — friends & family, no org); an org id for an
   *  org-attached team. */
  orgId: string | null;
  name: string;
  slug: string;
  /** The caller is a member of this team. */
  mine: boolean;
  /** The caller may rename/delete it (creator or admin) — a UX hint; the server
   *  re-checks on every mutation. */
  canManage: boolean;
}

/** One member of a team's roster (plan 003). `email`/`name` are null when the user
 *  record can't be resolved (defensive — never blocks the roster render). */
export interface TeamMember {
  userId: string;
  email: string | null;
  name: string | null;
}

/** Pending access on a team's roster (plan 003 U6): a brand-new person who hasn't
 *  signed in yet. They join (become a TeamMember) on their first verified login.
 *  `id` powers the self-serve cancel (any team member can take back a typo'd email). */
export interface TeamPendingInvite {
  id: string;
  email: string;
  invitedAt: number;
}

/** A team's full roster: active members + not-yet-signed-in pending access. */
export interface TeamRoster {
  members: TeamMember[];
  pending: TeamPendingInvite[];
}

export interface PersonSuggestion {
  id: string;
  email: string;
  name: string;
}

export type PersonSearchParams =
  | { context: "canvas"; canvasId: string; q: string }
  | { context: "team"; teamId: string; q: string };

/** Outcome of Add person across canvas/team surfaces. */
export type AddMemberStatus =
  | "granted"
  | "already_added"
  | "pending"
  | "already_pending"
  /** An existing member's role was changed in place by an add-with-role. */
  | "role_changed";

export type EmailDelivery =
  | { status: "sent" }
  | { status: "failed" }
  | {
      status: "skipped";
      reason: "event_disabled" | "email_disabled" | "mailer_disabled" | "silent";
    };

export interface AddMemberResult {
  ok: true;
  status: AddMemberStatus;
  emailDelivery?: EmailDelivery;
}

export type SharedCanvasAccess =
  | { kind: "direct"; label: "Direct" }
  | { kind: "team"; label: string; teamIds: string[]; teamNames: string[] }
  | { kind: "whole_org"; label: "Whole org" };

/** One non-owned canvas discoverable to the caller in Shared. */
export interface SharedCanvas {
  id: string;
  slug: string;
  url: string;
  title: string;
  description: string | null;
  tags: string[];
  access: SharedCanvasAccess;
  hasPassword: boolean;
  hasPreview: boolean;
  owner: { id: string; name: string; avatarUrl: string | null } | null;
  createdAt: number;
  updatedAt: number;
}

export type SharedCanvasSort = "updated" | "title" | "owner";

export interface SharedCanvasesQuery {
  q?: string;
  sort?: SharedCanvasSort;
  limit?: number;
  offset?: number;
}

export interface SharedCanvasesPage {
  canvases: SharedCanvas[];
  total: number;
  limit: number;
  offset: number;
}

/** One canvas as it appears in the opt-in gallery (M8) — display-only fields. */
export interface GalleryItem {
  id: string;
  slug: string;
  url: string;
  title: string;
  description: string | null;
  tags: string[];
  /** Whether a non-owner may clone this canvas as a template (plan 002). */
  templatable: boolean;
  publishedAt: number | null;
  /** Admin-curated editorial flag (2026-06-19) — drives the Featured badge and the
   *  `featured` sort/filter. Display-only. */
  galleryFeatured: boolean;
  /** Trending views over the recent window (2026-06-19) — the count behind the
   *  `trending` sort, present on every card (0 when none in-window). */
  recentViews: number;
  /** A captured preview exists (plan 004) — gates the gallery cover so a card with no
   *  preview shows GenerativeCover without firing a wasted probe. */
  hasPreview: boolean;
  /** `owner.id` is the opaque user uuid (plan 004) — the stable owner-filter key. */
  owner: { id: string; name: string; avatarUrl: string | null };
}

/** A page of gallery results. `limit`/`offset` are echoed by the server so the
 *  view derives "showing X–Y of N" from the authoritative values, not a guess. */
export interface GalleryPage {
  items: GalleryItem[];
  total: number;
  limit: number;
  offset: number;
}

/** Gallery sort axes (plan 004; `featured`/`trending` added 2026-06-19). `published`
 *  (default) = most-recently-published; `recent` is its alias. `featured` puts
 *  admin-featured canvases first; `trending` ranks by recent views. */
export type GallerySort = "published" | "recent" | "updated" | "title" | "featured" | "trending";

/** A page of Your-canvases results (plan 005). `total`/`limit`/`offset` are echoed
 *  by the server so the view derives "showing X–Y of N" from authoritative values. */
export interface CanvasesPage {
  canvases: CanvasListItem[];
  total: number;
  limit: number;
  offset: number;
  summary: CanvasOwnerSummary;
}

/** Your-canvases sort axes (plan 005; `popular` added plan 004). `updated` (default)
 *  = most-recently-changed; `popular` = most trending views over the recent window. */
export type CanvasesSort = "updated" | "created" | "title" | "popular";

/** Your-canvases browse query (plan 005). State flags map 1:1 to the row pills. */
export interface CanvasesQuery {
  q?: string;
  /** Access filter (D4): a rung or `restricted`; `shared` stays as the legacy coarse boolean. */
  access?: AccessFilter;
  shared?: boolean;
  protected?: boolean;
  listed?: boolean;
  template?: boolean;
  /** Multi-tag any-match (2026-06-19): a canvas matches if it carries ANY of these
   *  tags. Serialized as repeated `?tag=a&tag=b`. */
  tag?: string[];
  /** Never-deployed (no published version) — the URL param is `undeployed`. */
  undeployed?: boolean;
  /** Lifecycle scope: omit/`active` for the live set, `archived` for the archive. */
  scope?: "active" | "archived";
  /** Owned-or-edited narrowing (editor-roles plan, R16); omit for both. */
  role?: "owned" | "edited";
  sort?: CanvasesSort;
  limit?: number;
  offset?: number;
}

export interface GalleryQuery {
  q?: string;
  /** Multi-tag any-match (single→multi 2026-06-19): a canvas matches if it carries ANY
   *  of these tags. Serialized as repeated `?tag=a&tag=b` (URL-shareable). */
  tag?: string[];
  /** Filter to a single owner by opaque user id (plan 004). */
  owner?: string;
  /** Only canvases a non-owner may clone (plan 004). */
  templatable?: boolean;
  /** Only admin-featured canvases (2026-06-19). */
  featured?: boolean;
  /** Sort axis; the server defaults to `published` when omitted (plan 004). */
  sort?: GallerySort;
  limit?: number;
  offset?: number;
}

/** Pickable owner/tag lists for the gallery filter UI (plan 004). */
export interface GalleryFacets {
  owners: Array<{ id: string; name: string; avatarUrl: string | null }>;
  tags: string[];
}

/** Gallery page size: the client's `limit` AND the page→offset divisor. One
 *  constant so the page math can never desync from the requested page size.
 *  30 per page — a calmer page than the old 48. */
export const GALLERY_PAGE_SIZE = 30;

/** Your-canvases page size (plan 005): the `limit` AND the page→offset divisor.
 *  30 per page — a calmer page than the old 48. */
export const CANVASES_PAGE_SIZE = 30;

/** Shared page size: same density as Your canvases/Gallery for comparable browsing. */
export const SHARED_PAGE_SIZE = 30;

/** Human/agent-readable hints for the stable deploy + management error codes. */
const HINTS: Record<string, string> = {
  EMPTY_DEPLOY: "The upload was empty — add at least an index.html.",
  TOO_MANY_FILES: "Too many files for this canvas.",
  FILE_TOO_LARGE: "A file exceeds the per-file size limit.",
  UPLOAD_HANDLE_INVALID:
    "This transfer is no longer available. Select the same files to start a new session.",
  UPLOAD_EXPIRED: "The upload expired. Select the same files to resume.",
  PUBLICATION_CHANGED:
    "The live version changed during this upload. Review the latest version before publishing again.",
  CANVAS_TOO_LARGE: "The canvas exceeds the total size limit.",
  ZIP_SLIP_REJECTED: "The ZIP contained an unsafe path (`..` or absolute).",
  ZIP_BOMB_REJECTED: "The ZIP's declared size is implausibly large.",
  INVALID_ZIP: "The file isn't a valid ZIP archive.",
  INVALID_PATH: "A path or version was invalid.",
  PATH_EXISTS: "A file already exists at that path — pick a different name.",
  VERSION_UNAVAILABLE: "That version was just removed — refresh and pick another.",
  invalid_body: "Some fields were invalid — check and try again.",
  // Custom-slug validation/collision (plan 004). The slug field surfaces these inline
  // pre-submit; these hints cover the submit-time race-loser path where the slug was
  // taken between the availability check and submit.
  slug_taken: "That slug is already taken — pick another.",
  invalid_slug:
    "That slug isn't allowed — use lowercase letters, numbers, and hyphens, and avoid reserved words.",
  alias_limit: "A canvas can have at most 10 aliases — remove one first.",
  NOT_ARCHIVED: "This canvas isn't archived — refresh and try again.",
  NOT_SHARED: "Share this canvas before listing it in the gallery.",
  NOT_PUBLISHED: "Publish this canvas before listing it in the gallery.",
  PASSWORD_PROTECTED: "Remove the password before listing this canvas in the gallery.",
  DISCOVERY_CONFLICT: "Choose either link-only discovery or gallery listing, not both.",
  NOT_GALLERY_ELIGIBLE: "Only Public link or listed Whole org canvases can appear in the gallery.",
  NOT_LISTED: "List this canvas in the gallery before allowing templates.",
  not_found: "Not found.",
  cross_origin_forbidden: "Request blocked — reload the page and retry.",
  NOT_PERMITTED: "Access wasn’t granted. Ask an admin to allow this email address, then try again.",
  // Teams (plan 003).
  NOT_A_MEMBER: "You can only create teams in an org you belong to.",
  TEAM_NOT_FOUND: "That team no longer exists — refresh and try again.",
  TEAM_NAME_TAKEN: "You already have a team with that name.",
  FORBIDDEN: "Only the team's creator or an administrator can do that.",
  TARGET_NOT_FOUND: "No account with that email has signed in yet.",
  TARGET_NOT_MEMBER: "That person isn't a member of this org.",
  TEAM_REQUIRED: "Pick at least one team to share with.",
  TEAM_FORBIDDEN: "You can only share with teams you belong to in this org.",
  // Admin user-management self-protection (plan 006).
  cannot_block_self: "You can't block your own account.",
  cannot_demote_self: "You can't remove your own admin access.",
  last_admin: "You can't demote the last admin.",
};

export class ApiError extends Error {
  /** Server delay for management requests, in seconds. Absent for untrusted or invalid hints. */
  retryAfterSeconds?: number;
  constructor(
    public readonly code: string,
    message: string,
    public readonly path?: string,
    public readonly status?: number,
    /** The full JSON error body, for codes that carry more than `{ code, message, path }`
     *  (e.g. DRAFT_CONFLICT's `currentHash` / `updatedByName` / `updatedAt`). */
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
  get hint(): string {
    return HINTS[this.code] ?? this.message;
  }
}

// A document can belong to only one signed-in identity. This is a stale
// request precondition, never authentication. The gateway supplies identity.
type WorkspaceSession = {
  accountId: string;
  locked: () => boolean;
  pause: (force: boolean) => boolean;
};
let workspace: WorkspaceSession | undefined;
export function bindWorkspaceSession(session: WorkspaceSession) {
  workspace = session;
  return () => {
    if (workspace === session) workspace = undefined;
  };
}
function sessionHeaders(path: string, method = "GET"): Record<string, string> {
  if (!workspace || !path.startsWith("/api/") || path === "/api/me") return {};
  if (workspace.locked() && method !== "GET")
    throw new ApiError("account_changed", "Session changed", undefined, 409);
  return { "X-Expected-Account": workspace.accountId };
}
function handleAuthExpiry() {
  if (!workspace?.pause(false)) onAuthExpired();
}

/** Redirect the whole page to login. Idempotent + overridable in tests. */
let redirecting = false;
let onAuthExpired = () => {
  if (redirecting) return;
  redirecting = true;
  // Carry the current dashboard route so login returns the user to where they were,
  // not the welcome page. The dashboard is same-origin, so a relative path suffices;
  // the server re-validates it against open-redirect abuse.
  const returnTo = window.location.pathname + window.location.search;
  window.location.assign(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
};
export function setAuthExpiredHandler(fn: () => void) {
  onAuthExpired = fn;
  redirecting = false;
}

function isJson(res: Response): boolean {
  return (res.headers.get("content-type") ?? "").includes("application/json");
}

/**
 * The session expired (KTD-8) when: status is 401; the request followed a
 * redirect (a 302 to the OIDC login); OR a 2xx returned a non-JSON body (a proxy
 * served its HTML login page with a 200). A non-2xx non-JSON body (e.g. a 5xx
 * HTML error page) is NOT auth-expiry — it falls through to a normal ApiError.
 */
function isAuthExpiry(res: Response): boolean {
  return res.status === 401 || res.redirected || (res.ok && !isJson(res));
}

/** Map a (possibly JSON) error body to a typed ApiError. Shared by the fetch and
 * XHR paths so the stable-code → hint contract is identical for both. */
function errorFromBody(status: number, statusText: string, text: string): ApiError {
  let code = `http_${status}`;
  let message = statusText || "Request failed";
  let path: string | undefined;
  let details: Record<string, unknown> = {};
  try {
    const body = JSON.parse(text) as {
      code?: string;
      error?: string;
      message?: string;
      path?: string;
    } & Record<string, unknown>;
    code = body.code ?? body.error ?? code;
    message = body.message ?? message;
    path = body.path;
    details = body;
  } catch {
    /* non-JSON error body */
  }
  return new ApiError(code, message, path, status, details);
}

async function parseError(res: Response): Promise<ApiError> {
  const error = errorFromBody(res.status, res.statusText, await res.text().catch(() => ""));
  const delay = res.headers.get("Retry-After");
  if (res.status === 429 && error.code === "rate_limited" && delay && /^\d+$/.test(delay)) {
    const seconds = Number(delay);
    if (seconds >= 1 && seconds <= 60) error.retryAfterSeconds = seconds;
  }
  return error;
}

/**
 * Upload via XMLHttpRequest so the deploy can report byte-level UPLOAD progress
 * (`fetch` has no upload-progress API). `onProgress` reports the fraction sent
 * (0–1); the server's extract/publish phase isn't streamed, so the caller shows
 * an indeterminate state once it reaches 1. Mirrors `request`'s auth-expiry +
 * stable-error-code handling.
 */
function xhrUpload<T>(
  method: string,
  path: string,
  body: XMLHttpRequestBodyInit,
  onProgress?: (fraction: number) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, path);
    for (const [key, value] of Object.entries(sessionHeaders(path, method)))
      xhr.setRequestHeader(key, value);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Accept", "application/json");
    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded / e.total);
      };
      xhr.upload.onload = () => onProgress(1); // bytes sent; server now processing
    }
    xhr.onload = () => {
      if (xhr.status === 401) {
        handleAuthExpiry();
        reject(new ApiError("unauthorized", "Session expired", undefined, 401));
        return;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (xhr.status === 204 || !xhr.responseText) return resolve(undefined as T);
        // Mirror request()'s isAuthExpiry: a 2xx response whose body isn't JSON
        // means a proxy served its HTML login page (KTD-8).
        const ct = xhr.getResponseHeader("content-type") ?? "";
        if (!ct.includes("application/json")) {
          handleAuthExpiry();
          reject(new ApiError("unauthorized", "Session expired", undefined, xhr.status));
          return;
        }
        try {
          return resolve(JSON.parse(xhr.responseText) as T);
        } catch {
          handleAuthExpiry();
          reject(new ApiError("unauthorized", "Session expired", undefined, xhr.status));
          return;
        }
      }
      reject(errorFromBody(xhr.status, xhr.statusText, xhr.responseText));
    };
    xhr.onerror = () => reject(new ApiError("network_error", "Network error"));
    xhr.timeout = 300_000;
    xhr.ontimeout = () =>
      reject(new ApiError("timeout", "Upload timed out — check your connection and try again."));
    xhr.send(body);
  });
}

/** Account-bound, hash-pinned bytes. Never attach a workspace header to a
 * remote path or follow a redirect from the session-authenticated endpoint. */
export async function previewResponse(path: string, signal: AbortSignal) {
  const allowed =
    /^\/api\/canvases\/[a-zA-Z0-9_-]+\/(?:draft\/file\?|versions\/\d+\/preview\/(?:[a-f0-9-]{36}|draft-\d+)\/(?:document|media)\/.)/.test(
      path,
    );
  if (
    !allowed ||
    new URL(path, "https://preview.invalid").pathname !== path.split(/[?#]/)[0] ||
    workspace?.locked()
  )
    throw new ApiError("account_changed", "Session changed", undefined, 409);
  const scope = workspace;
  const response = await fetch(path, {
    signal,
    credentials: "same-origin",
    headers: sessionHeaders(path),
    redirect: "error",
    cache: "no-store",
  });
  if (response.status === 401) handleAuthExpiry();
  if (!response.ok) {
    const err = await parseError(response);
    if (err.status === 409 && err.code === "account_changed") scope?.pause(true);
    throw err;
  }
  if (scope !== workspace || scope?.locked()) {
    await response.body?.cancel();
    throw new ApiError("account_changed", "Session changed", undefined, 409);
  }
  return response;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const account = sessionHeaders(path, init?.method);
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      credentials: "include",
      headers: { Accept: "application/json", ...(init?.headers ?? {}), ...account },
    });
  } catch (err) {
    throw new ApiError("network_error", err instanceof Error ? err.message : "Network error");
  }

  if (isAuthExpiry(res)) {
    handleAuthExpiry();
    throw new ApiError("unauthorized", "Session expired", undefined, res.status);
  }
  if (!res.ok) {
    const err = await parseError(res);
    if (err.status === 409 && err.code === "account_changed") workspace?.pause(true);
    throw err;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** A canvas slug alias: another URL that redirects to the canvas (plan 2026-10-30-1815). */
export interface SlugAlias {
  slug: string;
  url: string;
  createdAt: number;
}

function jsonBody(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

// --- Admin surface (§6.10, M7). Only reachable by an admin user; the server
//     404s non-admins, and the UI hides the entry behind `me.isAdmin`. ---

export type AdminCanvasStatus = CanvasStatus;
export type AdminCanvasExpiryFilter = "none" | "active" | "expired" | "not_expired";
export type AdminCanvasContextFilter = "personal" | "org" | "team";

export interface AdminCanvasExposure {
  specificPeopleCount: number;
  teamCount: number;
  pendingInviteCount: number;
  externalPeopleCount: number;
}

export interface AdminCanvasRow {
  purgeStartedAt?: number | null;
  purgedAt?: number | null;
  id: string;
  slug: string;
  url: string;
  title: string;
  status: CanvasStatus;
  /** Derived publication lifecycle (server-projected), for parity with the row's status. */
  publicationState: PublicationState;
  /** Access rung (D4) — lets admins see/filter exposure, esp. `public_link`. */
  access: AccessRung;
  /** Whether the canvas is listed in the gallery. Only a listed + published canvas
   *  can be featured (the server enforces this on the feature route), so the table
   *  only offers "Feature in gallery" for such rows. */
  galleryListed: boolean;
  /** Whether the canvas is offered as a clone-able gallery template. Drives the
   *  Template badge + the admin Template filter. */
  galleryTemplatable: boolean;
  /** Admin-curated editorial flag (KTD3) — reflected in the table; the Feature
   *  toggle flips it via the admin set-featured route. */
  galleryFeatured: boolean;
  disabledReason: string | null;
  /** Whether a password is set on the canvas (boolean only — the hash never leaves the
   *  server). Lets the admin Open gate warn before following a password-protected link. */
  hasPassword: boolean;
  /** Share-link expiry (epoch ms), or null when no expiry is set. Feeds the same gate. */
  sharedExpiresAt: number | null;
  owner: { id: string; email: string; name: string } | null;
  ownerCanPublishPublic: boolean | null;
  publicLinkEffective: boolean;
  expiryState: AdminCanvasExpiryFilter;
  context: AdminCanvasContextFilter;
  exposure: AdminCanvasExposure;
  sizeBytes: number;
  usageOps: number;
  lastActivityAt: number;
  createdAt: number;
  /** Soft-delete timestamp; null unless status === "deleted". Drives the purge-age hint. */
  deletedAt: number | null;
}

/** One individual sign-in allowlist entry (D14 supplement to the env email domains). */
export interface AllowedEmail {
  id: string;
  email: string;
  createdBy: string | null;
  createdAt: number;
}

/** An admin-editable email template (plan 003 phase 3). Each known key always resolves
 *  (admin override else seeded default); `overridden` marks whether a DB row exists. */
export interface AdminEmailTemplate {
  key: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  overridden: boolean;
}

/** Admin all-canvases sort axes (plan 006). `recent` (default) = last activity. */
export type AdminCanvasSort = "recent" | "created" | "title";

/** Admin all-canvases browse query (plan 006). Mirrors the member CanvasesQuery;
 *  `owner` is the drill-down filter from the user table ("see what they have"). */
export interface AdminCanvasesQuery {
  purge?: "eligible" | "retained" | "incomplete" | "complete";
  status?: AdminCanvasStatus;
  access?: AccessFilter;
  /** Effective public-link filter. */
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
  owner?: string;
  /** Email-keyed People drilldown: owned canvases plus access involving this person. */
  person?: string;
  sort?: AdminCanvasSort;
  limit?: number;
  offset?: number;
}

/** One page of the admin all-canvases list. `total`/`limit`/`offset` are echoed by
 *  the server so the view derives "showing X–Y of N" from authoritative values. */
export interface AdminCanvasesPage {
  canvases: AdminCanvasRow[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminActivityEvent {
  id: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  canvasTitle: string | null;
  canvasSlug: string | null;
  createdAt: number;
  details: Record<string, string | number | boolean | string[]>;
}
export interface AdminActivityQuery {
  q?: string;
  actor?: string;
  canvasId?: string;
  connectionId?: string;
  action?: string;
  since?: number;
  until?: number;
  limit?: number;
  offset?: number;
}
export interface AdminActivityPage {
  events: AdminActivityEvent[];
  total: number;
  limit: number;
  offset: number;
  actions?: string[];
}
export type AdminCanvasOperation =
  | "disable"
  | "enable"
  | "archive"
  | "unarchive"
  | "delete"
  | "restore"
  | "purge";
export interface AdminOffboardingPreview {
  email: string;
  fingerprint: string;
  self: boolean;
  user: null | {
    id: string;
    name: string;
    isAdmin: boolean;
    isBlocked: boolean;
    canPublishPublic: boolean;
  };
  recipient: null | { id: string; email: string; blocked: boolean; canPublishPublic: boolean };
  owned: Array<{
    id: string;
    title: string;
    slug: string;
    orgId: string | null;
    status: string;
    access: string;
    updatedAt: number;
    transferEligible: boolean;
    transferExplanation: string | null;
    publicLinkReverted: boolean;
  }>;
  direct: Array<{ id: string; canvasId: string; title: string; role: string }>;
  permits: Array<{ id: string }>;
  organizations: Array<{ id: string; name: string }>;
  createdTeams: Array<{ id: string; name: string; orgId: string | null }>;
  memberships: Array<{ id: string; name: string }>;
  pending: Array<{ id: string; targetId: string; targetType: string; role: string | null }>;
}
export interface AdminOffboardingResults {
  outcomes: Array<{
    kind: string;
    id: string;
    label: string;
    status: "done" | "failed" | "unresolved";
    message: string;
  }>;
  unresolved: string[];
  complete: boolean;
  accountBlocked: boolean | null;
}
export interface AdminCanvasOperationPreview {
  action: AdminCanvasOperation;
  retentionDays: number;
  items: Array<{
    id: string;
    title: string;
    updatedAt: number | null;
    eligible: boolean;
    explanation: string | null;
    resources: null | {
      versions: number;
      storageObjects: number;
      versionBytes: number;
      hasDraft: boolean;
      fileCount: number;
      fileBytes: number;
      kvRows: number;
      eligibleAt: number | null;
      cleanupStarted: boolean;
    };
  }>;
}
export interface AdminCanvasOperationResults {
  outcomes: Array<{ id: string; status: string; message: string }>;
}

export interface AdminInspection {
  canvas: {
    id: string;
    title: string;
    slug: string;
    ownerId: string;
    orgId: string | null;
    status: AdminCanvasStatus;
    publicationState: PublicationState;
    access: AccessRung;
    hasPassword: boolean;
    sharedExpiresAt: number | null;
    disabledReason: string | null;
    deletedAt: number | null;
    createdAt: number;
    updatedAt: number;
    backendEnabled: boolean;
    publicLinkEffective: boolean;
    runtimePolicy?: import("./runtime-policy.js").RuntimePolicy;
    aiAudience?: "editors" | "viewers";
    connectionsAudience?: "editors" | "viewers";
    authoringAudience?: "editors" | "viewers";
  };
  owner: {
    id: string;
    name: string;
    email: string;
    blocked: boolean;
    canPublishPublic: boolean;
  } | null;
  people: Array<{
    userId: string | null;
    email: string | null;
    role: "viewer" | "editor";
    createdAt: number;
  }>;
  teams: Array<{ id: string; name: string; role: "viewer" | "editor" }>;
  pending: Array<{
    id: string;
    email: string;
    role: string | null;
    createdAt: number;
    via: string;
  }>;
  usage: {
    operations: number;
    uploadedFileBytes: number;
    versionCount: number;
    deployedBytes: number;
  };
  connections: CanvasConnection[];
  activity: AdminActivityPage;
}
export interface AdminAccessExplanation {
  email: string | null;
  userId: string | null;
  subject: "account" | "anonymous";
  managementRole: "owner" | "editor" | "none";
  result: "allowed" | "password_required" | "denied";
  reasons: string[];
  checkedAt: number;
  staticOnly: boolean;
  pendingInvitations: number;
}

/** Admin users sort axes (plan 006). `active` (default) = most-recently-seen. */
export type AdminUserSort = "active" | "created" | "name" | "canvases";

/** One row of the admin user-management table (plan 006). Identity + governance
 *  facts only — `canvasCount` is an object fact; no per-user behavioral data. */
export interface AdminUserRow {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  isAdmin: boolean;
  isBlocked: boolean;
  /** Effective publish-public capability (global switch AND per-user bit). */
  canPublishPublic: boolean;
  createdAt: number;
  lastSeenAt: number | null;
  canvasCount: number;
}

export interface AdminUsersQuery {
  q?: string;
  sort?: AdminUserSort;
  limit?: number;
  offset?: number;
}

export interface AdminUsersPage {
  users: AdminUserRow[];
  total: number;
  limit: number;
  offset: number;
}

export type AdminPersonKind = "org_member" | "external" | "pending";
export type AdminPublicCapabilityFilter = "allowed" | "revoked";

export interface AdminPendingGrant {
  id: string;
  targetType: "canvas" | "team";
  targetId: string;
  targetName?: string | null;
  role?: string | null;
  createdAt: number;
  invitedBy: string;
}

/** One email-keyed row in the admin People directory (plan 2026-06-23 U6). */
export interface AdminPersonRow {
  email: string;
  kind: AdminPersonKind;
  orgMember: boolean;
  userId: string | null;
  name: string | null;
  avatarUrl: string | null;
  isAdmin: boolean;
  isBlocked: boolean;
  canPublishPublic: boolean | null;
  createdAt: number | null;
  lastSeenAt: number | null;
  canvasCount: number;
  permitId: string | null;
  permitCreatedAt: number | null;
  permitCreatedBy: string | null;
  pendingCount: number;
  pendingCanvasCount: number;
  pendingTeamCount: number;
  pendingGrants: AdminPendingGrant[];
}

export interface AdminPeopleQuery {
  q?: string;
  sort?: AdminUserSort;
  kind?: AdminPersonKind;
  pending?: boolean;
  blocked?: boolean;
  admin?: boolean;
  permit?: boolean;
  publicCapability?: AdminPublicCapabilityFilter;
  limit?: number;
  offset?: number;
}

export interface AdminPeoplePage {
  people: AdminPersonRow[];
  total: number;
  limit: number;
  offset: number;
}

/** Admin list page size (plan 006) — denser than the member 24 for a governance
 *  table. The `limit` AND the page→offset divisor, so page math can't desync. */
export const ADMIN_PAGE_SIZE = 50;

export interface AdminOverview {
  canvasCountByStatus: Record<string, number>;
  /** Active canvases published as a static public link (access='public_link') — how
   *  much is exposed beyond the org (2026-06-19). */
  publicLinkCount: number;
  userCount: number;
  totalFileBytes: number;
  /** Total recorded primitive ops across the platform (all time). */
  totalOps: number;
  /** Total canvas page views across the platform (all time). */
  totalViews: number;
  /** Distinct org members who have viewed any canvas. */
  uniqueViewers: number;
  /** Total deploys across the platform — one per published version (all time). */
  totalDeploys: number;
  /** Canvases created within the last `recentWindowDays` days. */
  newCanvases: number;
  /** Users first seen within the last `recentWindowDays` days. */
  newUsers: number;
  /** The window (days) the `new*` counts span. */
  recentWindowDays: number;
  /** Oldest soft-deleted canvas's `deletedAt` (purge backlog age); null if none pending. */
  oldestDeletedAt: number | null;
  topCanvases: Array<{ canvasId: string; ops: number; slug: string | null; title: string | null }>;
  /** Platform-wide AI spend (§6.10.6) — all canvases, all time. */
  aiCostUsd: number;
  aiTokens: number;
  aiCalls: number;
}

/** Admin AI-usage breakdown (§6.10.7) — top-spending canvases and their owners.
 *  Re-attributed to canvas/owner only (plan 006): no per-user spend, by design. */
export interface AdminAiUsage {
  byCanvas: Array<{
    canvasId: string;
    slug: string | null;
    title: string | null;
    ownerEmail: string | null;
    costUsd: number;
    calls: number;
  }>;
}

export type ConnectionMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface PublicConnectionPolicy {
  paths: string[];
  methods: ConnectionMethod[];
  requestsPerDay: number;
}

export interface AdminConnectionCanvas {
  id: string;
  slug: string;
  title: string;
  publicPolicy: PublicConnectionPolicy | null;
  publicDay: number;
  publicRequests: number;
}

/** Sanitized authority visible to a canvas owner/editor. Protected header names and
 * values are intentionally absent from this wire type. */
export interface CanvasConnection {
  key: string;
  label: string;
  origin: string;
  allowedMethods: ConnectionMethod[];
  available: boolean;
  publicPolicy?: PublicConnectionPolicy | null;
  unavailableReason: "backend_off" | "disabled" | "encryption_key_unavailable" | null;
}

export interface AdminConnection {
  id: string;
  key: string;
  label: string;
  origin: string;
  allowedMethods: ConnectionMethod[];
  protectedHeaders: Array<{ name: string; set: true }>;
  encryptionKeyAvailable: boolean;
  enabled: boolean;
  affectedCanvasCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ConnectionProfileInput {
  key: string;
  label: string;
  origin: string;
  allowedMethods: ConnectionMethod[];
  protectedHeaders?: Array<{ name: string; value: string }>;
  enabled?: boolean;
}

export interface AdminConnectionEvent {
  id: string;
  canvasId: string;
  canvasTitle?: string | null;
  canvasSlug?: string | null;
  userId: string;
  key: string | null;
  origin: string | null;
  method: string | null;
  outcome: string | null;
  upstreamStatus: number | null;
  durationMs: number | null;
  requestBytes: number | null;
  responseBytes: number | null;
  createdAt: number;
}

export interface AdminConnectionHealth {
  profileId: string;
  requests: number;
  successes: number;
  failures: number;
  averageDurationMs: number | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  affectedCanvasCount: number;
}
export interface AdminConnectionDiagnostic {
  outcome: string;
  upstreamStatus: number | null;
  durationMs: number;
  checkedAt: number;
}
export interface AdminAttention {
  sinceMs: number;
  incompletePurgeCount: number;
  purgeEligibleCount: number;
  connections: Array<{ id: string; label: string; detail: string; affectedCanvasCount: number }>;
}

/** Fields shared by every admin Configuration row, secret or not. */
interface AdminConfigFieldBase {
  key: string;
  env: string;
  group: string;
  label: string;
  help?: string;
  type: "string" | "number" | "boolean" | "enum" | "csv";
  enumValues?: string[];
  editable: boolean;
  source: "database" | "environment" | "default";
  overridden: boolean;
}

/** One row of the admin Configuration view, discriminated on `secret`: a non-secret
 *  field carries its effective `value` (display string); a secret field never echoes
 *  the value — only whether it's `set` and the last 4 chars. The union makes the
 *  illegal combinations (a secret with a raw `value`, a non-secret with `last4`)
 *  unrepresentable. */
export type AdminConfigField =
  | (AdminConfigFieldBase & {
      secret: false;
      /** Non-secret effective value (display string). */
      value?: string;
    })
  | (AdminConfigFieldBase & {
      secret: true;
      /** Secret-only: configured? + last 4 chars. Never the value. */
      set?: boolean;
      last4?: string;
    });

export const api = {
  me: () => request<Me>("/api/me"),
  /** The OTHER accounts signed in on this browser (empty outside oidc mode), most
   *  recently used first, plus how many accounts one browser may hold in total. */
  otherAccounts: () =>
    request<{ accounts: SignedInAccount[]; maxAccounts?: number }>("/api/me/accounts"),

  /** Browse the opt-in gallery (M8). Empty params are omitted from the query string. */
  listGallery: (query: GalleryQuery = {}) => {
    const sp = new URLSearchParams();
    if (query.q) sp.set("q", query.q);
    // Multi-tag any-match (2026-06-19): one `tag=` param per tag, so the gallery URL
    // stays shareable (`?tag=a&tag=b`).
    for (const tag of query.tag ?? []) sp.append("tag", tag);
    if (query.owner) sp.set("owner", query.owner);
    if (query.templatable) sp.set("templatable", "1");
    if (query.featured) sp.set("featured", "1");
    if (query.sort && query.sort !== "published") sp.set("sort", query.sort);
    if (query.limit !== undefined) sp.set("limit", String(query.limit));
    if (query.offset !== undefined) sp.set("offset", String(query.offset));
    const qs = sp.toString();
    return request<GalleryPage>(`/api/gallery${qs ? `?${qs}` : ""}`);
  },

  /** Pickable owner/tag lists for the gallery filter UI (plan 004). */
  listGalleryFacets: () => request<GalleryFacets>("/api/gallery/facets"),

  /** The owner's complete tag vocabulary for the Your-canvases TagFilter
   *  (plan 2026-06-19) — distinct tags across all their non-deleted canvases,
   *  symmetric to {@link listGalleryFacets}. Owner-scoped server-side. */
  listCanvasTags: () => request<{ tags: string[] }>("/api/canvases/tags"),

  getPins: (signal: AbortSignal) =>
    request<PinsPage>("/api/canvases/pins", { signal, cache: "no-store" }),
  updatePin: (id: string, action: PinAction, accountId: string) =>
    request<PinsPage>("/api/canvases/pins", {
      method: "POST",
      body: JSON.stringify({ id, action, accountId }),
    }),
  searchCanvases: (q: string, offset: number, signal: AbortSignal, accountId: string) => {
    const params = new URLSearchParams({ q, limit: "24", offset: String(offset) });
    return request<{ canvases: SearchCanvas[]; offset: number; limit: number; total: number }>(
      `/api/canvases/search?${params}`,
      { signal, cache: "no-store", headers: { "X-Expected-Account": accountId } },
    );
  },
  /** Your canvases (plan 005): server-side filter/search/sort + offset paging.
   *  Empty/default params are omitted so a clean view has a bare URL. */
  listCanvases: (query: CanvasesQuery = {}) => {
    const sp = new URLSearchParams();
    if (query.q) sp.set("q", query.q);
    if (query.access) sp.set("access", query.access);
    if (query.shared) sp.set("shared", "1");
    if (query.protected) sp.set("protected", "1");
    if (query.listed) sp.set("listed", "1");
    if (query.template) sp.set("template", "1");
    // Multi-tag any-match (2026-06-19): one `tag=` param per tag (URL-shareable).
    for (const tag of query.tag ?? []) sp.append("tag", tag);
    if (query.undeployed) sp.set("undeployed", "1");
    if (query.scope === "archived") sp.set("scope", "archived");
    if (query.role) sp.set("role", query.role);
    if (query.sort && query.sort !== "updated") sp.set("sort", query.sort);
    if (query.limit !== undefined) sp.set("limit", String(query.limit));
    if (query.offset !== undefined) sp.set("offset", String(query.offset));
    const qs = sp.toString();
    return request<CanvasesPage>(`/api/canvases${qs ? `?${qs}` : ""}`);
  },

  /** Non-owned canvases discoverable to the caller in Shared. */
  listSharedCanvases: (query: SharedCanvasesQuery = {}) => {
    const sp = new URLSearchParams();
    if (query.q) sp.set("q", query.q);
    if (query.sort && query.sort !== "updated") sp.set("sort", query.sort);
    if (query.limit !== undefined) sp.set("limit", String(query.limit));
    if (query.offset !== undefined) sp.set("offset", String(query.offset));
    const qs = sp.toString();
    return request<SharedCanvasesPage>(`/api/canvases/shared${qs ? `?${qs}` : ""}`);
  },

  getCanvas: (id: string) => request<Canvas>(`/api/canvases/${id}`),

  /** Resolve an owner's cosmetic slug to the canonical canvas id (rebrand U17). Used
   *  when the owner pastes a `/canvases/<slug>` URL; the route redirects to the id.
   *  Owner-scoped server-side — a non-owned/unknown slug 404s (an ApiError), no leak. */
  resolveSlug: (slug: string) =>
    request<{ id: string }>(`/api/canvases/by-slug/${encodeURIComponent(slug)}`),

  getUsage: (id: string) => request<CanvasUsage>(`/api/canvases/${id}/usage`),

  listCanvasConnections: (id: string) =>
    request<{ connections: CanvasConnection[] }>(`/api/canvases/${id}/connections`).then(
      (r) => r.connections,
    ),

  createCanvas: (body: {
    title?: string;
    description?: string;
    backendEnabled?: boolean;
    slug?: string;
    /** Home tenant (plan 002 U6): an org id the caller belongs to, or null for Personal.
     *  Omitted ⇒ the server default (the caller's org if they have exactly one). */
    orgId?: string | null;
  }) => request<Canvas & { apiKey: string }>("/api/canvases", jsonBody(body)),

  /** Check whether a custom slug is usable (plan 004). Read-only; advisory — the
   *  server re-validates on create/rename and the unique index is the authority. */
  slugAvailable: (slug: string, canvasId?: string) =>
    request<{ available: boolean; reason?: "invalid" | "reserved" | "taken" }>(
      `/api/canvases/slug-available?slug=${encodeURIComponent(slug)}${
        canvasId ? `&canvasId=${encodeURIComponent(canvasId)}` : ""
      }`,
    ),

  /** Clone a canvas into a new one owned by the caller (plan 002). The clone gets its
   *  own fresh deploy key, revealed on demand via Settings → Regenerate key — so it is
   *  NOT returned here (no unused secret over the wire). */
  cloneCanvas: (id: string) => request<Canvas>(`/api/canvases/${id}/clone`, { method: "POST" }),

  pasteHtml: (body: {
    html: string;
    title?: string;
    backendEnabled?: boolean;
    slug?: string;
    orgId?: string | null;
  }) =>
    request<Canvas & { apiKey: string; deploy: DeployResult }>(
      "/api/canvases/paste",
      jsonBody(body),
    ),

  deployZip: (id: string, zip: Blob | ArrayBuffer, onProgress?: (fraction: number) => void) =>
    xhrUpload<DeployResult>("POST", `/api/canvases/${id}/deploy/zip`, zip, onProgress),

  deployFolder: (id: string, form: FormData, onProgress?: (fraction: number) => void) =>
    xhrUpload<DeployResult>("POST", `/api/canvases/${id}/deploy/folder`, form, onProgress),

  deployPaste: (id: string, html: string) =>
    request<DeployResult>(`/api/canvases/${id}/deploy/paste`, jsonBody({ html })),

  // The server may attach an ephemeral `warning` (e.g. a CDN edge-cache staleness
  // advisory on an access downgrade). It is NOT part of the Canvas entity — never
  // store it in the cache — so it is widened only on this return type, not on `Canvas`.
  updateSettings: (id: string, patch: CanvasSettings) =>
    request<Canvas & { warning?: string }>(`/api/canvases/${id}/settings`, {
      ...jsonBody(patch),
      method: "PATCH",
    }),

  // Custom preview image (plan 004). Uploading sets previewMode="custom" — the image is
  // used as the cover and is NOT overwritten by screenshots on publish. Clearing reverts
  // to "auto" and removes the stored renditions.
  uploadPreview: (id: string, image: ArrayBuffer, contentType: string) =>
    request<Canvas>(`/api/canvases/${id}/preview`, {
      method: "PUT",
      headers: { "content-type": contentType },
      body: image,
    }),
  clearPreview: (id: string) =>
    request<Canvas>(`/api/canvases/${id}/preview`, { method: "DELETE" }),
  // Keep the current automatic screenshot as the custom cover, as if it were uploaded.
  keepScreenshotCover: (id: string) =>
    request<Canvas>(`/api/canvases/${id}/preview/keep`, { method: "POST" }),

  // Access list (D4 `specific_people`, U4).
  linkCard: (id: string) => request<LinkCard>(`/api/canvases/${id}/link-card`),
  explainAccess: (id: string, entryId: string, memberId?: string) => {
    const params = new URLSearchParams({ entryId });
    if (memberId) params.set("memberId", memberId);
    return request<AccessExplanation>(`/api/canvases/${id}/allowlist/explain?${params}`);
  },
  listAllowlist: (id: string) => request<AllowlistView>(`/api/canvases/${id}/allowlist`),
  addAllowlistMember: (
    id: string,
    email: string,
    role?: AccessRole,
    file?: string,
    notify?: boolean,
  ) =>
    request<AddMemberResult>(
      `/api/canvases/${id}/allowlist`,
      jsonBody({ email, role, file, notify }),
    ),
  /** Grant a team with a role (editor-roles plan): a viewer team opens the canvas for every
   *  live member at any General-access choice; an editor team makes each of them an editor. */
  addAllowlistTeam: (id: string, teamId: string, role: AccessRole) =>
    request<{ ok: true; status: string; role: AccessRole }>(
      `/api/canvases/${id}/allowlist`,
      jsonBody({ teamId, role }),
    ),
  /** Change an entry's role (people, pending invitees, teams). The owner row refuses. */
  setAllowlistRole: (id: string, entryId: string, role: AccessRole, notify?: boolean) =>
    request<{ ok: true; emailDelivery?: EmailDelivery }>(
      `/api/canvases/${id}/allowlist/${entryId}`,
      {
        ...jsonBody({ role, notify }),
        method: "PATCH",
      },
    ),
  /** Owner-only: transfer ownership to an existing editor (instant; you become an editor). */
  transferCanvas: (id: string, toUserId: string) =>
    request<{
      ok: true;
      canvas: Canvas;
      previousOwnerEditor: boolean;
      publicLinkReverted: boolean;
    }>(`/api/canvases/${id}/transfer`, jsonBody({ toUserId })),
  /** Individual one-canvas access email (plan 003 U8). `granted` = an existing user got
   *  access now; `pending` = a brand-new person gets access on their first sign-in. */
  inviteToCanvas: (id: string, email: string, notify?: boolean) =>
    request<AddMemberResult>(`/api/canvases/${id}/invite`, jsonBody({ email, notify })),
  removeAllowlistEntry: (id: string, entryId: string) =>
    request<{ ok: true }>(`/api/canvases/${id}/allowlist/${entryId}`, { method: "DELETE" }),

  people: {
    search: (params: PersonSearchParams) => {
      const sp = new URLSearchParams({ context: params.context, q: params.q });
      if (params.context === "canvas") sp.set("canvasId", params.canvasId);
      else sp.set("teamId", params.teamId);
      return request<{ people: PersonSuggestion[] }>(`/api/people/search?${sp.toString()}`).then(
        (r) => r.people,
      );
    },
  },

  // --- Teams (plan 003 P2/U6). Self-serve: any signed-in user creates a PERSONAL team (no org)
  //     and adds people; an org member may also attach a team to their org. Management
  //     (rename/delete) is creator-or-admin (server-enforced). ---
  teams: {
    list: () => request<{ teams: Team[] }>("/api/teams").then((r) => r.teams),
    /** Create a team. Pass an `orgId` to attach to your org, or `null` for a personal team. */
    create: (orgId: string | null, name: string) =>
      request<{ team: Team }>("/api/teams", jsonBody({ orgId, name })).then((r) => r.team),
    rename: (id: string, name: string) =>
      request<{ team: { id: string; name: string } }>(`/api/teams/${id}`, {
        ...jsonBody({ name }),
        method: "PATCH",
      }).then((r) => r.team),
    remove: (id: string) => request<{ ok: true }>(`/api/teams/${id}`, { method: "DELETE" }),
    listMembers: (id: string) =>
      request<TeamRoster>(`/api/teams/${id}/members`).then((r) => ({
        members: r.members,
        pending: r.pending ?? [],
      })),
    addMember: (id: string, email: string) =>
      request<AddMemberResult>(`/api/teams/${id}/members`, jsonBody({ email })),
    removeMember: (id: string, userId: string) =>
      request<{ ok: true }>(`/api/teams/${id}/members/${userId}`, { method: "DELETE" }),
    /** Cancel a pending invite (self-serve mirror of addMember). */
    cancelPending: (id: string, inviteId: string) =>
      request<{ ok: true }>(`/api/teams/${id}/pending/${inviteId}`, { method: "DELETE" }),
  },

  updateCapabilities: (id: string, patch: CanvasCapabilitiesPatch) =>
    request<Canvas>(`/api/canvases/${id}/capabilities`, { ...jsonBody(patch), method: "PATCH" }),

  /** Regenerate the slug (plan 004): pass a custom slug, or omit for a new random one.
   *  An own alias promotes it; `keepOldAsAlias` keeps the old URL redirecting. */
  regenerateSlug: (id: string, opts: { slug?: string; keepOldAsAlias?: boolean } = {}) =>
    request<Canvas>(
      `/api/canvases/${id}/regenerate-slug`,
      jsonBody({
        ...(opts.slug ? { slug: opts.slug } : {}),
        ...(opts.keepOldAsAlias ? { keepOldAsAlias: true } : {}),
      }),
    ),

  /** Slug aliases (plan 2026-10-30-1815): extra names that redirect to the canvas URL. */
  listAliases: (id: string) => request<{ aliases: SlugAlias[] }>(`/api/canvases/${id}/aliases`),
  addAlias: (id: string, slug: string) =>
    request<{ aliases: SlugAlias[] }>(`/api/canvases/${id}/aliases`, jsonBody({ slug })),
  removeAlias: (id: string, slug: string) =>
    request<{ aliases: SlugAlias[] }>(`/api/canvases/${id}/aliases/${encodeURIComponent(slug)}`, {
      method: "DELETE",
    }),

  regenerateKey: (id: string) =>
    request<{ apiKey: string }>(`/api/canvases/${id}/regenerate-key`, { method: "POST" }),

  deleteCanvas: (id: string) => request<{ ok: true }>(`/api/canvases/${id}`, { method: "DELETE" }),

  archiveCanvas: (id: string) => request<Canvas>(`/api/canvases/${id}/archive`, { method: "POST" }),

  unarchiveCanvas: (id: string) =>
    request<Canvas>(`/api/canvases/${id}/unarchive`, { method: "POST" }),

  /** Unpublish — take a Published canvas back to Draft (offline + de-listed). */
  unpublishCanvas: (id: string) =>
    request<Canvas>(`/api/canvases/${id}/unpublish`, { method: "POST" }),

  getPublishedFiles: (id: string) =>
    request<{
      version: number | null;
      versionId?: string;
      entry?: RootEntry;
      files: (DraftFile & { url: string })[];
    }>(`/api/canvases/${id}/published-files`),

  listVersions: (id: string) =>
    request<{ versions: VersionInfo[] }>(`/api/canvases/${id}/versions`).then((r) => r.versions),

  /** Protected read-only export; shares the existing role-gated service with MCP. */
  versionManifest: (id: string, v: VersionInfo, signal?: AbortSignal) =>
    request<{ versionId: string; files: HistoryFile[] }>(
      `/api/canvases/${id}/versions/${v.number}/inspect?versionId=${encodeURIComponent(v.versionId ?? "")}`,
      { signal, cache: "no-store" },
    ),
  inspectSavedDraft: (id: string, versionId: string, signal: AbortSignal) => {
    const query = new URLSearchParams({ versionId });
    return request<{ versionId: string; entry: RootEntry; files: HistoryFile[] }>(
      `/api/canvases/${id}/versions/draft/inspect?${query}`,
      { signal, cache: "no-store" },
    );
  },
  versionPreview: (
    id: string,
    number: number,
    versionId: string,
    path: string | undefined,
    signal: AbortSignal,
  ) => {
    const query = new URLSearchParams({ versionId, preview: "1" });
    if (path !== undefined) query.set("path", path);
    return request<{
      versionId: string;
      kind: "media" | "site" | "document";
      path: string;
      src: string;
    }>(`/api/canvases/${id}/versions/${number}/inspect?${query}`, { signal, cache: "no-store" });
  },
  versionText: (
    id: string,
    v: Pick<VersionInfo, "versionId" | "number">,
    path: string,
    signal?: AbortSignal,
  ) =>
    request<{ versionId: string; path: string; preview: HistoryFile["preview"]; text?: string }>(
      `/api/canvases/${id}/versions/${v.number === 0 ? "draft" : v.number}/inspect?versionId=${encodeURIComponent(v.versionId ?? "")}&path=${encodeURIComponent(path)}`,
      { signal, cache: "no-store" },
    ),
  downloadVersion: async (id: string, version: number, signal?: AbortSignal) => {
    const res = await fetch(`/api/canvases/${id}/versions/${version}/download`, {
      credentials: "include",
      cache: "no-store",
      signal,
    });
    if (
      res.status === 401 ||
      res.redirected ||
      (res.ok && res.headers.get("content-type")?.includes("text/html"))
    ) {
      handleAuthExpiry();
      throw new ApiError("unauthorized", "Session expired", undefined, res.status);
    }
    if (!res.ok) throw await parseError(res);
    // Limit the response while streaming, before a large archive fills browser memory.
    const limit = 100 * 1024 * 1024;
    if (Number(res.headers.get("content-length")) > limit) {
      await res.body?.cancel();
      throw new Error(
        "Browser inspection is limited to 100 MB. Download the ZIP to inspect it locally.",
      );
    }
    const reader = res.body?.getReader();
    if (!reader) return new Uint8Array(await res.arrayBuffer());
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error(
          "Browser inspection is limited to 100 MB. Download the ZIP to inspect it locally.",
        );
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  },

  previewVersionPrune: (id: string, versions: number[]) =>
    request<VersionPrunePreview>(`/api/canvases/${id}/versions/prune-preview`, {
      method: "POST",
      body: JSON.stringify({ versions }),
    }),
  pruneVersions: (id: string, preview: VersionPrunePreview) =>
    request<VersionPruneResult>(`/api/canvases/${id}/versions/prune`, {
      method: "POST",
      body: JSON.stringify({
        versions: preview.versions,
        expectedVersionIds: preview.expectedVersionIds,
      }),
    }),

  deleteVersion: (id: string, version: number) =>
    request<{ ok: true; version: number }>(`/api/canvases/${id}/versions/${version}`, {
      method: "DELETE",
    }),

  rollback: (id: string, version: number) =>
    request<Canvas & { version: number }>(`/api/canvases/${id}/rollback`, jsonBody({ version })),

  createImageCopy: (
    id: string,
    operation: {
      action: "image";
      path: string;
      expectedHash: string;
      output: string;
      rotate: number;
      width: number;
      quality: number;
      crop: { left: number; top: number; width: number; height: number };
    },
  ) =>
    request<{ path: string; hash: string; size: number; width: number; height: number }>(
      `/api/canvases/${id}/draft/import`,
      jsonBody(operation),
    ),
  chatTransfer: (
    id: string,
    reference: string,
    action: "status" | "begin" | "save" | "cancel",
    files?: { path: string; hash: string; size: number }[],
  ) =>
    request<ChatTransfer>(
      `/api/canvases/${encodeURIComponent(id)}/draft/transfer`,
      jsonBody({ reference, action, files }),
    ),
  importDraft: (
    id: string,
    operation:
      | StageAction
      | {
          action: "commit" | "cancel" | "inspect";
          uploadId: string;
          expectedHash?: string;
          replacements?: { path: string; hash: string }[];
        },
  ) => request<StageReply>(`/api/canvases/${id}/draft/import`, jsonBody(operation)),
  stagePublication: (id: string, operation: StageAction) =>
    request<StageReply>(`/api/canvases/${id}/deploy/staged`, jsonBody(operation)),
  finishPublication: (id: string, uploadId: string) =>
    request<DeployResult>(
      `/api/canvases/${id}/deploy/staged`,
      jsonBody({ action: "finalize", uploadId }),
    ),
  uploadPart: (
    id: string,
    channel: "draft/import" | "deploy/staged",
    uploadId: string,
    hash: string,
    index: number,
    body: Blob,
    signal: AbortSignal,
  ) =>
    request<{ acceptedIndex: number }>(`/api/canvases/${id}/${channel}/part`, {
      method: "PUT",
      body,
      signal,
      headers: {
        "Content-Type": "application/octet-stream",
        "Upload-Id": uploadId,
        "Upload-Hash": hash,
        "Upload-Index": String(index),
      },
    }),

  // --- In-browser editor / draft (M5) ---
  searchDraft: (
    id: string,
    input: { query: string; offset?: number; revision?: number; excludePath?: string },
    signal: AbortSignal,
  ) =>
    request<
      | { changed: true }
      | {
          changed: false;
          hits: import("../../../../packages/shared/src/canvas/draft-text.js").LineMatch[];
          failed: number;
          limited: boolean;
          nextOffset: number | null;
          revision: number;
          total: number;
        }
    >(`/api/canvases/${id}/draft/search`, {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "Content-Type": "application/json" },
      signal,
    }),
  getDraft: (id: string) => request<DraftView>(`/api/canvases/${id}/draft`),

  /**
   * Load a draft file's text content (owner-only, never cached). Unlike JSON
   * endpoints, the body is legitimately non-JSON (HTML/CSS/JS), so auth-expiry is
   * narrowed to 401 / a redirect to login — NOT the generic "2xx non-JSON" rule,
   * which would misread every successful file load as a session expiry.
   */
  getDraftFile: async (
    id: string,
    path: string,
    signal?: AbortSignal,
    expectedHash?: string,
  ): Promise<string> => {
    const res = await fetch(`/api/canvases/${id}/draft/file?path=${encodeURIComponent(path)}`, {
      credentials: "include",
      headers: {
        ...sessionHeaders("/api/canvases"),
        ...(expectedHash ? { "If-Draft-File-Hash": expectedHash } : {}),
      },
      signal,
    });
    if (res.status === 401 || res.redirected) {
      handleAuthExpiry();
      throw new ApiError("unauthorized", "Session expired", undefined, res.status);
    }
    if (!res.ok) throw await parseError(res);
    if (Number(res.headers.get("content-length")) > EDITABLE_MAX_BYTES) {
      await res.body?.cancel();
      throw new ApiError(
        "large_file",
        "This file is too large to open as text. Use Download file.",
      );
    }
    return res.text();
  },

  /** Write/replace a draft file (raw text body). Returns the refreshed draft view.
   * `opts.signal` may override the default 15-second deadline. The editor awaits
   * this request before navigation and keeps its buffer if saving is not confirmed.
   * `opts.expectedHash` is the per-file precondition (editor-roles plan, KTD8): the hash
   * the editor loaded for this path (`none` for a path it believes absent). The server
   * rejects with 409 DRAFT_CONFLICT — naming the last writer and the current hash — if
   * the file changed since, so two editors on one file never silently overwrite each
   * other. Restores move every hash, so this also covers the old fork-point check. */
  putDraftFile: (
    id: string,
    path: string,
    content: string,
    opts?: { signal?: AbortSignal; expectedHash?: string },
  ) =>
    request<DraftView>(`/api/canvases/${id}/draft/file?path=${encodeURIComponent(path)}`, {
      method: "PUT",
      headers: {
        "content-type": "application/octet-stream",
        ...(opts?.expectedHash !== undefined ? { "If-Draft-File-Hash": opts.expectedHash } : {}),
      },
      body: content,
      signal: opts?.signal ?? AbortSignal.timeout(15_000),
    }),

  /**
   * Create a NEW empty draft file ("Add a file"). `mode=create` makes the server
   * refuse an existing path (PATH_EXISTS) instead of overwriting it — so the Add
   * action can never silently truncate a file that's already there.
   */
  createDraftFile: (id: string, path: string) =>
    request<DraftView>(
      `/api/canvases/${id}/draft/file?path=${encodeURIComponent(path)}&mode=create`,
      { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: "" },
    ),

  /** Replace/upload a draft file with raw bytes (binary-safe — images, fonts, etc.). */
  uploadDraftFile: (id: string, path: string, body: Blob, expectedHash?: string) =>
    request<DraftView>(`/api/canvases/${id}/draft/file?path=${encodeURIComponent(path)}`, {
      method: "PUT",
      // The per-file precondition rides on uploads too (review #2): without it the server
      // refuses a replace whenever another user wrote the entry last.
      headers: expectedHash !== undefined ? { "If-Draft-File-Hash": expectedHash } : {},
      body,
    }),

  deleteDraftFile: (id: string, path: string, expectedHash?: string) =>
    request<DraftView>(`/api/canvases/${id}/draft/file?path=${encodeURIComponent(path)}`, {
      method: "DELETE",
      headers: expectedHash !== undefined ? { "If-Draft-File-Hash": expectedHash } : {},
    }),

  renameDraftFile: (id: string, from: string, to: string, expectedHash?: string) =>
    request<DraftView>(`/api/canvases/${id}/draft/rename`, {
      ...jsonBody({ from, to }),
      headers: {
        ...(jsonBody({ from, to }).headers as Record<string, string>),
        ...(expectedHash !== undefined ? { "If-Draft-File-Hash": expectedHash } : {}),
      },
    }),

  publishDraft: (
    id: string,
    review?: { revision: number; token?: string; canvasRevision: number },
  ) =>
    request<PublishResult>(`/api/canvases/${id}/publish`, {
      method: "POST",
      headers: review?.token
        ? {
            "If-Canvas-Revision": String(review.canvasRevision),
            "If-Draft-Revision": String(review.revision),
            "If-Publication-Token": review.token,
          }
        : {},
    }),

  restoreDraftFile: (
    id: string,
    version: number,
    versionId: string,
    path: string,
    expectedHash: string,
  ) =>
    request<DraftView>(
      `/api/canvases/${id}/restore-file`,
      jsonBody({ version, versionId, path, expectedHash }),
    ),
  restoreToDraft: (id: string, version: number) =>
    request<DraftView>(`/api/canvases/${id}/restore`, jsonBody({ version })),

  // --- Admin (§6.10, M7; user-mgmt + member-parity filters plan 006) ---
  admin: {
    previewOffboarding: (email: string, toUserId?: string) =>
      request<AdminOffboardingPreview>("/api/admin/people/offboarding/preview", {
        method: "POST",
        body: JSON.stringify({ email, toUserId }),
      }),
    executeOffboarding: (input: {
      email: string;
      toUserId?: string;
      fingerprint: string;
      reason: string;
      confirmation: string;
    }) =>
      request<AdminOffboardingResults>("/api/admin/people/offboarding/execute", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    previewCanvasOperation: (action: AdminCanvasOperation, ids: string[]) =>
      request<AdminCanvasOperationPreview>("/api/admin/canvases/operations/preview", {
        method: "POST",
        body: JSON.stringify({ action, ids }),
      }),
    executeCanvasOperation: (input: {
      action: AdminCanvasOperation;
      items: Array<{ id: string; updatedAt: number }>;
      reason: string;
      confirmation: string;
    }) =>
      request<AdminCanvasOperationResults>("/api/admin/canvases/operations/execute", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    activity: (query: AdminActivityQuery = {}) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query))
        if (value !== undefined && value !== "") params.set(key, String(value));
      return request<AdminActivityPage>(`/api/admin/activity?${params}`);
    },
    inspect: (id: string) =>
      request<AdminInspection>(`/api/admin/canvases/${encodeURIComponent(id)}/inspect`),
    linkCard: (id: string) => request<LinkCard>(`/api/canvases/${id}/link-card`),
    explainAccess: (id: string, email?: string) =>
      request<AdminAccessExplanation>(
        `/api/admin/canvases/${encodeURIComponent(id)}/access-explanation${email ? `?email=${encodeURIComponent(email)}` : ""}`,
      ),
    /** All-canvases list with filter/search/sort + offset paging (plan 006).
     *  Empty/default params are omitted so a clean view has a bare URL. */
    listCanvases: (query: AdminCanvasesQuery = {}) => {
      const sp = new URLSearchParams();
      if (query.status) sp.set("status", query.status);
      if (query.access) sp.set("access", query.access);
      if (query.public !== undefined) sp.set("public", String(query.public));
      if (query.password !== undefined) sp.set("password", String(query.password));
      if (query.expiry) sp.set("expiry", query.expiry);
      if (query.purge) sp.set("purge", query.purge);
      if (query.context) sp.set("context", query.context);
      if (query.external !== undefined) sp.set("external", String(query.external));
      if (query.pending !== undefined) sp.set("pending", String(query.pending));
      if (query.templatable !== undefined) sp.set("templatable", String(query.templatable));
      if (query.listed !== undefined) sp.set("listed", String(query.listed));
      if (query.q) sp.set("q", query.q);
      if (query.owner) sp.set("owner", query.owner);
      if (query.person) sp.set("person", query.person);
      if (query.sort && query.sort !== "recent") sp.set("sort", query.sort);
      if (query.limit !== undefined) sp.set("limit", String(query.limit));
      if (query.offset !== undefined) sp.set("offset", String(query.offset));
      const qs = sp.toString();
      return request<AdminCanvasesPage>(`/api/admin/canvases${qs ? `?${qs}` : ""}`);
    },

    overview: () => request<AdminOverview>("/api/admin/overview"),

    aiUsage: () => request<AdminAiUsage>("/api/admin/ai-usage"),

    listConnections: () =>
      request<{ connections: AdminConnection[] }>("/api/admin/connections").then(
        (r) => r.connections,
      ),
    connectionHealth: () =>
      request<{ sinceMs: number; profiles: AdminConnectionHealth[] }>(
        "/api/admin/connections/health",
      ),
    attention: () => request<AdminAttention>("/api/admin/attention"),
    diagnoseConnection: (id: string, path: string) =>
      request<AdminConnectionDiagnostic>(
        `/api/admin/connections/${id}/diagnose`,
        jsonBody({ path }),
      ),
    createConnection: (input: ConnectionProfileInput) =>
      request<{ connection: AdminConnection }>("/api/admin/connections", jsonBody(input)).then(
        (r) => r.connection,
      ),
    updateConnection: (id: string, input: Omit<Partial<ConnectionProfileInput>, "key">) =>
      request<{ connection: AdminConnection }>(`/api/admin/connections/${id}`, {
        ...jsonBody(input),
        method: "PUT",
      }).then((r) => r.connection),
    deleteConnection: (id: string, expectedAffectedCanvasCount: number) =>
      request<{ deleted: boolean; revokedGrants: number }>(`/api/admin/connections/${id}`, {
        ...jsonBody({ expectedAffectedCanvasCount }),
        method: "DELETE",
      }),
    listConnectionCanvases: (id: string) =>
      request<{ canvases: AdminConnectionCanvas[] }>(`/api/admin/connections/${id}/canvases`).then(
        (r) => r.canvases,
      ),
    listConnectionEvents: (id: string, offset = 0) =>
      request<{ events: AdminConnectionEvent[]; limit: number; offset: number }>(
        `/api/admin/connections/${id}/events?limit=25&offset=${offset}`,
      ),
    attachConnection: (id: string, canvasId: string) =>
      request<{ attached: boolean; connection: CanvasConnection }>(
        `/api/admin/connections/${id}/canvases/${canvasId}`,
        { method: "PUT" },
      ),
    setPublicConnectionPolicy: (
      id: string,
      canvasId: string,
      policy: PublicConnectionPolicy | null,
    ) =>
      request<{ publicPolicy: PublicConnectionPolicy | null }>(
        `/api/admin/connections/${id}/canvases/${canvasId}/public`,
        {
          ...jsonBody({ policy }),
          method: "PUT",
        },
      ),
    detachConnection: (id: string, canvasId: string) =>
      request<{ detached: boolean }>(`/api/admin/connections/${id}/canvases/${canvasId}`, {
        method: "DELETE",
      }),
    listCanvasConnections: (canvasId: string) =>
      request<{ connections: CanvasConnection[] }>(
        `/api/admin/canvases/${canvasId}/connections`,
      ).then((r) => r.connections),

    /** Email-keyed People directory with governance filters (plan 2026-06-23 U6). */
    listPeople: (query: AdminPeopleQuery = {}) => {
      const sp = new URLSearchParams();
      if (query.q) sp.set("q", query.q);
      if (query.kind) sp.set("kind", query.kind);
      if (query.pending !== undefined) sp.set("pending", String(query.pending));
      if (query.blocked !== undefined) sp.set("blocked", String(query.blocked));
      if (query.admin !== undefined) sp.set("admin", String(query.admin));
      if (query.permit !== undefined) sp.set("permit", String(query.permit));
      if (query.publicCapability) sp.set("publicCapability", query.publicCapability);
      if (query.sort && query.sort !== "active") sp.set("sort", query.sort);
      if (query.limit !== undefined) sp.set("limit", String(query.limit));
      if (query.offset !== undefined) sp.set("offset", String(query.offset));
      const qs = sp.toString();
      return request<AdminPeoplePage>(`/api/admin/people${qs ? `?${qs}` : ""}`);
    },

    /** User-management list with filter/search/sort + offset paging (plan 006). */
    listUsers: (query: AdminUsersQuery = {}) => {
      const sp = new URLSearchParams();
      if (query.q) sp.set("q", query.q);
      if (query.sort && query.sort !== "active") sp.set("sort", query.sort);
      if (query.limit !== undefined) sp.set("limit", String(query.limit));
      if (query.offset !== undefined) sp.set("offset", String(query.offset));
      const qs = sp.toString();
      return request<AdminUsersPage>(`/api/admin/users${qs ? `?${qs}` : ""}`);
    },

    blockUser: (id: string) =>
      request<{ ok: true }>(`/api/admin/users/${id}/block`, { method: "POST" }),
    unblockUser: (id: string) =>
      request<{ ok: true }>(`/api/admin/users/${id}/unblock`, { method: "POST" }),
    promoteUser: (id: string) =>
      request<{ ok: true }>(`/api/admin/users/${id}/promote`, { method: "POST" }),
    demoteUser: (id: string) =>
      request<{ ok: true }>(`/api/admin/users/${id}/demote`, { method: "POST" }),
    grantPublic: (id: string) =>
      request<{ ok: true }>(`/api/admin/users/${id}/grant-public`, { method: "POST" }),
    revokePublic: (id: string) =>
      request<{ ok: true }>(`/api/admin/users/${id}/revoke-public`, { method: "POST" }),

    /** Sign-in permits (plan 003 U7). Lists the off-domain permits; `addUser`
     *  permits a brand-new email (or grants an existing one) via Add person — it
     *  sends a courtesy email and, on a matching org domain, makes them a member on first login.
     *  `status`: `granted` (already a user) or `pending` (a brand-new person). */
    listAllowedEmails: () =>
      request<{ emails: AllowedEmail[] }>("/api/admin/allowed-emails").then((r) => r.emails),
    addAllowedEmail: (email: string) =>
      request<AddMemberResult & { entry: AllowedEmail | null }>(
        "/api/admin/allowed-emails",
        jsonBody({ email }),
      ),
    removeAllowedEmail: (id: string) =>
      request<{ ok: true }>(`/api/admin/allowed-emails/${id}`, { method: "DELETE" }),
    cancelPendingInvitation: (id: string) =>
      request<{ ok: true }>(`/api/admin/people/invitations/${id}`, { method: "DELETE" }),

    /** Email templates (plan 003 phase 3): list resolves every key (override else default);
     *  PUT overrides subject + HTML + text; DELETE resets to the seeded default. */
    listEmailTemplates: () =>
      request<{ templates: AdminEmailTemplate[] }>("/api/admin/email-templates").then(
        (r) => r.templates,
      ),
    setEmailTemplate: (
      key: string,
      body: { subject: string; bodyHtml: string; bodyText: string },
    ) =>
      request<{ ok: true }>(`/api/admin/email-templates/${encodeURIComponent(key)}`, {
        ...jsonBody(body),
        method: "PUT",
      }),
    resetEmailTemplate: (key: string) =>
      request<{ ok: true }>(`/api/admin/email-templates/${encodeURIComponent(key)}`, {
        method: "DELETE",
      }),

    disableCanvas: (id: string, reason: string) =>
      request<{ ok: true }>(`/api/admin/canvases/${id}/disable`, jsonBody({ reason })),

    /** Reassign a canvas's owner to another member with a reason (editor-roles plan U7).
     *  The deploy key is rotated server-side; the previous owner stays on as an editor. */
    reassignOwner: (id: string, input: { toUserId: string; reason: string }) =>
      request<{
        ok: true;
        previousOwnerEditor: boolean;
        publicLinkReverted: boolean;
        deployKeyRotated: boolean;
      }>(`/api/admin/canvases/${id}/reassign-owner`, jsonBody(input)),

    enableCanvas: (id: string) =>
      request<{ ok: true }>(`/api/admin/canvases/${id}/enable`, { method: "POST" }),

    // Un-soft-delete (distinct from the draft revert-to-version `restoreToDraft`).
    restoreCanvas: (id: string) =>
      request<{ ok: true }>(`/api/admin/canvases/${id}/restore`, { method: "POST" }),

    /** Admin-curated gallery feature flag (KTD3) — set/unset `galleryFeatured`.
     *  Cross-owner editorial action; admin-only on the server. */
    setFeatured: (id: string, featured: boolean) =>
      request<{ ok: true }>(`/api/admin/canvases/${id}/feature`, jsonBody({ featured })),

    /** The unified Configuration view: every setting with value/source/secret-mask. */
    getConfig: () =>
      request<{ fields: AdminConfigField[] }>("/api/admin/config").then((r) => r.fields),

    /** Set a DB override for an editable setting (server validates + coerces). */
    setConfig: (key: string, value: string | number | boolean | string[]) =>
      request<{ ok: true }>(`/api/admin/config/${encodeURIComponent(key)}`, {
        ...jsonBody({ value }),
        method: "PUT",
      }),

    /** Clear a setting's DB override (revert to env/default). */
    clearConfig: (key: string) =>
      request<{ ok: true }>(`/api/admin/config/${encodeURIComponent(key)}`, { method: "DELETE" }),
  },
};
