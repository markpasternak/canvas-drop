import { sql } from "drizzle-orm";
import { check, index, primaryKey, sqliteTable, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sqlite as c } from "./columns.js";
// Type-only (fully erased at runtime — no module cycle) domain unions threaded
// onto the CHECK-constrained text columns so callers get compile-time-checked
// comparisons instead of raw `string`. Defined in types.js, the canonical surface.
import type {
  CanvasDiscoverability,
  ConnectionMethod,
  GuestInviteState,
  McpTokenKind,
  PublicConnectionPolicy,
  UsageEventType,
  VersionSource,
  VersionStatus,
} from "./types.js";

/**
 * SQLite schema (BUILD_BRIEF.md §10). Structurally identical to schema.pg.ts —
 * same columns, same constraints, SQLite builders. Parity is enforced by
 * schema.test.ts + the dual-dialect CI matrix (KTD-1).
 */
export const users = sqliteTable(
  "users",
  {
    id: c.text("id").primaryKey(),
    providerSub: c.text("provider_sub").notNull(),
    email: c.text("email").notNull(),
    name: c.text("name").notNull(),
    avatarUrl: c.text("avatar_url"),
    isAdmin: c.bool("is_admin").notNull().default(false),
    isBlocked: c.bool("is_blocked").notNull().default(false),
    // Per-user public-link capability. Default on; admins may revoke per account.
    // The effective gate is this bit AND the instance-wide access.publicLinksEnabled setting.
    canPublishPublic: c.bool("can_publish_public").notNull().default(true),
    createdAt: c.epochMs("created_at").notNull(),
    lastSeenAt: c.epochMs("last_seen_at"),
  },
  (t) => [
    uniqueIndex("users_provider_sub_uq").on(t.providerSub),
    uniqueIndex("users_email_uq").on(t.email),
  ],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: c.text("id").primaryKey(),
    userId: c
      .text("user_id")
      .notNull()
      .references(() => users.id),
    tokenHash: c.text("token_hash").notNull(),
    createdAt: c.epochMs("created_at").notNull(),
    expiresAt: c.epochMs("expires_at").notNull(),
    ip: c.text("ip"),
    userAgent: c.text("user_agent"),
    revokedAt: c.epochMs("revoked_at"),
  },
  (t) => [
    uniqueIndex("sessions_token_hash_uq").on(t.tokenHash),
    index("sessions_user_id_idx").on(t.userId),
  ],
);

export const settings = sqliteTable("settings", {
  key: c.text("key").primaryKey(),
  value: c.json("value").notNull(),
});

// Admin-editable email templates (plan 003 phase 3). One row per template key (a missing
// row means "use the seeded default" — reset = delete the row). `updated_by`/`updated_at`
// are null/0 for the boot-seeded defaults; set on an admin override.
export const emailTemplates = sqliteTable("email_templates", {
  key: c.text("key").primaryKey(),
  subject: c.text("subject").notNull(),
  bodyHtml: c.text("body_html").notNull(),
  bodyText: c.text("body_text").notNull(),
  updatedBy: c.text("updated_by"),
  updatedAt: c.epochMs("updated_at").notNull(),
});

// Remote MCP OAuth (agent control plane). DCR-registered clients, single-use
// authorization codes, and hashed access/refresh tokens — all minted only after
// the user authenticates via the existing login. Structurally identical to
// schema.pg.ts; parity is enforced by schema.test.ts (KTD-1).
export const oauthClients = sqliteTable("oauth_clients", {
  id: c.text("id").primaryKey(),
  // Full OAuthClientInformationFull blob, round-tripped for DCR fidelity.
  clientInfo: c.json("client_info").notNull(),
  createdAt: c.epochMs("created_at").notNull(),
});

