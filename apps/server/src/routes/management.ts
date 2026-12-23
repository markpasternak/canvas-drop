import {
  accessModeOf,
  CANVAS_MAX_TAG_LENGTH,
  CANVAS_MAX_TAGS,
  type CapabilityGlobals,
  type Config,
  effectiveCapabilities,
  PolicyConflictError,
  parseRuntimePolicy,
  runtimePolicySchema,
  storedCapabilities,
  validateSlug,
} from "@canvas-drop/shared";
import type { Canvas, CanvasStatus, Manifest } from "@canvas-drop/shared/db";
import { isRestrictedRung, publicationState } from "@canvas-drop/shared/db";
import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AuditLog } from "../audit/audit-log.js";
import type { GuestService } from "../auth/guest.js";
import type { OrgMembershipResolver } from "../auth/org-membership.js";
import { grantSitePreview } from "../auth/preview-session.js";
import { generateApiKey, hashApiKey } from "../canvas/api-key.js";
import { assetResponse } from "../canvas/asset-response.js";
import { memberPrincipal, resolvePublicLinkEnabled } from "../canvas/authorization.js";
import { isCloneEligibleForMember } from "../canvas/clone-eligibility.js";
import type { CloneService } from "../canvas/clone-service.js";
import { rotateDeployKey } from "../canvas/deploy-key.js";
import { type ExplainDeps, explainAccess } from "../canvas/explain-access.js";
import type { LinkPreviewDefault } from "../canvas/link-preview.js";
import { linkPreviewChoice, linkPreviewInput } from "../canvas/link-preview.js";
import { liveManifest, manifestFiles, rootEntry } from "../canvas/manifest.js";
import { mimeFor } from "../canvas/mime.js";
import {
  classifyMutability,
  disabledError,
  ownerOnlyError,
  requireCanvasRole,
} from "../canvas/owner-guard.js";
import { OWNERSHIP_ERROR_STATUS, ownershipService } from "../canvas/ownership.js";
import { hashPasswordMutation } from "../canvas/password.js";
import {
  type AddPersonInput,
  PEOPLE_ERROR_STATUS,
  type PeopleError,
  peopleService,
} from "../canvas/people-service.js";
import { changePin, listPins, pinChange } from "../canvas/pins.js";
import {
  accessRoleSchema,
  listedRole,
  type ManagementRole,
  type MinRole,
  resolveManagementGrant,
} from "../canvas/role.js";
import { searchCanvases, searchShape } from "../canvas/search.js";
import { resolveSettingsUpdate } from "../canvas/settings-update.js";
import { listSharedCanvases } from "../canvas/shared-list.js";
import { resolveCreateSlug } from "../canvas/slug.js";
import {
  addCanvasAlias,
  removeCanvasAlias,
  renameCanvasSlug,
  type SlugChangeError,
} from "../canvas/slug-aliases.js";
import { canvasUrl } from "../canvas/url.js";
import { fetchCanvasUsage } from "../canvas/usage-stats.js";
import {
  resolveVersionCreators,
  VersionHistoryError,
  type VersionHistoryService,
} from "../canvas/version-history.js";
import { previewInfo, previewRoute, serveVersionPreview } from "../canvas/version-preview.js";
import type { ConnectionService } from "../connections/service.js";
import type { AiUsageRepository } from "../db/repositories/ai-usage.js";
import {
  type CanvasesRepository,
  CLEARED_PUBLICATION_FIELDS,
  POPULAR_WINDOW_MS,
} from "../db/repositories/canvases.js";
import type { DraftsRepository } from "../db/repositories/drafts.js";
import type { FilesRepository } from "../db/repositories/files.js";
import type { InvitationsRepository } from "../db/repositories/invitations.js";
import type { TeamsRepository } from "../db/repositories/teams.js";
import type { UsageEventsRepository } from "../db/repositories/usage-events.js";
import type { UsersRepository } from "../db/repositories/users.js";
import type { VersionsRepository } from "../db/repositories/versions.js";
import { isUniqueViolation, SLUG_UNIQUE } from "../db/unique-violation.js";
import { ArchiveBusy } from "../deploy/archive.js";
import type { DeployEngine } from "../deploy/engine.js";
import { DeployError } from "../deploy/errors.js";
import { type DeployEntry, fromPasteHtml } from "../deploy/ingest.js";
import { requireSameOrigin } from "../http/same-origin.js";
import { signedOutCard } from "../http/social-preview.js";
import type { AppEnv } from "../http/types.js";
import type { InviteService } from "../invites/service.js";
import type { RealtimeHub } from "../realtime/hub.js";
import { encodeRenditions, PREVIEW_UPLOAD_MAX_BYTES } from "../screenshots/capture.js";
import {
  applyPreviewSettings,
  clearCustomCover,
  keepScreenshotAsCover,
  uploadCover,
} from "../screenshots/custom-preview.js";
import {
  type PreviewHintDeps,
  previewVisible,
  resolvePreviewIds,
} from "../screenshots/preview-ids.js";
import type { StorageDriver } from "../storage/driver.js";
import { resolveTeamGrant } from "../teams/sharing.js";
import { resolveHomeOrg } from "../tenancy/home-org.js";
import { stagedPublishRequest } from "../upload/draft-import.js";
import type { UploadService } from "../upload/service.js";
import {
  blobBodyLimit,
  deployBodyLimit,
  deployErrorResponse,
  deployResponse,
  partBodyLimit,
  receivePart,
  UploadRefused,
  zipDeploy,
} from "./deploy-common.js";
export interface ManagementDeps extends PreviewHintDeps {
  allowedEmails?: ExplainDeps["allowedEmails"];
  linkPreviewDefault?: () => Promise<LinkPreviewDefault>;
  orgs?: ExplainDeps["orgs"];
  /** Teams store (plan 003 U4/U5) — the canvas→team grant flow on PATCH /:id/settings,
   *  the current-grants read on the owner canvas view, and Shared discovery. Optional:
   *  suites that don't exercise the team rung may omit it. */
  teams?: Pick<
    TeamsRepository,
    | "findById"
    | "findByIds"
    | "getMembers"
    | "listEditorTeamIds"
    | "isTeamMember"
    | "setCanvasTeams"
    | "listTeamIdsForCanvas"
    | "listCanvasTeamGrantsForUser"
    | "listCanvasGrantsForUserTeams"
    | "teamMatch"
    | "listCanvasTeamGrants"
    | "setCanvasTeamRole"
    | "removeCanvasTeam"
  >;
  config: Config;
  canvases: CanvasesRepository;
  users: UsersRepository;
  versions: VersionsRepository;
  drafts?: Pick<DraftsRepository, "getByCanvas">;
  clone: CloneService;
  audit: AuditLog;
  engine: DeployEngine;
  upload: UploadService;
  /** Shared archive/delete seam used by both dashboard HTTP and MCP. */
  versionHistory: VersionHistoryService;
  /** Blob store — backs the custom-preview upload (PUT/DELETE /:id/preview). */
  storage: StorageDriver;
  usage: UsageEventsRepository;
  files: FilesRepository;
  aiUsage: AiUsageRepository;
  /** Sanitized connection-grant inspection; production always wires this shared service. */
  connections?: Pick<ConnectionService, "listForCanvas">;
  /**
   * Realtime hub for revoke-drops-socket (D-RT-6). Optional — when present, access-
   * changing mutations (settings, capabilities, disable, delete, slug regen) drop
   * live sockets that lost access; a newly-set password drops gated non-owners.
   */
  hub?: RealtimeHub;
  /** Live org-membership resolver (editor-roles plan, KTD2/KTD7): transfer eligibility
   *  re-resolves the recipient's org set. Optional — absent ⇒ ∅ (fine under inert tenancy). */
  orgMembership?: OrgMembershipResolver;
  /** Legacy guest service. Kept only so revoking old access rows can revoke any
   *  retained guest sessions; new sharing never creates app-owned credentials. */
  guests?: GuestService;
  /**
   * Effective operator-global resolvers (admin DB override ?? env). Optional —
   * omitted in unit tests, which fall back to the boot `config` values. Used so
   * the `effective` capability state the dashboard reads reflects a runtime-set
   * AI key / realtime switch.
   */
  aiEnabled?: () => Promise<boolean>;
  realtimeEnabled?: () => Promise<boolean>;
  /** Effective instance-wide authoring switch (DB override ?? env). Omitted → config value. */
  authoringEnabled?: () => Promise<boolean>;
  /** Effective instance-wide public-link gate. Omitted in focused tests: defaults on. */
  publicLinksEnabled?: () => Promise<boolean>;
  /** The invite primitive (plan 003 U8) — the individual one-off canvas invite routes through
   *  it. Optional: suites that don't exercise the invite path may omit it. */
  invites?: InviteService;
  invitations?: Pick<
    InvitationsRepository,
    "listPendingForTarget" | "cancelPendingForTarget" | "findPendingForTarget" | "setPendingRole"
  >;
  // Screenshot preview hint (plan 004): `screenshotsEnabled` + `screenshots.doneCanvasIds`
  // come from PreviewHintDeps. Both optional — omitted in unit tests → `hasPreview` false.
}

const createSchema = z.object({
  title: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  // Optional owner-chosen slug (plan 004). Absent/empty → readable-random. Grammar +
  // reserved-word + uniqueness are enforced below; the cap matches the slug length limit.
  slug: z.string().max(63).optional(),
  // Backend-group master switch chosen at create time (plan 006). Off by default.
  backendEnabled: z.boolean().optional(),
  // Home tenant (plan 002 U4): null/absent = personal (default to the caller's org if
  // they have exactly one); a non-null value is validated against the caller's membership.
  orgId: z.string().nullable().optional(),
});

/** Capability flags and runtime audiences. Absent fields remain unchanged. */
const capabilitiesSchema = z.object({
  runtimePolicy: runtimePolicySchema.optional(),
  expectedRuntimePolicy: z.string().max(65536).nullable().optional(),
  aiAudience: z.enum(["editors", "viewers"]).optional(),
  connectionsAudience: z.enum(["editors", "viewers"]).optional(),
  authoringAudience: z.enum(["editors", "viewers"]).optional(),
  backendEnabled: z.boolean().optional(),
  kv: z.boolean().optional(),
  files: z.boolean().optional(),
  ai: z.boolean().optional(),
  realtime: z.boolean().optional(),
  authoring: z.boolean().optional(),
});

