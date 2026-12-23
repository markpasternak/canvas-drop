import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { accessModeOf, type Config, PolicyConflictError } from "@canvas-drop/shared";
import type { Canvas } from "@canvas-drop/shared/db";
import { McpServer } from "@modelcontextprotocol/server";
import type { AuditLog } from "../audit/audit-log.js";
import type { GuestService } from "../auth/guest.js";
import { makeOrgMembershipResolver } from "../auth/org-membership.js";
import { generateApiKey, hashApiKey } from "../canvas/api-key.js";
import { memberPrincipal, resolvePublicLinkEnabled } from "../canvas/authorization.js";
import { isCloneEligibleForMember } from "../canvas/clone-eligibility.js";
import type { CloneService } from "../canvas/clone-service.js";
import { rotateDeployKey } from "../canvas/deploy-key.js";
import { explainAccess } from "../canvas/explain-access.js";
import {
  configuredLinkPreview,
  type LinkPreviewDefault,
  linkPreviewChoice,
} from "../canvas/link-preview.js";
import { liveManifest, manifestFile, manifestFiles } from "../canvas/manifest.js";
import { isTextContentType } from "../canvas/mime.js";
import {
  classifyMutability,
  DISABLED_CODE,
  disabledMessage,
  OWNER_ONLY_CODE,
  OWNER_ONLY_MESSAGE,
} from "../canvas/owner-guard.js";
import { ownershipService } from "../canvas/ownership.js";
import { hashPasswordMutation } from "../canvas/password.js";
import {
  type AddPersonInput,
  PEOPLE_ERROR_STATUS,
  type PeopleError,
  peopleService,
} from "../canvas/people-service.js";
import { changePin, listPins } from "../canvas/pins.js";
import {
  listedRole,
  loadManagementGrant,
  type ManagementRole,
  OWNER_ONLY_ACTS,
} from "../canvas/role.js";
import { searchCanvases } from "../canvas/search.js";
import { resolveSettingsUpdate } from "../canvas/settings-update.js";
import { listSharedCanvases } from "../canvas/shared-list.js";
import { resolveCreateSlug } from "../canvas/slug.js";
import { addCanvasAlias, removeCanvasAlias, renameCanvasSlug } from "../canvas/slug-aliases.js";
import { blobKey, screenshotKey } from "../canvas/storage-keys.js";
import { canvasUrl, deployEndpoints } from "../canvas/url.js";
import { fetchCanvasUsage } from "../canvas/usage-stats.js";
import {
  resolveVersionCreators,
  VersionHistoryError,
  type VersionHistoryService,
} from "../canvas/version-history.js";
import { previewAsset, previewInfo } from "../canvas/version-preview.js";
import type { ConnectionService } from "../connections/service.js";
import type { AiUsageRepository } from "../db/repositories/ai-usage.js";
import {
  type CanvasesRepository,
  CLEARED_PUBLICATION_FIELDS,
  POPULAR_WINDOW_MS,
} from "../db/repositories/canvases.js";
import type { FilesRepository } from "../db/repositories/files.js";
import type { InvitationsRepository } from "../db/repositories/invitations.js";
import type { OrgMembersRepository } from "../db/repositories/org-members.js";
import type { OrgsRepository } from "../db/repositories/orgs.js";
import type { TeamsRepository } from "../db/repositories/teams.js";
import type { UsageEventsRepository } from "../db/repositories/usage-events.js";
import type { UsersRepository } from "../db/repositories/users.js";
import type { VersionsRepository } from "../db/repositories/versions.js";
import { isUniqueViolation, SLUG_UNIQUE } from "../db/unique-violation.js";
import { ArchiveBusy } from "../deploy/archive.js";
import type { DeployEngine } from "../deploy/engine.js";
import { DeployError, resumableLimit } from "../deploy/errors.js";
import { fromFilesArray, fromZip } from "../deploy/ingest.js";
import { currentVersionView } from "../deploy/publication.js";
import type { DraftService } from "../draft/service.js";
import { signedOutCard } from "../http/social-preview.js";
import type { InviteService } from "../invites/service.js";
import type { Logger } from "../log/logger.js";
import { searchPersonSuggestions } from "../people/search.js";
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
import type { TeamActor, TeamError, TeamsService } from "../teams/service.js";
import { resolveTeamGrant, resolveVisibleTeams } from "../teams/sharing.js";
import { resolveHomeOrg } from "../tenancy/home-org.js";
import { PART_BYTES } from "../upload/parts.js";
import type { UploadService } from "../upload/service.js";
import { registerChat } from "./chat.js";
import { registerDraftTools } from "./draft-tools.js";
import { INLINE_BYTES, publishChanges } from "./inline-upload.js";
import { registerReview } from "./review.js";
import { publicCatalog, registerSkills, skillExtension, skills } from "./skills.js";
import { CATALOG_REVISION, MCP_INSTRUCTIONS, tool } from "./tool-descriptors.js";
import {
  briefCanvas,
  canvasView,
  fail,
  failDeploy,
  ok,
  resolveReference,
  slugFailure,
  type ToolResult,
} from "./tool-kit.js";
import { type CanvasToolName, minRoleOf, TOOL_MIN_ROLE } from "./tool-roles.js";
import { FILES_EXTENSION, registerTransfer } from "./transfer.js";
import { registerViews } from "./views.js";

/** Preview hint (plan 004) — agent-native parity with the dashboard. Optional via
 *  PreviewHintDeps; omitted → `hasPreview` false / no `previewUrl`, like pipeline-off. */
export interface McpToolDeps extends PreviewHintDeps {
  allowedEmails?: import("../canvas/explain-access.js").ExplainDeps["allowedEmails"];
  config: Config;
  users: UsersRepository;
  /** Tenancy org store (plan 002 U7): `findById` for whoami names; `findByDomain` for the
   *  route's membership resolver that derives the caller's orgIds. */
  orgs: Pick<OrgsRepository, "findById" | "findByDomain" | "resolveDomain">;
  /** Explicit org-membership store (plan 003 U2) — the MCP membership resolver
   *  materializes a row so a pure-MCP user still appears in the org roster; the
   *  people-search parity tool also uses it for org-scoped suggestions. */
  orgMembers: Pick<OrgMembersRepository, "upsertDomainMember" | "searchMembers">;
  /** Teams store + service (plan 003 U6) — agent-native parity for the team tools and
   *  the `team` canvas grant. The tools wrap the SAME service the management routes use. */
  teams: TeamsRepository;
  teamsService: TeamsService;
  /** The invite primitive — backs MCP Add person tools, wrapping the SAME service the HTTP route uses. */
  invites: InviteService;
  /** Pending invitations — canvas/team pending rows and cancellation (HTTP-route parity). */
  invitations: Pick<
    InvitationsRepository,
    "listPendingForTarget" | "cancelPendingForTarget" | "findPendingForTarget" | "setPendingRole"
  >;
  canvases: CanvasesRepository;
  /** Effective instance-wide public-link gate. Omitted in focused tests: defaults on. */
  publicLinksEnabled?: () => Promise<boolean>;
  /** The admin's link-preview default for whole-org canvases. Omitted in focused tests: off. */
  linkPreviewDefault?: () => Promise<LinkPreviewDefault>;
  versions: VersionsRepository;
  engine: DeployEngine;
  /** Shared complete-export + historical-deletion behavior (dashboard parity). */
  versionHistory: VersionHistoryService;
  upload: UploadService;
  /** Blob store — read-only here, backs the `get_canvas_file` verification tool. */
  storage: StorageDriver;
  audit: AuditLog;
  /** Structured logger — used to surface non-client faults (e.g. an image-encode
   *  failure in `set_canvas_preview`) that are otherwise hidden behind a user-facing fail. */
  log: Logger;
  hub?: RealtimeHub;
  /** Legacy guest service. Retained only to revoke old guest sessions on
   *  archive/unpublish/delete; current sharing uses auth-delegated Add person grants. */
  guests?: GuestService;
  /** Clone-as-template service — backs `clone_canvas`. */
  clone: CloneService;
  /** Draft/editor service — backs the draft tools (get/read/write/publish/discard). */
  drafts: DraftService;
  /** Usage stats sources — back `get_canvas_usage`. */
  usage: UsageEventsRepository;
  files: FilesRepository;
  aiUsage: AiUsageRepository;
  /** Shared sanitized manager view used by HTTP and MCP. */
  connections?: Pick<ConnectionService, "listForCanvas">;
}

/** Largest blob `get_canvas_file` will inline into the model context (256 KiB).
 *  Bigger files report metadata only — verify those by hash, or fetch over HTTP. */
const READBACK_MAX_BYTES = 256 * 1024;