export const oauthCodes = sqliteTable(
  "oauth_codes",
  {
    id: c.text("id").primaryKey(),
    codeHash: c.text("code_hash").notNull(),
    clientId: c.text("client_id").notNull(),
    userId: c
      .text("user_id")
      .notNull()
      .references(() => users.id),
    redirectUri: c.text("redirect_uri").notNull(),
    codeChallenge: c.text("code_challenge").notNull(),
    codeChallengeMethod: c.text("code_challenge_method"),
    scopes: c.json("scopes"),
    resource: c.text("resource"),
    expiresAt: c.epochMs("expires_at").notNull(),
    consumedAt: c.epochMs("consumed_at"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("oauth_codes_code_hash_uq").on(t.codeHash),
    index("oauth_codes_user_id_idx").on(t.userId),
  ],
);

export const mcpTokens = sqliteTable(
  "mcp_tokens",
  {
    id: c.text("id").primaryKey(),
    tokenHash: c.text("token_hash").notNull(),
    // "access" | "refresh".
    kind: c.text("kind").$type<McpTokenKind>().notNull(),
    clientId: c.text("client_id").notNull(),
    userId: c
      .text("user_id")
      .notNull()
      .references(() => users.id),
    scopes: c.json("scopes"),
    expiresAt: c.epochMs("expires_at"),
    revokedAt: c.epochMs("revoked_at"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("mcp_tokens_token_hash_uq").on(t.tokenHash),
    index("mcp_tokens_user_id_idx").on(t.userId),
  ],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: c.text("id").primaryKey(),
    actorId: c.text("actor_id"),
    action: c.text("action").notNull(),
    targetType: c.text("target_type"),
    targetId: c.text("target_id"),
    meta: c.json("meta"),
    ip: c.text("ip"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    index("audit_log_created_at_idx").on(t.createdAt),
    // Keep frequent sign-in refusals out of the admin activity index.
    index("audit_activity_action_time_idx")
      .on(t.action, t.createdAt, t.id)
      .where(sql`${t.action} <> 'auth_denied'`),
  ],
);

// Tenancy (plan 002, Tenancy P1). An org is a member boundary; membership is DERIVED
// server-side from a user's verified email domain (no org_members table in P1, KTD2).
// Exactly one org is materialized from operator config at boot (KTD4); multi-org is P3.
export const orgs = sqliteTable(
  "orgs",
  {
    id: c.text("id").primaryKey(),
    name: c.text("name").notNull(),
    slug: c.text("slug").notNull(),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [uniqueIndex("orgs_slug_uq").on(t.slug)],
);

// Domains that map a verified email domain → org membership (exact match, normalized
// lowercase). Operator-seeded rows are trusted, so `verified_at` is set at boot;
// the nullable column lets P4 self-serve verification be data, not a migration (U1).
export const orgDomains = sqliteTable(
  "org_domains",
  {
    id: c.text("id").primaryKey(),
    orgId: c
      .text("org_id")
      .notNull()
      .references(() => orgs.id),
    domain: c.text("domain").notNull(),
    verifiedAt: c.epochMs("verified_at"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("org_domains_domain_uq").on(t.domain),
    index("org_domains_org_id_idx").on(t.orgId),
  ],
);

export const canvases = sqliteTable(
  "canvases",
  {
    id: c.text("id").primaryKey(),
    slug: c.text("slug").notNull(),
    // True when the owner chose the slug (vs the readable-random generator). Drives
    // the "public + custom slug is human-guessable" heads-up; never an authz input.
    slugCustom: c.bool("slug_custom").notNull().default(false),
    title: c.text("title").notNull().default(""),
    // Single unified canvas description (plan 2026-06-19 R2, U21): the one field shown
    // in the canvas overview/settings, the gallery, and grid cards. Replaces the former
    // gallery-only summary field. Nullable; shown publicly when the canvas is listed.
    description: c.text("description"),
    ownerId: c
      .text("owner_id")
      .notNull()
      .references(() => users.id),
    // Home tenant (plan 002, Tenancy P1). Nullable: null = personal space (KTD1 — the
    // ABSENCE of a tenant, never a reserved "personal org" id). When set, `whole_org`
    // is scoped to members of THIS org. Pointer-style FK; no child table gains org_id
    // (isolation is transitive via canvas_id).
    orgId: c.text("org_id").references(() => orgs.id),
    // Access rung (D4 ladder): private | specific_people | whole_org | public_link.
    // Replaces the former `shared` boolean — `whole_org` is its successor.
    access: c.text("access").notNull().default("private"),
    // Enumeration policy for non-owner discovery surfaces. `link_only` preserves URL
    // access but keeps Team/Whole-org canvases out of Shared until the owner opts in.
    discoverability: c
      .text("discoverability")
      .$type<CanvasDiscoverability>()
      .notNull()
      .default("link_only"),
    sharedExpiresAt: c.epochMs("shared_expires_at"),
    galleryListed: c.bool("gallery_listed").notNull().default(false),
    // Opt-in "others may clone this as a template" flag. Invariant: only ever true
    // when galleryListed is true — every path that clears galleryListed also clears
    // this in the same write (plan 002 KTD6).
    galleryTemplatable: c.bool("gallery_templatable").notNull().default(false),
    tags: c.json("tags"),
    // Managed shares (authoring v2). `revoked_at` marks a share revoked: its public URL
    // is made unreadable (the canvas is unpublished) but the row stays `active` so it
    // remains listed for the creator as status "revoked" (never soft-deleted). `metadata`
    // is the authoring-share's free-form JSON blob (sourceApp/sourceKind/theme/…), set via
    // the authoring SDK publish/update; NEVER read on the public serve path (reader isolation).
    revokedAt: c.epochMs("revoked_at"),
    metadata: c.json("metadata"),
    // Admin-curated editorial flag (cross-owner action; not on the per-account MCP
    // surface). Set only via the admin canvases route; surfaces in the public gallery.
    galleryFeatured: c.bool("gallery_featured").notNull().default(false),
    // Denormalized, normalized search blob = normalize(title + description + tags + slug),
    // recomputed in the service layer on every write touching those fields. Nullable;
    // existing rows are populated by a one-time TS backfill, not a SQL migration step.
    searchText: c.text("search_text"),
    galleryPublishedAt: c.epochMs("gallery_published_at"),
    passwordHash: c.text("password_hash"),
    // bumped on every password set/clear so outstanding gate cookies invalidate (U16)
    passwordVersion: c.int("password_version").notNull().default(0),
    spaFallback: c.bool("spa_fallback").notNull().default(false),
    // Preview policy (plan 004 follow-up): `auto` = screenshot on publish (default);
    // `off` = no capture, show the generative cover; `custom` = owner-uploaded image,
    // never overwritten by a publish capture.
    previewMode: c.text("preview_mode").notNull().default("auto"),
    // Link preview opt-in: a non-public canvas unfurls with its title, description and
    // custom cover (never an auto screenshot) for a signed-out link unfurler. Off by
    // default, so a gated canvas reveals nothing until its owner or an editor opts in.
    linkPreview: c.bool("link_preview").notNull().default(false),
    // The per-canvas link-preview choice: `on`, `off`, or NULL = follow the instance
    // default (`access.linkPreviewDefault`, which applies to whole-org canvases only).
    // Supersedes `linkPreview`, which is still written (= mode `on`) so a rollback keeps
    // every explicit opt-in. Migration 0048 backfills `on` from `link_preview`.
    linkPreviewMode: c.text("link_preview_mode"),
    // Capability foundation (plan 006). `backendEnabled` is the Backend-group master
    // switch (off by default — static-first); the cap_* flags default ON so flipping
    // backend on yields all-features-live with no extra writes. Per-feature flags
    // persist independently of `backendEnabled` (turning backend off never clears them).
    // Effective state ANDs these with the operator global flags — see
    // packages/shared/src/capabilities. Identity (`me()`) has no column: it is on iff
    // backendEnabled. The deploy API key (`apiKeyHash`) is unrelated to this choice.
    backendEnabled: c.bool("backend_enabled").notNull().default(false),
    capKv: c.bool("cap_kv").notNull().default(true),
    capFiles: c.bool("cap_files").notNull().default(true),
    capAi: c.bool("cap_ai").notNull().default(true),
    aiAudience: c.text("ai_audience").notNull().default("editors"),
    connectionsAudience: c.text("connections_audience").notNull().default("editors"),
    // Who may use page-driven authoring (`canvasdrop.canvases`) from this canvas while the
    // authoring capability is on: `viewers` (every admitted signed-in member, the historical
    // behaviour, so existing canvases keep working) or `editors` (owners and editors only).
    authoringAudience: c.text("authoring_audience").notNull().default("viewers"),
    runtimePolicy: c.text("runtime_policy"),
    capRealtime: c.bool("cap_realtime").notNull().default(true),
    // `cap_authoring` (plan 2026-07-04) defaults FALSE, unlike its siblings: letting a
    // canvas's page mint new canvases as the viewer is higher-privilege, so enabling
    // backend must not silently grant it. Effective only when backend + this flag +
    // the operator instance switch (CANVAS_DROP_AUTHORING) are all on.
    capAuthoring: c.bool("cap_authoring").notNull().default(false),
    // Guest-AI opt-in (U9, KTD5): AI is off for invited guests by default (the
    // metered-$ surface). The owner may opt a canvas in; `guest_ai_cap` is the
    // per-canvas monthly USD ceiling for guest AI (0 = no extra cap beyond org).
    guestAiEnabled: c.bool("guest_ai_enabled").notNull().default(false),
    guestAiCap: c.real("guest_ai_cap").notNull().default(0),
    apiKeyHash: c.text("api_key_hash").notNull(),
    status: c.text("status").notNull().default("active"), // active | disabled | archived | deleted
    // Admin takedown reason (§6.10.2 / M7). Owner-facing durable state so the owner
    // can see WHY their canvas was disabled; null unless status='disabled'. Who/when
    // is NOT duplicated here — it lives in audit_log (action='canvas_disable'). Cleared
    // on enable/restore.
    disabledReason: c.text("disabled_reason"),
    // Pointer (not an FK) to the current ready version — avoids a circular FK with
    // versions.canvas_id; nullable until the first deploy lands.
    currentVersionId: c.text("current_version_id"),
    // Opaque publication token (deployment-coordination plan, KTD1). Rotated inside EVERY
    // write of `current_version_id` (deploy, publish, rollback, unpublish, revoke, purge) so a
    // publisher can pass it back as a compare-and-swap precondition. 32 lowercase hex chars,
    // minted app-side; the migration backfills existing rows and the boot/restore repair
    // replaces the empty default on rows written by any other path.
    publicationToken: c.text("publication_token").notNull().default(""),
    // Lineage: the canvas this one was cloned from (plan 002). Pointer, not an FK —
    // the source may be archived/purged independently; null for non-clones.
    clonedFromCanvasId: c.text("cloned_from_canvas_id"),
    // Denormalized view rollups (plan 004 popularity). All-time deduped view count
    // and the last-counted-view timestamp, bumped inside `recordView` only when a
    // view row is actually inserted (the 30-min dedup "added"). They keep the
    // Your-canvases list O(1) for "last viewed" + a lifetime figure without touching
    // the append-only usage_events log; the trending (recent-window) number used by
    // the `popular` sort is a separate bounded aggregate over usage_events.
    viewCount: c.int("view_count").notNull().default(0),
    lastViewedAt: c.epochMs("last_viewed_at"),
    createdAt: c.epochMs("created_at").notNull(),
    updatedAt: c.epochMs("updated_at").notNull(),
    deletedAt: c.epochMs("deleted_at"),
    purgeStartedAt: c.epochMs("purge_started_at"),
    purgedAt: c.epochMs("purged_at"),
  },
  (t) => [
    uniqueIndex("canvases_slug_uq").on(t.slug),
    // Owner's list, ordered newest-first → composite filter+sort.
    index("canvases_owner_created_idx").on(t.ownerId, t.createdAt),
    // Bearer-key deploy auth (findByApiKeyHash) — hot lookup + enforces key uniqueness.
    uniqueIndex("canvases_api_key_hash_uq").on(t.apiKeyHash),
    // Soft-delete purge sweep: WHERE status='deleted' AND deleted_at <= cutoff.
    index("canvases_status_deleted_idx").on(t.status, t.deletedAt),
    check("canvases_status_chk", sql`${t.status} in ('active', 'disabled', 'archived', 'deleted')`),
    // `team` is RESERVED here (plan 002 KTD5) so P2 needs no SQLite table-recreation of
    // this CHECK — but `decideCanvasAccess` rejects it until P2 implements teams. It is
    // intentionally absent from the app-level AccessRung union (not user-settable in P1).
    check(
      "canvases_access_chk",
      sql`${t.access} in ('private', 'specific_people', 'team', 'whole_org', 'public_link')`,
    ),
    check("canvases_discoverability_chk", sql`${t.discoverability} in ('link_only', 'listed')`),
  ],
);

// Admin-owned outbound connection profiles. The encrypted envelope contains the
// complete protected-header map; no secret value is stored in clear text.
export const connectionProfiles = sqliteTable(
  "connection_profiles",
  {
    id: c.text("id").primaryKey(),
    key: c.text("key").notNull(),
    label: c.text("label").notNull(),
    origin: c.text("origin").notNull(),
    allowedMethods: c.json("allowed_methods").$type<ConnectionMethod[]>().notNull(),
    protectedHeaderNames: c.json("protected_header_names").$type<string[]>().notNull(),
    protectedHeadersEnvelope: c.text("protected_headers_envelope"),
    enabled: c.bool("enabled").notNull().default(true),
    createdBy: c
      .text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: c.epochMs("created_at").notNull(),
    updatedAt: c.epochMs("updated_at").notNull(),
  },
  (t) => [uniqueIndex("connection_profiles_key_uq").on(t.key)],
);

// Explicit admin grant: a profile is invisible and unusable by a canvas until
// this row exists. Deleting either side revokes the authority immediately.
export const canvasConnections = sqliteTable(
  "canvas_connections",
  {
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id, { onDelete: "cascade" }),
    connectionId: c
      .text("connection_id")
      .notNull()
      .references(() => connectionProfiles.id, { onDelete: "cascade" }),
    createdBy: c
      .text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: c.epochMs("created_at").notNull(),
    publicPolicy: c.json("public_policy").$type<PublicConnectionPolicy>(),
    publicRevision: c.text("public_revision"),
    publicDay: c.int("public_day").notNull().default(0),
    publicRequests: c.int("public_requests").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.canvasId, t.connectionId] }),
    index("canvas_connections_connection_idx").on(t.connectionId),
  ],
);