const settingsSchema = z.object({
  title: z.string().max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  // First-class access rung (D4). `public_link` is accepted here but rejected unless
  // the instance-wide switch is on and the owner's per-user capability has not been
  // revoked. `shared` remains a deprecated boolean alias (true→whole_org, false→private).
  access: z.enum(["private", "specific_people", "team", "whole_org", "public_link"]).optional(),
  discoverability: z.enum(["link_only", "listed"]).optional(),
  // Teams to grant when access='team' (plan 003 U4). Owner may grant only teams they
  // belong to in this canvas's org (validated server-side at grant time, KTD4).
  teamIds: z.array(z.string().min(1)).max(50).optional(),
  // Guest-AI opt-in (U9): off by default; cap is a per-canvas monthly USD ceiling.
  guestAiEnabled: z.boolean().optional(),
  guestAiCap: z.number().min(0).optional(),
  shared: z.boolean().optional(),
  sharedExpiresAt: z.number().int().positive().nullable().optional(),
  password: z.string().trim().min(1).nullable().optional(), // set (trimmed), or null to clear
  spaFallback: z.boolean().optional(),
  // Preview policy: auto (screenshot on publish) or off (generative cover). `custom`
  // is set only by uploading an image via PUT /:id/preview, never through settings.
  previewMode: z.enum(["auto", "off"]).optional(),
  linkPreview: linkPreviewInput.optional(),
  galleryListed: z.boolean().optional(),
  galleryTemplatable: z.boolean().optional(),
  tags: z.array(z.string().max(CANVAS_MAX_TAG_LENGTH)).max(CANVAS_MAX_TAGS).optional(),
});

/**
 * OWNER canvas view (never leaks `api_key_hash` / `password_hash`). Every
 * caller of this projection is gated by `managedCanvas` (owner-only) or
 * `requireAdmin`, so it carries the owner-facing `disabledReason` (§6.10.2 — "owner
 * sees why"). It is NOT a public/shared projection: any future non-owner-facing
 * view (gallery, shared link) must be a SEPARATE function that omits `disabledReason`
 * and other owner-only fields.
 */
function ownerCanvasView(
  config: Config,
  cv: Canvas,
  globals: CapabilityGlobals,
  hasPreview = false,
  /** The teams this canvas is granted to (plan 003 U5) — only meaningful (and only
   *  resolved) when `access === 'team'`. Empty on the list path (no per-row join);
   *  populated on the single-canvas view so the share picker can pre-check them. */
  teamIds: string[] = [],
  /** The owner's display identity + the CALLER's role on the canvas (editor-roles plan,
   *  KTD9/KTD14): the dashboard conditions owner-only controls on `role === "owner"` and
   *  marks edited rows "owned by <name> · editor". */
  identity?: { owner: { id: string; name: string; email: string } | null; role: ManagementRole },
) {
  return {
    id: cv.id,
    slug: cv.slug,
    // Whose canvas it is, and what the caller may do with it (editor-roles plan).
    ownerId: cv.ownerId,
    owner: identity?.owner ?? null,
    role: identity?.role ?? null,
    // A captured screenshot preview exists for this canvas (plan 004). Drives the
    // dashboard cover (real shot vs GenerativeCover) without a probe request. False
    // whenever the pipeline is off, so the dashboard behaves exactly like today.
    hasPreview,
    // Owner-chosen vs readable-random — drives the public+custom heads-up (plan 004).
    slugCustom: cv.slugCustom,
    url: canvasUrl(config, cv.slug),
    title: cv.title,
    description: cv.description,
    access: cv.access,
    // The effective audience — who else can open it beyond the people-and-teams list
    // (restricted access model): `private` and its legacy aliases read `restricted`.
    accessMode: accessModeOf(cv.access),
    discoverability: cv.discoverability,
    // The teams this canvas is shared with (plan 003 U5), at any rung — only resolved on
    // the single-canvas view; the list path leaves it [].
    teamIds,
    // Home tenant (plan 002): null = Personal, else the org id. The dashboard maps it to a
    // name via /api/me.orgs to show the scope badge + gate the org-only share controls.
    orgId: cv.orgId,
    // Back-compat boolean: open beyond the people-and-teams list (whole_org / public_link).
    shared: !isRestrictedRung(cv.access),
    guestAiEnabled: cv.guestAiEnabled,
    guestAiCap: cv.guestAiCap,
    sharedExpiresAt: cv.sharedExpiresAt,
    hasPassword: cv.passwordHash !== null,
    spaFallback: cv.spaFallback,
    // Preview policy (plan 004): auto = screenshot on publish, off = generative cover,
    // custom = owner-uploaded image (survives publishes). Drives the settings control.
    previewMode: cv.previewMode,
    linkPreview: linkPreviewChoice(cv),
    galleryListed: cv.galleryListed,
    galleryTemplatable: cv.galleryTemplatable,
    // tags is stored as JSON (Json | null); the API contract is string[] | null.
    tags: cv.tags as string[] | null,
    // Lineage (plan 002): the canvas this one was cloned from, for "Cloned from …".
    clonedFromCanvasId: cv.clonedFromCanvasId,
    // Capability model (plan 006): the master switch, the raw stored feature flags,
    // and the effective state after ANDing operator globals (so the dashboard can
    // explain a feature that's off because the operator disabled it).
    backendEnabled: cv.backendEnabled,
    aiAudience: cv.aiAudience,
    runtimePolicy: parseRuntimePolicy(cv.runtimePolicy),
    runtimePolicyRevision: cv.runtimePolicy,
    connectionsAudience: cv.connectionsAudience,
    authoringAudience: cv.authoringAudience,
    capabilities: storedCapabilities(cv),
    // Effective state ANDs in the operator globals — resolved per request so an
    // admin's DB override of the AI key / realtime switch is reflected here too.
    effective: effectiveCapabilities(cv, globals),
    status: cv.status,
    // Single derived lifecycle (Draft/Published/Archived/Disabled) the dashboard
    // renders as the Publication chip — one authoritative value, never stored.
    publicationState: publicationState(cv.status as CanvasStatus, cv.currentVersionId !== null),
    // Admin takedown reason (§6.10.2, M7). Owner-only surface — see the doc above.
    disabledReason: cv.disabledReason,
    currentVersionId: cv.currentVersionId,
    publicationToken: cv.publicationToken,
    // Denormalized view rollups (plan 004): lifetime deduped views + the last-viewed
    // stamp, both O(1) off the canvas row. The trending (recent-window) number used by
    // the list + the `popular` sort is added per-page as `recentViews` (list only).
    viewCount: cv.viewCount,
    lastViewedAt: cv.lastViewedAt,
    createdAt: cv.createdAt,
    updatedAt: cv.updatedAt,
  };
}

const CANVASES_PAGE_SIZE = 30;
const CANVASES_MAX_LIMIT = 100;

/** Coerce an optional query flag ("1"/"true" → true; absent/anything else → false). */
const boolFlag = z
  .string()
  .optional()
  .transform((v) => v === "1" || v === "true");

/**
 * Your-canvases browse query (plan 005). Mirrors the gallery schema: invalid or
 * absent values clamp to defaults rather than 400ing, so a junk param still
 * renders the owner's list. `undeployed` is the URL param for the never-deployed
 * filter (maps to the repo's `neverDeployed`); `sort` falls back to `updated`.
 */
const ownerListQuerySchema = z.object({
  q: z.string().trim().min(1).optional(),
  // Multi-tag any-match (2026-06-19): repeated `?tag=a&tag=b`, read off
  // `c.req.queries("tag")` into a string[] (URL-shareable). Each tag trimmed; empties
  // dropped. An empty list adds no tag filter — same semantics as the gallery.
  tag: z.array(z.string().trim().min(1)).optional(),
  // Access-rung filter (D4); `shared` stays as the legacy coarse boolean. `.catch`
  // (like the sibling fields) so a junk ?access= drops only this filter, not the whole set.
  access: z
    .enum(["private", "specific_people", "team", "whole_org", "public_link", "restricted"])
    .optional()
    .catch(undefined),
  shared: boolFlag,
  protected: boolFlag,
  listed: boolFlag,
  template: boolFlag,
  undeployed: boolFlag,
  // Lifecycle scope: the active set (default) or the archived set (Your-canvases
  // Active/Archived toggle). A junk value falls back to active.
  scope: z.enum(["active", "archived"]).catch("active"),
  // Owned-or-edited narrowing (editor-roles plan, R16): omit for both.
  role: z.enum(["owned", "edited"]).optional().catch(undefined),
  sort: z.enum(["updated", "created", "title", "popular"]).catch("updated"),
  limit: z.coerce.number().int().catch(CANVASES_PAGE_SIZE),
  offset: z.coerce.number().int().catch(0),
});

const sharedListQuerySchema = z.object({
  q: z
    .preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    )
    .catch(undefined),
  sort: z.enum(["updated", "title", "owner"]).catch("updated"),
  limit: z.coerce.number().int().catch(CANVASES_PAGE_SIZE),
  offset: z.coerce.number().int().catch(0),
});

/**
 * Canvas lifecycle management API (§11.3), mounted at `/api/canvases`. Owner (or
 * admin) authenticated via the foundation gateway; same-origin enforced on
 * mutating routes. Covers CRUD, settings, access/allowlist, capabilities,
 * deploy (paste/zip/folder), rollback, and lifecycle (archive/unarchive/unpublish).
 */
