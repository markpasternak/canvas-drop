import { randomBytes } from "node:crypto";
import {
  computeSearchText,
  domainOfEmail,
  PolicyConflictError,
  runtimePolicySchema,
  searchTextPatterns,
} from "@canvas-drop/shared";
import { FEATURE_CAPABILITIES, FEATURE_COLUMN } from "@canvas-drop/shared/capabilities";
import {
  type AccessRole,
  type AccessRung,
  type AllowlistPrincipalKind,
  type Canvas,
  type CanvasDiscoverability,
  type CanvasSlugAlias,
  type CanvasStatus,
  type Draft,
  type Json,
  type Manifest,
  type PreviewMode,
  pgSchema,
  RESTRICTED_RUNGS,
  type ReleasedSlug,
  sqliteSchema,
} from "@canvas-drop/shared/db";
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { PUBLIC_LINKS_ENABLED_KEY } from "../../admin/settings-service.js";
import { type LinkPreviewChoice, linkPreviewModeOf } from "../../canvas/link-preview.js";
import type { DbClient } from "../factory.js";
import { teamOrgClause } from "./teams.js";

/**
 * Mint a publication token (deployment-coordination plan, KTD1): 16 random bytes as 32
 * lowercase hex characters. Opaque by contract — callers compare it, never parse it.
 */
export function mintPublicationToken(): string {
  return randomBytes(16).toString("hex");
}

/**
 * The ONLY way a writer in this repository may assign `currentVersionId` (KTD1 / R7):
 * every live-pointer write spreads this helper so the publication token rotates in the
 * same UPDATE. A source-scan test (`canvases.test.ts`) fails on any `currentVersionId`
 * assignment outside a `livePointerSet(...)` call, so a future writer cannot skip the
 * rotation silently.
 */
export function livePointerSet<T extends { currentVersionId?: string | null }>(
  fields: T,
): T & { publicationToken: string } {
  return { ...fields, publicationToken: mintPublicationToken() };
}

/**
 * The share + gallery columns cleared whenever a canvas leaves the Published
 * state (unpublish, archive). The repo writes spread this into their `.set()`;
 * the management routes spread it into the returned view (which is built from
 * the pre-mutation row), so the DB write and the optimistic response can never
 * clear different fields. One source of truth.
 */
export const CLEARED_PUBLICATION_FIELDS = {
  access: "private",
  discoverability: "link_only",
  sharedExpiresAt: null,
  galleryListed: false,
  galleryTemplatable: false,
  galleryPublishedAt: null,
} as const;

/**
 * Flatten + dedupe the string tags across a set of `{ tags }` rows, sorted. Shared by
 * the gallery and owner tag-facet queries so the two surfaces flatten the JSON `tags`
 * column the same way. Done in JS (not SQL) because unnesting the JSON array is
 * dialect-divergent (json_each on sqlite, jsonb on pg); at gallery/owner scale (dozens
 * of rows) that is simplest and keeps the queries dual-dialect-trivial. Non-array /
 * non-string entries are ignored.
 */
function flattenTags(rows: ReadonlyArray<{ tags: unknown }>): string[] {
  const tagSet = new Set<string>();
  for (const row of rows) {
    if (Array.isArray(row.tags)) {
      for (const tag of row.tags) {
        if (typeof tag === "string") tagSet.add(tag);
      }
    }
  }
  return [...tagSet].sort();
}

export interface CreateCanvasInput {
  ownerId: string;
  slug: string;
  /** True when the slug was owner-chosen rather than randomly generated. Defaults false. */
  slugCustom?: boolean;
  apiKeyHash: string;
  title?: string;
  description?: string | null;
  /** Home tenant (plan 002 U4). null = personal. Validated against the caller's
   *  membership by the create handler — the repo trusts the resolved value. */
  orgId?: string | null;
  /** Backend-group master switch (plan 006). Defaults off; cap_* columns default on. */
  backendEnabled?: boolean;
  /**
   * Clone-only seed fields (plan 002). Defaults preserve the normal create path:
   * no password, version 0, and no lineage. The clone service copies the source's
   * password hash/version verbatim (the gate grant is per-canvas, so a copied hash
   * is safe) and records the source canvas for lineage.
   */
  passwordHash?: string | null;
  passwordVersion?: number;
  clonedFromCanvasId?: string | null;
}

/**
 * Capability patch (plan 006). Undefined fields are left unchanged. Turning
 * `backendEnabled` off does NOT clear the feature flags — they persist so
 * re-enabling backend restores the prior per-feature choices (KTD-2).
 */