/** The acting MCP caller — `userId` comes only from the verified access token (U3).
 *  `orgIds` is the caller's SERVER-resolved org membership (plan 002 U7), resolved by the
 *  MCP route from the user — never client-asserted; `tenancyActive` mirrors config. */
export interface McpCaller {
  userId: string;
  isAdmin: boolean;
  orgIds: Set<string>;
  tenancyActive: boolean;
}

/** A canvas-scoped tool's gate result: the canvas plus the caller's admitting role, or a
 *  `ToolResult` the tool must return as-is. */
export type ToolGate = { canvas: Canvas; role: ManagementRole } | { error: ToolResult };

/** The role gate for a canvas-scoped READ tool (editor-roles plan, KTD1/KTD10): the
 *  tool's minimum role comes from `TOOL_MIN_ROLE`. Fails with the bare "canvas not found"
 *  for a no-role caller (no existence leak) or `OWNER_ONLY: …` for an editor on an
 *  owner-only tool; a disabled canvas stays readable. */
export type RequireRole = (tool: CanvasToolName, id: string) => Promise<ToolGate>;

/** The role-and-mutable gate for a canvas-scoped MUTATION tool: as {@link RequireRole},
 *  plus the shared DISABLED refusal for an admin-taken-down canvas. Passed to
 *  `registerDraftTools` so the draft EDIT tools share the management surface's gate. */
export type RequireMutable = RequireRole;

/**
 * The MCP tool surface (U5). A fresh server is built per request, bound to the
 * caller resolved from the verified OAuth token. Every tool wraps the SAME service
 * layer the HTTP API uses — no parallel logic — and every canvas-scoped tool runs
 * the shared role gate (`requireRole` / `requireMutable`, owner or editor) so a caller
 * can only act on canvases it manages;
 * a non-owned id is indistinguishable from a missing one (no existence leak, §12.0).
 */