// Per-canvas access allowlist (D4 `specific_people` rung). Each row is one
// principal allowed to reach the canvas: an org `member` (by user_id) or a `guest`
// (by email — the guest's magic-link session is keyed back to this entry). Unique
// per (canvas, user_id) and (canvas, email). Removing a row revokes on the next
// request (no cached grants).
// Slug aliases (plan 2026-10-30-1815). Extra names a canvas answers to; an alias
// request redirects to the canonical `canvases.slug` and never serves content itself.
// `slug` shares one namespace with `canvases.slug` — `slugTaken` checks both tables.
// Rows outlive soft-delete like the canonical slug does (reserved, never served).
export const canvasSlugAliases = sqliteTable(
  "canvas_slug_aliases",
  {
    id: c.text("id").primaryKey(),
    slug: c.text("slug").notNull(),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    createdBy: c
      .text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("canvas_slug_aliases_slug_uq").on(t.slug),
    index("canvas_slug_aliases_canvas_idx").on(t.canvasId),
  ],
);

/**
 * Slugs a canvas let go of (a rename that dropped the old name, a removed alias, aliases
 * freed by a purge). For a while only the canvas it came from, or another canvas of the
 * same owner, may take one again (audit run-1, #13): in subdomain mode the slug is the
 * browser origin, and storage, service workers and permissions a visitor's browser holds
 * for it would otherwise carry over to a stranger's canvas. The window is code
 * (`SLUG_RESERVATION_MS`); a row past it reserves nothing.
 */