export function managementRoutes(deps: ManagementDeps) {
  const app = new Hono<AppEnv>();
  const sameOrigin = requireSameOrigin(deps.config);

  /** Resolve the operator globals for THIS request (admin DB override ?? env). */
  async function resolveGlobals(): Promise<CapabilityGlobals> {
    return {
      realtimeEnabled: deps.realtimeEnabled
        ? await deps.realtimeEnabled()
        : deps.config.realtimeEnabled,
      aiEnabled: deps.aiEnabled ? await deps.aiEnabled() : !!deps.config.ai.apiKey,
      authoringEnabled: deps.authoringEnabled
        ? await deps.authoringEnabled()
        : deps.config.authoring.enabled,
    };
  }
  /** Shared cosmetic preview-existence hint — gate + degrade live in one place
   *  ({@link resolvePreviewIds}); optional deps (omitted in unit tests) → no previews. */
  const previewIds = (canvasIds: string[]) => resolvePreviewIds(deps, canvasIds);

  /** The caller's org membership from the gateway (∅ for a member in no org). */
  const actorOrgIds = (c: Context<AppEnv>): Set<string> => c.get("orgIds") ?? new Set<string>();

  /** The caller's role on the `:id` canvas as the gate resolved it; the create / paste
   *  paths run no gate and the caller IS the owner. */
  const roleOf = (c: Context<AppEnv>): ManagementRole => c.get("canvasRole") ?? "owner";

  /** Serialize one canvas with the per-request effective globals, its owner, and the
   *  caller's role. */
  async function canvasView(cv: Canvas, role: ManagementRole) {
    const hasPreview = previewVisible(cv, await previewIds([cv.id]));
    // Resolve the canvas's team grants only here (the single-canvas view), at EVERY rung —
    // team grants live on the people-and-teams list and apply regardless of the rung
    // (restricted access model). The list path skips this join (teamIds stays []).
    const [teamIds, owner] = await Promise.all([
      deps.teams ? deps.teams.listTeamIdsForCanvas(cv.id) : [],
      deps.users.findById(cv.ownerId),
    ]);
    return {
      ...ownerCanvasView(deps.config, cv, await resolveGlobals(), hasPreview, teamIds, {
        owner: owner ? { id: owner.id, name: owner.name, email: owner.email } : null,
        role,
      }),
      publicLinkEnabled: await resolvePublicLinkEnabled(deps.canvases, cv, deps.publicLinksEnabled),
    };
  }

  /** The role resolver's deps (editor-roles plan, KTD1/KTD2): the live org predicate
   *  switches on whether an org is configured. */
  const roleDeps = { canvases: deps.canvases, tenancyActive: !!deps.config.org.name };

  /** Slug-change + alias service deps (plan 2026-10-30-1815), shared with MCP. */
  const slugAliasDeps = { canvases: deps.canvases, audit: deps.audit, hub: deps.hub };

  /** A canvas's aliases with their (redirecting) URLs, oldest first. */
  const aliasViews = async (canvasId: string) =>
    (await deps.canvases.listAliases(canvasId)).map((a) => ({
      slug: a.slug,
      url: canvasUrl(deps.config, a.slug),
      createdAt: a.createdAt,
    }));

  /** Map a slug-change refusal to its HTTP status: taken → 409, cap → 409, else 400. */
  const slugErrorResponse = (c: Context<AppEnv>, error: SlugChangeError) =>
    c.json({ error }, error === "invalid_slug" ? 400 : 409);

  /** Resolve the caller's management grant on `:id` (owner / editor), else null. */
  const grantFor = (c: Context<AppEnv>) => requireCanvasRole(c, roleDeps);

  /** Load a canvas the caller may MANAGE (owner or editor), else null → 404. The role
   *  gate for the management surface, shared with draft-api.ts so the two can't drift.
   *  A no-role caller — including a non-owner admin — is treated like any other member
   *  (404); cross-owner admin power is the admin routes only (list + disable/enable/
   *  restore/reassign). */
  const managedCanvas = async (c: Context<AppEnv>): Promise<Canvas | null> =>
    (await grantFor(c))?.canvas ?? null;

  /** Load a canvas the caller may MANAGE *and* may still mutate, else send the refusal.
   *  Returns the canvas, or a Response the handler must return as-is:
   *   - 404 (`{ error: "not_found" }`) when no role / missing / deleted (no existence leak)
   *   - 403 (`{ code: "OWNER_ONLY", … }`) when `min` is owner and the caller is an editor
   *   - 409 (`{ code: "DISABLED", … }`) when an admin has taken the canvas down (§12.0 #5).
   *  Check order is role → owner-only → disabled (KTD1). A disabled canvas is read-only:
   *  every MUTATION goes through this, while reads keep using `managedCanvas` so the
   *  canvas + takedown reason stay visible. */
  const mutableCanvas = async (
    c: Context<AppEnv>,
    min: MinRole = "editor",
  ): Promise<Canvas | Response> => {
    const outcome = classifyMutability(await grantFor(c), min);
    switch (outcome.kind) {
      case "not-found":
        return c.json({ error: "not_found" }, 404);
      case "owner-only":
        return c.json(ownerOnlyError(), 403);
      case "disabled":
        return c.json(disabledError(outcome.canvas), 409);
      case "ok":
        return outcome.canvas;
    }
  };

  /** Fire-and-forget realtime revalidation with a LOGGED swallow — a persistent
   *  hub failure (stale sockets after a settings change) is now observable. */
  const revalidate = async (c: Context<AppEnv>, canvasId: string) => {
    if (!deps.hub) return;
    await deps.hub
      .revalidateCanvas(canvasId)
      .catch((err) => c.get("log")?.warn({ err, canvasId }, "hub: revalidateCanvas failed"));
  };
  /** Guest-grant revocation with a LOGGED swallow at ERROR level — a silent
   *  failure means guests keep access after archive/delete/unpublish. */
  const revokeGuests = async (c: Context<AppEnv>, canvasId: string) => {
    if (!deps.guests) return;
    await deps.guests
      .revokeAllForCanvas(canvasId)
      .catch((err) => c.get("log")?.error({ err, canvasId }, "guests: revokeAllForCanvas failed"));
  };

  /** 409 body for deploy/rollback on a non-active (archived/disabled) canvas.
   *  Publishing to a canvas whose public URL 404s is incoherent — make the caller
   *  bring it back first. Settings/regenerate/delete stay allowed while archived. */
  const NOT_ACTIVE = {
    code: "NOT_ACTIVE",
    message: "Unarchive this canvas before deploying or changing its live version.",
  } as const;

  // Create → slug + API key (shown once).
  app.post("/", sameOrigin, async (c) => {
    const body = createSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    const user = c.get("user");
    // Home tenant (plan 002 U4): validate any requested org against the caller's
    // server-resolved membership; default to their org when they have exactly one.
    const home = resolveHomeOrg(body.data.orgId, c.get("orgIds") ?? new Set<string>());
    if ("error" in home) return c.json({ error: home.error }, 403);
    const resolved = await resolveCreateSlug(body.data.slug, (s) =>
      deps.canvases.slugTaken(s, { ownerId: user.id }),
    );
    if ("error" in resolved) {
      return c.json({ error: resolved.error }, resolved.error === "slug_taken" ? 409 : 400);
    }
    const apiKey = generateApiKey();
    let cv: Canvas;
    try {
      cv = await deps.canvases.create({
        ownerId: user.id,
        slug: resolved.slug,
        slugCustom: resolved.custom,
        apiKeyHash: hashApiKey(apiKey),
        title: body.data.title,
        description: body.data.description,
        orgId: home.orgId,
        backendEnabled: body.data.backendEnabled,
      });
    } catch (err) {
      // A custom slug racing another insert loses against `canvases_slug_uq` (KTD7).
      if (resolved.custom && isUniqueViolation(err, SLUG_UNIQUE)) {
        return c.json({ error: "slug_taken" }, 409);
      }
      throw err;
    }
    deps.audit.recordAudit({ action: "canvas_create", actorId: user.id, targetId: cv.id });
    // apiKey is returned ONCE and never again.
    return c.json({ ...(await canvasView(cv, roleOf(c))), apiKey }, 201);
  });

  // Clone → a new canvas owned by the caller, seeded from an existing one (plan 002).
  // An owner/editor may clone any ACTIVE canvas they manage. Other signed-in members
  // may clone a gallery template or a published, active, unprotected canvas reached
  // through a durable direct/team viewer grant. Eligibility is re-derived server-side
  // from the row (never the client); a non-eligible source 404s opaquely so its
  // existence isn't revealed (§12.2). The clone gets its OWN fresh deploy key,
  // but unlike create we do NOT return the plaintext here — a clone's key is revealed
  // on demand via Settings → Regenerate key, so an unused secret never transits the
  // wire (plan 002 decision).
  app.post("/:id/clone", sameOrigin, async (c) => {
    const id = c.req.param("id");
    const user = c.get("user");
    const source = await deps.canvases.findById(id);
    if (!source || source.status === "deleted") return c.json({ error: "not_found" }, 404);

    const orgIds = c.get("orgIds") ?? new Set<string>();
    const eligible = await isCloneEligibleForMember(
      source,
      memberPrincipal(user, orgIds),
      {
        canvases: deps.canvases,
        teams: deps.teams,
        publicLinksEnabled: deps.publicLinksEnabled,
        tenancyActive: !!deps.config.org.name,
      },
      Date.now(),
    );
    if (!eligible) return c.json({ error: "not_found" }, 404);

    const { canvas } = await deps.clone.clone(source, user.id);
    deps.audit.recordAudit({
      action: "canvas_clone",
      actorId: user.id,
      targetId: canvas.id,
      meta: { from: source.id },
    });
    return c.json(await canvasView(canvas, roleOf(c)), 201);
  });

  /** Enrich a canvas list with each canvas's last-deploy summary in one batched
   *  version lookup (no N+1). Shared by the active list and the archived list.
   *  `recentSinceMs` is the trending-window floor for the per-row `recentViews`
   *  number — one batched `recentViewCounts` over the page (same window the
   *  `popular` sort ranks by), so the displayed count matches the sort order.
   *  `precomputedViews` lets the `popular` path hand back the counts it already
   *  ranked by, so that sort never aggregates `usage_events` twice (plan 004). */
  async function withLastDeploy(
    list: Canvas[],
    actorId: string,
    recentSinceMs: number,
    precomputedViews?: Map<string, number>,
  ) {
    const currentIds = list
      .map((cv) => cv.currentVersionId)
      .filter((id): id is string => id !== null);
    const byId = new Map((await deps.versions.findByIds(currentIds)).map((v) => [v.id, v]));
    // Globals are request-global (not per-canvas) — resolve once, reuse for the row.
    const globals = await resolveGlobals();
    // Batched lookups for the whole page (no N+1): preview hints + recent view counts +
    // the owners' display identity (edited rows show "owned by …", KTD9).
    // The popular sort already computed the page's counts, so reuse them there.
    const [previews, recentViews, owners] = await Promise.all([
      previewIds(list.map((cv) => cv.id)),
      precomputedViews ??
        deps.usage.recentViewCounts(
          list.map((cv) => cv.id),
          recentSinceMs,
        ),
      deps.users.findByIds([...new Set(list.map((cv) => cv.ownerId))]),
    ]);
    // Only the three fixed, non-custom local starter slugs qualify. Normal
    // generated slugs end in 13 random characters. An edit bumps the draft
    // stamp even before a publish changes the canvas timestamp.
    const starters = new Set<string>();
    if (deps.config.auth.mode === "dev" && deps.drafts) {
      for (const cv of list) {
        if (
          cv.slugCustom ||
          !cv.currentVersionId ||
          cv.createdAt !== cv.updatedAt ||
          !Array.isArray(cv.tags) ||
          !cv.tags.includes("example") ||
          ![
            "pricing-calculator-example",
            "service-status-example",
            "kpi-scorecard-example",
          ].includes(cv.slug) ||
          byId.get(cv.currentVersionId)?.number !== 1
        )
          continue;
        const draft = await deps.drafts.getByCanvas(cv.id);
        if (!draft || draft.updatedAt === draft.createdAt) starters.add(cv.id);
      }
    }
    const ownerById = new Map(owners.map((u) => [u.id, u]));
    return list.map((cv) => {
      const v = cv.currentVersionId ? byId.get(cv.currentVersionId) : undefined;
      const owner = ownerById.get(cv.ownerId);
      return {
        ...ownerCanvasView(deps.config, cv, globals, previewVisible(cv, previews), [], {
          owner: owner ? { id: owner.id, name: owner.name, email: owner.email } : null,
          role: listedRole(cv, actorId),
        }),
        ...(starters.has(cv.id) ? { starterExample: true } : {}),
        // Trending views over the recent window (0 when the canvas has none).
        recentViews: recentViews.get(cv.id) ?? 0,
        lastDeploy: v
          ? {
              version: v.number,
              createdAt: v.createdAt,
              fileCount: v.fileCount,
              totalBytes: v.totalBytes,
            }
          : null,
      };
    });
  }

  // List the caller's own canvases — active by default, or the archived set when
  // `scope=archived` (the Your-canvases Active/Archived toggle, replacing the old
  // standalone /archived view). Server-side filter/search/sort + offset pagination
  // (plan 005): a malformed query falls back to all-defaults so the list never 400s,
  // and every param ANDs onto the owner-scope base in the repo — it can only shrink
  // the caller's own set.
  app.get("/", async (c) => {
    // `c.req.query()` flattens repeated params; read `tag` via `queries("tag")` so
    // `?tag=a&tag=b` round-trips as an array (multi-tag any-match). Cap at 20: a canvas
    // carries at most 20 tags, so extra selections add cost, not matches.
    const tags = c.req.queries("tag")?.slice(0, CANVAS_MAX_TAGS);
    const parsed = ownerListQuerySchema.safeParse({
      ...c.req.query(),
      tag: tags && tags.length > 0 ? tags : undefined,
    });
    const data = parsed.success
      ? parsed.data
      : {
          q: undefined,
          tag: undefined,
          access: undefined,
          shared: false,
          protected: false,
          listed: false,
          template: false,
          undeployed: false,
          scope: "active" as const,
          role: undefined,
          sort: "updated" as const,
          limit: CANVASES_PAGE_SIZE,
          offset: 0,
        };
    const limit = Math.min(Math.max(data.limit, 1), CANVASES_MAX_LIMIT);
    const offset = Math.max(data.offset, 0);

    const userId = c.get("user").id;
    // The live org predicate for the edited arm (editor-roles plan, KTD2/KTD9).
    const scope = { tenancyActive: !!deps.config.org.name, viewerOrgIds: actorOrgIds(c) };
    // One trending-window floor reused for BOTH the `popular` ranking and the per-row
    // `recentViews` number, so the order and the displayed counts can't disagree.
    const recentSinceMs = Date.now() - POPULAR_WINDOW_MS;
    // The filtered page and the (filter-independent) inventory summary have no data
    // dependency — run them concurrently rather than serially.
    const [{ items, total, recentViews }, summary] = await Promise.all([
      deps.canvases.listForActorFiltered({
        actorId: userId,
        scope,
        role: data.role,
        q: data.q,
        tag: data.tag,
        access: data.access,
        shared: data.shared,
        protected: data.protected,
        listed: data.listed,
        template: data.template,
        neverDeployed: data.undeployed,
        archived: data.scope === "archived",
        sort: data.sort,
        popularSinceMs: recentSinceMs,
        limit,
        offset,
      }),
      deps.canvases.actorSummary(userId, scope),
    ]);
    const canvases = await withLastDeploy(items, userId, recentSinceMs, recentViews);
    return c.json({ canvases, total, limit, offset, summary });
  });

  // Slug availability for live UX (plan 004 U4). MUST be registered BEFORE `/:id` or
  // Hono captures it as `id="slug-available"`. No `sameOrigin` — it's a read GET, like
  // its siblings (that guard is for mutating routes). Authenticated via the gateway.
  // The body carries ONLY { available, reason? } — no canvas fields leak (§12.2). The
  // existence check is status-unaware so it agrees with the unconditional unique index.
  app.get("/slug-available", async (c) => {
    const raw = (c.req.query("slug") ?? "").trim();
    const check = validateSlug(raw);
    if (!check.ok) return c.json({ available: false, reason: check.reason });
    // Advisory for the dashboard's create, rename and alias fields: a slug the signed-in
    // user released, or (`canvasId`) the canvas being renamed released, is theirs to take
    // back. The id only widens the answer to that canvas's own released names, and the
    // rename itself re-checks with the server-resolved canvas.
    const canvasId = c.req.query("canvasId") || undefined;
    const taken = await deps.canvases.slugTaken(raw, { ownerId: c.get("user").id, canvasId });
    return c.json(taken ? { available: false, reason: "taken" } : { available: true });
  });

  // Owner tag vocabulary for the Your-canvases TagFilter (plan 2026-06-19). Symmetric
  // to the gallery's `/api/gallery/facets`: returns the owner's distinct tags across
  // ALL their non-deleted canvases, so the filter offers the complete vocabulary
  // instead of just the tags on the loaded page. Static path segment, so registered
  // BEFORE `/:id` (Hono would otherwise capture it as `:id="tags"`). Read GET, no
  // sameOrigin (that guards mutations); authenticated via the gateway. Owner-scoped in
  // the repo — only the caller's own tags, never another owner's (§12).
  app.get("/tags", async (c) => {
    // Owned-or-edited vocabulary (editor-roles plan, KTD9).
    const tags = await deps.canvases.listActorTagFacets(c.get("user").id, {
      tenancyActive: !!deps.config.org.name,
      viewerOrgIds: actorOrgIds(c),
    });
    return c.json({ tags });
  });

  // Owner-scoped slug → id resolution (rebrand U17). When the owner pastes a canvas's
  // cosmetic slug URL (`/canvases/<slug>`) the dashboard resolves it here, then
  // redirects to the canonical id route. Static path segment, so it's registered
  // before `/:id` (Hono captures it as `:id="by-slug"` otherwise). Returns ONLY the
  // opaque id, and ONLY when the caller owns that slug — a non-owned/unknown slug
  // 404s with no existence leak (§12.0 owner-scope, same posture as `/:id`).
  app.get("/by-slug/:slug", async (c) => {
    const slug = c.req.param("slug");
    if (!slug) return c.json({ error: "not_found" }, 404);
    // Owner OR editor (editor-roles plan, KTD9): edited canvases resolve like owned ones.
    const grant = await resolveManagementGrant(
      await deps.canvases.findBySlug(slug),
      memberPrincipal(c.get("user"), c.get("orgIds") ?? new Set<string>()),
      roleDeps,
    );
    if (!grant) return c.json({ error: "not_found" }, 404);
    return c.json({ id: grant.canvas.id });
  });

  const pinScope = (c: Context<AppEnv>) => ({
    viewerId: c.get("user").id,
    viewerOrgIds: c.get("orgIds") ?? new Set<string>(),
    tenancyActive: !!deps.config.org.name,
  });
  app.get("/pins", async (c) => {
    c.header("Cache-Control", "private, no-store");
    return c.json({ accountId: c.get("user").id, ...(await listPins(deps, pinScope(c))) });
  });
  app.post("/pins", sameOrigin, async (c) => {
    c.header("Cache-Control", "private, no-store");
    const q = pinChange
      .extend({ accountId: z.string().optional() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!q.success) return c.json({ error: "invalid_pin" }, 400);
    if (q.data.accountId && q.data.accountId !== c.get("user").id)
      return c.json({ error: "account_changed" }, 409);
    const result = await changePin(deps, pinScope(c), q.data);
    if (result === "changed") return c.json({ error: "pin_order_changed" }, 409);
    return result
      ? c.json({ accountId: c.get("user").id, ...result })
      : c.json({ error: "not_found" }, 404);
  });
  app.get("/search", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const q = z.object(searchShape).safeParse({
      q: c.req.query("q"),
      limit: c.req.query("limit") ? Number(c.req.query("limit")) : undefined,
      offset: c.req.query("offset") ? Number(c.req.query("offset")) : undefined,
    });
    if (!q.success) return c.json({ error: "invalid_search" }, 400);
    return c.json(
      await searchCanvases(
        deps,
        {
          viewerId: c.get("user").id,
          viewerOrgIds: c.get("orgIds") ?? new Set<string>(),
          tenancyActive: !!deps.config.org.name,
        },
        q.data,
      ),
    );
  });
  async function sharedCanvasesResponse(c: Context<AppEnv>) {
    const user = c.get("user");
    const orgIds = c.get("orgIds") ?? new Set<string>();
    const parsed = sharedListQuerySchema.safeParse(c.req.query());
    const data = parsed.success
      ? parsed.data
      : {
          q: undefined,
          sort: "updated" as const,
          limit: CANVASES_PAGE_SIZE,
          offset: 0,
        };
    const limit = Math.min(Math.max(data.limit, 1), CANVASES_MAX_LIMIT);
    const offset = Math.max(data.offset, 0);
    if (!deps.teams) return c.json({ canvases: [], total: 0, limit, offset });
    const shared = await listSharedCanvases(
      { teams: deps.teams, canvases: deps.canvases, users: deps.users },
      {
        viewerId: user.id,
        viewerOrgIds: orgIds,
        tenancyActive: !!deps.config.org.name,
        now: Date.now(),
        q: data.q,
        sort: data.sort,
        limit,
        offset,
      },
    );
    const previews = await previewIds(shared.items.map((s) => s.canvas.id));
    return c.json({
      canvases: shared.items.map(({ canvas: cv, owner, access }) => ({
        id: cv.id,
        slug: cv.slug,
        url: canvasUrl(deps.config, cv.slug),
        title: cv.title,
        description: cv.description,
        tags: Array.isArray(cv.tags) ? cv.tags : [],
        access,
        hasPassword: cv.passwordHash !== null,
        hasPreview: previewVisible(cv, previews),
        owner,
        createdAt: cv.createdAt,
        updatedAt: cv.updatedAt,
      })),
      total: shared.total,
      limit,
      offset,
    });
  }

  // Shared with me: non-owned canvases discoverable to the caller by direct grant,
  // listed team grant, or listed whole-org share. Static segment, so it is registered
  // before `/:id` (else Hono captures it as an id). Display-only projection — never
  // leaks owner email / secrets.
  app.get("/shared", sharedCanvasesResponse);

  app.get("/:id", async (c) => {
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    return c.json(await canvasView(cv, roleOf(c)));
  });

  if (deps.connections) {
    app.get("/:id/connections", async (c) => {
      const cv = await managedCanvas(c);
      if (!cv) return c.json({ error: "not_found" }, 404);
      return c.json({ connections: await deps.connections?.listForCanvas(cv.id) });
    });
  }

  // Owner usage stats (D24): KV op count + file storage (M6) + AI tokens/cost and
  // realtime connect count (M9), derived from usage_events + files + ai_usage.
  // Owner-only (managedCanvas), dashboard-session gated — NOT the runtime router.
  // Realtime is ephemeral, so "peak concurrent connections" isn't derivable; we
  // surface the connect count (rt_connect events) instead.
  app.get("/:id/usage", async (c) => {
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    return c.json(await fetchCanvasUsage(deps, cv.id));
  });

  app.patch("/:id/settings", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const body = settingsSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    // The share/gallery preconditions + persisted-patch shaping live in the shared
    // resolver (also used by the MCP update_canvas tool), so the two can't diverge.
    const resolution = resolveSettingsUpdate(cv, body.data, {
      publicLinksEnabled: await (deps.publicLinksEnabled?.() ?? Promise.resolve(true)),
      // The public-link entitlement follows the OWNER's account, whoever acts (KD7/R10).
      ownerCanPublishPublic: await deps.canvases.isOwnerPublishEnabled(cv.ownerId),
      actorIsOwner: c.get("canvasRole") === "owner",
      publicEdgeCacheTtlSec: deps.config.serving.publicEdgeCacheTtlSec,
      now: Date.now(),
      tenancyActive: !!deps.config.org.name,
    });
    if (!resolution.ok) {
      return c.json({ code: resolution.code, message: resolution.message }, resolution.status);
    }
    const { patch, password, targetAccess, warning } = resolution;

    // Legacy `teamIds` (plan 003 U4/U5): when sent, replace the VIEWER-role team grants
    // through the shared resolver (also used by MCP update_canvas), which validates
    // owner-team membership (KTD4) and refuses an empty set. Team grants live on the
    // people-and-teams list and apply at every rung (restricted access model), so a rung
    // change never clears them. Resolved before mutating, then committed with the canvas
    // row; `teamGranted` drives the audit for a grant-only change (no rung change).
    let teamGranted = false;
    let viewerTeamIds: string[] | undefined;
    if (deps.teams) {
      const grant = await resolveTeamGrant(deps.teams, c.get("user").id, {
        canvasOrgId: cv.orgId,
        currentAccess: cv.access,
        targetAccess,
        teamIds: body.data.teamIds,
      });
      if (grant.kind === "error") {
        const status = grant.code === "TEAM_REQUIRED" ? 409 : 403;
        const message =
          grant.code === "TEAM_REQUIRED"
            ? "Pick at least one team to share with."
            : "You can only share with teams you belong to in this org.";
        return c.json({ code: grant.code, message }, status);
      }
      if (grant.kind === "write") {
        viewerTeamIds = grant.teamIds;
        teamGranted = true;
      }
    }

    const passwordHash = await hashPasswordMutation(password);
    const { canvas: updated, recapture } = await applyPreviewSettings(
      deps,
      cv.id,
      patch.previewMode,
      async () => {
        if (
          password === undefined &&
          Object.keys(patch).length === 0 &&
          viewerTeamIds === undefined
        )
          return cv;
        return (await deps.canvases.updateSettingsAtomic(cv.id, patch, {
          passwordHash,
          viewerTeamIds,
        })) as Canvas;
      },
    );
    if (password !== undefined) {
      deps.audit.recordAudit({
        action: "password_change",
        actorId: c.get("user").id,
        targetId: cv.id,
        meta: { cleared: password === null },
      });
    }
    if (recapture) await deps.engine.recapture(updated);
    const discoverabilityChanged =
      patch.discoverability !== undefined && patch.discoverability !== cv.discoverability;
    // The link-preview opt-in decides what a gated canvas reveals to link unfurlers.
    const linkPreviewChanged =
      patch.linkPreview !== undefined && patch.linkPreview !== linkPreviewChoice(cv);
    // Audit a rung change, discoverability change, OR a grant-only change to the team set
    // (no rung change) — all change who can find/open the share surface.
    if (targetAccess !== undefined || discoverabilityChanged || teamGranted || linkPreviewChanged) {
      deps.audit.recordAudit({
        action: "share_change",
        actorId: c.get("user").id,
        targetId: cv.id,
        meta: {
          access: targetAccess ?? cv.access,
          ...(discoverabilityChanged ? { discoverability: patch.discoverability } : {}),
          ...(teamGranted ? { teamsChanged: true } : {}),
          ...(linkPreviewChanged ? { linkPreview: patch.linkPreview } : {}),
        },
      });
    }
    // Revoke-drops-socket (D-RT-6): un-share / new-expiry drop sockets that lost
    // access; a newly-set password drops gated non-owners (no re-verified grant).
    if (deps.hub) {
      await deps.hub
        .revalidateCanvas(cv.id)
        .catch((err) =>
          c.get("log")?.warn({ err, canvasId: cv.id }, "hub: revalidateCanvas failed"),
        );
      if (typeof password === "string")
        await deps.hub
          .dropGatedNonOwners(cv.id)
          .catch((err) =>
            c.get("log")?.warn({ err, canvasId: cv.id }, "hub: dropGatedNonOwners failed"),
          );
    }
    const view = await canvasView(updated, roleOf(c));
    return c.json(warning ? { ...view, warning } : view);
  });

  // --- People list: people, pending invitees, and teams, each with a role ----------
  // (editor-roles plan U4/U5, KTD5). One Add person model: existing users are granted
  // now; new admissible emails are pending. Every mutation wraps the shared people
  // service the MCP tools also wrap.

  const people = peopleService({
    versions: deps.versions,
    canvases: deps.canvases,
    users: deps.users,
    invitations: deps.invitations,
    teams: deps.teams,
    invites: deps.invites,
    guests: deps.guests,
    audit: deps.audit,
    hub: deps.hub,
  });

  /** The acting user for a people-list change — identity from the gateway, role from the
   *  gate that admitted this request (`canvasRole`). */
  const peopleActor = (c: Context<AppEnv>) => {
    const u = c.get("user");
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      isAdmin: u.isAdmin,
      role: c.get("canvasRole") ?? ("editor" as const),
    };
  };

  const peopleFailure = (c: Context<AppEnv>, err: PeopleError) =>
    err.code === "NOT_FOUND"
      ? c.json({ error: "not_found" }, 404)
      : c.json({ code: err.code, message: err.message }, PEOPLE_ERROR_STATUS[err.code]);

  app.get("/:id/link-card", async (c) => {
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    c.header("Cache-Control", "private, no-store");
    return c.json(await signedOutCard(cv, deps));
  });
  app.get("/:id/allowlist/explain", async (c) => {
    const canvas = await managedCanvas(c);
    if (!canvas) return c.json({ error: "not_found" }, 404);
    const actor = {
      id: c.get("user").id,
      isAdmin: c.get("user").isAdmin,
      orgIds: c.get("orgIds") ?? new Set<string>(),
      tenancyActive: !!deps.config.org.name,
    };
    const result = await explainAccess(
      deps,
      canvas,
      await people.list(canvas),
      actor,
      c.req.query("entryId") ?? "",
      c.req.query("memberId"),
    );
    c.header("Cache-Control", "private, no-store");
    return result ? c.json(result) : c.json({ error: "not_found" }, 404);
  });

  /** The unified people list (owner, people, pending invitees, teams — with roles). */
  app.get("/:id/allowlist", async (c) => {
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    // The owner also gets the transfer-candidate projection (review #7): effective editors
    // including the people behind editor teams. Owner-only information — editors don't
    // see it (they can't transfer).
    const entries = await people.list(cv);
    if (roleOf(c) !== "owner") return c.json({ entries });
    return c.json({ entries, transferCandidates: await ownership.transferCandidates(cv) });
  });

  // Normalize at the boundary (trim + lowercase) so allowlist/invite dedup on the
  // unique (canvas_id, email) index is case-insensitive and member matching is
  // consistent — "Alice@x.com" and "alice@x.com" are one principal.
  const emailField = z
    .string()
    .email()
    .transform((e) => e.trim().toLowerCase());
  const allowlistAddSchema = z
    .object({
      email: emailField.optional(),
      file: z.string().min(1).optional(),
      teamId: z.string().min(1).optional(),
      role: accessRoleSchema.optional(),
      notify: z.boolean().optional(),
    })
    .refine((v) => (v.email ? 1 : 0) + (v.teamId ? 1 : 0) === 1, {
      message: "exactly one of email or teamId",
    });
  const inviteSchema = z.object({
    email: emailField,
    role: accessRoleSchema.optional(),
    notify: z.boolean().optional(),
  });
  const roleSchema = z.object({ role: accessRoleSchema, notify: z.boolean().optional() });

  function addPersonFailure(c: Context<AppEnv>, status: string) {
    if (status === "policy_blocked") {
      return c.json(
        { code: "NOT_PERMITTED", message: "That email can't be added from here." },
        403,
      );
    }
    if (status === "auth_admission_required") {
      return c.json(
        {
          code: "AUTH_ADMISSION_REQUIRED",
          message: "That email must be admitted by the configured identity provider first.",
        },
        403,
      );
    }
    if (status === "blocked") {
      return c.json({ code: "BLOCKED", message: "That account is blocked." }, 403);
    }
    if (status === "rate_limited") {
      return c.json({ code: "RATE_LIMITED", message: "Too many invites — try again later." }, 429);
    }
    return null;
  }

  async function addPerson(c: Context<AppEnv>, cv: Canvas, input: AddPersonInput) {
    const r = await people.addPerson(cv, peopleActor(c), input);
    if (!r.ok) return peopleFailure(c, r);
    const failure = addPersonFailure(c, r.result.status);
    if (failure) return failure;
    return c.json({
      ok: true,
      status: r.result.status,
      emailDelivery: r.result.emailDelivery,
      role: r.role,
    });
  }

  /** Add a person (existing user → granted now; admissible new email → pending) or a
   *  team, each with an optional role (default viewer). */
  app.post("/:id/allowlist", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const body = allowlistAddSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    if (body.data.teamId) {
      if (body.data.file) return c.json({ error: "invalid_body" }, 400);
      const r = await people.addTeam(cv, peopleActor(c), {
        teamId: body.data.teamId,
        role: body.data.role,
        notify: body.data.notify,
      });
      if (!r.ok) return peopleFailure(c, r);
      return c.json(r);
    }
    return addPerson(c, cv, {
      email: body.data.email as string,
      role: body.data.role,
      mode: "add",
      file: body.data.file,
      notify: body.data.notify,
    });
  });

  /** Individual one-canvas access (notify=false skips both emails): routes through the
   *  auth-delegated Add person primitive. An existing user is granted + emailed (per
   *  `notifyOnCanvasInvite`); a brand-new email becomes pending access that materializes
   *  on their first verified login (no app-owned credential), with the individual access
   *  email. KTD5-gated + rate-limited (a self-serve owner can't permit a new
   *  external email unless the toggle is on). */
  app.post("/:id/invite", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const body = inviteSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    return addPerson(c, cv, { ...body.data, mode: "invite" });
  });

  /** Change an entry's role (editor-roles plan, R8). The `owner` entry is owner-only
   *  (403 OWNER_ONLY) for everyone; a guest is never an editor (400 GUEST_VIEWER_ONLY). */
  app.patch("/:id/allowlist/:entryId", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const body = roleSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    const r = await people.setRole(
      cv,
      peopleActor(c),
      c.req.param("entryId"),
      body.data.role,
      body.data.notify,
    );
    if (!r.ok) return peopleFailure(c, r);
    return c.json(r);
  });

  /** Remove an entry (person, pending invitee, legacy guest, or team grant); revoke a
   *  guest's invite + sessions, and drop any live sockets it no longer permits. */
  app.delete("/:id/allowlist/:entryId", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const r = await people.remove(cv, peopleActor(c), c.req.param("entryId"));
    if (!r.ok) return peopleFailure(c, r);
    return c.json({ ok: true });
  });

  // --- Ownership transfer (editor-roles plan U7, R12/R13) — owner-only ---------------
  const ownership = ownershipService({
    canvases: deps.canvases,
    users: deps.users,
    teams: deps.teams,
    orgMembership: deps.orgMembership,
    tenancyActive: !!deps.config.org.name,
    audit: deps.audit,
    hub: deps.hub,
    notify: deps.invites,
  });
  const transferSchema = z.object({
    // A user id, never an email (KTD7): the recipient must already be an editor.
    toUserId: z
      .string()
      .min(1)
      .refine((v) => !v.includes("@"), "toUserId is a user id, not an email"),
  });

  /** Transfer ownership to an existing editor (instant; the caller becomes an editor).
   *  Owner-only (an editor reads 403 OWNER_ONLY); takes a user id, never an email. */
  app.post("/:id/transfer", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c, "owner");
    if (cv instanceof Response) return cv;
    const body = transferSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    const user = c.get("user");
    const r = await ownership.transfer(cv, { id: user.id, name: user.name }, body.data.toUserId);
    if (!r.ok) return c.json({ code: r.code, message: r.message }, OWNERSHIP_ERROR_STATUS[r.code]);
    return c.json({
      ok: true,
      canvas: await canvasView(r.canvas, "editor"),
      previousOwnerEditor: r.previousOwnerEditor,
      publicLinkReverted: r.publicLinkReverted,
    });
  });

  app.patch("/:id/capabilities", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const body = capabilitiesSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    const patch = body.data;
    if (Object.keys(patch).length === 0) return c.json(await canvasView(cv, roleOf(c)));
    let updated: Canvas;
    try {
      updated = await deps.canvases.updateCapabilities(cv.id, patch);
    } catch (error) {
      if (error instanceof PolicyConflictError)
        return c.json({ code: error.code, message: error.message }, 409);
      throw error;
    }
    deps.audit.recordAudit({
      action: "capabilities_update",
      actorId: c.get("user").id,
      targetId: cv.id,
      meta: { changed: Object.keys(patch) },
    });
    // Turning realtime (or the backend group) off must drop live sockets — the
    // heartbeat would too, but this makes it instant (D-RT-6).
    await revalidate(c, cv.id);
    return c.json(await canvasView(updated, roleOf(c)));
  });

  app.post("/:id/regenerate-slug", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    // Optional custom slug (plan 004): absent/empty → random (existing behavior). One of
    // the canvas's aliases → promote it; `keepOldAsAlias` keeps the old URL redirecting
    // (plan 2026-10-30-1815). Shared with the MCP `set_canvas_slug` tool.
    const body = z
      .object({ slug: z.string().max(63).optional(), keepOldAsAlias: z.boolean().optional() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    const result = await renameCanvasSlug(slugAliasDeps, cv, body.data, c.get("user").id);
    if ("error" in result) return slugErrorResponse(c, result.error);
    return c.json(await canvasView(result.canvas, roleOf(c)));
  });

  // --- Slug aliases (plan 2026-10-30-1815) ---------------------------------------
  // Extra names that redirect to the canonical URL. Same role as renaming (editor).
  app.get("/:id/aliases", async (c) => {
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    return c.json({ aliases: await aliasViews(cv.id) });
  });

  app.post("/:id/aliases", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const body = z
      .object({ slug: z.string().max(63) })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    const result = await addCanvasAlias(slugAliasDeps, cv, body.data.slug, c.get("user").id);
    if ("error" in result) return slugErrorResponse(c, result.error);
    return c.json({ aliases: await aliasViews(cv.id) }, 201);
  });

  app.delete("/:id/aliases/:slug", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const removed = await removeCanvasAlias(
      slugAliasDeps,
      cv,
      c.req.param("slug"),
      c.get("user").id,
    );
    if (!removed) return c.json({ error: "not_found" }, 404);
    return c.json({ aliases: await aliasViews(cv.id) });
  });

  app.post("/:id/regenerate-key", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    // Shared with the MCP tool (editor-roles plan U8/KTD11): audited with the acting
    // role; a rotation by a non-owner emails the owner naming the actor.
    const { apiKey } = await rotateDeployKey(
      { canvases: deps.canvases, users: deps.users, audit: deps.audit, notify: deps.invites },
      cv,
      peopleActor(c),
    );
    return c.json({ apiKey }); // shown once
  });

  // --- Custom preview (plan 004 follow-up) -------------------------------------
  // Upload an owner-chosen cover image. The raw image body is encoded into the same
  // og/card/thumb WebP renditions an auto-capture produces, then `previewMode=custom`
  // pins it so a publish never overwrites it. Body cap is the single-blob limit (25 MB,
  // matching the dashboard's own client cap) — not the whole-archive deploy limit — so a
  // non-browser caller can't feed an arbitrarily large bitmap into the sharp decode.
  app.put("/:id/preview", sameOrigin, blobBodyLimit(PREVIEW_UPLOAD_MAX_BYTES), async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const body = new Uint8Array(await c.req.arrayBuffer());
    if (body.byteLength === 0) return c.json({ code: "EMPTY_IMAGE", message: "empty body" }, 400);
    let renditions: Awaited<ReturnType<typeof encodeRenditions>>;
    try {
      renditions = await encodeRenditions(body); // sharp reads png/jpeg/webp/… ; cover-crops
    } catch {
      return c.json({ code: "INVALID_IMAGE", message: "could not read that image" }, 400);
    }
    const updated = await uploadCover(deps, cv.id, renditions);
    deps.audit.recordAudit({
      action: "settings_update",
      actorId: c.get("user").id,
      targetId: cv.id,
      meta: { previewMode: "custom" },
    });
    return c.json(await canvasView(updated, roleOf(c)));
  });

  // Keep the current automatic screenshot as the custom cover — behaves exactly as if
  // the owner had uploaded it (shared with MCP set_canvas_preview keepScreenshot).
  app.post("/:id/preview/keep", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const kept = await keepScreenshotAsCover(
      { storage: deps.storage, canvases: deps.canvases, previewIds },
      cv,
    );
    if (!kept.ok) return c.json({ code: kept.code, message: kept.message }, 409);
    if (kept.changed) {
      deps.audit.recordAudit({
        action: "settings_update",
        actorId: c.get("user").id,
        targetId: cv.id,
        meta: { previewMode: "custom", source: "screenshot" },
      });
    }
    return c.json(await canvasView(kept.canvas, roleOf(c)));
  });

  // Remove the custom preview → revert to `auto` (next publish re-captures) and delete
  // the stored renditions so nothing stale is served in the meantime. Guarded to
  // `custom` only: on a non-custom canvas this is a no-op, so it can never delete a
  // legitimately auto-captured screenshot (idempotent "ensure no custom cover").
  app.delete("/:id/preview", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const { canvas: updated, changed } = await clearCustomCover(deps, cv);
    if (!changed) return c.json(await canvasView(updated, roleOf(c)));
    await deps.engine.recapture(updated);
    deps.audit.recordAudit({
      action: "settings_update",
      actorId: c.get("user").id,
      targetId: cv.id,
      meta: { previewMode: "auto" },
    });
    return c.json(await canvasView(updated, roleOf(c)));
  });

  app.delete("/:id", sameOrigin, async (c) => {
    // A canvas an admin has taken down cannot be deleted (§12.0 #5): deleting then
    // having an admin restore it would launder the takedown into an active canvas. It
    // must be `enable`d (admin route) first. This holds for every owner — there is no
    // admin shortcut, and an admin has no owner access to someone else's canvas anyway.
    // `mutableCanvas` enforces this with the shared `DISABLED` contract. Delete is an
    // OWNER-ONLY act (R7): an editor is refused with the explicit OWNER_ONLY 403, checked
    // before the disabled state (KTD1).
    const cv = await mutableCanvas(c, "owner");
    if (cv instanceof Response) return cv;
    await deps.canvases.setStatus(cv.id, "deleted");
    deps.audit.recordAudit({ action: "canvas_delete", actorId: c.get("user").id, targetId: cv.id });
    // Deleted → everyone (incl. owner) loses access; drop their live sockets.
    await revalidate(c, cv.id);
    await revokeGuests(c, cv.id);
    return c.json({ ok: true });
  });

  // Archive (owner-initiated, reversible) — takes the canvas offline (its public
  // URL 404s) and moves it to the Archive view. The guarded repo transition
  // returns false only for an already-deleted row, which managedCanvas already 404s.
  app.post("/:id/archive", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    // The guarded transition only fails for a non-active row: the caller manages the
    // canvas (the gate passed), so this is a state conflict, never a not-found.
    if (!(await deps.canvases.archive(cv.id))) {
      return c.json({ code: "NOT_ACTIVE", message: "Only an active canvas can be archived." }, 409);
    }
    deps.audit.recordAudit({
      action: "canvas_archive",
      actorId: c.get("user").id,
      targetId: cv.id,
    });
    // Archived → offline for everyone; drop live sockets (D-RT-6) and revoke guest
    // grants so re-publishing later doesn't silently resurrect them.
    await revalidate(c, cv.id);
    await revokeGuests(c, cv.id);
    return c.json(
      await canvasView({ ...cv, status: "archived", ...CLEARED_PUBLICATION_FIELDS }, roleOf(c)),
    );
  });

  // Unarchive — restore an archived canvas to active. A 409 on an invalid
  // transition (the canvas isn't archived) rather than silently flipping status.
  app.post("/:id/unarchive", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    if (!(await deps.canvases.unarchive(cv.id))) {
      return c.json({ code: "NOT_ARCHIVED", message: "canvas is not archived" }, 409);
    }
    deps.audit.recordAudit({
      action: "canvas_unarchive",
      actorId: c.get("user").id,
      targetId: cv.id,
    });
    return c.json(await canvasView({ ...cv, status: "active" }, roleOf(c)));
  });

  // Unpublish — take a published canvas back to Draft (its public URL 404s) while
  // keeping it in the owner's active list and fully editable. Clears the gallery
  // listing (a Draft can't be in the gallery). A 409 when the canvas isn't
  // currently published (Draft/archived/disabled) rather than silently no-opping.
  app.post("/:id/unpublish", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    if (!(await deps.canvases.unpublish(cv.id))) {
      // Distinct code from the gallery's NOT_PUBLISHED precondition; the message
      // is self-describing so the dashboard surfaces it directly (no HINTS entry).
      return c.json({ code: "CANNOT_UNPUBLISH", message: "This canvas isn't published." }, 409);
    }
    deps.audit.recordAudit({
      action: "canvas_unpublish",
      actorId: c.get("user").id,
      targetId: cv.id,
    });
    // Offline for everyone now → drop live sockets (D-RT-6) and revoke guest grants
    // so re-publishing later doesn't silently resurrect them.
    await revalidate(c, cv.id);
    await revokeGuests(c, cv.id);
    return c.json(
      await canvasView({ ...cv, currentVersionId: null, ...CLEARED_PUBLICATION_FIELDS }, roleOf(c)),
    );
  });

  // Same authority as published-files and the editor. The path and hash must
  // still belong to the current version. Never expose a bare blob hash.
  app.get("/:id/published-image", async (c) => {
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    const path = c.req.query("path"),
      hash = c.req.query("hash");
    const live = await liveManifest(deps.versions, cv.currentVersionId);
    if (!path || !hash || !live || !Object.hasOwn(live.manifest, path))
      return c.json({ error: "not_found" }, 404);
    const entry = live.manifest[path],
      mime = mimeFor(path).contentType;
    if (!entry || entry.hash !== hash || !mime.startsWith("image/"))
      return c.json({ error: "not_found" }, 404);
    return (
      (await assetResponse(
        c.req,
        deps.storage,
        cv.id,
        entry,
        new Headers({
          "Content-Type": mime,
          "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-store",
          "Cross-Origin-Resource-Policy": "same-origin",
        }),
      )) ?? c.json({ error: "not_found" }, 404)
    );
  });
  // Published metadata uses the editor's existing owner/editor gate.
  app.get("/:id/published-files", async (c) => {
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    const live = await liveManifest(deps.versions, cv.currentVersionId);
    return c.json({
      version: live?.number ?? null,
      versionId: live ? cv.currentVersionId : undefined,
      entry: live ? rootEntry(live.manifest) : undefined,
      files: live ? manifestFiles(live.manifest, canvasUrl(deps.config, cv.slug)) : [],
    });
  });

  // Deploy history (§6.1.13). Session-authed sibling of the Bearer `/v1` versions
  // endpoint — owner/editor, no existence leak. GET, so no same-origin guard.
  app.get("/:id/versions", async (c) => {
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    const versions = await deps.versions.listByCanvas(cv.id);
    // Who created each version (R18) — one batched identity lookup, shared with MCP.
    const creators = await resolveVersionCreators(deps.users, versions);
    return c.json({
      versions: versions.map((v) => ({
        versionId: v.id,
        number: v.number,
        source: v.source,
        status: v.status,
        createdBy: v.createdBy,
        createdByName: creators.get(v.createdBy)?.name ?? null,
        createdByEmail: creators.get(v.createdBy)?.email ?? null,
        createdAt: v.createdAt,
        fileCount: v.fileCount,
        totalBytes: v.totalBytes,
        current: v.id === cv.currentVersionId,
        // What this version serves at the canvas root (entry file / why not).
        entry: rootEntry((v.manifest ?? {}) as Manifest),
      })),
    });
  });

  // Recheck the management grant for every browser request, including media seeks.
  app.get(previewRoute, async (c) => serveVersionPreview(c, deps, await managedCanvas(c), "api"));
  app.get("/:id/versions/draft/inspect", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    try {
      return c.json(
        await deps.versionHistory.inspectDraft(
          cv.id,
          c.req.query("versionId") ?? "",
          c.req.query("path"),
        ),
      );
    } catch (error) {
      if (error instanceof VersionHistoryError)
        return c.json({ error: error.code, message: error.message }, 404);
      throw error;
    }
  });
  app.get("/:id/versions/:number/inspect", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    const number = Number(c.req.param("number")),
      id = c.req.query("versionId");
    const pinnedDraft =
      number === 0 && c.req.query("preview") === "1" && /^draft-\d+$/.test(id ?? "");
    if (!id || !Number.isSafeInteger(number) || (number < 1 && !pinnedDraft))
      return c.json({ error: "invalid_version" }, 400);
    try {
      if (c.req.query("preview") === "1") {
        const { asset, ...target } = await previewInfo(
          deps,
          cv.id,
          number,
          id,
          c.req.query("path"),
        );
        const suffix =
          target.kind === "site" ? await grantSitePreview(c, deps.config, cv.id, number, id) : "";
        const src = suffix ? asset.replace(/\/site\/$/, `/site${suffix}/`) : asset;
        return c.json({ ...target, src: `/api${src}` });
      }
      return c.json(await deps.versionHistory.inspect(cv.id, number, id, c.req.query("path")));
    } catch (error) {
      if (error instanceof VersionHistoryError)
        return c.json({ error: error.code, message: error.message }, 404);
      throw error;
    }
  });
  app.get("/:id/versions/:number/download", async (c) => {
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ error: "not_found" }, 404);
    const num = Number(c.req.param("number"));
    if (!Number.isInteger(num) || num < 1) return c.json({ error: "invalid_version" }, 400);
    try {
      const archive = await deps.versionHistory.archive(cv, num, c.req.raw.signal);
      const head = c.req.method === "HEAD";
      if (head) await archive.body.cancel();
      return new Response(head ? null : archive.body, {
        status: 200,
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${archive.filename}"`,
          "Content-Length": String(archive.size),
          "Cache-Control": "private, no-store",
        },
      });
    } catch (err) {
      if (err instanceof ArchiveBusy) {
        c.header("Retry-After", "5");
        return c.json({ code: "ARCHIVE_BUSY", message: err.message }, 503);
      }
      if (err instanceof VersionHistoryError) {
        if (err.code === "VERSION_NOT_FOUND") {
          return c.json({ code: "NOT_FOUND", message: err.message }, 404);
        }
        c.get("log")?.error({ err, canvasId: cv.id, version: num }, "version archive incomplete");
        return c.json({ code: "VERSION_INCOMPLETE", message: err.message }, 503);
      }
      throw err;
    }
  });

  app.post("/:id/versions/prune-preview", sameOrigin, async (c) => {
    const cv = await managedCanvas(c);
    if (!cv) return c.json({ code: "NOT_FOUND" }, 404);
    const body = z
      .object({
        versions: z.union([
          z.literal("previous"),
          z.array(z.number().int().positive()).min(1).max(100),
        ]),
      })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ code: "INVALID_BODY" }, 400);
    return c.json(await deps.versionHistory.previewPrune(cv, body.data.versions));
  });

  app.post("/:id/versions/prune", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const body = z
      .object({
        versions: z.array(z.number().int().positive()).min(1).max(100),
        expectedVersionIds: z.record(z.string(), z.string().uuid()),
      })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ code: "INVALID_BODY" }, 400);
    return c.json(
      await deps.versionHistory.prune(
        cv.id,
        body.data.versions,
        c.get("user").id,
        body.data.expectedVersionIds,
      ),
    );
  });

  // Delete one historical ready version. The service's repository operation
  // atomically excludes the live pointer; mark-sweep reclaims only unreferenced
  // content-addressed blobs. Mutation → same-origin + owner/mutable gates.
  app.delete("/:id/versions/:number", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    const num = Number(c.req.param("number"));
    if (!Number.isInteger(num) || num < 1) return c.json({ error: "invalid_version" }, 400);
    const result = await deps.versionHistory.deleteHistorical(cv.id, num, c.get("user").id);
    switch (result.kind) {
      case "deleted":
        return c.json({ ok: true, version: result.version.number });
      case "current":
        return c.json(
          {
            code: "CURRENT_VERSION",
            message: "Make another version current before deleting this one.",
          },
          409,
        );
      case "not_found":
        return c.json({ code: "NOT_FOUND", message: `no ready version ${num}` }, 404);
      case "unavailable":
        return c.json(
          {
            code: "VERSION_UNAVAILABLE",
            message: "That version was just removed; refresh history.",
          },
          409,
        );
    }
  });

  // One-click rollback (§6.1.12). Mutation → same-origin guard. `findReadyByNumber`
  // is canvas-scoped, so a version number from another canvas cannot resolve.
  app.post("/:id/rollback", sameOrigin, async (c) => {
    // A disabled canvas rejects with the shared DISABLED contract; an archived one keeps
    // the NOT_ACTIVE "unarchive first" message (mutableCanvas only catches disabled).
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    if (cv.status !== "active") return c.json(NOT_ACTIVE, 409);
    const parsed = z
      .object({ version: z.number().int().positive() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid_body" }, 400);
    const version = parsed.data.version;
    const target = await deps.versions.findReadyByNumber(cv.id, version);
    if (!target) {
      return c.json({ code: "INVALID_PATH", message: `no ready version ${version}` }, 404);
    }
    // Atomic guarded swap — false means a concurrent prune deleted the target
    // between selection and the swap; surface a clean retry rather than a
    // dangling pointer that would 404 the live canvas.
    if (!(await deps.canvases.setCurrentVersionIfReady(cv.id, target.id))) {
      return c.json(
        {
          code: "VERSION_UNAVAILABLE",
          message: "that version was just removed; refresh and try another",
        },
        409,
      );
    }
    deps.audit.recordAudit({
      action: "rollback",
      actorId: c.get("user").id,
      targetId: cv.id,
      meta: { version },
    });
    // Reflect the swap from known-good data (target.id) rather than re-reading —
    // avoids returning a stale snapshot if a refetch transiently fails.
    return c.json({
      ...(await canvasView({ ...cv, currentVersionId: target.id }, roleOf(c))),
      version,
    });
  });

  // --- Deploy entry points (UI calls these; the engine + result shape is U18/U19) ---

  // Paste-HTML quick create: create a canvas, then deploy a single index.html.
  app.post("/paste", sameOrigin, deployBodyLimit(deps.config.deployLimits), async (c) => {
    const body = z
      .object({
        html: z.string().min(1),
        title: z.string().max(200).optional(),
        slug: z.string().max(63).optional(),
        backendEnabled: z.boolean().optional(),
        orgId: z.string().nullable().optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    const user = c.get("user");
    // Home tenant (plan 002 U6), validated against the caller's membership — same rule as
    // the management create, so the paste create path can't bypass it.
    const home = resolveHomeOrg(body.data.orgId, c.get("orgIds") ?? new Set<string>());
    if ("error" in home) return c.json({ error: home.error }, 403);
    const resolved = await resolveCreateSlug(body.data.slug, (s) =>
      deps.canvases.slugTaken(s, { ownerId: user.id }),
    );
    if ("error" in resolved) {
      return c.json({ error: resolved.error }, resolved.error === "slug_taken" ? 409 : 400);
    }
    const apiKey = generateApiKey();
    // A taken custom slug throws inside create() — BEFORE any row exists and before the
    // deploy try-block below — so map it to 409 here; there is no orphan to clean up
    // (the deploy-failure soft-delete further down is a separate concern). (plan 004 KTD8)
    let cv: Canvas;
    try {
      cv = await deps.canvases.create({
        ownerId: user.id,
        slug: resolved.slug,
        slugCustom: resolved.custom,
        apiKeyHash: hashApiKey(apiKey),
        title: body.data.title,
        orgId: home.orgId,
        backendEnabled: body.data.backendEnabled,
      });
    } catch (err) {
      if (resolved.custom && isUniqueViolation(err, SLUG_UNIQUE)) {
        return c.json({ error: "slug_taken" }, 409);
      }
      throw err;
    }
    deps.audit.recordAudit({ action: "canvas_create", actorId: user.id, targetId: cv.id });
    // Deploy directly (typed result) rather than re-parsing a Response body. If
    // the deploy fails, soft-delete the just-created canvas so no orphan + its
    // once-shown key are left behind.
    try {
      const deploy = await deps.engine.deploy(cv, "paste", fromPasteHtml(body.data.html), user.id);
      deps.audit.recordAudit({
        action: "deploy",
        actorId: user.id,
        targetId: cv.id,
        meta: { source: "paste", version: deploy.version },
      });
      return c.json({ ...(await canvasView(cv, roleOf(c))), apiKey, deploy }, 201);
    } catch (err) {
      await deps.canvases.setStatus(cv.id, "deleted").catch(() => {});
      if (err instanceof DeployError) {
        return c.json({ code: err.code, message: err.message, path: err.path }, 400);
      }
      throw err;
    }
  });

  app.post("/:id/deploy/zip", sameOrigin, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    if (cv.status !== "active") return c.json(NOT_ACTIVE, 409);
    return zipDeploy(c, deps.config.deployLimits, async (entries, signal) => {
      const checkAccess = async () => {
        const live = await mutableCanvas(c);
        if (live instanceof Response) throw new UploadRefused(live);
        if (live.status !== "active") throw new UploadRefused(c.json(NOT_ACTIVE, 409));
      };
      await checkAccess();
      const actor = c.get("user").id;
      return deployResponse(c, deps.engine, deps.audit, cv, "zip", entries, actor, {
        signal,
        checkAccess,
        authority: {
          kind: "editor",
          actor,
          scope: { tenancyActive: roleDeps.tenancyActive, viewerOrgIds: actorOrgIds(c) },
        },
      });
    });
  });

  app.put("/:id/deploy/staged/part", sameOrigin, partBodyLimit, async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    if (cv.status !== "active") return c.json(NOT_ACTIVE, 409);
    return receivePart(c, deps.upload, "deploy", cv.id);
  });

  app.post("/:id/deploy/staged", sameOrigin, bodyLimit({ maxSize: 4 * 1024 * 1024 }), async (c) => {
    const cv = await mutableCanvas(c);
    if (cv instanceof Response) return cv;
    if (cv.status !== "active") return c.json(NOT_ACTIVE, 409);
    const input = stagedPublishRequest.safeParse(await c.req.json().catch(() => null));
    if (!input.success)
      return c.json({ code: "INVALID_REQUEST", message: "Invalid staged publication." }, 400);
    const actorId = c.get("user").id;
    const op = input.data;
    c.header("Cache-Control", "no-store");
    try {
      if (op.action === "begin")
        return c.json(
          await deps.upload.begin(cv, actorId, op.files, {
            expectedPublicationToken: op.expectedPublicationToken,
          }),
        );
      if (op.action === "batch")
        return c.json(await deps.upload.stageDeployBatch(op.uploadId, actorId, cv.id, op.blobs));
      if (op.action !== "finalize")
        return c.json(await deps.upload.stagePart("deploy", op.uploadId, actorId, cv.id, op));
      const result = await deps.upload.finalize(op.uploadId, actorId, cv.id);
      if (result.outcome === "published")
        deps.audit.recordAudit({
          action: "deploy",
          actorId,
          targetId: cv.id,
          meta: { source: "folder", version: result.version, fileCount: result.fileCount },
        });
      return c.json(result);
    } catch (err) {
      if (err instanceof DeployError) return deployErrorResponse(c, err);
      throw err;
    }
  });

  app.post(
    "/:id/deploy/folder",
    sameOrigin,
    deployBodyLimit(deps.config.deployLimits),
    async (c) => {
      const cv = await mutableCanvas(c);
      if (cv instanceof Response) return cv;
      if (cv.status !== "active") return c.json(NOT_ACTIVE, 409);
      // Each multipart file field's KEY is the file's canvas-relative path.
      const form = await c.req.parseBody({ all: true });
      const entries: DeployEntry[] = [];
      for (const [path, value] of Object.entries(form)) {
        const files = Array.isArray(value) ? value : [value];
        for (const f of files) {
          if (f instanceof File) {
            entries.push({ path, bytes: new Uint8Array(await f.arrayBuffer()) });
          }
        }
      }
      return deployResponse(c, deps.engine, deps.audit, cv, "folder", entries, c.get("user").id);
    },
  );

  // Paste a new index.html as the next version of an EXISTING canvas (the
  // same-origin sibling of /paste, which is create-only). Mirrors zip/folder.
  app.post(
    "/:id/deploy/paste",
    sameOrigin,
    deployBodyLimit(deps.config.deployLimits),
    async (c) => {
      const cv = await mutableCanvas(c);
      if (cv instanceof Response) return cv;
      if (cv.status !== "active") return c.json(NOT_ACTIVE, 409);
      const body = z
        .object({ html: z.string().min(1) })
        .safeParse(await c.req.json().catch(() => ({})));
      if (!body.success) return c.json({ error: "invalid_body" }, 400);
      return deployResponse(
        c,
        deps.engine,
        deps.audit,
        cv,
        "paste",
        fromPasteHtml(body.data.html),
        c.get("user").id,
      );
    },
  );

  return app;
}