export function buildMcpServer(deps: McpToolDeps, caller: McpCaller): McpServer {
  const server = new McpServer(
    { name: "canvas-drop", version: "1" },
    {
      instructions: MCP_INSTRUCTIONS,
      capabilities: { extensions: { [FILES_EXTENSION]: { upload: {}, maxInlineBytes: 0 } } },
      extensions: [skillExtension],
      cacheHints: {
        "tools/list": publicCatalog,
        "resources/list": publicCatalog,
        "resources/templates/list": publicCatalog,
        "server/discover": publicCatalog,
      },
    },
  );

  /** The canvas projection with its owner + the caller's role (editor-roles plan, KTD9). */
  async function viewWithIdentity(
    cv: Canvas,
    role: ManagementRole,
    hasPreview = false,
    teamIds?: string[],
  ) {
    const owner = await deps.users.findById(cv.ownerId);
    return {
      ...canvasView(deps.config, cv, hasPreview, teamIds, {
        owner: owner ? { id: owner.id, name: owner.name, email: owner.email } : null,
        role,
      }),
      publicLinkEnabled: await resolvePublicLinkEnabled(deps.canvases, cv, deps.publicLinksEnabled),
      // What a link unfurl of this canvas shows once it is live: its own choice, or for a
      // whole-org canvas without one, the admin default (dashboard toggle parity).
      linkPreviewShows: configuredLinkPreview(cv, await linkPreviewDefault()),
    };
  }

  async function linkPreviewDefault(): Promise<LinkPreviewDefault> {
    return (await deps.linkPreviewDefault?.()) ?? "off";
  }

  /** The caller as a member principal — identity from the verified token, org
   *  membership server-resolved by the MCP route (never client-asserted). */
  const principal = memberPrincipal({ id: caller.userId, isAdmin: caller.isAdmin }, caller.orgIds);
  const roleDeps = { canvases: deps.canvases, tenancyActive: caller.tenancyActive };

  /** The shared role gate (editor-roles plan, KTD1/KTD10) — the SAME `loadManagementGrant`
   *  + `classifyMutability` the HTTP management/draft routes use, with each tool's
   *  minimum role read from `TOOL_MIN_ROLE`. Read tools: a no-role caller reads the bare
   *  "canvas not found" (no existence leak, §12.0); an editor on an owner-only tool reads
   *  `OWNER_ONLY: …`; a disabled canvas stays readable. */
  const requireRole: RequireRole = async (tool, id) => {
    const outcome = classifyMutability(
      await loadManagementGrant(id, principal, roleDeps),
      minRoleOf(tool),
    );
    switch (outcome.kind) {
      case "not-found":
        return { error: fail("canvas not found") };
      case "owner-only":
        return { error: fail(`${OWNER_ONLY_CODE}: ${OWNER_ONLY_MESSAGE}`) };
      default:
        return { canvas: outcome.canvas, role: outcome.role };
    }
  };

  /** Role-and-mutable gate (parity with management.ts `mutableCanvas`): as
   *  {@link requireRole}, plus `fail("DISABLED: …")` for an admin-taken-down canvas
   *  (mirroring the HTTP 409 `{ code: "DISABLED", message }`) — a disabled canvas is
   *  read-only to its owner and editors. Check order: role → owner-only → disabled. */
  const requireMutable: RequireMutable = async (tool, id) => {
    const outcome = classifyMutability(
      await loadManagementGrant(id, principal, roleDeps),
      minRoleOf(tool),
    );
    switch (outcome.kind) {
      case "not-found":
        return { error: fail("canvas not found") };
      case "owner-only":
        return { error: fail(`${OWNER_ONLY_CODE}: ${OWNER_ONLY_MESSAGE}`) };
      case "disabled":
        return { error: fail(`${DISABLED_CODE}: ${disabledMessage(outcome.canvas)}`) };
      case "ok":
        return { canvas: outcome.canvas, role: outcome.role };
    }
  };

  /** Captured-preview hint for the owned canvases in hand — see {@link resolvePreviewIds}
   *  (shared gate + degrade with the management and gallery surfaces). */
  const previewIds = (canvasIds: string[]) => resolvePreviewIds(deps, canvasIds);

  /** Slug-change + alias service deps (plan 2026-10-30-1815), shared with the HTTP routes. */
  const slugAliasDeps = { canvases: deps.canvases, audit: deps.audit, hub: deps.hub };

  /** A canvas's aliases with their (redirecting) URLs — same shape as the HTTP list. */
  const aliasViews = async (canvasId: string) =>
    (await deps.canvases.listAliases(canvasId)).map((a) => ({
      slug: a.slug,
      url: canvasUrl(deps.config, a.slug),
      createdAt: a.createdAt,
    }));

  /** The caller identity for invite/team service calls. Admin authority is passed only
   *  where the owner surface intentionally supports it (canvas add-person admission).
   *  Team management over MCP stays self-service; cross-owner admin team actions remain
   *  dedicated admin routes only. */
  let cachedIdentity: { name: string; email: string } | null = null;
  const identityNow = async (): Promise<{ name: string; email: string }> => {
    if (!cachedIdentity) {
      const u = await deps.users.findById(caller.userId);
      cachedIdentity = { name: u?.name ?? "", email: u?.email ?? "" };
    }
    return cachedIdentity;
  };
  /** The acting user with the role that admitted this call (people list, key rotation). */
  const peopleActorNow = async (role: ManagementRole) => ({
    id: caller.userId,
    ...(await identityNow()),
    isAdmin: caller.isAdmin,
    role,
  });
  const teamActorNow = async (): Promise<TeamActor> => {
    return { id: caller.userId, isAdmin: false, orgIds: caller.orgIds, ...(await identityNow()) };
  };

  /** Map a {@link TeamError} from the shared service to a stable `CODE: message` fail —
   *  the same posture as the HTTP team routes (a non-owned/unknown team reads as not found). */
  const TEAM_FAIL: Record<TeamError, string> = {
    NOT_A_MEMBER: "NOT_A_MEMBER: you are not a member of that org",
    TEAM_NOT_FOUND: "TEAM_NOT_FOUND: team not found",
    TEAM_NAME_TAKEN: "TEAM_NAME_TAKEN: you already have a team with that name",
    FORBIDDEN: "FORBIDDEN: you don't have permission for that on this team",
    TARGET_NOT_FOUND: "TARGET_NOT_FOUND: no account with that email has signed in yet",
    TARGET_NOT_MEMBER: "TARGET_NOT_MEMBER: that person is not a member of this org",
    TARGET_NOT_PERMITTED:
      "TARGET_NOT_PERMITTED: a brand-new external email can't be invited from here (ask an admin)",
    TARGET_BLOCKED: "TARGET_BLOCKED: that account is blocked",
    AUTH_ADMISSION_REQUIRED:
      "AUTH_ADMISSION_REQUIRED: that email must be admitted by the configured identity provider first",
    RATE_LIMITED: "RATE_LIMITED: too many invites — try again later",
  };

  server.registerTool(...tool("whoami"), async ({ workflow, availableTools }) => {
    const user = await deps.users.findById(caller.userId);
    if (!user) return fail("account not found");
    // Tenancy (plan 002 U7): the caller's orgs + guest flag, mirroring /api/me. Resolved
    // from the caller's SERVER-derived orgIds — never anything the client asserted.
    const orgRows = (
      await Promise.all([...caller.orgIds].map((id) => deps.orgs.findById(id)))
    ).filter((o): o is NonNullable<typeof o> => o !== null);
    // The caller's teams (plan 003 U6) — the ones they belong to, used for
    // share-with-a-team grants and display context in Shared discovery.
    const teamRows = await deps.teams.listForUser(caller.userId);
    const available = (name: string) => !availableTools || availableTools.includes(name);
    const hint =
      workflow === "update"
        ? available("review_canvas") && available("confirm_publication")
          ? "Use review_canvas with the exact path, then confirm only the requested action."
          : available("publish_changes") && available("get_canvas_file")
            ? "Read get_canvas_file and use publish_changes with the current publication token after approval."
            : "Refresh discovery or open the exact file in the editor. Do not publish the whole draft."
        : workflow === "publish"
          ? "Verify the workspace. Start Restricted and check the draft entry point before publishing."
          : workflow === "assets"
            ? "Compare client and server upload limits. Keep the existing path on replacement."
            : workflow === "build"
              ? "Check the SDK policy and test signed-in behavior on a restricted project."
              : "Check tools/list. If a tool is missing, refresh the connection before using it.";
    return ok({
      id: user.id,
      email: user.email,
      name: user.name,
      catalog: {
        revision: CATALOG_REVISION,
        tools: Object.keys(TOOL_MIN_ROLE).length,
        skills: skills.map((s) => s.uri),
        next: hint,
      },
      uploadLimits: {
        maxFileBytes: deps.config.deployLimits.maxFileBytes,
        maxCanvasBytes: deps.config.deployLimits.maxCanvasBytes,
        maxFiles: deps.config.deployLimits.maxFiles,
        maxResumableFileBytes: resumableLimit(deps.config.deployLimits),
        partBytes: PART_BYTES,
        inlineBatchBytes: INLINE_BYTES,
        inlineBatchFiles: 128,
      },
      mcpEndpoint: `${new URL(deps.config.baseUrl).origin}/mcp`,
      orgs: orgRows.map((o) => ({ id: o.id, name: o.name })),
      teams: teamRows.map((t) => ({ id: t.id, name: t.name, slug: t.slug, orgId: t.orgId })),
      isGuest: caller.tenancyActive && caller.orgIds.size === 0,
      // The admin's link-preview default for whole-org canvases (mirrors /api/me).
      linkPreviewDefault: await linkPreviewDefault(),
    });
  });

  server.registerTool(...tool("list_canvas_connections"), async ({ id }) => {
    const gate = await requireRole("list_canvas_connections", id);
    if ("error" in gate) return gate.error;
    if (!deps.connections) return fail("CONNECTIONS_UNAVAILABLE: connection service unavailable");
    return ok({ connections: await deps.connections.listForCanvas(gate.canvas.id) });
  });

  server.registerTool(
    ...tool("list_canvases"),
    async ({
      view,
      role,
      access,
      scope,
      shared,
      protected: protectedOnly,
      listed,
      template,
      undeployed,
      query,
      tags,
      sort,
      limit,
      offset,
    }) => {
      const recentSinceMs = Date.now() - POPULAR_WINDOW_MS;
      const resolvedLimit = Math.min(Math.max(limit ?? 50, 1), 100);
      const resolvedOffset = Math.max(offset ?? 0, 0);
      const actorScope = {
        tenancyActive: caller.tenancyActive,
        viewerOrgIds: caller.orgIds,
      };
      const [{ items, total, recentViews: rankedViews }, summary] = await Promise.all([
        deps.canvases.listForActorFiltered({
          actorId: caller.userId,
          scope: actorScope,
          role,
          access,
          shared,
          protected: protectedOnly,
          listed,
          template,
          neverDeployed: undeployed,
          archived: scope === "archived",
          q: query,
          tag: tags,
          sort,
          popularSinceMs: recentSinceMs,
          limit: resolvedLimit,
          offset: resolvedOffset,
        }),
        view === "brief" ? undefined : deps.canvases.actorSummary(caller.userId, actorScope),
      ]);
      if (view === "brief")
        return ok({
          total,
          limit: resolvedLimit,
          offset: resolvedOffset,
          canvases: items.map((cv) => briefCanvas(deps.config, cv, listedRole(cv, caller.userId))),
        });
      // The popular sort already aggregated the page's counts — reuse them rather than
      // hitting usage_events twice (plan 004); other sorts aggregate the page here.
      const [previews, recentViews, owners] = await Promise.all([
        previewIds(items.map((cv) => cv.id)),
        rankedViews ??
          deps.usage.recentViewCounts(
            items.map((cv) => cv.id),
            recentSinceMs,
          ),
        deps.users.findByIds([...new Set(items.map((cv) => cv.ownerId))]),
      ]);
      const ownerById = new Map(owners.map((u) => [u.id, u]));
      return ok({
        total,
        limit: resolvedLimit,
        offset: resolvedOffset,
        summary,
        canvases: items.map((cv) => {
          const owner = ownerById.get(cv.ownerId);
          return {
            ...canvasView(deps.config, cv, previewVisible(cv, previews), undefined, {
              owner: owner ? { id: owner.id, name: owner.name, email: owner.email } : null,
              role: listedRole(cv, caller.userId),
            }),
            recentViews: recentViews.get(cv.id) ?? 0,
          };
        }),
      });
    },
  );

  const pinScope = {
    viewerId: caller.userId,
    viewerOrgIds: caller.orgIds,
    tenancyActive: caller.tenancyActive,
  };
  registerChat(server, deps, pinScope, requireRole);
  registerViews(server, deps, caller, pinScope);
  registerSkills(server);
  registerTransfer(server, deps, caller, requireMutable);
  registerReview(server, deps, caller, requireRole, requireMutable);
  server.registerTool(...tool("list_pins"), async () => ok(await listPins(deps, pinScope)));
  server.registerTool(...tool("update_pin"), async (input) => {
    const result = await changePin(deps, pinScope, input);
    if (result === "changed")
      return fail("Pin order changed. Refresh list_pins before moving again.");
    return result ? ok(result) : fail("Canvas not found.");
  });
  server.registerTool(...tool("search_canvases"), async (options) =>
    ok(
      await searchCanvases(
        deps,
        {
          viewerId: caller.userId,
          viewerOrgIds: caller.orgIds,
          tenancyActive: caller.tenancyActive,
        },
        options,
      ),
    ),
  );
  server.registerTool(
    ...tool("create_canvas"),
    async ({
      title,
      description,
      backendEnabled,
      slug: requestedSlug,
      orgId,
      includeDeployKey,
    }) => {
      // Home tenant (plan 002 U7): validated against the caller's server-resolved membership,
      // the SAME resolveHomeOrg the dashboard/management create uses — never trusts the client.
      const home = resolveHomeOrg(orgId, caller.orgIds);
      if ("error" in home) return fail("ORG_FORBIDDEN: you are not a member of that org");
      const resolved = await resolveCreateSlug(requestedSlug, (s) =>
        deps.canvases.slugTaken(s, { ownerId: caller.userId }),
      );
      if ("error" in resolved) return slugFailure(resolved.error);
      const apiKey = generateApiKey();
      let cv: Awaited<ReturnType<typeof deps.canvases.create>>;
      try {
        cv = await deps.canvases.create({
          ownerId: caller.userId,
          slug: resolved.slug,
          slugCustom: resolved.custom,
          apiKeyHash: hashApiKey(apiKey),
          title,
          description,
          orgId: home.orgId,
          backendEnabled,
        });
      } catch (err) {
        if (resolved.custom && isUniqueViolation(err, SLUG_UNIQUE)) {
          return fail("SLUG_TAKEN: that slug is already in use");
        }
        throw err;
      }
      deps.audit.recordAudit({ action: "canvas_create", actorId: caller.userId, targetId: cv.id });
      if (includeDeployKey === false) return ok(briefCanvas(deps.config, cv, "owner"));
      // The key is returned once and never again — same contract as the dashboard.
      // Hand back ready-to-run curl endpoints (with the real key embedded) so an
      // agent that prefers curl never has to probe for the API host.
      return ok({
        ...canvasView(deps.config, cv),
        apiKey,
        deploy: deployEndpoints(deps.config, cv.id, apiKey),
      });
    },
  );

  server.registerTool(...tool("get_canvas"), async ({ id, ref, view }) => {
    if ((id === undefined) === (ref === undefined))
      return fail("INVALID_REQUEST: supply exactly one of id or ref");
    const target = id ?? (ref && (await resolveReference(deps.config, deps.canvases, ref)));
    if (!target) return fail("canvas not found");
    const gate = await requireRole("get_canvas", target);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    if (view === "brief") {
      const brief = briefCanvas(deps.config, cv, gate.role);
      return ok({
        ...brief,
        editorUrl: `${brief.dashboardUrl}/editor`,
        shareUrl: `${brief.dashboardUrl}/share`,
        currentVersion: await currentVersionView(deps.versions, cv),
        publicLinkEnabled: await resolvePublicLinkEnabled(
          deps.canvases,
          cv,
          deps.publicLinksEnabled,
        ),
      });
    }
    const hasPreview = previewVisible(cv, await previewIds([cv.id]));
    // Echo the team grants at any rung (parity with the dashboard share view — team grants
    // live on the people-and-teams list, restricted access model).
    const teamIds = await deps.teams.listTeamIdsForCanvas(cv.id);
    // Endpoints carry a `$CANVAS_KEY` placeholder here — the key is only handed out
    // once, at create. The agent substitutes the key it saved from create_canvas.
    // Deployment coordination readback (R2 / R6 / KTD9): the token a coordinated deploy
    // passes back as its precondition, and the live version's release identity.
    return ok({
      ...(await viewWithIdentity(cv, gate.role, hasPreview, teamIds)),
      // What only the owner may do (R7) — so an agent acting as an editor knows in
      // advance which tools will refuse with OWNER_ONLY.
      ownerOnlyActs: OWNER_ONLY_ACTS,
      deploy: deployEndpoints(deps.config, cv.id),
      publicationToken: cv.publicationToken,
      currentVersion: await currentVersionView(deps.versions, cv),
      // Extra names that redirect to `url` (plan 2026-10-30-1815) — parity with the
      // dashboard's "Also reachable at" list.
      aliases: await aliasViews(cv.id),
    });
  });

  server.registerTool(...tool("compare_versions"), async ({ id, from, to, path, rowKey }) => {
    const gate = await requireRole("compare_versions", id);
    if ("error" in gate) return gate.error;
    try {
      const data = await deps.versionHistory.compare(gate.canvas.id, from, to, path, rowKey);
      const url = new URL(`/canvases/${gate.canvas.id}/versions`, deps.config.baseUrl);
      url.searchParams.set("from", data.from);
      url.searchParams.set("to", data.to);
      if (path) url.searchParams.set("path", path);
      if (path && rowKey !== undefined) url.searchParams.set("rowKey", "key-" + rowKey);
      const stream = (v?: { number: number; versionId: string; path: string }) =>
        v
          ? new URL(
              "/mcp" + previewAsset(gate.canvas.id, v.number, v.versionId, "media", v.path),
              deps.config.baseUrl,
            ).href
          : undefined;
      const recordings =
        "recordings" in data && data.recordings
          ? { before: stream(data.recordings.before), after: stream(data.recordings.after) }
          : undefined;
      return ok({ ...data, recordings, dashboardUrl: url.href });
    } catch (error) {
      if (error instanceof VersionHistoryError) return fail(error.message);
      throw error;
    }
  });
  server.registerTool(
    ...tool("inspect_version"),
    async ({ id, version, versionId, path, preview }) => {
      const gate = await requireRole("inspect_version", id);
      if ("error" in gate) return gate.error;
      try {
        if (preview) {
          const { asset, ...info } = await previewInfo(
            deps,
            gate.canvas.id,
            version,
            versionId,
            path,
          );
          const dashboard = new URL(`/canvases/${gate.canvas.id}/versions`, deps.config.baseUrl);
          dashboard.searchParams.set("preview", String(version));
          dashboard.searchParams.set("versionId", versionId);
          if (path) dashboard.searchParams.set("path", path);
          return ok({
            ...info,
            dashboardUrl: dashboard.href,
            streamUrl: new URL(`/mcp${asset}`, deps.config.baseUrl).href,
          });
        }
        return ok(await deps.versionHistory.inspect(gate.canvas.id, version, versionId, path));
      } catch (error) {
        if (error instanceof VersionHistoryError) return fail(error.message);
        throw error;
      }
    },
  );
  async function historyGuard(cv: Canvas) {
    const [people, teams, publicLink] = await Promise.all([
      deps.canvases.listAllowlist(cv.id),
      deps.teams.listCanvasTeamGrants(cv.id),
      resolvePublicLinkEnabled(deps.canvases, cv, deps.publicLinksEnabled),
    ]);
    const grants = {
      people: people.map((p) => `${p.id}:${p.role}`).sort(),
      teams: teams.map((t) => `${t.teamId}:${t.role}`).sort(),
    };
    const label = [
      `${cv.title} (/${cv.slug})`,
      {
        restricted: "Restricted",
        public_link: publicLink ? "Public link" : "Public link paused",
        whole_org: "Whole organization",
      }[accessModeOf(cv.access)],
      `${people.length} direct grants`,
      `${teams.length} teams`,
      cv.passwordHash ? "Password protected" : "",
      cv.sharedExpiresAt ? `Expiry ${new Date(cv.sharedExpiresAt).toISOString()}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const audience = createHash("sha256")
      .update(
        JSON.stringify([
          cv.id,
          cv.updatedAt,
          cv.access,
          cv.slug,
          !!cv.passwordHash,
          cv.sharedExpiresAt,
          publicLink,
          grants,
        ]),
      )
      .digest("hex");
    return {
      grants: { ...grants, publicLink },
      guard: { token: cv.publicationToken, audience, label },
    };
  }
  server.registerTool(...tool("list_versions"), async ({ id }) => {
    const gate = await requireRole("list_versions", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    const { guard } = await historyGuard(cv);
    const versions = await deps.versions.listByCanvas(cv.id);
    // Who created each version (R18) — one batched identity lookup, shared with HTTP.
    const creators = await resolveVersionCreators(deps.users, versions);
    return ok({
      guard,
      versions: versions.map((v) => ({
        // The immutable id identifies a snapshot even after its number is reused (R2).
        id: v.id,
        number: v.number,
        source: v.source,
        status: v.status,
        createdBy: v.createdBy,
        createdByName: creators.get(v.createdBy)?.name ?? null,
        createdByEmail: creators.get(v.createdBy)?.email ?? null,
        createdAt: v.createdAt,
        fileCount: v.fileCount,
        totalBytes: v.totalBytes,
        releaseId: v.releaseId ?? null,
        current: v.id === cv.currentVersionId,
        downloadUrl: new URL(
          `/mcp/canvases/${cv.id}/versions/${v.number}/download`,
          deps.config.baseUrl,
        ).toString(),
      })),
    });
  });

  server.registerTool(...tool("preview_version_prune"), async ({ id, versions }) => {
    const gate = await requireRole("preview_version_prune", id);
    if ("error" in gate) return gate.error;
    return ok(await deps.versionHistory.previewPrune(gate.canvas, versions));
  });

  server.registerTool(...tool("prune_versions"), async ({ id, versions, expectedVersionIds }) => {
    const gate = await requireMutable("prune_versions", id);
    if ("error" in gate) return gate.error;
    return ok(
      await deps.versionHistory.prune(gate.canvas.id, versions, caller.userId, expectedVersionIds),
    );
  });

  server.registerTool(...tool("delete_version"), async ({ id, version }) => {
    const gate = await requireMutable("delete_version", id);
    if ("error" in gate) return gate.error;
    const result = await deps.versionHistory.deleteHistorical(
      gate.canvas.id,
      version,
      caller.userId,
    );
    switch (result.kind) {
      case "deleted":
        return ok({ ok: true, version: result.version.number });
      case "current":
        return fail("CURRENT_VERSION: make another version current before deleting this one");
      case "not_found":
        return fail("VERSION_NOT_FOUND: no ready version with that number");
      case "unavailable":
        return fail("VERSION_UNAVAILABLE: that version was just removed; list versions again");
    }
  });

  server.registerTool(
    ...tool("deploy_canvas"),
    async ({ id, zipBase64, files, releaseId, expectedPublicationToken }) => {
      // Mirror publish_draft + the HTTP deploy routes: a deploy on an archived/disabled
      // canvas would silently pre-position content that goes live the moment it's
      // restored, defeating the admin freeze. A disabled canvas rejects with the shared
      // DISABLED contract; an archived one keeps the NOT_ACTIVE "unarchive first" message.
      const gate = await requireMutable("deploy_canvas", id);
      if ("error" in gate) return gate.error;
      const cv = gate.canvas;
      if (cv.status !== "active") {
        return fail(
          "NOT_ACTIVE: unarchive this canvas before deploying or changing its live version",
        );
      }
      // Exactly one payload form — an ambiguous both / empty neither is a client error.
      if (zipBase64 != null && files != null) {
        return fail("INVALID_REQUEST: provide either zipBase64 or files, not both");
      }
      if (zipBase64 == null && (files == null || files.length === 0)) {
        return fail("INVALID_REQUEST: provide zipBase64 or a non-empty files array");
      }
      try {
        const commit = { coordination: { releaseId, expectedPublicationToken } };
        let result: Awaited<ReturnType<typeof deps.engine.deploy>>;
        if (files != null) {
          result = await deps.engine.deploy(
            cv,
            "upload",
            fromFilesArray(files),
            caller.userId,
            commit,
          );
        } else {
          // Buffer.from(..,"base64") never throws — it drops invalid chars — so a bad
          // string just yields fewer/zero bytes; the empty guard and the downstream
          // DeployError (caught below) cover malformed input.
          const maxZip = deps.config.deployLimits.maxCanvasBytes + 10 * 1024 * 1024;
          if ((zipBase64 as string).length > 4 * Math.ceil(maxZip / 3))
            return fail("CANVAS_TOO_LARGE: archive exceeds deploy limit");
          const buffer = Buffer.from(zipBase64 as string, "base64");
          if (buffer.length > maxZip) return fail("CANVAS_TOO_LARGE: archive exceeds deploy limit");
          if (buffer.byteLength === 0) return fail("empty deploy");
          result = await deps.engine.deploy(
            cv,
            "api",
            fromZip(buffer, deps.config.deployLimits.maxFileBytes),
            caller.userId,
            { ...commit, authority: { kind: "editor", actor: caller.userId, scope: pinScope } },
          );
        }
        // An already_current result created and activated nothing (R3 / KTD7): no audit event.
        if (result.outcome === "published") {
          deps.audit.recordAudit({
            action: "deploy",
            actorId: caller.userId,
            targetId: cv.id,
            meta: { source: "mcp", version: result.version },
          });
        }
        return ok(result);
      } catch (e) {
        if (e instanceof ArchiveBusy) return fail(`ARCHIVE_BUSY: ${e.message}`);
        // A DeployError carries a stable .code → surface it; anything else is a real
        // bug/infra fault and must propagate (not be flattened into a vague user error).
        return failDeploy(e);
      }
    },
  );

  server.registerTool(
    ...tool("begin_deploy"),
    async ({ id, manifest, releaseId, expectedPublicationToken }) => {
      const gate = await requireMutable("begin_deploy", id);
      if ("error" in gate) return gate.error;
      const cv = gate.canvas;
      if (cv.status !== "active") {
        return fail(
          "NOT_ACTIVE: unarchive this canvas before deploying or changing its live version",
        );
      }
      try {
        const begun = await deps.upload.begin(cv, caller.userId, manifest, {
          releaseId,
          expectedPublicationToken,
        });
        if (begun.alreadyCurrent) return ok(begun.alreadyCurrent);
        return ok({ uploadId: begun.uploadId, missingHashes: begun.missingHashes });
      } catch (e) {
        return failDeploy(e);
      }
    },
  );

  server.registerTool(...tool("add_files"), async ({ id, uploadId, files, operation }) => {
    const gate = await requireMutable("add_files", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    try {
      if (operation && !files)
        return ok(await deps.upload.stagePart("deploy", uploadId, caller.userId, cv.id, operation));
      if (!files || operation)
        throw new DeployError("INVALID_REQUEST", "Provide either files or one part operation.");
      await deps.upload.stageFiles(uploadId, caller.userId, cv.id, files);
      return ok({ staged: files.length });
    } catch (e) {
      return failDeploy(e);
    }
  });

  server.registerTool(
    ...tool("finalize_deploy"),
    async ({ id, uploadId, releaseId, expectedPublicationToken }) => {
      const gate = await requireMutable("finalize_deploy", id);
      if ("error" in gate) return gate.error;
      const cv = gate.canvas;
      if (cv.status !== "active") {
        return fail(
          "NOT_ACTIVE: unarchive this canvas before deploying or changing its live version",
        );
      }
      try {
        const result = await deps.upload.finalize(uploadId, caller.userId, cv.id, {
          releaseId,
          expectedPublicationToken,
        });
        // An already_current result created and activated nothing (R3 / KTD7): no audit event.
        if (result.outcome === "published") {
          deps.audit.recordAudit({
            action: "deploy",
            actorId: caller.userId,
            targetId: cv.id,
            meta: { source: "mcp-upload", version: result.version },
          });
        }
        return ok(result);
      } catch (e) {
        return failDeploy(e);
      }
    },
  );

  server.registerTool(
    ...tool("publish_changes"),
    async ({ id, files, expectedPublicationToken, releaseId }) => {
      const gate = await requireMutable("publish_changes", id);
      if ("error" in gate) return gate.error;
      if (gate.canvas.status !== "active")
        return fail("NOT_ACTIVE: unarchive this canvas before publishing");
      try {
        const result = await publishChanges(deps, gate.canvas, caller.userId, files, {
          expectedPublicationToken,
          releaseId,
        });
        if (result.outcome === "published")
          deps.audit.recordAudit({
            action: "deploy",
            actorId: caller.userId,
            targetId: id,
            meta: { source: "mcp-upload", version: result.version },
          });
        return { ...ok(result), structuredContent: { ...result } };
      } catch (error) {
        return failDeploy(error);
      }
    },
  );

  server.registerTool(
    ...tool("get_canvas_file"),
    async ({ id, path, metadataOnly, prefix, offset, limit }) => {
      const gate = await requireRole("get_canvas_file", id);
      if ("error" in gate) return gate.error;
      const cv = gate.canvas;
      const live = await liveManifest(deps.versions, cv.currentVersionId);
      if (!live) return fail("this canvas has no live version yet");
      const { number: version, manifest } = live;
      const base = canvasUrl(deps.config, cv.slug);
      const publicationToken = cv.publicationToken;
      const paginate = prefix !== undefined || offset !== undefined || limit !== undefined;
      if (path === undefined) {
        const paths = Object.keys(manifest);
        if (!paginate)
          return ok({
            version,
            publicationToken,
            fileCount: paths.length,
            files: manifestFiles(manifest, base),
          });
        const matches = paths.filter((p) => p.startsWith(prefix ?? "")).sort();
        const start = offset ?? 0,
          count = limit ?? 25;
        const page = matches.slice(start, start + count);
        const files = page.map((p) => manifestFile(manifest, base, p));
        return ok({
          version,
          publicationToken,
          fileCount: paths.length,
          total: matches.length,
          offset: start,
          limit: count,
          files,
        });
      }
      if (paginate)
        return fail("INVALID_REQUEST: prefix, limit and offset are for listings only. Omit path.");
      const entry = Object.hasOwn(manifest, path) ? manifest[path] : undefined;
      if (!entry) return fail(`no file at "${path}" in the live version`);
      const metadata = manifestFile(manifest, base, path);
      const { url, mime } = metadata;
      if (metadataOnly)
        return ok({
          version,
          publicationToken,
          path,
          url,
          mime,
          size: entry.size,
          hash: entry.hash,
        });
      // Don't inline a large blob — return metadata so the agent can verify by hash
      // (or fetch the raw bytes over HTTP via the readback endpoint, which has no cap).
      if (entry.size > READBACK_MAX_BYTES) {
        return ok({
          version,
          publicationToken,
          path,
          url,
          size: entry.size,
          mime,
          hash: entry.hash,
          truncated: true,
          note: `file is ${entry.size} bytes (> ${READBACK_MAX_BYTES}); content omitted — verify by hash, or GET ${deployEndpoints(deps.config, cv.id).apiBase}/files?path=${encodeURIComponent(path)}`,
        });
      }
      const bytes = await deps.storage.get(blobKey(cv.id, entry.hash));
      if (!bytes) return fail("file blob missing from storage");
      const text = isTextContentType(mime);
      return ok({
        version,
        publicationToken,
        path,
        url,
        size: entry.size,
        mime,
        hash: entry.hash,
        encoding: text ? "utf8" : "base64",
        content: Buffer.from(bytes).toString(text ? "utf8" : "base64"),
      });
    },
  );

  server.registerTool(
    ...tool("rollback_canvas"),
    async ({ id, version, versionId, expectedPublicationToken, expectedAudience }) => {
      const gate = await requireMutable("rollback_canvas", id);
      if ("error" in gate) return gate.error;
      const cv = gate.canvas;
      if (cv.status !== "active") {
        return fail(
          "NOT_ACTIVE: unarchive this canvas before deploying or changing its live version",
        );
      }
      const target = await deps.versions.findReadyByNumber(cv.id, version);
      if (!target) return fail(`no ready version ${version}`);
      const { guard, grants } = await historyGuard(cv);
      if (
        versionId !== undefined ||
        expectedPublicationToken !== undefined ||
        expectedAudience !== undefined
      ) {
        if (
          versionId !== target.id ||
          expectedPublicationToken !== guard.token ||
          expectedAudience !== guard.audience
        )
          return fail("PUBLICATION_CHANGED: Review the release and its audience again.");
      }
      const activated = await deps.canvases.activateVersion(cv.id, target.id, {
        expectedToken: guard.token,
        expectedCanvasUpdatedAt: cv.updatedAt,
        grants,
        check: {
          actor: caller.userId,
          scope: { tenancyActive: caller.tenancyActive, viewerOrgIds: caller.orgIds },
        },
      });
      if (!activated)
        return fail(
          "PUBLICATION_CHANGED: Check the release, access and your role before trying again.",
        );
      deps.audit.recordAudit({
        action: "rollback",
        actorId: caller.userId,
        targetId: cv.id,
        meta: { version },
      });
      if (deps.hub)
        await deps.hub
          .revalidateCanvas(cv.id)
          .catch((err) => deps.log.warn({ err, canvasId: cv.id }, "hub: revalidateCanvas failed"));
      const published = { ...cv, currentVersionId: target.id, publicationToken: activated };
      await deps.engine
        .recapture(published)
        .catch((err) => deps.log.warn({ err, canvasId: id }, "Cannot queue cover after rollback"));
      return ok({ ...canvasView(deps.config, published), version });
    },
  );

  server.registerTool(...tool("unpublish_canvas"), async ({ id }) => {
    const gate = await requireMutable("unpublish_canvas", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    if (!(await deps.canvases.unpublish(cv.id)))
      return fail("CANNOT_UNPUBLISH: this canvas isn't published");
    deps.audit.recordAudit({
      action: "canvas_unpublish",
      actorId: caller.userId,
      targetId: cv.id,
    });
    // Offline for everyone now → drop live sockets and revoke guest grants so
    // re-publishing later doesn't silently resurrect them (mirrors the route).
    if (deps.hub)
      await deps.hub
        .revalidateCanvas(cv.id)
        .catch((err) => deps.log.warn({ err, canvasId: cv.id }, "hub: revalidateCanvas failed"));
    if (deps.guests)
      await deps.guests
        .revokeAllForCanvas(cv.id)
        .catch((err) =>
          deps.log.error({ err, canvasId: cv.id }, "guests: revokeAllForCanvas failed"),
        );
    return ok({
      url: canvasUrl(deps.config, cv.slug),
      publicationState: "draft",
      currentVersionId: null,
    });
  });

  server.registerTool(...tool("set_capabilities"), async ({ id, ...patch }) => {
    const gate = await requireMutable("set_capabilities", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    const fields = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    if (Object.keys(fields).length === 0) return ok(await viewWithIdentity(cv, gate.role));
    let updated: Canvas;
    try {
      updated = await deps.canvases.updateCapabilities(cv.id, fields);
    } catch (error) {
      if (error instanceof PolicyConflictError) return fail(`${error.code}: ${error.message}`);
      throw error;
    }
    deps.audit.recordAudit({
      action: "capabilities_update",
      actorId: caller.userId,
      targetId: cv.id,
      meta: { changed: Object.keys(fields) },
    });
    if (deps.hub)
      await deps.hub
        .revalidateCanvas(cv.id)
        .catch((err) => deps.log.warn({ err, canvasId: cv.id }, "hub: revalidateCanvas failed"));
    return ok(await viewWithIdentity(updated, gate.role));
  });

  server.registerTool(...tool("set_canvas_slug"), async ({ id, slug, keepOldAsAlias }) => {
    const gate = await requireMutable("set_canvas_slug", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    const result = await renameCanvasSlug(
      slugAliasDeps,
      cv,
      { slug, keepOldAsAlias },
      caller.userId,
    );
    if ("error" in result) return slugFailure(result.error);
    return ok({
      ...canvasView(deps.config, result.canvas),
      aliases: await aliasViews(cv.id),
      deploy: deployEndpoints(deps.config, cv.id),
    });
  });

  server.registerTool(...tool("add_canvas_alias"), async ({ id, slug }) => {
    const gate = await requireMutable("add_canvas_alias", id);
    if ("error" in gate) return gate.error;
    const result = await addCanvasAlias(slugAliasDeps, gate.canvas, slug, caller.userId);
    if ("error" in result) return slugFailure(result.error);
    return ok({ aliases: await aliasViews(gate.canvas.id) });
  });

  server.registerTool(...tool("remove_canvas_alias"), async ({ id, slug }) => {
    const gate = await requireMutable("remove_canvas_alias", id);
    if ("error" in gate) return gate.error;
    const removed = await removeCanvasAlias(slugAliasDeps, gate.canvas, slug, caller.userId);
    if (!removed) return fail("NOT_FOUND: that is not an alias of this canvas");
    return ok({ aliases: await aliasViews(gate.canvas.id) });
  });

  server.registerTool(...tool("regenerate_deploy_key"), async ({ id }) => {
    const gate = await requireMutable("regenerate_deploy_key", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    // Shared with the HTTP route (editor-roles plan U8/KTD11): audited with the acting
    // role; a rotation by a non-owner emails the owner naming the actor.
    const { apiKey } = await rotateDeployKey(
      { canvases: deps.canvases, users: deps.users, audit: deps.audit, notify: deps.invites },
      cv,
      await peopleActorNow(gate.role),
    );
    return ok({ apiKey, deploy: deployEndpoints(deps.config, cv.id, apiKey) });
  });

  server.registerTool(...tool("archive_canvas"), async ({ id }) => {
    const gate = await requireMutable("archive_canvas", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    // The guarded transition only fails for a non-active row: the caller manages the
    // canvas (the gate passed), so this is a state conflict, never a not-found.
    if (!(await deps.canvases.archive(cv.id))) {
      return fail("NOT_ACTIVE: only an active canvas can be archived");
    }
    deps.audit.recordAudit({ action: "canvas_archive", actorId: caller.userId, targetId: cv.id });
    if (deps.hub)
      await deps.hub
        .revalidateCanvas(cv.id)
        .catch((err) => deps.log.warn({ err, canvasId: cv.id }, "hub: revalidateCanvas failed"));
    if (deps.guests)
      await deps.guests
        .revokeAllForCanvas(cv.id)
        .catch((err) =>
          deps.log.error({ err, canvasId: cv.id }, "guests: revokeAllForCanvas failed"),
        );
    return ok(
      canvasView(deps.config, {
        ...cv,
        ...CLEARED_PUBLICATION_FIELDS,
        status: "archived",
      }),
    );
  });

  server.registerTool(...tool("unarchive_canvas"), async ({ id }) => {
    const gate = await requireMutable("unarchive_canvas", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    if (!(await deps.canvases.unarchive(cv.id)))
      return fail("NOT_ARCHIVED: canvas is not archived");
    deps.audit.recordAudit({
      action: "canvas_unarchive",
      actorId: caller.userId,
      targetId: cv.id,
    });
    return ok(await viewWithIdentity({ ...cv, status: "active" }, gate.role));
  });

  server.registerTool(...tool("delete_canvas"), async ({ id }) => {
    // requireMutable enforces the "a DISABLED canvas can't be deleted" rule with the
    // shared DISABLED contract (deleting then admin-restoring would launder the takedown).
    const gate = await requireMutable("delete_canvas", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    await deps.canvases.setStatus(cv.id, "deleted");
    deps.audit.recordAudit({ action: "canvas_delete", actorId: caller.userId, targetId: cv.id });
    if (deps.hub)
      await deps.hub
        .revalidateCanvas(cv.id)
        .catch((err) => deps.log.warn({ err, canvasId: cv.id }, "hub: revalidateCanvas failed"));
    if (deps.guests)
      await deps.guests
        .revokeAllForCanvas(cv.id)
        .catch((err) =>
          deps.log.error({ err, canvasId: cv.id }, "guests: revokeAllForCanvas failed"),
        );
    return ok({ ok: true });
  });

  // ---- Settings (U7) ---------------------------------------------------------

  server.registerTool(...tool("update_canvas"), async ({ id, ...input }) => {
    const gate = await requireMutable("update_canvas", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    const resolution = resolveSettingsUpdate(cv, input, {
      publicLinksEnabled: await (deps.publicLinksEnabled?.() ?? Promise.resolve(true)),
      // The public-link entitlement follows the OWNER's account, whoever acts (KD7/R10).
      ownerCanPublishPublic: await deps.canvases.isOwnerPublishEnabled(cv.ownerId),
      actorIsOwner: gate.role === "owner",
      publicEdgeCacheTtlSec: deps.config.serving.publicEdgeCacheTtlSec,
      now: Date.now(),
      tenancyActive: !!deps.config.org.name,
    });
    if (!resolution.ok) return fail(`${resolution.code}: ${resolution.message}`);
    const { patch, password, targetAccess, warning } = resolution;

    // Legacy `teamIds` (plan 003 U6) — the SAME shared resolver the management PATCH route
    // uses (agent-native parity): when sent, it replaces the VIEWER-role team grants after
    // validating owner-team membership (KTD4); an empty set is refused. Team grants live on
    // the people-and-teams list and apply at every rung (restricted access model), so a
    // rung change never clears them. Resolved before mutating, then committed with the
    // canvas row.
    let teamGranted = false;
    let viewerTeamIds: string[] | undefined;
    {
      const grant = await resolveTeamGrant(deps.teams, caller.userId, {
        canvasOrgId: cv.orgId,
        currentAccess: cv.access,
        targetAccess,
        teamIds: input.teamIds,
      });
      if (grant.kind === "error") {
        return fail(
          grant.code === "TEAM_REQUIRED"
            ? "TEAM_REQUIRED: pick at least one team to share with"
            : "TEAM_FORBIDDEN: you can only share with teams you belong to in this org",
        );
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
        actorId: caller.userId,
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
    // Audit a rung/discoverability change OR a grant-only change to the team set
    // (parity with the route).
    if (targetAccess !== undefined || discoverabilityChanged || teamGranted || linkPreviewChanged) {
      deps.audit.recordAudit({
        action: "share_change",
        actorId: caller.userId,
        targetId: cv.id,
        meta: {
          access: targetAccess ?? cv.access,
          ...(discoverabilityChanged ? { discoverability: patch.discoverability } : {}),
          ...(teamGranted ? { teamsChanged: true } : {}),
          ...(linkPreviewChanged ? { linkPreview: patch.linkPreview } : {}),
        },
      });
    }
    if (deps.hub) {
      await deps.hub.revalidateCanvas(cv.id).catch(() => {});
      if (typeof password === "string") await deps.hub.dropGatedNonOwners(cv.id).catch(() => {});
    }
    // Echo the resolved team grants at any rung (read-your-writes).
    const teamIds = await deps.teams.listTeamIdsForCanvas(updated.id);
    // Identity rides on the mutation's echo too (review #10): the doc promises
    // `role`/`owner` on update_canvas exactly like get_canvas.
    const view = await viewWithIdentity(updated, gate.role, false, teamIds);
    return ok(warning ? { ...view, warning } : view);
  });

  server.registerTool(...tool("set_canvas_preview"), async ({ id, image, keepScreenshot }) => {
    const gate = await requireMutable("set_canvas_preview", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    if (keepScreenshot) {
      if (image !== undefined) return fail("INVALID_INPUT: pass image or keepScreenshot, not both");
      const kept = await keepScreenshotAsCover(
        { storage: deps.storage, canvases: deps.canvases, previewIds },
        cv,
      );
      if (!kept.ok) return fail(`${kept.code}: ${kept.message}`);
      if (kept.changed) {
        deps.audit.recordAudit({
          action: "settings_update",
          actorId: caller.userId,
          targetId: cv.id,
          meta: { previewMode: "custom", source: "screenshot" },
        });
      }
      return ok(await viewWithIdentity(kept.canvas, gate.role, true));
    }
    if (image === undefined) {
      // Clear is custom-only — never delete a legitimately auto-captured screenshot.
      const { canvas: updated, changed } = await clearCustomCover(deps, cv);
      if (!changed) return ok(await viewWithIdentity(updated, gate.role));
      await deps.engine.recapture(updated);
      deps.audit.recordAudit({
        action: "settings_update",
        actorId: caller.userId,
        targetId: cv.id,
        meta: { previewMode: "auto" },
      });
      return ok(await viewWithIdentity(updated, gate.role));
    }
    const bytes = new Uint8Array(Buffer.from(image, "base64"));
    if (bytes.byteLength === 0) return fail("INVALID_IMAGE: empty image");
    // Cap the decoded bytes BEFORE handing them to sharp — sharp bounds the decoded
    // pixel count, not the compressed input size, so a large valid encode would
    // otherwise allocate freely. Mirrors the HTTP PUT /:id/preview body limit.
    if (bytes.byteLength > PREVIEW_UPLOAD_MAX_BYTES) {
      return fail("IMAGE_TOO_LARGE: image exceeds the preview image limit");
    }
    let renditions: Awaited<ReturnType<typeof encodeRenditions>>;
    try {
      renditions = await encodeRenditions(bytes);
    } catch (err) {
      // A codec crash / OOM / unexpected format is invisible without this — the
      // user-facing fail stays generic, but operators get a server-side trace.
      deps.log.warn({ err, canvasId: cv.id }, "set_canvas_preview encodeRenditions failed");
      return fail("INVALID_IMAGE: could not read that image");
    }
    const updated = await uploadCover(deps, cv.id, renditions);
    deps.audit.recordAudit({
      action: "settings_update",
      actorId: caller.userId,
      targetId: cv.id,
      meta: { previewMode: "custom" },
    });
    return ok(await viewWithIdentity(updated, gate.role));
  });

  // ---- Sharing & access (U4 / editor-roles plan U4-U5) --------------------------
  // Every people-list tool wraps the SAME people service the management routes wrap.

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
    log: deps.log,
  });

  const peopleFail = (err: PeopleError): ToolResult =>
    err.code === "NOT_FOUND" ? fail("access entry not found") : fail(`${err.code}: ${err.message}`);
  void PEOPLE_ERROR_STATUS;

  function addPersonFailure(status: string): ToolResult | null {
    if (status === "policy_blocked")
      return fail("NOT_PERMITTED: that email can't be added from here");
    if (status === "auth_admission_required")
      return fail(
        "AUTH_ADMISSION_REQUIRED: that email must be admitted by the configured identity provider first",
      );
    if (status === "blocked") return fail("BLOCKED: that account is blocked");
    if (status === "rate_limited") return fail("RATE_LIMITED: too many invites — try again later");
    return null;
  }

  async function addCanvasPerson(
    gate: { canvas: Canvas; role: ManagementRole },
    input: AddPersonInput,
  ) {
    const r = await people.addPerson(gate.canvas, await peopleActorNow(gate.role), input);
    if (!r.ok) return peopleFail(r);
    const failure = addPersonFailure(r.result.status);
    if (failure) return failure;
    return ok({
      ok: true,
      status: r.result.status,
      ...(r.result.emailDelivery ? { emailDelivery: r.result.emailDelivery } : {}),
      role: r.role,
    });
  }

  server.registerTool(...tool("search_people"), async ({ context, canvasId, teamId, q }) => {
    const input =
      context === "canvas"
        ? canvasId
          ? { context: "canvas" as const, canvasId, q }
          : null
        : teamId
          ? { context: "team" as const, teamId, q }
          : null;
    if (!input) return fail("INVALID_REQUEST: missing canvasId or teamId for context");
    const result = await searchPersonSuggestions(
      deps,
      { id: caller.userId, isAdmin: false, orgIds: caller.orgIds },
      input,
    );
    if (!result.ok) return fail("not found");
    return ok({ people: result.people });
  });

  server.registerTool(...tool("get_link_card"), async ({ id, includeCover }) => {
    const gate = await requireRole("get_link_card", id);
    if ("error" in gate) return gate.error;
    const card = await signedOutCard(gate.canvas, deps);
    const result = ok(card);
    // Only the manager's app receives a bounded inline thumbnail. No bearer URL,
    // draft content or externally hosted artwork is copied into the conversation.
    if (includeCover && (card.image === "custom" || card.image === "cover")) {
      const bytes = await deps.storage.get(screenshotKey(id, "thumb")).catch(() => null);
      if (bytes && bytes.length <= 65536) {
        const fresh = await requireRole("get_link_card", id);
        if ("error" in fresh) return fresh.error;
        if (JSON.stringify(card) !== JSON.stringify(await signedOutCard(fresh.canvas, deps)))
          return fail("Sharing changed. Reopen Share.");
        return {
          ...result,
          _meta: { cover: `data:image/webp;base64,${Buffer.from(bytes).toString("base64")}` },
        };
      }
    }
    return result;
  });
  server.registerTool(...tool("explain_access"), async ({ id, entryId, memberId }) => {
    const gate = await requireRole("explain_access", id);
    if ("error" in gate) return gate.error;
    const answer = await explainAccess(
      deps,
      gate.canvas,
      await people.list(gate.canvas),
      {
        id: caller.userId,
        isAdmin: false,
        orgIds: caller.orgIds,
        tenancyActive: caller.tenancyActive,
      },
      entryId,
      memberId,
    );
    return answer ? ok(answer) : fail("access entry not found");
  });

  server.registerTool(...tool("list_access"), async ({ id }) => {
    const gate = await requireRole("list_access", id);
    if ("error" in gate) return gate.error;
    const entries = await people.list(gate.canvas);
    // Owner-only projection (review #7), the same one the dashboard's picker uses.
    if (gate.role !== "owner") return ok({ entries });
    return ok({ entries, transferCandidates: await ownership.transferCandidates(gate.canvas) });
  });

  server.registerTool(
    ...tool("grant_access"),
    async ({ id, email, teamId, role, file, notify }) => {
      if ((email ? 1 : 0) + (teamId ? 1 : 0) !== 1) {
        return fail("INVALID_REQUEST: pass exactly one of email or teamId");
      }
      if (teamId && file) return fail("INVALID_REQUEST: a file may only accompany an email");
      const gate = await requireMutable("grant_access", id);
      if ("error" in gate) return gate.error;
      if (teamId) {
        const r = await people.addTeam(gate.canvas, await peopleActorNow(gate.role), {
          teamId,
          role,
          notify,
        });
        if (!r.ok) return peopleFail(r);
        return ok(r);
      }
      return addCanvasPerson(gate, { email: email as string, role, mode: "add", file, notify });
    },
  );

  server.registerTool(...tool("invite_to_canvas"), async ({ id, email, role, notify }) => {
    const gate = await requireMutable("invite_to_canvas", id);
    if ("error" in gate) return gate.error;
    return addCanvasPerson(gate, { email, role, mode: "invite", notify });
  });

  server.registerTool(...tool("revoke_access"), async ({ id, entryId }) => {
    const gate = await requireMutable("revoke_access", id);
    if ("error" in gate) return gate.error;
    const r = await people.remove(gate.canvas, await peopleActorNow(gate.role), entryId);
    if (!r.ok) return peopleFail(r);
    return ok({ ok: true });
  });

  // ---- Ownership transfer (editor-roles plan U7) — owner-only -------------------------
  const ownership = ownershipService({
    canvases: deps.canvases,
    users: deps.users,
    teams: deps.teams,
    orgMembership: makeOrgMembershipResolver(deps.orgs, deps.orgMembers),
    tenancyActive: caller.tenancyActive,
    audit: deps.audit,
    hub: deps.hub,
    notify: deps.invites,
    log: deps.log,
  });

  server.registerTool(...tool("transfer_canvas"), async ({ id, toUserId }) => {
    const gate = await requireMutable("transfer_canvas", id);
    if ("error" in gate) return gate.error;
    const identity = await identityNow();
    const r = await ownership.transfer(
      gate.canvas,
      { id: caller.userId, name: identity.name },
      toUserId,
    );
    if (!r.ok) return fail(`${r.code}: ${r.message}`);
    return ok({
      ok: true,
      canvas: canvasView(deps.config, r.canvas),
      previousOwnerEditor: r.previousOwnerEditor,
      publicLinkReverted: r.publicLinkReverted,
    });
  });

  server.registerTool(...tool("set_access_role"), async ({ id, entryId, role, notify }) => {
    const gate = await requireMutable("set_access_role", id);
    if ("error" in gate) return gate.error;
    const r = await people.setRole(
      gate.canvas,
      await peopleActorNow(gate.role),
      entryId,
      role,
      notify,
    );
    if (!r.ok) return peopleFail(r);
    return ok(r);
  });

  // ---- Clone + usage (U5) ----------------------------------------------------

  server.registerTool(...tool("clone_canvas"), async ({ id }) => {
    const source = await deps.canvases.findById(id);
    if (!source || source.status === "deleted") return fail("canvas not found");
    const eligible = await isCloneEligibleForMember(
      source,
      principal,
      {
        canvases: deps.canvases,
        teams: deps.teams,
        publicLinksEnabled: deps.publicLinksEnabled,
        tenancyActive: caller.tenancyActive,
      },
      Date.now(),
    );
    if (!eligible) return fail("canvas not found");
    const { canvas } = await deps.clone.clone(source, caller.userId);
    deps.audit.recordAudit({
      action: "canvas_clone",
      actorId: caller.userId,
      targetId: canvas.id,
      meta: { from: source.id },
    });
    return ok(canvasView(deps.config, canvas));
  });

  server.registerTool(...tool("get_canvas_usage"), async ({ id }) => {
    const gate = await requireRole("get_canvas_usage", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    return ok(await fetchCanvasUsage(deps, cv.id));
  });

  // ---- Teams (plan 003 U6) ---------------------------------------------------
  // Self-serve team management, wrapping the SAME teamsService + teams repo the HTTP
  // routes use (agent-native parity; identical denials + audit events). Admin cross-
  // owner team actions are NOT here — they live on the dedicated admin routes.

  server.registerTool(...tool("create_team"), async ({ orgId, name }) => {
    const r = await deps.teamsService.create(await teamActorNow(), {
      orgId: orgId ?? null,
      name,
    });
    if (!r.ok) return fail(TEAM_FAIL[r.error]);
    const { team } = r;
    return ok({ id: team.id, orgId: team.orgId, name: team.name, slug: team.slug });
  });

  server.registerTool(...tool("list_teams"), async () => {
    // Shared resolver, isAdmin=false on the MCP surface (admin cross-owner team actions
    // live on the admin routes, not here) — so canManage == created-by-you.
    const teams = await resolveVisibleTeams(deps.teams, caller.userId, caller.orgIds, false);
    return ok({ teams });
  });

  server.registerTool(...tool("rename_team"), async ({ id, name }) => {
    const r = await deps.teamsService.rename(await teamActorNow(), id, name);
    if (!r.ok) return fail(TEAM_FAIL[r.error]);
    return ok({ id: r.team.id, name: r.team.name });
  });

  server.registerTool(...tool("delete_team"), async ({ id }) => {
    const r = await deps.teamsService.remove(await teamActorNow(), id);
    if (!r.ok) return fail(TEAM_FAIL[r.error]);
    return ok({ ok: true });
  });

  server.registerTool(...tool("add_team_member"), async ({ id, email }) => {
    const r = await deps.teamsService.addMemberByEmail(await teamActorNow(), id, email);
    if (!r.ok) return fail(TEAM_FAIL[r.error]);
    return ok(
      r.emailDelivery ? { status: r.status, emailDelivery: r.emailDelivery } : { status: r.status },
    );
  });

  server.registerTool(...tool("remove_team_member"), async ({ id, userId }) => {
    const r = await deps.teamsService.removeMember(await teamActorNow(), id, userId);
    if (!r.ok) return fail(TEAM_FAIL[r.error]);
    return ok({ ok: true });
  });

  server.registerTool(...tool("cancel_team_invite"), async ({ id, inviteId }) => {
    const r = await deps.teamsService.cancelPendingInvite(await teamActorNow(), id, inviteId);
    if (!r.ok) {
      // The shared TARGET_NOT_FOUND text is written for add/remove ("no account with
      // that email...") and would steer an agent wrong here — the id is stale/consumed.
      if (r.error === "TARGET_NOT_FOUND") {
        return fail(
          "TARGET_NOT_FOUND: no such pending invite on this team — it may already be " +
            "consumed or canceled; refresh list_team_members",
        );
      }
      return fail(TEAM_FAIL[r.error]);
    }
    return ok({ ok: true });
  });

  server.registerTool(...tool("list_team_members"), async ({ id }) => {
    // Wraps teamsService.roster — the SAME implementation as the HTTP roster route
    // (agent-native parity), so pending rows carry the `id` cancel_team_invite needs.
    const r = await deps.teamsService.roster(await teamActorNow(), id);
    if (!r.ok) return fail(TEAM_FAIL[r.error]);
    return ok(r.roster);
  });

  server.registerTool(...tool("list_shared_canvases"), async ({ query, sort, limit, offset }) => {
    // Shared read (same as HTTP /api/canvases/shared), so projection and policy can't
    // drift between surfaces.
    const shared = await listSharedCanvases(deps, {
      viewerId: caller.userId,
      viewerOrgIds: caller.orgIds,
      tenancyActive: caller.tenancyActive,
      now: Date.now(),
      q: query,
      sort,
      limit: limit ?? 50,
      offset: offset ?? 0,
    });
    const previews = await previewIds(shared.items.map((s) => s.canvas.id));
    return ok({
      total: shared.total,
      limit: limit ?? 50,
      offset: offset ?? 0,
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
    });
  });

  // Draft / editor-loop tools (get/read/write/delete/rename/publish/restore) — split
  // into their own module to keep this registry under the file-size bar.
  registerDraftTools(server, deps, caller, requireRole, requireMutable);

  return server;
}