export interface CanvasCapabilitiesPatch {
  runtimePolicy?: import("@canvas-drop/shared").RuntimePolicy;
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

/** Mutable settings (§6.3). Undefined fields are left unchanged. */
export interface CanvasSettingsPatch {
  title?: string;
  description?: string | null;
  access?: AccessRung;
  discoverability?: CanvasDiscoverability;
  guestAiEnabled?: boolean;
  guestAiCap?: number;
  sharedExpiresAt?: number | null;
  spaFallback?: boolean;
  previewMode?: PreviewMode;
  /** Explicit link preview policy. Legacy true permits only a custom image. Null inherits. */
  linkPreview?: LinkPreviewChoice;
  galleryListed?: boolean;
  galleryTemplatable?: boolean;
  tags?: Json;
  /** Authoring-share free-form metadata (authoring v2). `null` clears it. */
  metadata?: Json;
}

/** Optional guards/secret mutation for one atomic settings write. */
export interface AtomicCanvasSettingsOptions {
  /** undefined preserves the current password; null clears it; a hash replaces it. */
  passwordHash?: string | null;
  /** Compare-and-swap token. A mismatch returns undefined without changing the row. */
  expectedUpdatedAt?: number;
  /** Publish this ready version in the same guarded canvas-row write. */
  currentVersionId?: string;
  /** Replace viewer-role team grants in the same transaction; editor grants survive. */
  viewerTeamIds?: readonly string[];
}

/**
 * Gallery sort axes (plan 004; `featured`/`trending` added 2026-06-19). `published`
 * is the default and matches the legacy fixed order (most-recently-published first);
 * `recent` is an alias for it. `updated` orders by last change; `title` is
 * case-insensitive A–Z. `featured` puts admin-featured canvases first then falls back
 * to recent; `trending` ranks by recent views (a net-new bounded usage aggregate). An
 * unknown value falls back to `published` at the route, so the repo only ever receives
 * one of these.
 */
export type GallerySort = "published" | "recent" | "updated" | "title" | "featured" | "trending";

/**
 * Options for the opt-in gallery listing (plan 008 / M8; filters + sort plan 004).
 * Pagination is offset-based; `now` is supplied by the caller (one timestamp at the
 * route) so the expiry clause is deterministic and testable, mirroring
 * `decideCanvasAccess`. `owner`/`templatable`/`sort` are AND-ed onto the fixed
 * visibility predicate — they never widen it (§12).
 */
/**
 * Tenancy gallery/clone scope (plan 002 U5). When `tenancyActive` is false the gallery
 * is org-agnostic (legacy). When true, a `whole_org` row is enumerable/cloneable only by
 * a member of its home org (`viewerOrgIds`); `public_link` stays universal.
 */
export interface GalleryScope {
  /** Effective instance switch, resolved by the calling service. */
  publicLinksEnabled?: boolean;
  tenancyActive: boolean;
  viewerOrgIds: Set<string>;
}

/** Scope for listing non-owned canvases discoverable to the signed-in viewer. */
export interface SharedCanvasScope extends GalleryScope {
  viewerId: string;
}

export interface GalleryListOptions {
  now: number;
  /** Tenancy scope (plan 002 U5). Omitted → inert (legacy org-agnostic gallery). */
  scope?: GalleryScope;
  q?: string;
  /** Tag filter (single→multi 2026-06-19): any-match — a canvas matches if it carries
   *  ANY of the given tags. Empty/omitted adds no tag filter. */
  tag?: string[];
  /** Filter to a single owner by opaque user id (plan 004). */
  owner?: string;
  /** When true, return only canvases a non-owner may clone (plan 004). */
  templatable?: boolean;
  /** When true, return only admin-featured canvases (2026-06-19). */
  featured?: boolean;
  /** Sort axis; defaults to `published` when omitted (plan 004). */
  sort?: GallerySort;
  /** Lower bound (epoch ms) for the `trending` sort's recent-views window; ignored by
   *  every other sort. Defaults to now − {@link POPULAR_WINDOW_MS} when omitted. */
  trendingSinceMs?: number;
  limit: number;
  offset: number;
}

/**
 * A gallery row: the full canvas plus the owner's display identity. `ownerId` is
 * the opaque user uuid (plan 004) used as the stable owner-filter key — never the
 * owner's email or any internal flag.
 */
export interface GalleryRow {
  canvas: Canvas;
  ownerId: string;
  ownerName: string;
  ownerAvatarUrl: string | null;
  /** Trending views over the recent window (2026-06-19) — surfaced on every gallery
   *  row so a card can show the count and `sort=trending` orders by it. Always present
   *  (0 when the canvas has no views in the window). */
  recentViews: number;
}

/** Distinct owners + tags across the currently-visible gallery (plan 004 facets). */
export interface GalleryFacets {
  owners: Array<{ id: string; name: string; avatarUrl: string | null }>;
  tags: string[];
}

/**
 * Your-canvases sort axes (plan 005; `popular` added plan 004 popularity).
 * `updated` is the default (most-recently changed first); `created` is newest-first
 * by creation; `title` is case-insensitive A–Z; `popular` ranks by trending views
 * over a recent window (see {@link OwnerListOptions.popularSinceMs}). An unknown
 * value falls back to `updated` at the route, so the repo only ever receives one of these.
 */
export type CanvasesSort = "updated" | "created" | "title" | "popular";

/** Default trending window for the `popular` sort when the caller passes none (30d). */
export const POPULAR_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** How long a released slug stays reserved for its canvas and owner (audit run-1, #13). */
export const SLUG_RESERVATION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Who is asking for a slug. A slug inside its reservation window is available only to
 * the canvas that released it or another canvas of the same owner. Without a claimant
 * (random slug generation) a reserved slug counts as taken.
 */
export interface SlugClaimant {
  ownerId: string;
  canvasId?: string;
}

/**
 * Options for the owner's own filtered/sorted/paginated list (plan 005). Every
 * filter ANDs onto the owner-scope base (`ownerId = me`, status not deleted/
 * archived); none may widen past the caller's own active set — the Your-canvases
 * analogue of the gallery visibility predicate (§12 owner-scope invariant).
 */
export interface OwnerListOptions {
  ownerId: string;
  q?: string;
  /** Multi-tag filter (2026-06-19): any-match — a canvas matches if it carries ANY of
   *  the given tags. Empty/omitted adds no tag filter. Same per-tag membership predicate
   *  as the gallery, so the two surfaces' tag semantics can't drift. */
  tag?: string[];
  /** Access/gallery-state filters — each maps to one canvas column. */
  /** One rung, or `restricted` for the whole family (private + its legacy aliases). */
  access?: AccessRung | "restricted";
  /** Legacy coarse boolean: open beyond the people-and-teams list (whole_org / public_link). */
  shared?: boolean;
  protected?: boolean;
  listed?: boolean;
  template?: boolean;
  /** Deployment-state: no published version yet (`current_version_id IS NULL`). */
  neverDeployed?: boolean;
  /** Scope to the owner's ARCHIVED canvases instead of the active set (default). */
  archived?: boolean;
  sort?: CanvasesSort;
  /** Lower bound (epoch ms) for the `popular` sort's trending window; ignored by
   *  every other sort. Defaults to now − {@link POPULAR_WINDOW_MS} when omitted. */
  popularSinceMs?: number;
  limit: number;
  offset: number;
}

/** One canvas-allowlist entry (D4 `specific_people` rung). */
export interface AllowlistEntry {
  id: string;
  canvasId: string;
  principalKind: AllowlistPrincipalKind;
  userId: string | null;
  email: string | null;
  /** viewer | editor (editor-roles plan). Guest rows are always `viewer`. */
  role: AccessRole;
  createdAt: number;
}

/**
 * Scope for the editor predicate (editor-roles plan, KTD2). Editor privilege is a LIVE
 * predicate: when tenancy is active the caller needs a non-empty live org set that
 * contains the canvas's home org (when it has one); when tenancy is inert any member
 * qualifies. Same shape as {@link GalleryScope} so callers pass the one they already build.
 */
export type EditorScope = GalleryScope;

export interface OwnerCanvasSummary {
  active: number;
  archived: number;
  shared: number;
  protected: number;
  listed: number;
  templates: number;
  neverDeployed: number;
}

/** The inventory summary over the actor's owned-or-edited set (editor-roles plan, KTD9). */
export interface ActorCanvasSummary extends OwnerCanvasSummary {
  /** Active canvases the actor owns. */
  owned: number;
  /** Active canvases the actor edits (not owned). */
  edited: number;
}

/** `role` narrowing for the owned-or-edited list (R16). */
export type ActorListRole = "owned" | "edited";

/**
 * Options for the actor's owned-OR-edited list (editor-roles plan, KTD9): the same
 * search / tags / filters / sort / paging / archived pipeline as the owner list, over
 * "owned by me, or a direct editor row for me, or a member of an editor-role team",
 * under the live org predicate.
 */
export interface ActorListOptions extends Omit<OwnerListOptions, "ownerId"> {
  actorId: string;
  scope: EditorScope;
  role?: ActorListRole;
}

/** Thrown inside the transfer transaction when the conditional owner swap matched no row. */
class TransferConflict extends Error {}

/** Input of the composite ownership write (editor-roles plan, KTD7). */
export interface TransferOwnerInput {
  canvasId: string;
  /** The owner the caller observed — the swap is CONDITIONAL on it still holding. */
  fromUserId: string;
  toUserId: string;
  /** Upsert a direct editor row for the previous owner (written FIRST). */
  previousOwnerEditor: boolean;
  /** Revert a `public_link` rung (the new owner lacks the entitlement). */
  revertPublicLink: boolean;
  /** Admin reassign: rotate the deploy key in the same write. */
  newApiKeyHash?: string;
}

export type TransferOwnerResult =
  | { swapped: true; canvas: Canvas; publicLinkReverted: boolean }
  | { swapped: false };

/**
 * Canvases repository (§10). Dual-dialect seam typed `any` (KTD-1); inputs and
 * the {@link Canvas} row shape stay strongly typed.
 */
export function canvasesRepository(client: DbClient) {
  // biome-ignore lint/suspicious/noExplicitAny: dual-dialect db seam
  const db = client.db as any;
  const t = client.dialect === "sqlite" ? sqliteSchema.canvases : pgSchema.canvases;
  const draftsT = client.dialect === "sqlite" ? sqliteSchema.drafts : pgSchema.drafts;
  const versionsT = client.dialect === "sqlite" ? sqliteSchema.versions : pgSchema.versions;
  const usersT = client.dialect === "sqlite" ? sqliteSchema.users : pgSchema.users;
  const pins = client.dialect === "sqlite" ? sqliteSchema.canvasPins : pgSchema.canvasPins;
  const allowlistT =
    client.dialect === "sqlite" ? sqliteSchema.canvasAllowlist : pgSchema.canvasAllowlist;
  const canvasTeamsT =
    client.dialect === "sqlite" ? sqliteSchema.canvasTeams : pgSchema.canvasTeams;
  const aliasesT =
    client.dialect === "sqlite" ? sqliteSchema.canvasSlugAliases : pgSchema.canvasSlugAliases;
  const releasedT =
    client.dialect === "sqlite" ? sqliteSchema.releasedSlugs : pgSchema.releasedSlugs;
  const teamMembersT =
    client.dialect === "sqlite" ? sqliteSchema.teamMembers : pgSchema.teamMembers;
  const teamsT = client.dialect === "sqlite" ? sqliteSchema.teams : pgSchema.teams;
  const nextUpdatedAt = (now = Date.now()): SQL =>
    sql`case when ${t.updatedAt} >= ${now} then ${t.updatedAt} + 1 else ${now} end`;

  /**
   * Grant predicates for discovery and editing. With editOnly they require an editor role
   * (editor-roles plan, KTD2/KTD4/KTD9): a direct member row with role editor, OR
   * membership of an editor-role team grant (personal team by membership alone; org
   * team only when its org is in the caller's LIVE org set — the same clause as
   * `teamsRepository.accessOrgClause`), AND the org predicate: under active tenancy
   * the caller must hold a non-empty live org set that contains the canvas's home org
   * when it has one. Shared by {@link listEditedCanvasIds} and the owned-or-edited list
   * so the two can never drift.
   */
  const grantPredicates = (
    userId: string | typeof usersT.id,
    scope: EditorScope,
    editOnly: boolean,
  ) => {
    const orgIds = [...scope.viewerOrgIds];
    const direct = exists(
      db
        .select({ one: sql`1` })
        .from(allowlistT)
        .where(
          and(
            eq(allowlistT.canvasId, t.id),
            eq(allowlistT.principalKind, "member"),
            eq(allowlistT.userId, userId),
            editOnly ? eq(allowlistT.role, "editor") : undefined,
          ),
        ),
    );
    const team = exists(
      db
        .select({ one: sql`1` })
        .from(canvasTeamsT)
        .innerJoin(teamMembersT, eq(teamMembersT.teamId, canvasTeamsT.teamId))
        .innerJoin(teamsT, eq(teamsT.id, canvasTeamsT.teamId))
        .where(
          and(
            eq(canvasTeamsT.canvasId, t.id),
            editOnly ? eq(canvasTeamsT.role, "editor") : undefined,
            eq(teamMembersT.userId, userId),
            teamOrgClause(teamsT, orgIds),
          ),
        ),
    );
    return { direct, team };
  };
  const editedByPredicate = (userId: string | typeof usersT.id, scope: EditorScope): SQL => {
    const orgIds = [...scope.viewerOrgIds];
    const { direct, team } = grantPredicates(userId, scope, true);
    const grant = or(direct, team) as SQL;
    if (!scope.tenancyActive) return grant;
    // Active tenancy: a caller with NO live org (a guest) is never an editor; an
    // org-homed canvas requires the caller to be in that org.
    if (orgIds.length === 0) return sql`false`;
    return and(grant, or(isNull(t.orgId), inArray(t.orgId, orgIds))) as SQL;
  };

  /**
   * The §12 gallery-visibility predicate, shared by {@link listGallery} and the
   * clone-eligibility check ({@link findCloneableTemplate}) so "is this in the
   * gallery" and "may a non-owner clone this" can never drift apart (plan 002
   * KTD4). A canvas is visible only when it is active, gallery-listed, on a
   * gallery-eligible rung, unexpired, published, AND unprotected — the
   * `password_hash IS NULL` clause makes a protected canvas invisible even if a
   * stale row still has it listed (plan 002 R10, reversing the M8 "protected
   * canvases are listed" decision).
   */
  const galleryVisibilityFilters = (now: number, scope?: GalleryScope) => {
    const filters: Array<SQL | undefined> = [
      eq(t.status, "active"),
      eq(t.galleryListed, true),
      or(isNull(t.sharedExpiresAt), gt(t.sharedExpiresAt, now)),
      isNotNull(t.currentVersionId),
      isNull(t.passwordHash),
    ];
    // The access tier (plan 002 U5 + Shared discovery): public_link remains gallery-
    // visible when the owner opted into the gallery. whole_org additionally requires
    // discoverability='listed' so "link only" org shares don't become directory entries.
    // ACTIVE tenancy still scopes whole_org to the viewer's live org membership.
    // Never trust a stale public rung after an instance or owner revocation.
    // These predicates belong only to the public ladder, never to direct grants.
    const visiblePublic =
      scope?.publicLinksEnabled === false
        ? sql`1=0`
        : and(
            eq(t.access, "public_link"),
            exists(
              db
                .select({ one: sql`1` })
                .from(usersT)
                .where(and(eq(usersT.id, t.ownerId), eq(usersT.canPublishPublic, true))),
            ),
          );
    if (!scope?.tenancyActive) {
      filters.push(
        or(visiblePublic, and(eq(t.access, "whole_org"), eq(t.discoverability, "listed"))),
      );
    } else {
      const orgIds = [...scope.viewerOrgIds];
      filters.push(
        orgIds.length > 0
          ? or(
              visiblePublic,
              and(
                eq(t.access, "whole_org"),
                eq(t.discoverability, "listed"),
                isNotNull(t.orgId),
                inArray(t.orgId, orgIds),
              ),
            )
          : visiblePublic,
      );
    }
    return filters;
  };

  /**
   * The forgiving `?q=` predicate (plan 2026-06-19 KTD1), shared by
   * {@link listByOwnerFiltered} and {@link listGallery} so the owner list and the
   * public gallery search the SAME normalized blob with the SAME semantics. Each
   * whitespace-separated token of `normalize(q)` is matched with an escaped
   * `LIKE '%token%' ESCAPE '\'` against `search_text`, AND-ed together (a row must
   * contain every token). Returns `undefined` for an empty/all-whitespace query so
   * the caller adds no filter. `search_text` is nullable; `lower(coalesce(...,''))`
   * keeps an un-backfilled NULL row out of every match rather than throwing.
   */
  const searchTextPredicate = (rawQuery: string | undefined): SQL | undefined => {
    if (!rawQuery) return undefined;
    const patterns = searchTextPatterns(rawQuery);
    if (patterns.length === 0) return undefined;
    return and(
      ...patterns.map(
        (pattern) => sql`lower(coalesce(${t.searchText}, '')) like ${pattern} escape '\\'`,
      ),
    );
  };

  /**
   * One JSON-array-membership clause: "the `tags` column contains `tag`". The single
   * genuinely dialect-divergent query in this repo (json_each on sqlite, `@>` on pg),
   * shared by {@link listGallery} and {@link listByOwnerFiltered} so the gallery's
   * multi-tag any-match and the owner list's multi-tag any-match generate the SAME
   * per-tag predicate and can never drift.
   */
  const tagMembershipFilter = (tag: string): SQL =>
    client.dialect === "sqlite"
      ? sql`exists (select 1 from json_each(${t.tags}) where value = ${tag})`
      : sql`${t.tags} @> ${JSON.stringify([tag])}::jsonb`;

  /**
   * The denormalized `search_text` blob for a row, computed from the MERGED
   * post-write state (plan 2026-06-19 KTD1): each blob input is taken from the patch
   * when present, else from the current row. The caller folds the result into the
   * SAME `UPDATE … RETURNING` that applies the patch, so the blob is written
   * atomically with the fields it derives from — no second round-trip, no window in
   * which a search hits stale text. `tags` may legitimately be patched to `null` (the
   * password-set path clears them); `computeSearchText` treats null/non-array as no
   * tags. Reuses the single `computeSearchText` source of truth.
   */
  const mergedSearchText = (
    current: { title: string; description: string | null; tags: unknown; slug: string },
    patch: {
      title?: string;
      description?: string | null;
      tags?: Json | undefined;
      slug?: string;
    },
  ): string => {
    const tags = patch.tags !== undefined ? patch.tags : current.tags;
    return computeSearchText({
      title: patch.title !== undefined ? patch.title : current.title,
      description: patch.description !== undefined ? patch.description : current.description,
      tags: Array.isArray(tags) ? (tags as string[]) : null,
      slug: patch.slug !== undefined ? patch.slug : current.slug,
    });
  };

  /** The blob-input columns of one row, for {@link mergedSearchText}. Returns null
   *  when the row is absent so callers fall back to the bare UPDATE (no row to write).
   *  Takes the executor (`db` or a transaction `tx`) so the read can be done inside the
   *  SAME transaction as the UPDATE that consumes it — closing the read-merge-write
   *  TOCTOU window in {@link updateSettings}/{@link regenerateSlug}. */
  const searchTextInputs = async (
    id: string,
    exec: typeof db = db,
  ): Promise<{ title: string; description: string | null; tags: unknown; slug: string } | null> => {
    const rows = (await exec
      .select({ title: t.title, description: t.description, tags: t.tags, slug: t.slug })
      .from(t)
      .where(eq(t.id, id))
      .limit(1)) as Array<{
      title: string;
      description: string | null;
      tags: unknown;
      slug: string;
    }>;
    return rows[0] ?? null;
  };

  /**
   * Run `fn` against a transactional executor so a read-merge-write pair is atomic.
   * Postgres (real concurrency) gets a genuine `db.transaction`. better-sqlite3 is
   * synchronous and single-writer, and drizzle's sqlite `transaction()` rejects an
   * async callback ("Transaction function cannot return a promise"); there is no
   * interleaving between an awaited SELECT and the following UPDATE on one connection,
   * so the bare `db` already gives the same atomicity there — we just call `fn(db)`.
   */
  const inTransaction = <T>(fn: (exec: typeof db) => Promise<T>): Promise<T> =>
    client.dialect === "sqlite" ? fn(db) : db.transaction(fn);

  /** Start (or restart) a slug's reservation for the canvas that just let go of it. */
  async function releaseSlugs(
    exec: typeof db,
    slugs: readonly string[],
    canvasId: string,
    ownerId: string,
  ): Promise<void> {
    const releasedAt = Date.now();
    for (const slug of slugs) {
      await exec
        .insert(releasedT)
        .values({ slug, canvasId, ownerId, releasedAt })
        .onConflictDoUpdate({ target: releasedT.slug, set: { canvasId, ownerId, releasedAt } });
    }
  }

  // Share the final actor, tenancy and membership check across guarded
  // publication and attaching a file from history.
  async function writableFor(input: { actor: string; scope: EditorScope; canvasId: string }) {
    const members = client.dialect === "sqlite" ? sqliteSchema.orgMembers : pgSchema.orgMembers;
    // org_members is only a roster. Match the current verified email and
    // operator domain mapping as well, just as the live resolver does.
    const domains = client.dialect === "sqlite" ? sqliteSchema.orgDomains : pgSchema.orgDomains;
    const [actor] = await db
      .select({ email: usersT.email })
      .from(usersT)
      .where(eq(usersT.id, input.actor))
      .limit(1);
    if (!actor) return null;
    const domain = domainOfEmail(actor.email);
    const activeActor = db
      .select({ one: sql`1` })
      .from(usersT)
      .where(
        and(eq(usersT.id, input.actor), eq(usersT.email, actor.email), eq(usersT.isBlocked, false)),
      );
    // Only accept grants under the request's original scope. If any membership
    // used to resolve it has since disappeared, require a fresh request.
    const unchangedMemberships = [...input.scope.viewerOrgIds].map((orgId) =>
      exists(
        db
          .select({ one: sql`1` })
          .from(members)
          .innerJoin(domains, eq(domains.orgId, members.orgId))
          .where(
            and(
              eq(members.userId, input.actor),
              eq(members.orgId, orgId),
              domain ? eq(domains.domain, domain) : sql`false`,
            ),
          ),
      ),
    );
    const writable = db
      .select({ one: sql`1` })
      .from(t)
      .where(
        and(
          eq(t.id, input.canvasId),
          eq(t.status, "active"),
          exists(activeActor),
          or(
            eq(t.ownerId, input.actor),
            and(editedByPredicate(input.actor, input.scope), ...unchangedMemberships),
          ),
        ),
      );
    // A Drizzle query is thenable. Return the SQL predicate, not a result set.
    return exists(writable);
  }
  /** KTD3 — see the `activateVersion` method doc on the returned repository object. */
  async function activateVersion(
    id: string,
    versionId: string,
    opts: {
      expectedToken?: string;
      expectedApiKeyHash?: string;
      expectedDraftUpdatedAt?: number;
      expectedCanvasUpdatedAt?: number;
      grants?: { people: string[]; teams: string[]; publicLink?: boolean };
      check?: { actor: string; scope: EditorScope };
    },
  ): Promise<string | null> {
    // These grant tables change independently of canvases.updatedAt. Check both
    // set membership and cardinality inside the live-pointer write.
    const audience = opts.grants;
    // These switches can change without a new canvas timestamp. Check the same
    // owner bit and the instance JSON boolean (missing defaults on) at activation.
    const settings = client.dialect === "sqlite" ? sqliteSchema.settings : pgSchema.settings;
    const enabled = and(
      eq(t.access, "public_link"),
      exists(
        db
          .select({ one: sql`1` })
          .from(usersT)
          .where(and(eq(usersT.id, t.ownerId), eq(usersT.canPublishPublic, true))),
      ),
      sql`not exists (select 1 from ${settings} where ${settings.key}=${PUBLIC_LINKS_ENABLED_KEY} and cast(${settings.value} as text)='false')`,
    );
    const linkMatches =
      audience?.publicLink === undefined
        ? undefined
        : audience.publicLink
          ? enabled
          : sql`not (${enabled})`;
    const grantsMatch = audience
      ? and(
          sql`(select count(*) from ${allowlistT} where ${allowlistT.canvasId} = ${id}) = ${audience.people.length}`,
          audience.people.length
            ? sql`not exists (select 1 from ${allowlistT} where ${allowlistT.canvasId} = ${id} and ${notInArray(sql<string>`${allowlistT.id} || ':' || ${allowlistT.role}`, audience.people)})`
            : undefined,
          sql`(select count(*) from ${canvasTeamsT} where ${canvasTeamsT.canvasId} = ${id}) = ${audience.teams.length}`,
          audience.teams.length
            ? sql`not exists (select 1 from ${canvasTeamsT} where ${canvasTeamsT.canvasId} = ${id} and ${notInArray(sql<string>`${canvasTeamsT.teamId} || ':' || ${canvasTeamsT.role}`, audience.teams)})`
            : undefined,
        )
      : undefined;
    const writable = opts.check ? await writableFor({ ...opts.check, canvasId: id }) : undefined;
    if (opts.check && !writable) return null;
    const rows = (await db
      .update(t)
      .set(
        livePointerSet({
          currentVersionId: versionId,
          revokedAt: null,
          updatedAt: nextUpdatedAt(),
        }),
      )
      .where(
        and(
          eq(t.id, id),
          isNull(t.purgeStartedAt),
          writable ?? undefined,
          opts.check || opts.expectedApiKeyHash !== undefined ? eq(t.status, "active") : undefined,
          opts.expectedApiKeyHash === undefined
            ? undefined
            : eq(t.apiKeyHash, opts.expectedApiKeyHash),
          grantsMatch,
          linkMatches,
          opts.expectedCanvasUpdatedAt === undefined
            ? undefined
            : eq(t.updatedAt, opts.expectedCanvasUpdatedAt),
          opts.expectedToken === undefined ? undefined : eq(t.publicationToken, opts.expectedToken),
          opts.expectedDraftUpdatedAt === undefined
            ? undefined
            : exists(
                db
                  .select({ ok: sql`1` })
                  .from(draftsT)
                  .where(
                    and(
                      eq(draftsT.canvasId, id),
                      eq(draftsT.updatedAt, opts.expectedDraftUpdatedAt),
                    ),
                  ),
              ),
          exists(
            db
              .select({ ok: sql`1` })
              .from(versionsT)
              .where(
                and(
                  eq(versionsT.id, versionId),
                  eq(versionsT.canvasId, id),
                  eq(versionsT.status, "ready"),
                ),
              ),
          ),
        ),
      )
      .returning({ publicationToken: t.publicationToken })) as Array<{ publicationToken: string }>;
    return rows[0]?.publicationToken ?? null;
  }

  /**
   * Recent `view` counts for a set of canvases over `[sinceMs, ∞)`, as a
   * `canvasId → count` map (absent ⇒ 0). One bounded grouped aggregate riding
   * `usage_events(canvasId, createdAt)`. Shared by both gallery query paths
   * ({@link listGalleryTrending}'s ranking and {@link listGallery}'s per-row
   * hydration) so the order and the displayed counts derive from the same source.
   */
  const hydrateRecentViews = async (
    canvasIds: readonly string[],
    sinceMs: number,
  ): Promise<Map<string, number>> => {
    const views = new Map<string, number>();
    if (canvasIds.length === 0) return views;
    const ue = client.dialect === "sqlite" ? sqliteSchema.usageEvents : pgSchema.usageEvents;
    const countRows = (await db
      .select({ canvasId: ue.canvasId, c: sql<number>`count(*)` })
      .from(ue)
      .where(
        and(eq(ue.type, "view"), gte(ue.createdAt, sinceMs), inArray(ue.canvasId, [...canvasIds])),
      )
      .groupBy(ue.canvasId)) as Array<{ canvasId: string; c: number }>;
    for (const r of countRows) views.set(r.canvasId, Number(r.c));
    return views;
  };

  /**
   * The `trending` gallery sort (plan 2026-06-19), extracted from {@link listGallery}
   * to keep the two query paths from co-locating. Ranks the WHOLE visible set
   * (`where`, already the §12 visibility predicate + filters) by recent views, then
   * paginates and hydrates only the page — mirroring listByOwnerFiltered's `popular`
   * path. Kept off the SQL-sort path on purpose: only this opt-in sort pays the usage
   * aggregate. Behaviour is identical to the prior inline branch.
   */
  const listGalleryTrending = async (
    opts: GalleryListOptions,
    where: SQL | undefined,
  ): Promise<{ items: GalleryRow[]; total: number }> => {
    const sinceMs = opts.trendingSinceMs ?? opts.now - POPULAR_WINDOW_MS;
    const idRows = (await db
      .select({ id: t.id, galleryPublishedAt: t.galleryPublishedAt })
      .from(t)
      .where(where)) as Array<{ id: string; galleryPublishedAt: number | null }>;
    const total = idRows.length;
    if (total === 0) return { items: [], total: 0 };

    const views = await hydrateRecentViews(
      idRows.map((r) => r.id),
      sinceMs,
    );

    // (recent views desc, galleryPublishedAt desc, id desc) — same id tiebreak as
    // the SQL sorts (uuidv7 monotonic) so equal-popularity pages stay stable.
    const pageIds = idRows
      .map((r) => ({
        id: r.id,
        publishedAt: Number(r.galleryPublishedAt ?? 0),
        v: views.get(r.id) ?? 0,
      }))
      .sort((a, b) => b.v - a.v || b.publishedAt - a.publishedAt || (a.id < b.id ? 1 : -1))
      .slice(opts.offset, opts.offset + opts.limit)
      .map((r) => r.id);
    if (pageIds.length === 0) return { items: [], total };

    const pageRows = (await db
      .select({
        canvas: t,
        ownerId: usersT.id,
        ownerName: usersT.name,
        ownerAvatarUrl: usersT.avatarUrl,
      })
      .from(t)
      .innerJoin(usersT, eq(t.ownerId, usersT.id))
      .where(inArray(t.id, pageIds))) as Array<Omit<GalleryRow, "recentViews">>;
    const byId = new Map(pageRows.map((row) => [row.canvas.id, row]));
    const items = pageIds
      .map((id) => byId.get(id))
      .filter((row): row is Omit<GalleryRow, "recentViews"> => row !== undefined)
      .map((row) => ({ ...row, recentViews: views.get(row.canvas.id) ?? 0 }));
    return { items, total };
  };

  /**
   * The shared list pipeline (search / tags / filters / sort / paging / archived) over a
   * caller-supplied base scope — owner-only ({@link listByOwnerFiltered}) or
   * owned-or-edited ({@link listForActorFiltered}). Every option ANDs onto `base` and
   * can only ever shrink it (§12).
   */
  async function listFiltered(
    base: SQL,
    opts: Omit<OwnerListOptions, "ownerId">,
  ): Promise<{ items: Canvas[]; total: number; recentViews?: Map<string, number> }> {
    const filters: Array<SQL | undefined> = [
      base,
      // Default scope is the active set (excludes archived + deleted); the
      // `archived` scope lists ONLY archived canvases (the Your-canvases toggle).
      opts.archived ? eq(t.status, "archived") : notInArray(t.status, ["deleted", "archived"]),
    ];

    // Forgiving normalized-substring search over the shared `search_text` blob
    // (plan 2026-06-19 KTD1) — the SAME predicate the gallery uses, so the owner
    // list and gallery search title + summary + tags + slug identically.
    filters.push(searchTextPredicate(opts.q));

    // Multi-tag any-match (2026-06-19): one JSON-array-membership clause per tag,
    // OR-ed — a canvas matches if it carries ANY selected tag. Same per-tag predicate
    // the gallery uses (tagMembershipFilter), so the two surfaces can't drift.
    if (opts.tag && opts.tag.length > 0) {
      filters.push(or(...opts.tag.map(tagMembershipFilter)));
    }

    // Column-based state filters (plan 005 KTD3). `protected` keys off a set
    // password hash; `neverDeployed` off the absence of a published version.
    if (opts.access === "restricted") filters.push(inArray(t.access, [...RESTRICTED_RUNGS]));
    else if (opts.access) filters.push(eq(t.access, opts.access));
    if (opts.shared) filters.push(notInArray(t.access, [...RESTRICTED_RUNGS]));
    if (opts.protected) filters.push(isNotNull(t.passwordHash));
    if (opts.listed) filters.push(eq(t.galleryListed, true));
    if (opts.template) filters.push(eq(t.galleryTemplatable, true));
    if (opts.neverDeployed) filters.push(isNull(t.currentVersionId));

    const where = and(...filters);

    // Trending sort (plan 004): rank the WHOLE filtered owner set by recent views,
    // then paginate. Kept off the default path on purpose — only this opt-in sort
    // pays the usage aggregate. Two bounded queries (filtered ids, then one grouped
    // count over the recent window riding `usage_events(canvasId, createdAt)`), the
    // ranking + slice in JS, then a hydrate of just the page. At single-org scale the
    // owner's id set is small and the window is 90-day-pruned, so this stays cheap.
    if (opts.sort === "popular") {
      const sinceMs = opts.popularSinceMs ?? Date.now() - POPULAR_WINDOW_MS;
      const idRows = (await db
        .select({ id: t.id, updatedAt: t.updatedAt })
        .from(t)
        .where(where)) as Array<{ id: string; updatedAt: number }>;
      const total = idRows.length;
      if (total === 0) return { items: [], total: 0, recentViews: new Map() };

      // Same (type=view, gte sinceMs, inArray ids, groupBy canvasId) aggregate the
      // gallery's trending path uses — one shared implementation (hydrateRecentViews).
      const views = await hydrateRecentViews(
        idRows.map((r) => r.id),
        sinceMs,
      );

      // (recent views desc, updatedAt desc, id desc) — same id tiebreak as the SQL
      // sorts (uuidv7 monotonic) so equal-popularity pages stay stable.
      const pageIds = idRows
        .map((r) => ({ id: r.id, updatedAt: Number(r.updatedAt), v: views.get(r.id) ?? 0 }))
        .sort((a, b) => b.v - a.v || b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1))
        .slice(opts.offset, opts.offset + opts.limit)
        .map((r) => r.id);
      if (pageIds.length === 0) return { items: [], total, recentViews: new Map() };

      const byId = new Map(
        ((await db.select().from(t).where(inArray(t.id, pageIds))) as Canvas[]).map((cv) => [
          cv.id,
          cv,
        ]),
      );
      const items = pageIds
        .map((id) => byId.get(id))
        .filter((cv): cv is Canvas => cv !== undefined);
      // Hand the page's trending counts back so the caller doesn't re-aggregate
      // `usage_events` for the same rows (the ranking already has them).
      const recentViews = new Map(pageIds.map((id) => [id, views.get(id) ?? 0]));
      return { items, total, recentViews };
    }

    // Default is most-recently-updated; `created` and `title` are alternatives.
    // Every axis keeps an `id` tiebreak (uuidv7 monotonic) so pages don't shuffle
    // within an equal sort key — same convention as listGallery.
    const orderBy =
      opts.sort === "created"
        ? [desc(t.createdAt), desc(t.id)]
        : opts.sort === "title"
          ? [sql`lower(${t.title}) asc`, desc(t.id)]
          : [desc(t.updatedAt), desc(t.id)];

    const rows = (await db
      .select()
      .from(t)
      .where(where)
      .orderBy(...orderBy)
      .limit(opts.limit)
      .offset(opts.offset)) as Canvas[];

    const totalRows = (await db.select({ value: count() }).from(t).where(where)) as Array<{
      value: number;
    }>;

    return { items: rows, total: totalRows[0]?.value ?? 0 };
  }

  /** Execute one settings write. Password + access share the same UPDATE, and an
   * optional updatedAt precondition turns it into a compare-and-swap. */
  async function applySettingsUpdate(
    id: string,
    patch: CanvasSettingsPatch,
    options: AtomicCanvasSettingsOptions = {},
  ): Promise<Canvas | undefined> {
    const now = Date.now();
    const set: Record<string, unknown> = {
      updatedAt: nextUpdatedAt(now),
    };
    if (patch.title !== undefined) set.title = patch.title;
    if (patch.description !== undefined) set.description = patch.description;
    if (patch.spaFallback !== undefined) set.spaFallback = patch.spaFallback;
    if (patch.previewMode !== undefined) set.previewMode = patch.previewMode;
    if (patch.linkPreview !== undefined) {
      set.linkPreviewMode = linkPreviewModeOf(patch.linkPreview);
      // Kept in step (= explicit on) so a rollback to the boolean-only code keeps opt-ins.
      set.linkPreview = patch.linkPreview === true;
    }
    if (patch.sharedExpiresAt !== undefined) set.sharedExpiresAt = patch.sharedExpiresAt;
    if (patch.galleryListed !== undefined) {
      set.galleryListed = patch.galleryListed;
      set.galleryPublishedAt = patch.galleryListed
        ? sql`case when ${t.galleryListed} then ${t.galleryPublishedAt} else ${now} end`
        : null;
    }
    if (patch.galleryTemplatable !== undefined) set.galleryTemplatable = patch.galleryTemplatable;
    if (patch.galleryListed === false) set.galleryTemplatable = false;
    if (patch.tags !== undefined) set.tags = patch.tags;
    if (patch.metadata !== undefined) set.metadata = patch.metadata;
    if (patch.access !== undefined) set.access = patch.access;
    if (patch.discoverability !== undefined) set.discoverability = patch.discoverability;
    if (patch.guestAiEnabled !== undefined) set.guestAiEnabled = patch.guestAiEnabled;
    if (patch.guestAiCap !== undefined) set.guestAiCap = patch.guestAiCap;
    if (options.passwordHash !== undefined) {
      set.passwordHash = options.passwordHash;
      set.passwordVersion = sql`${t.passwordVersion} + 1`;
    }
    if (options.currentVersionId !== undefined) {
      // A live-pointer write: the publication token rotates with it (KTD1).
      Object.assign(
        set,
        livePointerSet({ currentVersionId: options.currentVersionId, revokedAt: null }),
      );
    }

    const touchesSearchBlob =
      patch.title !== undefined || patch.description !== undefined || patch.tags !== undefined;
    const apply = async (exec: typeof db): Promise<Canvas | undefined> => {
      if (touchesSearchBlob) {
        const current = await searchTextInputs(id, exec);
        if (current) {
          set.searchText = mergedSearchText(current, {
            title: patch.title,
            description: patch.description,
            tags: patch.tags,
          });
        }
      }
      const where =
        options.expectedUpdatedAt === undefined
          ? eq(t.id, id)
          : and(eq(t.id, id), eq(t.updatedAt, options.expectedUpdatedAt));
      const rows = (await exec.update(t).set(set).where(where).returning()) as Canvas[];
      const updated = rows[0];
      if (!updated || options.viewerTeamIds === undefined) return updated;
      await exec
        .delete(canvasTeamsT)
        .where(and(eq(canvasTeamsT.canvasId, id), eq(canvasTeamsT.role, "viewer")));
      if (options.viewerTeamIds.length > 0) {
        await exec
          .insert(canvasTeamsT)
          .values(
            options.viewerTeamIds.map((teamId) => ({
              canvasId: id,
              teamId,
              role: "viewer" as const,
              createdAt: now,
            })),
          )
          .onConflictDoNothing();
      }
      return updated;
    };
    return touchesSearchBlob || options.viewerTeamIds !== undefined
      ? inTransaction(apply)
      : apply(db);
  }

  return {
    async create(input: CreateCanvasInput): Promise<Canvas> {
      const now = Date.now();
      const title = input.title ?? "";
      const rows = await db
        .insert(t)
        .values({
          id: uuidv7(),
          slug: input.slug,
          slugCustom: input.slugCustom ?? false,
          title,
          description: input.description ?? null,
          // Seed the search blob from the create-time fields (description/tags are unset
          // at create); recomputed on every later write that touches title/description/
          // tags/slug.
          searchText: computeSearchText({
            title,
            description: input.description ?? null,
            tags: null,
            slug: input.slug,
          }),
          ownerId: input.ownerId,
          // Home tenant (plan 002 U4); null = personal. The handler resolved + validated
          // this against the caller's membership — never a raw client value.
          orgId: input.orgId ?? null,
          access: "private",
          galleryListed: false,
          galleryTemplatable: false,
          passwordHash: input.passwordHash ?? null,
          passwordVersion: input.passwordVersion ?? 0,
          clonedFromCanvasId: input.clonedFromCanvasId ?? null,
          spaFallback: false,
          // Capability defaults: backend off unless requested; cap_* fall back to
          // their column defaults (all on), so an enabled canvas has all features on.
          backendEnabled: input.backendEnabled ?? false,
          apiKeyHash: input.apiKeyHash,
          status: "active",
          // Never published yet, but the canvas still has a publication token (R6): a
          // publisher can pass it back as the precondition for the first publication.
          ...livePointerSet({ currentVersionId: null }),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return rows[0] as Canvas;
    },

    /** Find by slug. Excludes soft-deleted canvases (a regenerated/old slug 404s). */
    async findBySlug(slug: string): Promise<Canvas | null> {
      const rows = await db
        .select()
        .from(t)
        .where(and(eq(t.slug, slug), ne(t.status, "deleted")))
        .limit(1);
      return (rows[0] as Canvas | undefined) ?? null;
    },

    /**
     * Is this slug present at all — INCLUDING soft-deleted rows (plan 004, KTD8)?
     * `canvases_slug_uq` is unconditional, so a slug held by a `deleted` tombstone
     * still blocks an insert. The availability check must agree with the index
     * (status-unaware), unlike `findBySlug` which hides deleted rows.
     */
    async slugTaken(slug: string, claimant?: SlugClaimant): Promise<boolean> {
      const canonical = await db.select({ id: t.id }).from(t).where(eq(t.slug, slug)).limit(1);
      if (canonical.length > 0) return true;
      // Aliases share the one slug namespace (plan 2026-10-30-1815, KTD5), so every
      // availability check — create, clone, rename, alias add — refuses an alias too.
      const aliases = await db
        .select({ id: aliasesT.id })
        .from(aliasesT)
        .where(eq(aliasesT.slug, slug))
        .limit(1);
      if (aliases.length > 0) return true;
      // A recently released slug is held for the canvas and owner that let it go.
      const held = (await db
        .select()
        .from(releasedT)
        .where(
          and(eq(releasedT.slug, slug), gt(releasedT.releasedAt, Date.now() - SLUG_RESERVATION_MS)),
        )
        .limit(1)) as ReleasedSlug[];
      const row = held[0];
      if (!row) return false;
      return !(
        claimant &&
        (row.canvasId === claimant.canvasId || row.ownerId === claimant.ownerId)
      );
    },

    /** Is this slug some canvas's CANONICAL slug (any status)? Ignores aliases. */
    async canonicalSlugTaken(slug: string): Promise<boolean> {
      const rows = await db.select({ id: t.id }).from(t).where(eq(t.slug, slug)).limit(1);
      return rows.length > 0;
    },

    /**
     * The non-deleted canvas an ALIAS slug points at (plan 2026-10-30-1815). Only the
     * canvas-content entry points consult this, to redirect to the canonical URL; the
     * runtime API, realtime and deploy paths resolve canonical slugs only (KTD1).
     */
    async findByAlias(slug: string): Promise<Canvas | null> {
      const rows = (await db
        .select({ canvas: t })
        .from(aliasesT)
        .innerJoin(t, eq(t.id, aliasesT.canvasId))
        .where(and(eq(aliasesT.slug, slug), ne(t.status, "deleted")))
        .limit(1)) as Array<{ canvas: Canvas }>;
      return rows[0]?.canvas ?? null;
    },

    /** A canvas's aliases, oldest first. */
    async listAliases(canvasId: string): Promise<CanvasSlugAlias[]> {
      return (await db
        .select()
        .from(aliasesT)
        .where(eq(aliasesT.canvasId, canvasId))
        .orderBy(asc(aliasesT.createdAt), asc(aliasesT.slug))) as CanvasSlugAlias[];
    },

    /** Insert an alias. Throws the driver's unique violation ({@link ALIAS_UNIQUE}) when taken. */
    async addAlias(input: {
      canvasId: string;
      slug: string;
      createdBy: string;
    }): Promise<CanvasSlugAlias> {
      const rows = await db
        .insert(aliasesT)
        .values({ id: uuidv7(), ...input, createdAt: Date.now() })
        .returning();
      return rows[0] as CanvasSlugAlias;
    },

    /** Remove one alias of this canvas; false when it isn't one. */
    async removeAlias(canvasId: string, slug: string): Promise<boolean> {
      return inTransaction(async (exec) => {
        const rows = await exec
          .delete(aliasesT)
          .where(and(eq(aliasesT.canvasId, canvasId), eq(aliasesT.slug, slug)))
          .returning({ id: aliasesT.id });
        if (rows.length === 0) return false;
        const owner = (await exec
          .select({ ownerId: t.ownerId })
          .from(t)
          .where(eq(t.id, canvasId))
          .limit(1)) as Array<{ ownerId: string }>;
        if (owner[0]) await releaseSlugs(exec, [slug], canvasId, owner[0].ownerId);
        return true;
      });
    },

    /** Conditional attachment of a single historical blob. Pin the source row
     * until the draft references it. A concurrent delete must either wait for
     * this statement and sweep the new draft, or win and invalidate the source.
     * SQLite serializes writers. Postgres needs the explicit shared row lock. */
    async attachHistoricalFile(input: {
      canvasId: string;
      actor: string;
      scope: EditorScope;
      versionId: string;
      version: number;
      draftId: string;
      revision: number;
      manifest: Manifest;
    }): Promise<Draft | null> {
      const drafts = client.dialect === "sqlite" ? sqliteSchema.drafts : pgSchema.drafts;
      const source = db
        .select({ one: sql`1` })
        .from(versionsT)
        .where(
          and(
            eq(versionsT.id, input.versionId),
            eq(versionsT.number, input.version),
            eq(versionsT.canvasId, input.canvasId),
            eq(versionsT.status, "ready"),
          ),
        );
      const writable = await writableFor(input);
      if (!writable) return null;
      const rows = await db
        .update(drafts)
        .set({ manifest: input.manifest, updatedAt: Math.max(input.revision + 1, Date.now()) })
        .where(
          and(
            eq(drafts.id, input.draftId),
            eq(drafts.canvasId, input.canvasId),
            eq(drafts.updatedAt, input.revision),
            writable,
            exists(client.dialect === "sqlite" ? source : source.for("share")),
          ),
        )
        .returning();
      return (rows[0] as Draft | undefined) ?? null;
    },
    async findById(id: string): Promise<Canvas | null> {
      const rows = await db.select().from(t).where(eq(t.id, id)).limit(1);
      return (rows[0] as Canvas | undefined) ?? null;
    },

    /** Batched lookup (any status) for enriching admin top-N lists — no N+1. */
    async findByIds(ids: readonly string[]): Promise<Canvas[]> {
      if (ids.length === 0) return [];
      return (await db
        .select()
        .from(t)
        .where(inArray(t.id, [...ids]))) as Canvas[];
    },

    /**
     * Canvases the viewer holds a DIRECT grant on, at ANY rung (restricted access model:
     * the people-and-teams list always applies, so a direct grant is always an open door
     * worth listing). This is only one candidate source for Shared; team/org candidates
     * are resolved separately and merged by the shared-list service so access-context
     * labels stay clear.
     */
    async listDirectSharedWithUser(userId: string, now: number): Promise<Canvas[]> {
      const rows = (await db
        .select({ canvas: t })
        .from(t)
        .innerJoin(allowlistT, eq(allowlistT.canvasId, t.id))
        .where(
          and(
            eq(allowlistT.principalKind, "member"),
            eq(allowlistT.userId, userId),
            ne(t.ownerId, userId),
            eq(t.status, "active"),
            isNotNull(t.currentVersionId),
            or(isNull(t.sharedExpiresAt), gt(t.sharedExpiresAt, now)),
          ),
        )
        .orderBy(desc(t.updatedAt), desc(t.id))) as Array<{ canvas: Canvas }>;
      return rows.map((r) => r.canvas);
    },

    /**
     * Whole-org canvases discoverable to the viewer. `discoverability='listed'` is
     * mandatory; URL access for `link_only` rows is still enforced by the serve path, but
     * they do not enumerate here.
     */
    async listWholeOrgSharedWithUser(scope: SharedCanvasScope, now: number): Promise<Canvas[]> {
      const filters: Array<SQL | undefined> = [
        eq(t.access, "whole_org"),
        eq(t.discoverability, "listed"),
        ne(t.ownerId, scope.viewerId),
        eq(t.status, "active"),
        isNotNull(t.currentVersionId),
        or(isNull(t.sharedExpiresAt), gt(t.sharedExpiresAt, now)),
      ];
      if (scope.tenancyActive) {
        const orgIds = [...scope.viewerOrgIds];
        if (orgIds.length === 0) return [];
        filters.push(isNotNull(t.orgId), inArray(t.orgId, orgIds));
      }
      return (await db
        .select()
        .from(t)
        .where(and(...filters))
        .orderBy(desc(t.updatedAt), desc(t.id))) as Canvas[];
    },

    /**
     * Your-canvases list with server-side filter/search/sort + offset pagination
     * (plan 005). Mirrors {@link listGallery}'s shape. The owner-scope base
     * (`ownerId = me`, status not deleted/archived) is the fixed first two filters;
     * every option ANDs onto it and can only ever shrink the owner's active set —
     * a missing/malformed option still returns only the caller's canvases (§12).
     * Two-query count posture (no new index) at single-org scale, like the gallery.
     *
     * For `sort=popular` the result also carries `recentViews` — the page's trending
     * counts the ranking already computed — so the caller reuses them for the per-row
     * display instead of re-aggregating `usage_events` a second time (plan 004). It is
     * undefined for every other sort (the caller aggregates the page itself there).
     */
    async listByOwnerFiltered(
      opts: OwnerListOptions,
    ): Promise<{ items: Canvas[]; total: number; recentViews?: Map<string, number> }> {
      return listFiltered(eq(t.ownerId, opts.ownerId), opts);
    },

    /**
     * The actor's owned-OR-edited list (editor-roles plan, KTD9/R15/R16): owner rows,
     * direct editor rows, and editor-team membership under the live org predicate —
     * the SAME `editedByPredicate` the role resolver uses, so every row returned here
     * resolves to owner or editor and vice versa. `role` narrows to owned / edited.
     */
    async listForActorFiltered(
      opts: ActorListOptions,
    ): Promise<{ items: Canvas[]; total: number; recentViews?: Map<string, number> }> {
      const owned = eq(t.ownerId, opts.actorId);
      const edited = and(ne(t.ownerId, opts.actorId), editedByPredicate(opts.actorId, opts.scope));
      const base =
        opts.role === "owned"
          ? owned
          : opts.role === "edited"
            ? (edited as SQL)
            : (or(owned, edited) as SQL);
      return listFiltered(base, opts);
    },

    /**
     * Owner-scoped inventory counts for the Your-canvases dashboard. Counts are
     * intentionally independent of the current search/filter so they explain the
     * whole personal inventory and can annotate filter chips honestly.
     */
    /**
     * Inventory counts over the actor's owned-OR-edited set (editor-roles plan, KTD9),
     * plus the owned / edited split that annotates the role chips. Same buckets as
     * {@link ownerSummary}, same filter-independence.
     */
    async actorSummary(actorId: string, scope: EditorScope): Promise<ActorCanvasSummary> {
      const isActive = notInArray(t.status, ["deleted", "archived"]);
      const owned = eq(t.ownerId, actorId);
      const sumCase = (cond: SQL | undefined) =>
        sql<number>`sum(case when ${cond} then 1 else 0 end)`;
      const rows = (await db
        .select({
          active: sumCase(isActive),
          archived: sumCase(eq(t.status, "archived")),
          // "Shared" = open beyond the people-and-teams list (restricted access model): the
          // legacy aliases of `private` count as NOT shared, like `private` itself.
          shared: sumCase(and(isActive, notInArray(t.access, [...RESTRICTED_RUNGS]))),
          protected: sumCase(and(isActive, isNotNull(t.passwordHash))),
          listed: sumCase(and(isActive, eq(t.galleryListed, true))),
          templates: sumCase(and(isActive, eq(t.galleryTemplatable, true))),
          neverDeployed: sumCase(and(isActive, isNull(t.currentVersionId))),
          owned: sumCase(and(isActive, owned)),
          edited: sumCase(and(isActive, ne(t.ownerId, actorId))),
        })
        .from(t)
        .where(or(owned, and(ne(t.ownerId, actorId), editedByPredicate(actorId, scope))))) as Array<
        Record<keyof ActorCanvasSummary, number | null>
      >;
      const r = rows[0];
      return {
        active: Number(r?.active ?? 0),
        archived: Number(r?.archived ?? 0),
        shared: Number(r?.shared ?? 0),
        protected: Number(r?.protected ?? 0),
        listed: Number(r?.listed ?? 0),
        templates: Number(r?.templates ?? 0),
        neverDeployed: Number(r?.neverDeployed ?? 0),
        owned: Number(r?.owned ?? 0),
        edited: Number(r?.edited ?? 0),
      };
    },

    async listPins(userId: string): Promise<{ canvasId: string; position: string }[]> {
      return db
        .select({ canvasId: pins.canvasId, position: pins.position })
        .from(pins)
        .where(eq(pins.userId, userId))
        .orderBy(asc(pins.position), asc(pins.canvasId));
    },
    async addPin(userId: string, canvasId: string) {
      await db.insert(pins).values({ userId, canvasId, position: uuidv7() }).onConflictDoNothing();
    },
    async removePin(userId: string, canvasId: string) {
      await db.delete(pins).where(and(eq(pins.userId, userId), eq(pins.canvasId, canvasId)));
    },
    /** Swap only this user's two references. No title or thumbnail is stored. */
    async swapPins(
      userId: string,
      a: { canvasId: string; position: string },
      b: { canvasId: string; position: string },
    ) {
      const both = and(eq(pins.userId, userId), inArray(pins.canvasId, [a.canvasId, b.canvasId]));
      const expected = and(
        eq(pins.userId, userId),
        or(
          and(eq(pins.canvasId, a.canvasId), eq(pins.position, a.position)),
          and(eq(pins.canvasId, b.canvasId), eq(pins.position, b.position)),
        ),
      );
      return inTransaction(async (tx) => {
        // Lock in a consistent order, then check the observed pair in a single
        // statement. A concurrent unpin/reorder can't swap just one of the two.
        if (client.dialect !== "sqlite")
          await tx
            .select({ id: pins.canvasId })
            .from(pins)
            .where(both)
            .orderBy(asc(pins.canvasId))
            .for("update");
        const updated = await tx
          .update(pins)
          .set({
            position: sql`case when ${pins.canvasId}=${a.canvasId} then ${b.position} else ${a.position} end`,
          })
          .where(and(both, sql`(select count(*) from ${pins} where ${expected})=2`))
          .returning({ id: pins.canvasId });
        return updated.length === 2;
      });
    },
    /** Filter one row per canvas before appending the deterministic page boundary.
     * A direct/team grant works at every rung. A whole-org link must be listed.
     * Gallery and editor status use the same predicates as their dedicated lists. */
    async searchAccessible(
      scope: SharedCanvasScope,
      opts: {
        q?: string;
        limit: number;
        offset: number;
        now: number;
        ids?: string[];
        activeOnly?: boolean;
        workspace?: boolean;
        withView?: boolean;
      },
    ) {
      const me = scope.viewerId,
        orgs = [...scope.viewerOrgIds];
      const editor = editedByPredicate(me, scope);
      const { direct, team } = grantPredicates(me, scope, false);
      const whole = and(
        eq(t.access, "whole_org"),
        eq(t.discoverability, "listed"),
        scope.tenancyActive ? inArray(t.orgId, orgs) : undefined,
      );
      const shared = and(
        eq(t.status, "active"),
        isNotNull(t.currentVersionId),
        or(isNull(t.sharedExpiresAt), gt(t.sharedExpiresAt, opts.now)),
        or(direct, team, whole),
      );
      const gallery = and(...galleryVisibilityFilters(opts.now, scope));
      const owner = eq(t.ownerId, me);
      const where = and(
        notInArray(t.status, ["archived", "deleted"]),
        or(owner, editor, shared, gallery),
        searchTextPredicate(opts.q),
        opts.ids ? inArray(t.id, opts.ids) : undefined,
        opts.ids || opts.activeOnly ? eq(t.status, "active") : undefined,
        opts.withView
          ? and(
              or(owner, editor, isNull(t.passwordHash)),
              client.dialect === "sqlite"
                ? sql`json_type(${versionsT.manifest}, '$."canvas-view.json"') is not null`
                : sql`(${versionsT.manifest}::jsonb -> 'canvas-view.json') is not null`,
            )
          : undefined,
      );
      // Only a rootless viewer result needs a manifest in the service. In
      // particular, avoid transferring a large normal project from Postgres.
      const hasIndex =
        client.dialect === "sqlite"
          ? sql`json_type(${versionsT.manifest}, '$."index.html"') is not null`
          : sql`(${versionsT.manifest}::jsonb -> 'index.html') is not null`;
      type Row = {
        fallback: Manifest | null;
        canvas: Canvas;
        relationship: "owner" | "editor" | "direct" | "team" | "organization" | "gallery";
        template: number;
      };
      const liveJoin = and(
        eq(t.currentVersionId, versionsT.id),
        eq(t.id, versionsT.canvasId),
        eq(versionsT.status, "ready"),
      );
      // Only a manager's results may reflect draft activity. Keep viewer ordering public.
      const lastEdit = sql`(select ${draftsT.updatedAt} from ${draftsT} where ${draftsT.canvasId}=${t.id})`;
      const byActivity = opts.workspace
        ? sql`case when (${owner} or ${editor}) and ${lastEdit} > ${t.updatedAt} then ${lastEdit} else ${t.updatedAt} end`
        : t.updatedAt;
      const items = (await db
        .select({
          canvas: t,
          fallback:
            sql`case when ${owner} or ${editor} or ${hasIndex} then null else ${versionsT.manifest} end`.mapWith(
              versionsT.manifest,
            ),
          relationship: sql`case when ${owner} then 'owner' when ${editor} then 'editor' when ${direct} then 'direct' when ${team} then 'team' when ${whole} then 'organization' else 'gallery' end`,
          template: sql`case when ${gallery} and ${eq(t.galleryTemplatable, true)} then 1 else 0 end`,
        })
        .from(t)
        .leftJoin(versionsT, liveJoin)
        .where(where)
        .orderBy(desc(byActivity), desc(t.id))
        .limit(opts.limit)
        .offset(opts.offset)) as Row[];
      const countQuery = db.select({ total: sql`count(*)` }).from(t);
      const [countRow] = await (opts.withView
        ? countQuery.innerJoin(versionsT, liveJoin)
        : countQuery
      ).where(where);
      return { items, total: Number(countRow.total) };
    },
    /**
     * Ids of every non-deleted canvas the actor MANAGES — owned or effectively edited
     * (editor-roles plan, KTD9). The Shared list excludes these: an editor needs the
     * management surface, not a view-only entry.
     */
    async listManagedCanvasIds(actorId: string, scope: EditorScope): Promise<string[]> {
      const rows = (await db
        .select({ id: t.id })
        .from(t)
        .where(
          and(
            ne(t.status, "deleted"),
            or(eq(t.ownerId, actorId), editedByPredicate(actorId, scope)),
          ),
        )) as Array<{ id: string }>;
      return rows.map((r) => r.id);
    },

    async ownerSummary(ownerId: string): Promise<OwnerCanvasSummary> {
      // Single pass: conditional aggregation over the owner's rows instead of seven
      // serial COUNT round-trips. Each bucket is `sum(case when <cond> then 1 else 0
      // end)`; the conditions are drizzle SQL objects so they render correctly on
      // both dialects (the same predicates the filtered list uses). `active` excludes
      // deleted/archived; the rest AND onto that, except `archived` which is its own
      // status slice. Counts stay independent of the current search/filter.
      const isActive = notInArray(t.status, ["deleted", "archived"]);
      const sumCase = (cond: SQL | undefined) =>
        sql<number>`sum(case when ${cond} then 1 else 0 end)`;
      const rows = (await db
        .select({
          active: sumCase(isActive),
          archived: sumCase(eq(t.status, "archived")),
          // "Shared" = open beyond the people-and-teams list (restricted access model): the
          // legacy aliases of `private` count as NOT shared, like `private` itself.
          shared: sumCase(and(isActive, notInArray(t.access, [...RESTRICTED_RUNGS]))),
          protected: sumCase(and(isActive, isNotNull(t.passwordHash))),
          listed: sumCase(and(isActive, eq(t.galleryListed, true))),
          templates: sumCase(and(isActive, eq(t.galleryTemplatable, true))),
          neverDeployed: sumCase(and(isActive, isNull(t.currentVersionId))),
        })
        .from(t)
        .where(eq(t.ownerId, ownerId))) as Array<Record<keyof OwnerCanvasSummary, number | null>>;
      const r = rows[0];

      return {
        active: Number(r?.active ?? 0),
        archived: Number(r?.archived ?? 0),
        shared: Number(r?.shared ?? 0),
        protected: Number(r?.protected ?? 0),
        listed: Number(r?.listed ?? 0),
        templates: Number(r?.templates ?? 0),
        neverDeployed: Number(r?.neverDeployed ?? 0),
      };
    },

    async updateSettings(id: string, patch: CanvasSettingsPatch): Promise<Canvas> {
      return (await applySettingsUpdate(id, patch)) as Canvas;
    },

    updateSettingsAtomic(
      id: string,
      patch: CanvasSettingsPatch,
      options: AtomicCanvasSettingsOptions,
    ): Promise<Canvas | undefined> {
      return applySettingsUpdate(id, patch, options);
    },

    /**
     * The composite ownership write (editor-roles plan, KTD7) — transfer and admin
     * reassign share it. Runs in the transaction helper (a real transaction on Postgres;
     * a passthrough on SQLite, where the WRITE ORDER is the safety net):
     *  1. `owner_id` swap in ONE conditional update (`owner_id = fromUserId` must still
     *     hold → two concurrent transfers: exactly one succeeds; the loser reads
     *     `swapped: false`) — first, so a lost swap writes nothing at all (a stale
     *     request must never re-grant a former owner who was since removed);
     *  2. previous owner's direct editor row (upsert → editor), only after a won swap;
     *     a failure here on SQLite fails closed (the former owner simply loses access);
     *  3. delete the new owner's own people-list row (one row each, AE16);
     *  4. revert a `public_link` rung when asked (the new owner lacks the entitlement).
     * The audit event is the caller's, written after this returns.
     */
    async transferOwner(input: TransferOwnerInput): Promise<TransferOwnerResult> {
      const now = Date.now();
      try {
        return await inTransaction(async (q) => {
          const swapped = (await q
            .update(t)
            .set({
              ownerId: input.toUserId,
              updatedAt: nextUpdatedAt(now),
              ...(input.newApiKeyHash ? { apiKeyHash: input.newApiKeyHash } : {}),
            })
            .where(and(eq(t.id, input.canvasId), eq(t.ownerId, input.fromUserId)))
            .returning({ id: t.id })) as Array<{ id: string }>;
          if (swapped.length === 0) throw new TransferConflict();
          // Names this canvas released now belong to its new owner's reservation.
          await q
            .update(releasedT)
            .set({ ownerId: input.toUserId })
            .where(eq(releasedT.canvasId, input.canvasId));
          if (input.previousOwnerEditor) {
            await q
              .insert(allowlistT)
              .values({
                id: uuidv7(),
                canvasId: input.canvasId,
                principalKind: "member",
                userId: input.fromUserId,
                email: null,
                role: "editor",
                createdAt: now,
              })
              .onConflictDoUpdate({
                target: [allowlistT.canvasId, allowlistT.userId],
                set: { role: "editor" },
              });
          }
          await q
            .delete(allowlistT)
            .where(
              and(
                eq(allowlistT.canvasId, input.canvasId),
                eq(allowlistT.principalKind, "member"),
                eq(allowlistT.userId, input.toUserId),
              ),
            );
          let publicLinkReverted = false;
          if (input.revertPublicLink) {
            const reverted = (await q
              .update(t)
              .set({ ...CLEARED_PUBLICATION_FIELDS, updatedAt: nextUpdatedAt(now) })
              .where(and(eq(t.id, input.canvasId), eq(t.access, "public_link")))
              .returning({ id: t.id })) as Array<{ id: string }>;
            publicLinkReverted = reverted.length > 0;
          }
          const rows = (await q
            .select()
            .from(t)
            .where(eq(t.id, input.canvasId))
            .limit(1)) as Canvas[];
          return { swapped: true as const, canvas: rows[0] as Canvas, publicLinkReverted };
        });
      } catch (e) {
        if (e instanceof TransferConflict) return { swapped: false as const };
        throw e;
      }
    },

    /** Revoke-sweep: flip an owner's public_link canvases back to private when an admin
     *  removes their publish-public capability. Atomic single UPDATE. */
    async revertPublicForOwner(ownerId: string): Promise<void> {
      await db
        .update(t)
        // Clear the full publication field set, not just `access` — leaving
        // galleryListed/galleryTemplatable/galleryPublishedAt set would keep stale
        // listed/template counts in ownerSummary and listByOwnerFiltered (which
        // match on galleryListed alone). Mirrors archive/unpublish.
        .set({ ...CLEARED_PUBLICATION_FIELDS, updatedAt: nextUpdatedAt() })
        .where(and(eq(t.ownerId, ownerId), eq(t.access, "public_link")));
    },

    /** Global public-link shutdown: sweep every active public_link row back to private. */
    async revertAllPublicLinks(): Promise<void> {
      await db
        .update(t)
        .set({ ...CLEARED_PUBLICATION_FIELDS, updatedAt: nextUpdatedAt() })
        .where(eq(t.access, "public_link"));
    },

    /**
     * Set the admin-curated `galleryFeatured` editorial flag (2026-06-19). A
     * cross-owner admin action (not on the per-account MCP surface) — the data-layer
     * setter the admin canvases route calls. Display/sort-only; never an authz input.
     */
    async setFeatured(id: string, featured: boolean): Promise<Canvas> {
      const rows = await db
        .update(t)
        .set({ galleryFeatured: featured, updatedAt: nextUpdatedAt() })
        .where(eq(t.id, id))
        .returning();
      return rows[0] as Canvas;
    },

    /** Set the access rung directly (D4 ladder). Used by the settings route and the
     *  publish-public revoke sweep (U10). */
    async setAccess(id: string, access: AccessRung): Promise<Canvas> {
      const rows = await db
        .update(t)
        .set({ access, updatedAt: nextUpdatedAt() })
        .where(eq(t.id, id))
        .returning();
      return rows[0] as Canvas;
    },

    /** All allowlist entries for a canvas (D4 `specific_people`), oldest first. */
    async listAllowlist(canvasId: string): Promise<AllowlistEntry[]> {
      return (await db
        .select()
        .from(allowlistT)
        .where(eq(allowlistT.canvasId, canvasId))
        .orderBy(allowlistT.createdAt)) as AllowlistEntry[];
    },

    /** Legacy guest allowlist rows across the instance, for the auth-delegated cutover. */
    async listGuestAllowlistEntries(): Promise<AllowlistEntry[]> {
      return (await db
        .select()
        .from(allowlistT)
        .where(eq(allowlistT.principalKind, "guest"))
        .orderBy(allowlistT.createdAt)) as AllowlistEntry[];
    },

    /**
     * Add one allowlist entry. Atomic upsert on the (canvas, user_id) /
     * (canvas, email) unique index so a concurrent duplicate invite is a no-op,
     * not a constraint crash. Returns the resulting entry.
     */
    async addAllowlistEntry(input: {
      canvasId: string;
      principalKind: AllowlistPrincipalKind;
      userId?: string | null;
      email?: string | null;
      /**
       * Role to apply (editor-roles plan, KTD3). Omitted → the viewer default on
       * INSERT and NO change to an existing row, so a role-less re-add can never
       * demote an editor; supplied → applied on insert AND on conflict, so
       * add-with-role is one atomic write.
       */
      role?: AccessRole;
    }): Promise<AllowlistEntry> {
      if (input.principalKind === "guest" && input.role === "editor") {
        // KD2 backstop: write power never crosses the org boundary. The service
        // layer refuses this earlier with GUEST_VIEWER_ONLY; the repo never persists it.
        throw new Error("a guest allowlist entry is always a viewer");
      }
      const conflictTarget =
        input.principalKind === "member" ? allowlistT.userId : allowlistT.email;
      const rows = await db
        .insert(allowlistT)
        .values({
          id: uuidv7(),
          canvasId: input.canvasId,
          principalKind: input.principalKind,
          userId: input.userId ?? null,
          email: input.email ?? null,
          role: input.role ?? "viewer",
          createdAt: Date.now(),
        })
        .onConflictDoUpdate({
          target: [allowlistT.canvasId, conflictTarget],
          // An explicit role updates the existing row; otherwise a no-op update so the
          // existing row is returned (unchanged) rather than crashing.
          set: input.role ? { role: input.role } : { canvasId: input.canvasId },
        })
        .returning();
      return rows[0] as AllowlistEntry;
    },

    /** Remove an allowlist entry by its id (scoped to the canvas for safety). */
    async removeAllowlistEntry(canvasId: string, entryId: string): Promise<void> {
      await db
        .delete(allowlistT)
        .where(and(eq(allowlistT.canvasId, canvasId), eq(allowlistT.id, entryId)));
    },

    /**
     * Set one entry's role (editor-roles plan). Scoped to BOTH the canvas and the
     * entry id like {@link removeAllowlistEntry}, so a role write can never reach
     * another canvas's row. A guest row is never promoted (KD2): promoting to editor
     * matches member rows only. Returns the updated entry, or null when no row matched.
     */
    async setAllowlistRole(
      canvasId: string,
      entryId: string,
      role: AccessRole,
    ): Promise<AllowlistEntry | null> {
      const rows = (await db
        .update(allowlistT)
        .set({ role })
        .where(
          and(
            eq(allowlistT.canvasId, canvasId),
            eq(allowlistT.id, entryId),
            role === "editor" ? eq(allowlistT.principalKind, "member") : undefined,
          ),
        )
        .returning()) as AllowlistEntry[];
      return rows[0] ?? null;
    },

    /** One allowlist entry by id, scoped to the canvas (null when absent). */
    async findAllowlistEntry(canvasId: string, entryId: string): Promise<AllowlistEntry | null> {
      const rows = (await db
        .select()
        .from(allowlistT)
        .where(and(eq(allowlistT.canvasId, canvasId), eq(allowlistT.id, entryId)))
        .limit(1)) as AllowlistEntry[];
      return rows[0] ?? null;
    },

    /** The user's own member row on the canvas (any role), or null. */
    async findMemberEntry(canvasId: string, userId: string): Promise<AllowlistEntry | null> {
      const rows = (await db
        .select()
        .from(allowlistT)
        .where(
          and(
            eq(allowlistT.canvasId, canvasId),
            eq(allowlistT.principalKind, "member"),
            eq(allowlistT.userId, userId),
          ),
        )
        .limit(1)) as AllowlistEntry[];
      return rows[0] ?? null;
    },

    /**
     * Auth-critical (editor-roles plan, KTD1/KTD2): is `userId` an effective editor
     * of this canvas — a direct editor row or membership of an editor-role team, under
     * the live org predicate? The SAME SQL predicate as {@link listEditedCanvasIds},
     * evaluated for one row, so the role resolver and the owned-or-edited list can
     * never disagree about who edits what.
     */
    async isEffectiveEditor(
      canvasId: string,
      userId: string,
      scope: EditorScope,
    ): Promise<boolean> {
      const rows = (await db
        .select({ id: t.id })
        .from(t)
        .where(and(eq(t.id, canvasId), editedByPredicate(userId, scope)))
        .limit(1)) as Array<{ id: string }>;
      return rows.length > 0;
    },

    /** Recompute the same predicates for a bounded room, grouped by live
     * membership. Every result lives for this one revalidation sweep only.
     * Derive domains from the current user row, never the materialized roster. */
    async realtimeMembers(canvasId: string, ids: string[], tenancyActive: boolean) {
      const result = new Map<
        string,
        { email: string; orgIds: Set<string>; listed: boolean; team: boolean; editor: boolean }
      >();
      if (!ids.length) return result;
      const domains = client.dialect === "sqlite" ? sqliteSchema.orgDomains : pgSchema.orgDomains;
      const orgs = client.dialect === "sqlite" ? sqliteSchema.orgs : pgSchema.orgs;
      const users = (await db
        .select({ id: usersT.id, email: usersT.email })
        .from(usersT)
        .where(and(inArray(usersT.id, ids), eq(usersT.isBlocked, false)))) as {
        id: string;
        email: string;
      }[];
      const names = [
        ...new Set(
          users.map((u) => domainOfEmail(u.email)).filter((name): name is string => !!name),
        ),
      ];
      const mapped = names.length
        ? ((await db
            .select({ id: orgs.id, name: domains.domain })
            .from(domains)
            .innerJoin(orgs, eq(domains.orgId, orgs.id))
            .where(inArray(domains.domain, names))) as { id: string; name: string }[])
        : [];
      const byDomain = new Map(mapped.map((row) => [row.name, row.id]));
      const groups = new Map<string | undefined, Map<string, string>>();
      for (const user of users) {
        const org = byDomain.get(domainOfEmail(user.email) ?? "");
        const group = groups.get(org) ?? new Map<string, string>();
        group.set(user.id, user.email);
        groups.set(org, group);
      }
      for (const [org, group] of groups) {
        const viewerOrgIds = new Set(org ? [org] : []);
        const scope = { tenancyActive, viewerOrgIds };
        const { direct, team } = grantPredicates(usersT.id, scope, false);
        const editor = editedByPredicate(usersT.id, scope);
        const rows = (await db
          .select({ id: usersT.id, email: usersT.email, listed: direct, team, editor })
          .from(usersT)
          .innerJoin(t, eq(t.id, canvasId))
          .where(
            and(inArray(usersT.id, [...group.keys()]), eq(usersT.isBlocked, false)),
          )) as Array<{
          id: string;
          email: string;
          listed: boolean | number;
          team: boolean | number;
          editor: boolean | number;
        }>;
        for (const row of rows) {
          if (group.get(row.id) !== row.email) continue;
          result.set(row.id, {
            email: row.email,
            orgIds: viewerOrgIds,
            listed: !!row.listed,
            team: !!row.team,
            editor: !!row.editor,
          });
        }
      }
      return result;
    },

    /**
     * Ids of the non-deleted canvases the user is an effective editor of — a direct
     * editor row or membership of an editor-role team — under the live org predicate
     * (KTD2). Backs the owned-or-edited list (KTD9) and the Shared exclusion.
     */
    async listEditedCanvasIds(userId: string, scope: EditorScope): Promise<string[]> {
      const rows = (await db
        .select({ id: t.id })
        .from(t)
        .where(
          and(ne(t.ownerId, userId), ne(t.status, "deleted"), editedByPredicate(userId, scope)),
        )) as Array<{ id: string }>;
      return rows.map((r) => r.id);
    },

    /**
     * The single canonical allowlist membership check (D4). True when the given
     * principal is on the canvas's allowlist: a `member` matches by user_id, a
     * `guest` matches by email. Every access-decision caller routes through this so
     * the predicate can't drift across the content chain / runtime API / realtime.
     */
    async isPrincipalAllowed(
      canvasId: string,
      principal: { userId?: string | null; email?: string | null },
    ): Promise<boolean> {
      const match =
        principal.userId != null
          ? eq(allowlistT.userId, principal.userId)
          : principal.email != null
            ? eq(allowlistT.email, principal.email)
            : null;
      if (!match) return false;
      const rows = (await db
        .select({ id: allowlistT.id })
        .from(allowlistT)
        .where(and(eq(allowlistT.canvasId, canvasId), match))
        .limit(1)) as Array<{ id: string }>;
      return rows.length > 0;
    },

    /**
     * Whether the owner account may currently publish public links (per-user capability).
     * The defense-in-depth half of the public_link gate: the admin revoke sweep
     * (revertPublicForOwner) flips canvases to private at write time, and this
     * per-request check makes the decision table self-sufficient if a public_link
     * row ever outlives the owner's grant. A missing owner reads as not-enabled.
     */
    async isOwnerPublishEnabled(ownerId: string): Promise<boolean> {
      const rows = (await db
        .select({ canPublishPublic: usersT.canPublishPublic })
        .from(usersT)
        .where(eq(usersT.id, ownerId))
        .limit(1)) as Array<{ canPublishPublic: boolean }>;
      return rows[0]?.canPublishPublic === true;
    },

    /**
     * Update capability flags (plan 006). Writes only the fields present in the
     * patch; turning backend off never clears the feature flags (KTD-2).
     */
    async updateCapabilities(id: string, patch: CanvasCapabilitiesPatch): Promise<Canvas> {
      const set: Record<string, unknown> = { updatedAt: nextUpdatedAt() };
      if (patch.runtimePolicy !== undefined) {
        if (patch.expectedRuntimePolicy === undefined) throw new PolicyConflictError();
        set.runtimePolicy = JSON.stringify(runtimePolicySchema.parse(patch.runtimePolicy));
      }
      if (patch.backendEnabled !== undefined) set.backendEnabled = patch.backendEnabled;
      if (patch.aiAudience !== undefined) set.aiAudience = patch.aiAudience;
      if (patch.connectionsAudience !== undefined)
        set.connectionsAudience = patch.connectionsAudience;
      if (patch.authoringAudience !== undefined) set.authoringAudience = patch.authoringAudience;
      // Map each present feature flag to its column via the shared taxonomy, so the
      // cap→column mapping has one source of truth (FEATURE_COLUMN).
      for (const cap of FEATURE_CAPABILITIES) {
        const value = patch[cap];
        if (value !== undefined) set[FEATURE_COLUMN[cap]] = value;
      }
      const rows = await db
        .update(t)
        .set(set)
        .where(
          and(
            eq(t.id, id),
            patch.runtimePolicy === undefined
              ? undefined
              : patch.expectedRuntimePolicy === null
                ? sql`${t.runtimePolicy} is null`
                : sql`${t.runtimePolicy} = ${patch.expectedRuntimePolicy}`,
          ),
        )
        .returning();
      if (!rows[0]) throw new PolicyConflictError();
      return rows[0] as Canvas;
    },

    /** Set or clear the password hash; bump passwordVersion to invalidate gate cookies (U16). */
    async setPassword(id: string, passwordHash: string | null): Promise<Canvas> {
      // Atomic increment (no read-then-write TOCTOU): concurrent password changes
      // never collide on a stale passwordVersion.
      const rows = await db
        .update(t)
        .set({
          passwordHash,
          passwordVersion: sql`${t.passwordVersion} + 1`,
          updatedAt: nextUpdatedAt(),
        })
        .where(eq(t.id, id))
        .returning();
      return rows[0] as Canvas;
    },

    async regenerateSlug(
      id: string,
      newSlug: string,
      custom = false,
      aliasChange: {
        /** `newSlug` is one of this canvas's aliases: drop that alias row (promote). */
        promote?: boolean;
        /** Keep the outgoing canonical slug as an alias created by this user. */
        keepOld?: { slug: string; createdBy: string };
      } = {},
    ): Promise<Canvas> {
      // The slug is part of the search blob — recompute it from the merged post-write
      // state (current title/description/tags + the NEW slug) and write it in the SAME
      // UPDATE, so search-by-new-slug hits and the old slug no longer does, atomically.
      const set: Record<string, unknown> = {
        slug: newSlug,
        slugCustom: custom,
        updatedAt: nextUpdatedAt(),
      };
      // Read-merge-write atomically so the blob can't reflect a row a concurrent write
      // changed between the SELECT and the UPDATE (TOCTOU); mirrors updateSettings.
      // Alias bookkeeping rides the same transaction (plan 2026-10-30-1815, KTD7): the
      // promoted alias row goes before the canonical UPDATE claims its name, and the
      // outgoing slug becomes an alias only once the canvas no longer holds it.
      return inTransaction(async (exec) => {
        if (aliasChange.promote) {
          await exec
            .delete(aliasesT)
            .where(and(eq(aliasesT.canvasId, id), eq(aliasesT.slug, newSlug)));
        }
        const current = await searchTextInputs(id, exec);
        if (current) set.searchText = mergedSearchText(current, { slug: newSlug });
        const before = (await exec
          .select({ slug: t.slug, ownerId: t.ownerId })
          .from(t)
          .where(eq(t.id, id))
          .limit(1)) as Array<{ slug: string; ownerId: string }>;
        const rows = (await exec.update(t).set(set).where(eq(t.id, id)).returning()) as Canvas[];
        // The outgoing slug is released unless it stays on as an alias.
        const old = before[0];
        if (old && old.slug !== newSlug && !aliasChange.keepOld) {
          await releaseSlugs(exec, [old.slug], id, old.ownerId);
        }
        if (aliasChange.keepOld) {
          await exec.insert(aliasesT).values({
            id: uuidv7(),
            slug: aliasChange.keepOld.slug,
            canvasId: id,
            createdBy: aliasChange.keepOld.createdBy,
            createdAt: Date.now(),
          });
        }
        return rows[0] as Canvas;
      });
    },

    async regenerateApiKey(id: string, apiKeyHash: string): Promise<Canvas> {
      const rows = await db
        .update(t)
        .set({ apiKeyHash, updatedAt: nextUpdatedAt() })
        .where(eq(t.id, id))
        .returning();
      return rows[0] as Canvas;
    },

    async setStatus(id: string, status: CanvasStatus): Promise<void> {
      const set: Record<string, unknown> = { status, updatedAt: nextUpdatedAt() };
      if (status === "deleted") set.deletedAt = Date.now();
      await db
        .update(t)
        .set(set)
        .where(and(eq(t.id, id), isNull(t.purgeStartedAt)));
    },

    async adminDelete(id: string, expectedUpdatedAt: number): Promise<boolean> {
      const rows = await db
        .update(t)
        .set({ status: "deleted", deletedAt: Date.now(), updatedAt: nextUpdatedAt() })
        .where(
          and(
            eq(t.id, id),
            eq(t.updatedAt, expectedUpdatedAt),
            ne(t.status, "deleted"),
            isNull(t.purgeStartedAt),
          ),
        )
        .returning({ id: t.id });
      return rows.length === 1;
    },

    /**
     * Archive a canvas (owner-initiated, reversible). Guarded to fire ONLY from
     * `active`: archiving a `disabled` row would let an owner archive→unarchive
     * back to active and silently reverse an admin takedown (§12.0 #5, M7
     * adversarial review). A deleted tombstone is likewise never resurrected.
     * Returns false when the row is missing or not active, so the route 409s
     * instead of silently no-opping. Does NOT touch `deletedAt`.
     */
    async archive(id: string, expectedUpdatedAt?: number): Promise<boolean> {
      const rows = (await db
        .update(t)
        // Archiving leaves the published state, so it reverts sharing and gallery
        // listing too. Unarchive restores the canvas at the same URL; the owner
        // re-shares deliberately.
        .set({ status: "archived", ...CLEARED_PUBLICATION_FIELDS, updatedAt: nextUpdatedAt() })
        .where(
          and(
            eq(t.id, id),
            expectedUpdatedAt === undefined ? undefined : eq(t.updatedAt, expectedUpdatedAt),
            eq(t.status, "active"),
          ),
        )
        .returning({ id: t.id })) as Array<{ id: string }>;
      return rows.length > 0;
    },

    /**
     * Unarchive a canvas back to active. Guarded to only apply to a currently
     * archived row — unarchiving a non-archived canvas returns false so the route
     * can reject the invalid transition rather than flipping an active/disabled
     * canvas's status out from under it.
     */
    async unarchive(id: string, expectedUpdatedAt?: number): Promise<boolean> {
      const rows = (await db
        .update(t)
        .set({ status: "active", updatedAt: nextUpdatedAt() })
        .where(
          and(
            eq(t.id, id),
            expectedUpdatedAt === undefined ? undefined : eq(t.updatedAt, expectedUpdatedAt),
            eq(t.status, "archived"),
          ),
        )
        .returning({ id: t.id })) as Array<{ id: string }>;
      return rows.length > 0;
    },

    /**
     * Admin takedown (§6.10.2, M7). Guarded to fire ONLY from `active` (an
     * archived/deleted canvas already 404s publicly — disabling it adds nothing,
     * and the guard keeps the state machine honest). Stores the owner-facing
     * `disabledReason`. Returns false for any non-active row so the route 409s
     * `NOT_ACTIVE`.
     */
    async setDisabled(id: string, reason: string, expectedUpdatedAt?: number): Promise<boolean> {
      const rows = (await db
        .update(t)
        .set({ status: "disabled", disabledReason: reason, updatedAt: nextUpdatedAt() })
        .where(
          and(
            eq(t.id, id),
            expectedUpdatedAt === undefined ? undefined : eq(t.updatedAt, expectedUpdatedAt),
            eq(t.status, "active"),
          ),
        )
        .returning({ id: t.id })) as Array<{ id: string }>;
      return rows.length > 0;
    },

    /**
     * Admin re-enable of a disabled canvas. Guarded to a currently `disabled`
     * row; clears `disabledReason` so no stale takedown note survives. Returns
     * false for a non-disabled row.
     */
    async enable(id: string, expectedUpdatedAt?: number): Promise<boolean> {
      const rows = (await db
        .update(t)
        .set({ status: "active", disabledReason: null, updatedAt: nextUpdatedAt() })
        .where(
          and(
            eq(t.id, id),
            expectedUpdatedAt === undefined ? undefined : eq(t.updatedAt, expectedUpdatedAt),
            eq(t.status, "disabled"),
          ),
        )
        .returning({ id: t.id })) as Array<{ id: string }>;
      return rows.length > 0;
    },

    /**
     * Admin restore of a soft-deleted canvas (§6.10.5, M7). Guarded to a
     * currently `deleted` row; clears `deletedAt` so the row leaves the purge
     * sweep and is live again. Returns false for a non-deleted row.
     */
    async restore(id: string, expectedUpdatedAt?: number): Promise<boolean> {
      const rows = (await db
        .update(t)
        // Clear disabledReason too — a deleted canvas that was previously disabled
        // must not carry a stale takedown note onto the restored (active) row.
        .set({
          status: "active",
          deletedAt: null,
          disabledReason: null,
          updatedAt: nextUpdatedAt(),
        })
        .where(
          and(
            eq(t.id, id),
            expectedUpdatedAt === undefined ? undefined : eq(t.updatedAt, expectedUpdatedAt),
            eq(t.status, "deleted"),
            isNull(t.purgeStartedAt),
          ),
        )
        .returning({ id: t.id })) as Array<{ id: string }>;
      return rows.length > 0;
    },

    async setCurrentVersion(id: string, versionId: string): Promise<void> {
      const rows = await db
        .update(t)
        // Publishing is the inverse of authoring revoke/unpublish. Clear the
        // marker atomically with the live-version pointer so status cannot stay
        // "revoked" after content is published again.
        .set(
          livePointerSet({
            currentVersionId: versionId,
            revokedAt: null,
            updatedAt: nextUpdatedAt(),
          }),
        )
        .where(and(eq(t.id, id), isNull(t.purgeStartedAt)))
        .returning({ id: t.id });
      if (rows.length !== 1) throw new Error("Canvas is unavailable for publication");
    },

    /**
     * Point the canvas at `versionId` ONLY if that version is currently ready —
     * the swap and the readiness check are one atomic UPDATE (`WHERE id=? AND
     * EXISTS(ready version)`). Returns false when the target vanished (a
     * concurrent prune deleted it), so the rollback caller surfaces a clean error
     * instead of writing a pointer to a missing version. Pairs with
     * `versionsRepository.pruneBeyond`'s live-pointer guard to close the
     * rollback-vs-prune race without a cross-dialect transaction. A thin wrapper over
     * {@link activateVersion} with no token precondition.
     */
    async setCurrentVersionIfReady(id: string, versionId: string): Promise<boolean> {
      return (await activateVersion(id, versionId, {})) !== null;
    },

    /**
     * Atomic conditional activation (deployment-coordination plan, KTD3 / R8). One UPDATE
     * moves the live pointer to `versionId`, clears the revoke marker and mints a fresh
     * publication token, WHERE the canvas is not being purged, the candidate is a READY
     * version of THIS canvas, and — when `expectedToken` is supplied — the stored token
     * still equals it. The comparison and the swap are the same statement, so two
     * concurrent activations can never both pass on the same observed token, on either
     * dialect and across processes. Returns the new token, or null when no row matched
     * (stale token, pending or foreign candidate, or purge started); the caller re-reads
     * the canvas to classify which.
     */
    activateVersion,

    /**
     * Repair rows that still hold the empty publication-token default (R6): a backup taken
     * before the token existed and restored onto upgraded code, or any writer outside
     * `create()`. Idempotent — runs after every `runMigrations` and at the end of a
     * restore. Returns how many rows were minted.
     */
    async mintMissingPublicationTokens(): Promise<number> {
      const fresh =
        client.dialect === "sqlite"
          ? sql`lower(hex(randomblob(16)))`
          : sql`replace(gen_random_uuid()::text, '-', '')`;
      const rows = (await db
        .update(t)
        .set({ publicationToken: fresh })
        .where(eq(t.publicationToken, ""))
        .returning({ id: t.id })) as Array<{ id: string }>;
      return rows.length;
    },

    /**
     * Unpublish (owner-initiated, reversible): take a published canvas back to the
     * Draft state. Clears the current-version pointer (the public URL then 404s),
     * reverts sharing, AND clears gallery listing in the same write. Guarded to
     * fire ONLY from an `active` row that currently has a published version, so
     * the route 409s on a Draft/archived/disabled canvas instead of silently
     * no-opping. The draft and version history are untouched; re-publishing (and
     * re-sharing) brings it back.
     */
    async unpublish(id: string): Promise<boolean> {
      const rows = (await db
        .update(t)
        .set(
          livePointerSet({
            currentVersionId: null,
            ...CLEARED_PUBLICATION_FIELDS,
            updatedAt: nextUpdatedAt(),
          }),
        )
        .where(and(eq(t.id, id), eq(t.status, "active"), isNotNull(t.currentVersionId)))
        .returning({ id: t.id })) as Array<{ id: string }>;
      return rows.length > 0;
    },

    /**
     * Revoke a managed authoring share (authoring v2). Stamps `revoked_at`, clears
     * `current_version_id` so the public URL has no content to serve (404 → not readable),
     * AND clears every publication field (access, discovery, expiry, gallery/template
     * flags) so a later republish starts private + unlisted instead of resurrecting stale
     * exposure. `status = active` and the tags/metadata are KEPT, so the record stays
     * listed for its managers as status "revoked" (unlike `setStatus("deleted")`, which
     * hides + purges it). Idempotent.
     * Returns the updated row, or undefined if the canvas is not active (e.g. deleted).
     */
    async revoke(id: string): Promise<Canvas | undefined> {
      const now = Date.now();
      const rows = (await db
        .update(t)
        .set(
          livePointerSet({
            revokedAt: now,
            currentVersionId: null,
            ...CLEARED_PUBLICATION_FIELDS,
            updatedAt: nextUpdatedAt(now),
          }),
        )
        .where(and(eq(t.id, id), eq(t.status, "active")))
        .returning()) as Canvas[];
      return rows[0];
    },

    /**
     * Soft-deleted canvases eligible for a purge sweep. `cutoffMs === null`
     * returns every deleted canvas; a number returns only those soft-deleted at
     * or before the cutoff (the retention window). Oldest deletions first.
     */
    async listDeletedBefore(cutoffMs: number | null): Promise<Canvas[]> {
      const where =
        cutoffMs === null
          ? eq(t.status, "deleted")
          : and(eq(t.status, "deleted"), lte(t.deletedAt, cutoffMs));
      return (await db
        .select()
        .from(t)
        .where(and(where, isNull(t.purgedAt)))
        .orderBy(t.deletedAt)) as Canvas[];
    },

    async hasImportInProgress(id: string, since: number) {
      const session =
        client.dialect === "sqlite" ? sqliteSchema.uploadSessions : pgSchema.uploadSessions;
      const rows = await db
        .select({ id: session.id })
        .from(session)
        .where(
          and(
            eq(session.canvasId, id),
            gt(session.finalizingAt, since),
            sql`${session.handleHash} LIKE 'draft:%'`,
          ),
        )
        .limit(1);
      return rows.length > 0;
    },
    /** Atomic boundary against restore. Once cleanup starts this tombstone cannot
     * return to service, even when storage fails halfway through. A retry starts
     * from a fresh preview/update timestamp and repeats idempotent cleanup. */
    async claimPurge(
      id: string,
      expectedUpdatedAt: number,
      cutoffMs: number,
      now: number,
    ): Promise<boolean> {
      const rows = await db
        .update(t)
        .set({
          purgeStartedAt: sql`coalesce(${t.purgeStartedAt}, ${now})`,
          updatedAt: nextUpdatedAt(),
        })
        .where(
          and(
            eq(t.id, id),
            eq(t.status, "deleted"),
            isNull(t.purgedAt),
            eq(t.updatedAt, expectedUpdatedAt),
            lte(t.deletedAt, cutoffMs),
          ),
        )
        .returning({ id: t.id });
      return rows.length === 1;
    },

    /** Revoke residual authority and remove runtime metadata, retaining the canvas
     * identity and administrative history. Repeated cleanup is safe after failure. */
    async finishPurge(id: string, now: number): Promise<void> {
      const schema = client.dialect === "sqlite" ? sqliteSchema : pgSchema;
      // Purge frees the canvas's aliases (below); hold them for its owner first.
      const freed = (await db
        .select({ slug: aliasesT.slug, ownerId: t.ownerId })
        .from(aliasesT)
        .innerJoin(t, eq(t.id, aliasesT.canvasId))
        .where(eq(aliasesT.canvasId, id))) as Array<{ slug: string; ownerId: string }>;
      if (freed.length > 0) {
        await releaseSlugs(
          db,
          freed.map((f) => f.slug),
          id,
          freed[0]?.ownerId ?? "",
        );
      }
      for (const table of [
        schema.guestSessions,
        schema.guestInvites,
        schema.uploadSessions,
        schema.canvasConnections,
        schema.canvasAllowlist,
        schema.canvasTeams,
        // Purge releases the canvas's aliases; its canonical slug stays on the tombstone.
        schema.canvasSlugAliases,
      ]) {
        await db.delete(table).where(eq(table.canvasId, id));
      }
      await db
        .delete(schema.invitations)
        .where(
          and(eq(schema.invitations.targetType, "canvas"), eq(schema.invitations.targetId, id)),
        );
      await db
        .update(t)
        .set(
          livePointerSet({
            purgedAt: now,
            currentVersionId: null,
            passwordHash: null,
            apiKeyHash: `purged:${id}`,
            ...CLEARED_PUBLICATION_FIELDS,
            updatedAt: nextUpdatedAt(),
          }),
        )
        .where(and(eq(t.id, id), eq(t.status, "deleted"), isNotNull(t.purgeStartedAt)));
    },

    /**
     * Clear the current-version pointer (purge). After a sweep hard-deletes a
     * soft-deleted canvas's versions, the row is kept as a tombstone but its
     * `currentVersionId` would dangle at a removed version — null it so nothing
     * references a row that no longer exists.
     */
    async clearCurrentVersion(id: string): Promise<void> {
      await db
        .update(t)
        .set(livePointerSet({ currentVersionId: null, updatedAt: nextUpdatedAt() }))
        .where(eq(t.id, id));
    },

    /** Find by API key hash (Bearer-key deploy API); active canvases only. */
    async findByApiKeyHash(apiKeyHash: string): Promise<Canvas | null> {
      const rows = await db
        .select()
        .from(t)
        .where(and(eq(t.apiKeyHash, apiKeyHash), eq(t.status, "active")))
        .limit(1);
      return (rows[0] as Canvas | undefined) ?? null;
    },

    /**
     * Opt-in gallery listing (plan 008 / M8). Returns only canvases that are
     * simultaneously active, gallery-listed, on a gallery-eligible access rung,
     * unexpired, AND have a published version — the §12 visibility predicate,
     * evaluated per request with no cached grants, so revoke / expiry / archive /
     * disable / delete / un-list remove a canvas from the gallery on the very next call. The
     * `current_version_id IS NOT NULL` clause keeps a never-deployed (or
     * fully-pruned) canvas out of the gallery so it never renders as a dead link.
     *
     * Joins `users` for the owner's display identity (name + avatar only — no
     * email / internal flags reach this layer). Ordered most-recently-published
     * first with a stable `id` tiebreak. Returns the page plus the total count
     * under the same predicate for "showing X of N" pagination.
     */
    async listGallery(opts: GalleryListOptions): Promise<{ items: GalleryRow[]; total: number }> {
      const filters = galleryVisibilityFilters(opts.now, opts.scope);

      // Forgiving normalized-substring search over the shared `search_text` blob
      // (plan 2026-06-19 KTD1) — the SAME predicate the owner list uses, so both
      // surfaces search title + summary + tags + slug identically. LIKE
      // metacharacters in the user's text are escaped (ESCAPE '\').
      filters.push(searchTextPredicate(opts.q));

      // Multi-tag any-match (single→multi 2026-06-19): one JSON-array-membership
      // clause per tag, OR-ed, so a canvas matches if it carries ANY selected tag.
      // JSON-array membership is the one genuinely dialect-divergent query; the same
      // per-tag predicate is reused for the owner list (tagMembershipFilter).
      if (opts.tag && opts.tag.length > 0) {
        filters.push(or(...opts.tag.map(tagMembershipFilter)));
      }

      // Filters AND onto the visibility predicate — they never widen it (§12). An
      // owner/templatable/featured filter can only ever shrink the already-visible set.
      if (opts.owner) {
        filters.push(eq(t.ownerId, opts.owner));
      }
      if (opts.templatable) {
        filters.push(eq(t.galleryTemplatable, true));
      }
      if (opts.featured) {
        filters.push(eq(t.galleryFeatured, true));
      }

      const where = and(...filters);

      // `trending` is net-new (plan 2026-06-19): rank the WHOLE visible set by recent
      // views then paginate. Lives in its own helper to keep the two gallery query
      // paths from co-locating (behaviour identical to the prior inline branch).
      if (opts.sort === "trending") {
        return listGalleryTrending(opts, where);
      }

      // Default order is most-recently-published with a stable `id` tiebreak
      // (uuidv7 monotonic). `published`/`recent` are the same axis. `updated`/`title`
      // are the plan-004 alternatives; `title` is case-insensitive A–Z. `featured`
      // puts admin-featured first then falls back to recent. Every axis keeps the `id`
      // tiebreak so pages don't shuffle within an equal sort key.
      const orderBy =
        opts.sort === "updated"
          ? [desc(t.updatedAt), desc(t.id)]
          : opts.sort === "title"
            ? [sql`lower(${t.title}) asc`, desc(t.id)]
            : opts.sort === "featured"
              ? [desc(t.galleryFeatured), desc(t.galleryPublishedAt), desc(t.id)]
              : [desc(t.galleryPublishedAt), desc(t.id)];

      const rows = (await db
        .select({
          canvas: t,
          ownerId: usersT.id,
          ownerName: usersT.name,
          ownerAvatarUrl: usersT.avatarUrl,
        })
        .from(t)
        .innerJoin(usersT, eq(t.ownerId, usersT.id))
        .where(where)
        .orderBy(...orderBy)
        .limit(opts.limit)
        .offset(opts.offset)) as Array<Omit<GalleryRow, "recentViews">>;

      const totalRows = (await db.select({ value: count() }).from(t).where(where)) as Array<{
        value: number;
      }>;

      // Hydrate the page's recent-view counts in one bounded aggregate (same window the
      // `trending` sort ranks by) so every gallery row carries `recentViews`.
      const sinceMs = opts.trendingSinceMs ?? opts.now - POPULAR_WINDOW_MS;
      const views = await hydrateRecentViews(
        rows.map((row) => row.canvas.id),
        sinceMs,
      );
      const items = rows.map((row) => ({ ...row, recentViews: views.get(row.canvas.id) ?? 0 }));

      return { items, total: totalRows[0]?.value ?? 0 };
    },

    /**
     * Distinct owners + tags across the currently-visible gallery (plan 004), so
     * the filter UI can offer pickable lists. Reuses the SAME visibility predicate
     * as {@link listGallery} so a facet can never reference an owner/tag whose only
     * canvas is non-visible. Owners are projected to display identity + opaque id
     * ONLY — never email/internal flags (§12). Tags are flattened + deduped in JS
     * rather than via dialect-divergent JSON unnesting; at gallery scale (dozens of
     * rows) that is simplest and keeps the query dual-dialect-trivial.
     */
    async listGalleryFacets(now: number, scope?: GalleryScope): Promise<GalleryFacets> {
      const where = and(...galleryVisibilityFilters(now, scope));

      const owners = (await db
        .selectDistinct({ id: usersT.id, name: usersT.name, avatarUrl: usersT.avatarUrl })
        .from(t)
        .innerJoin(usersT, eq(t.ownerId, usersT.id))
        .where(where)
        .orderBy(usersT.name)) as GalleryFacets["owners"];

      const tagRows = (await db.select({ tags: t.tags }).from(t).where(where)) as Array<{
        tags: unknown;
      }>;

      return { owners, tags: flattenTags(tagRows) };
    },

    /**
     * The owner's distinct tags across ALL their non-deleted canvases (plan
     * 2026-06-19 dashboard UX sweep) — the complete vocabulary the Your-canvases
     * TagFilter offers, symmetric to {@link listGalleryFacets}'s gallery-wide tag
     * list. Owner-scoped (`ownerId = me`, status ≠ deleted) so the filter can offer
     * a tag whether the canvas is currently active or archived; it never reveals
     * another owner's tags (§12 owner-scope). Tags are flattened + deduped in JS
     * (the JSON column is dialect-divergent to unnest in SQL), sorted, like the
     * gallery facets.
     */
    /** The tag vocabulary across the actor's owned-or-edited canvases (KTD9). */
    async listActorTagFacets(actorId: string, scope: EditorScope): Promise<string[]> {
      const tagRows = (await db
        .select({ tags: t.tags })
        .from(t)
        .where(
          and(
            ne(t.status, "deleted"),
            or(eq(t.ownerId, actorId), editedByPredicate(actorId, scope)),
          ),
        )) as Array<{ tags: unknown }>;
      return flattenTags(tagRows);
    },

    async listOwnerTagFacets(ownerId: string): Promise<string[]> {
      const tagRows = (await db
        .select({ tags: t.tags })
        .from(t)
        .where(and(eq(t.ownerId, ownerId), ne(t.status, "deleted")))) as Array<{ tags: unknown }>;
      return flattenTags(tagRows);
    },

    /**
     * Clone-eligibility for a NON-owner (plan 002 R2): the canvas must satisfy the
     * exact gallery-visibility predicate AND be marked templatable. Returns the row
     * when cloneable, else null — the route 404s opaquely for null so a non-eligible
     * canvas's existence isn't revealed. Owners use their own path (no gate).
     */
    async findCloneableTemplate(
      id: string,
      now: number,
      scope?: GalleryScope,
    ): Promise<Canvas | null> {
      const rows = await db
        .select()
        .from(t)
        .where(
          and(
            eq(t.id, id),
            eq(t.galleryTemplatable, true),
            ...galleryVisibilityFilters(now, scope),
          ),
        )
        .limit(1);
      return (rows[0] as Canvas | undefined) ?? null;
    },
  };
}

export type CanvasesRepository = ReturnType<typeof canvasesRepository>;