export const releasedSlugs = sqliteTable("released_slugs", {
  slug: c.text("slug").primaryKey(),
  canvasId: c
    .text("canvas_id")
    .notNull()
    .references(() => canvases.id),
  ownerId: c
    .text("owner_id")
    .notNull()
    .references(() => users.id),
  releasedAt: c.epochMs("released_at").notNull(),
});

export const canvasPins = sqliteTable(
  "canvas_pins",
  {
    userId: c
      .text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id, { onDelete: "cascade" }),
    position: c.text("position").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.canvasId] }),
    index("canvas_pins_canvas_idx").on(t.canvasId),
  ],
);
export const canvasAllowlist = sqliteTable(
  "canvas_allowlist",
  {
    id: c.text("id").primaryKey(),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    principalKind: c.text("principal_kind").notNull(), // member | guest
    userId: c.text("user_id").references(() => users.id),
    email: c.text("email"),
    // Per-entry role (editor-roles plan, KTD3): 'viewer' | 'editor', validated at the
    // zod boundary (no CHECK — a CHECK forces the SQLite table-rebuild migration, like
    // `team_members.role`). Pre-existing rows default to viewer; a guest row is always
    // a viewer (enforced at the service layer, KD2).
    role: c.text("role").notNull().default("viewer"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    index("canvas_allowlist_canvas_idx").on(t.canvasId),
    uniqueIndex("canvas_allowlist_canvas_user_uq").on(t.canvasId, t.userId),
    uniqueIndex("canvas_allowlist_canvas_email_uq").on(t.canvasId, t.email),
    check("canvas_allowlist_kind_chk", sql`${t.principalKind} in ('member', 'guest')`),
    // XOR invariant: a member row references a user (no email); a guest row carries
    // an email (no user). Enforces the principal coupling at the DB layer so a
    // malformed insert can't create a ghost/mis-routed grant (D4 access-control).
    check(
      "canvas_allowlist_member_chk",
      sql`${t.principalKind} != 'member' OR ${t.userId} IS NOT NULL`,
    ),
    check(
      "canvas_allowlist_guest_chk",
      sql`${t.principalKind} != 'guest' OR ${t.email} IS NOT NULL`,
    ),
  ],
);

// Guest invites (D4 email-invited guests, U6). One per (canvas, email): the
// magic-link token is stored hashed (never plaintext). `state` is pending until
// first consumed (→ active), or revoked; expiry is the optional per-invite clock.
export const guestInvites = sqliteTable(
  "guest_invites",
  {
    id: c.text("id").primaryKey(),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    email: c.text("email").notNull(),
    tokenHash: c.text("token_hash").notNull(),
    state: c.text("state").$type<GuestInviteState>().notNull().default("pending"), // pending | active | revoked
    expiresAt: c.epochMs("expires_at"),
    consumedAt: c.epochMs("consumed_at"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("guest_invites_token_hash_uq").on(t.tokenHash),
    uniqueIndex("guest_invites_canvas_email_uq").on(t.canvasId, t.email),
    check("guest_invites_state_chk", sql`${t.state} in ('pending', 'active', 'revoked')`),
  ],
);

// Guest sessions (U6): a magic-link consume mints one. Scoped to the invited
// canvas; the session token is stored hashed. Honored only while the session AND
// its invite are live (resolveGuest cross-checks the invite — R12).
export const guestSessions = sqliteTable(
  "guest_sessions",
  {
    id: c.text("id").primaryKey(),
    inviteId: c
      .text("invite_id")
      .notNull()
      .references(() => guestInvites.id),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    tokenHash: c.text("token_hash").notNull(),
    expiresAt: c.epochMs("expires_at").notNull(),
    revokedAt: c.epochMs("revoked_at"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("guest_sessions_token_hash_uq").on(t.tokenHash),
    index("guest_sessions_invite_idx").on(t.inviteId),
    // revokeAllForCanvas filters by canvas_id (lifecycle sweep on unpublish/archive).
    index("guest_sessions_canvas_idx").on(t.canvasId),
  ],
);

/**
 * Admin-managed individual sign-in allowlist (D14 supplement). Emails here may sign
 * in as org members even when their domain isn't in CANVAS_DROP_ALLOWED_EMAIL_DOMAINS
 * — an additive layer the domain allowlist (env) is unaware of. Stored lowercased.
 */
export const allowedEmails = sqliteTable(
  "allowed_emails",
  {
    id: c.text("id").primaryKey(),
    email: c.text("email").notNull(),
    /** Admin who added it (plain text; informational, no FK). */
    createdBy: c.text("created_by"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [uniqueIndex("allowed_emails_email_uq").on(t.email)],
);

export const versions = sqliteTable(
  "versions",
  {
    id: c.text("id").primaryKey(),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    number: c.int("number").notNull(), // per-canvas sequence
    createdBy: c
      .text("created_by")
      .notNull()
      .references(() => users.id),
    source: c.text("source").$type<VersionSource>().notNull(), // folder | zip | paste | api | editor | upload
    // Caller-supplied opaque release identity (deployment-coordination plan, KTD2). Stored
    // verbatim, never parsed; at most one READY version per canvas may carry a given value
    // (partial unique index below). Null for versions published without one.
    releaseId: c.text("release_id"),
    status: c.text("status").$type<VersionStatus>().notNull().default("pending"), // pending | ready
    fileCount: c.int("file_count").notNull().default(0),
    totalBytes: c.int("total_bytes").notNull().default(0),
    manifest: c.json("manifest"), // path -> { size, hash, mime }; null until ready
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    // (canvas_id, number) covers every versions query — filter by canvas + sort by
    // number (history, prune, nextNumber's max). No separate created_at index needed.
    uniqueIndex("versions_canvas_number_uq").on(t.canvasId, t.number),
    // A release identity lives on at most one kept READY version per canvas (KTD2 / R5):
    // the loser of a same-release race fails at markReady with a unique violation. Pending
    // rows and null release ids are excluded, so concurrent candidates can coexist until one
    // is committed. Inline literals only — an interpolated JS value would become a bind
    // placeholder inside CREATE INDEX.
    uniqueIndex("versions_canvas_release_ready_uq")
      .on(t.canvasId, t.releaseId)
      .where(sql`${t.status} = 'ready' and ${t.releaseId} is not null`),
    check("versions_status_chk", sql`${t.status} in ('pending', 'ready')`),
    check(
      "versions_source_chk",
      sql`${t.source} in ('folder', 'zip', 'paste', 'api', 'editor', 'upload')`,
    ),
  ],
);

// Staging area for the two-channel upload flow (plan 003). One row per in-flight
// `begin → stage* → finalize` session: an owner+canvas-scoped, hashed, single-use
// handle plus the target manifest (recorded at begin, before any blob is staged —
// so the blob-GC live set always covers a staged blob's hash). Blobs land in the
// shared content-addressed store (canvases/{id}/blobs/{hash}); this row tracks
// which hashes have been staged and the finalize lifecycle. `finalizingAt` is the
// idempotent in-progress lease (cleared on transient failure so a legitimate retry
// can resume); `consumedAt` is terminal, set only on a successful pointer swap.
export const uploadSessions = sqliteTable(
  "upload_sessions",
  {
    id: c.text("id").primaryKey(),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    // The ACTOR who began the session (owner or editor — editor-roles plan U3); the
    // column keeps its historical `owner_id` name (no migration), the TS key says what
    // it means: a session is usable only by the actor who opened it.
    actorId: c
      .text("owner_id")
      .notNull()
      .references(() => users.id),
    handleHash: c.text("handle_hash").notNull(),
    // Target manifest (path -> { size, hash, mime }) recorded at begin.
    manifest: c.json("manifest").notNull(),
    // Hashes physically staged so far (subset of manifest hashes not already present).
    stagedHashes: c.json("staged_hashes").notNull(),
    transfer: c.json("transfer"),
    expiresAt: c.epochMs("expires_at").notNull(),
    finalizingAt: c.epochMs("finalizing_at"),
    consumedAt: c.epochMs("consumed_at"),
    // Coordination fields captured at begin (deployment-coordination plan, KTD5/KTD11):
    // the release identity the finalize will publish under, and the publication token the
    // caller observed. Finalize may replace the token; a finalize release must match.
    releaseId: c.text("release_id"),
    expectedPublicationToken: c.text("expected_publication_token"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("upload_sessions_handle_hash_uq").on(t.handleHash),
    index("upload_sessions_canvas_idx").on(t.canvasId),
    index("upload_sessions_expires_idx").on(t.expiresAt),
  ],
);

export const drafts = sqliteTable(
  "drafts",
  {
    id: c.text("id").primaryKey(),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    // path -> { size, hash, mime }; the working set of files, empty by default.
    manifest: c.json("manifest").notNull(),
    // The published version this draft was derived from (null for a never-published canvas).
    baseVersionId: c.text("base_version_id"),
    // Set when a direct publish (deploy API / re-upload) landed under this draft (M5 R15/F3).
    stale: c.bool("stale").notNull().default(false),
    createdAt: c.epochMs("created_at").notNull(),
    updatedAt: c.epochMs("updated_at").notNull(),
  },
  (t) => [
    // Exactly one draft per canvas (R10).
    uniqueIndex("drafts_canvas_id_uq").on(t.canvasId),
  ],
);

// Per-op metering substrate (D24, plan 007 / M6). Append-only; one row per
// primitive op. Current types: kv_op | file_op | view | deploy | rt_connect | connection_op (all
// live — recordView writes 'view', canvas-realtime writes 'rt_connect'). Stats are
// derived by COUNT over a window; a created_at-keyed prune bounds growth.
export const usageEvents = sqliteTable(
  "usage_events",
  {
    id: c.text("id").primaryKey(),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    // Attribution: an org user id OR a guest principal id (`guest:<inviteId>`, U9),
    // so guest primitive ops are attributed — not an FK to users for that reason.
    userId: c.text("user_id").notNull(),
    type: c.text("type").$type<UsageEventType>().notNull(),
    meta: c.json("meta"), // op detail, e.g. { op: 'set' }
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    // Stats aggregation + retention prune both filter by canvas + created_at.
    index("usage_events_canvas_created_idx").on(t.canvasId, t.createdAt),
    index("usage_events_type_created_idx").on(t.type, t.createdAt),
    // recordView's per-viewer dedup runs on the serve hot path and filters
    // (canvas_id, user_id, type, created_at>=since) — this composite makes it a
    // prefix probe instead of scanning every event for the canvas.
    index("usage_events_canvas_user_type_created_idx").on(
      t.canvasId,
      t.userId,
      t.type,
      t.createdAt,
    ),
  ],
);

// KV primitive (§6.4, plan 007 / M6). `scope` is 'shared' for kv.* or the userId
// for kv.user.*; the composite PK (canvas_id, scope, key) also serves the
// (canvas_id, scope) prefix list. `value` is JSON (≤64 KB enforced at the
// boundary). Every write carries attribution (updated_by, updated_at).
export const kvEntries = sqliteTable(
  "kv_entries",
  {
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    scope: c.text("scope").notNull(), // 'shared' | <userId>
    key: c.text("key").notNull(),
    value: c.json("value").notNull(),
    authorId: c.text("author_id"),
    // Attribution holds an org user id OR a guest principal id (U9) — not an FK.
    updatedBy: c.text("updated_by").notNull(),
    updatedAt: c.epochMs("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.canvasId, t.scope, t.key] })],
);

// Files primitive (§6.5, plan 007 / M6). Per-canvas namespace; bytes live in the
// storage driver under `files/<canvasId>/<id>`, metadata here. Quota (1 GB/canvas)
// is SUM(size_bytes); 25 MB/file enforced at the upload boundary. Upload attribution.
export const files = sqliteTable(
  "files",
  {
    id: c.text("id").primaryKey(),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    filename: c.text("filename").notNull(),
    mime: c.text("mime").notNull(),
    sizeBytes: c.int("size_bytes").notNull(),
    storageKey: c.text("storage_key").notNull(),
    // Attribution holds an org user id OR a guest principal id (U9) — not an FK.
    uploadedBy: c.text("uploaded_by").notNull(),
    scope: c.text("scope").notNull().default("shared"),
    recordId: c.text("record_id"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [index("files_canvas_id_idx").on(t.canvasId)],
);

// AI primitive metering (§6.6.6, plan 009 / M9). One row per proxied AI call:
// attribution (canvas, user — both server-resolved), provider/model, token
// counts, and computed USD cost. `cost_usd` is summed over the per-user-daily and
// per-canvas-monthly windows for quota enforcement; the two indexes serve those
// windows (and the owner usage tab). This table is the single source of truth for
// AI tokens/cost/op-count — no parallel usage_events row.
export const aiUsage = sqliteTable(
  "ai_usage",
  {
    id: c.text("id").primaryKey(),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    // Attribution holds an org user id OR a guest principal id (U9) — not an FK.
    userId: c.text("user_id").notNull(),
    provider: c.text("provider").notNull(),
    model: c.text("model").notNull(),
    inputTokens: c.int("input_tokens").notNull(),
    cacheCreationInputTokens: c.int("cache_creation_input_tokens").notNull().default(0),
    cacheReadInputTokens: c.int("cache_read_input_tokens").notNull().default(0),
    outputTokens: c.int("output_tokens").notNull(),
    costUsd: c.real("cost_usd").notNull(),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    index("ai_usage_canvas_created_idx").on(t.canvasId, t.createdAt),
    index("ai_usage_user_created_idx").on(t.userId, t.createdAt),
  ],
);

// Authoring metering (plan 2026-07-04). ONE row per canvas authored via the
// `authoring` capability: `actorId` is the viewer who created it, `sourceCanvasId`
// the canvas whose page they were on, `authoredCanvasId` the new canvas. The route
// counts rows for per-viewer daily + all-time-total quota; the two indexes serve the
// per-actor window and the per-source rollup. Survives audit-log pruning (why a
// dedicated table over counting audit events).
export const authoringUsage = sqliteTable(
  "authoring_usage",
  {
    id: c.text("id").primaryKey(),
    actorId: c
      .text("actor_id")
      .notNull()
      .references(() => users.id),
    sourceCanvasId: c
      .text("source_canvas_id")
      .notNull()
      .references(() => canvases.id),
    authoredCanvasId: c
      .text("authored_canvas_id")
      .notNull()
      .references(() => canvases.id),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    index("authoring_usage_actor_created_idx").on(t.actorId, t.createdAt),
    index("authoring_usage_source_created_idx").on(t.sourceCanvasId, t.createdAt),
  ],
);

// Screenshot capture jobs (plan 004 / U2). ONE row per canvas (unique canvas_id):
// publishing upserts it to `pending` with the new version_id, coalescing any prior
// pending capture to the latest version (only the newest is worth a shot) and
// bounding the table to one row per canvas. An in-process worker claims the oldest
// claimable row (pending, OR a `running` row whose lease expired — restart-safe),
// captures, and marks it done/failed. Screenshot-specific by design (no job_type
// column) — a second job type means a new table, not reuse (focused-pipeline KTD).
// Structurally identical to schema.pg.ts; parity enforced by schema.test.ts (KTD-1).
export const screenshotJobs = sqliteTable(
  "screenshot_jobs",
  {
    id: c.text("id").primaryKey(),
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    versionId: c.text("version_id").notNull(),
    status: c.text("status").notNull().default("pending"), // pending | running | done | failed
    attempts: c.int("attempts").notNull().default(0),
    // In-progress lease: set when claimed, cleared on terminal/retry. A `running` row
    // whose lease is older than the worker's lease window is reclaimed (restart-safe).
    leasedAt: c.epochMs("leased_at"),
    lastError: c.text("last_error"),
    createdAt: c.epochMs("created_at").notNull(),
    updatedAt: c.epochMs("updated_at").notNull(),
  },
  (t) => [
    // One job per canvas — the coalesce upsert's conflict target.
    uniqueIndex("screenshot_jobs_canvas_uq").on(t.canvasId),
    // claim/reclaim scan: pending rows + running rows past their lease.
    index("screenshot_jobs_status_leased_idx").on(t.status, t.leasedAt),
    // failed-row sweep: WHERE status='failed' AND updated_at <= cutoff.
    index("screenshot_jobs_status_updated_idx").on(t.status, t.updatedAt),
    check(
      "screenshot_jobs_status_chk",
      sql`${t.status} in ('pending', 'running', 'done', 'failed')`,
    ),
  ],
);

// Teams (plan 003, Tenancy P2). Four additive tables — the `team` access value is
// already reserved in canvases_access_chk (P1/KTD6), so no CHECK migration here.

// Explicit org membership (P2/KTD1). In P1 membership was purely derived from the
// verified email domain; P2 materializes it as a row at login so it can be a join
// target. `source='domain'` is the ONLY source written in P2 (an invite/cross-domain
// flow is deferred to P4 — D8); `role` is a flat 'member' placeholder (KTD5).
export const orgMembers = sqliteTable(
  "org_members",
  {
    id: c.text("id").primaryKey(),
    orgId: c
      .text("org_id")
      .notNull()
      .references(() => orgs.id),
    userId: c
      .text("user_id")
      .notNull()
      .references(() => users.id),
    role: c.text("role").notNull().default("member"),
    source: c.text("source").notNull().default("domain"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("org_members_org_user_uq").on(t.orgId, t.userId),
    index("org_members_user_idx").on(t.userId),
  ],
);

// A members-only sharing group inside one org (P2/KTD3). Self-serve: `created_by`
// is the de-facto manager until P4 RBAC (KTD5). Unique (org_id, slug).
export const teams = sqliteTable(
  "teams",
  {
    id: c.text("id").primaryKey(),
    // Nullable (plan 003 phase 3): a NULL org_id marks a PERSONAL team (user-owned, no
    // org). The `team` access predicate widens to `org_id IS NULL OR org_id IN viewerOrgIds`
    // — personal teams grant by direct membership, org teams keep the live org re-join.
    orgId: c.text("org_id").references(() => orgs.id),
    name: c.text("name").notNull(),
    slug: c.text("slug").notNull(),
    createdBy: c
      .text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [uniqueIndex("teams_org_slug_uq").on(t.orgId, t.slug), index("teams_org_idx").on(t.orgId)],
);

// Membership of a team (P2/KTD3). A row is legitimate only while the user also holds
// a live org_members row for the team's org — re-checked at read (the `team` rung
// re-joins org_members) AND reconciled on domain removal (U2). `role` flat (KTD5).
export const teamMembers = sqliteTable(
  "team_members",
  {
    id: c.text("id").primaryKey(),
    teamId: c
      .text("team_id")
      .notNull()
      .references(() => teams.id),
    userId: c
      .text("user_id")
      .notNull()
      .references(() => users.id),
    role: c.text("role").notNull().default("member"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("team_members_team_user_uq").on(t.teamId, t.userId),
    index("team_members_user_idx").on(t.userId),
  ],
);

// Grants a canvas to a team (P2/KTD4): `access='team'` means "a member of any granted
// team". The grant is INDEPENDENT of the owner's continued team membership (the canvas
// was shared TO the team). Composite PK (canvas_id, team_id).
export const canvasTeams = sqliteTable(
  "canvas_teams",
  {
    canvasId: c
      .text("canvas_id")
      .notNull()
      .references(() => canvases.id),
    teamId: c
      .text("team_id")
      .notNull()
      .references(() => teams.id),
    // Team-grant role (editor-roles plan, KTD4): a 'viewer' row keeps the `team`-rung
    // semantics; an 'editor' row makes every live member an editor at any rung and is
    // never touched by rung changes. Unchecked text like `team_members.role`.
    role: c.text("role").notNull().default("viewer"),
    createdAt: c.epochMs("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.canvasId, t.teamId] }),
    index("canvas_teams_team_idx").on(t.teamId),
  ],
);

// Pending invitations (plan 003 phase 4 / U4). A grant recorded BEFORE the invitee has a
// `users` row: when that email first authenticates (verified by the IdP/proxy — never client
// input), the grant materializes (a `team_members` or `canvas_allowlist` row) and the row is
// stamped `consumed_at`. No app-owned credentials — auth stays delegated to the configured
// provider, so there is nothing to take over. `target_type` is polymorphic ('team' | 'canvas')
// so there is no FK on `target_id`; `invited_by` references the actor.
export const invitations = sqliteTable(
  "invitations",
  {
    id: c.text("id").primaryKey(),
    email: c.text("email").notNull(), // lowercased; the verified-login key
    targetType: c.text("target_type").notNull(), // 'team' | 'canvas'
    targetId: c.text("target_id").notNull(),
    role: c.text("role"), // team member role; null for a canvas grant
    invitedBy: c.text("invited_by").references(() => users.id),
    createdAt: c.epochMs("created_at").notNull(),
    consumedAt: c.epochMs("consumed_at"),
  },
  (t) => [
    index("invitations_email_idx").on(t.email),
    uniqueIndex("invitations_email_target_uq").on(t.email, t.targetType, t.targetId),
    index("invitations_invited_by_idx").on(t.invitedBy),
    check("invitations_target_type_chk", sql`${t.targetType} in ('team', 'canvas')`),
  ],
);
