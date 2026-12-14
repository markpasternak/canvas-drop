import type { Config } from "@canvas-drop/shared";
import {
  parseRuntimePolicy,
  dataPermissions as projectDataPermissions,
  rightAllows,
  runtimePermissions,
} from "@canvas-drop/shared";
import type { Canvas, User } from "@canvas-drop/shared/db";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { UpgradeWebSocket } from "hono/ws";
import type { QuotaResolver } from "../admin/settings-service.js";
import type { ModelProvider } from "../ai/provider.js";
import type { AuditLog } from "../audit/audit-log.js";
import {
  decideCanvasAccess,
  requestPrincipal,
  resolveAccessContext,
} from "../canvas/authorization.js";
import { capabilityGlobals, requireCapability } from "../canvas/capability-guard.js";
import type { FilesService } from "../canvas/files-service.js";
import { GATE_COOKIE, verifyGrant } from "../canvas/password-gate.js";
import { isOwnerOf } from "../canvas/role.js";
import type { AiUsageRepository } from "../db/repositories/ai-usage.js";
import type { AuthoringUsageRepository } from "../db/repositories/authoring-usage.js";
import type { CanvasesRepository } from "../db/repositories/canvases.js";
import type { KvRepository } from "../db/repositories/kv.js";
import type { TeamsRepository } from "../db/repositories/teams.js";
import type { UsageEventsRepository } from "../db/repositories/usage-events.js";
import type { DeployEngine } from "../deploy/engine.js";
import {
  applyCors,
  canvasApiIsolation,
  expectedCanvasOrigin,
} from "../http/canvas-api-isolation.js";
import type { AppEnv } from "../http/types.js";
import type { RealtimeHub } from "../realtime/hub.js";
import { type AiSettings, canvasAiRoutes } from "./canvas-ai.js";
import { type AuthoringSettings, canvasAuthoringRoutes } from "./canvas-authoring.js";
import { canvasCollectionRoutes } from "./canvas-collections.js";
import {
  type CanvasConnectionsDeps,
  canvasConnectionStatusRoutes,
  canvasConnectionsRoutes,
  isConnectionRuntimeRoute,
} from "./canvas-connections.js";
import { canvasFilesRoutes } from "./canvas-files.js";
import { canvasKvRoutes } from "./canvas-kv.js";
import { canvasRealtimeRoutes } from "./canvas-realtime.js";
import { canvasSubmissionRoutes } from "./canvas-submissions.js";

export interface CanvasApiDeps {
  config: Config;
  canvases: CanvasesRepository;
  /** Effective instance-wide public-link gate. Omitted in focused tests: defaults on. */
  publicLinksEnabled?: () => Promise<boolean>;
  /** Teams store (plan 003 U4) — resolves the `team` rung for the runtime API gate.
   *  Optional: omitted in suites that don't exercise teams (a team canvas then matches
   *  no one — fail-closed). */
  teams?: Pick<
    TeamsRepository,
    | "teamMatch"
    | "setCanvasTeams"
    | "listCanvasTeamGrants"
    | "findByIds"
    | "listCanvasTeamGrantsForUser"
  >;
  kv: KvRepository;
  files: FilesService;
  usage: UsageEventsRepository;
  /** Admin-granted outbound connections. Omitted only by focused legacy tests. */
  connections?: Omit<CanvasConnectionsDeps, "config" | "usage">;
  /** Audit sink (M7) — KV/file MUTATIONS are recorded for the §12.1.8 security
   *  trail. Optional so an AI/realtime-only suite needn't wire it; app.ts always
   *  provides it in production. */
  audit?: AuditLog;
  /** Admin-tunable quota resolver (M7) — threaded to the KV route's key-limit check. */
  quota?: QuotaResolver;
  aiUsage: AiUsageRepository;
  /** Ready provider for the AI primitive — tests inject a fake. */
  aiProvider?: ModelProvider;
  /** Production: builds the provider from the effective key (DB override ?? env). */
  makeAiProvider?: (apiKey: string) => ModelProvider;
  /** Unified settings (effective model allowlist + provider key); omitted in unit tests. */
  settings?: AiSettings;
  /** Deploy engine — required to mount the authoring route (create + deploy canvas B). */
  engine?: DeployEngine;
  /** Authoring metering repo — required to mount the authoring route. */
  authoringUsage?: AuthoringUsageRepository;
  /** Effective authoring switch + policy (DB override ?? env); omitted → config fallback. */
  authoringSettings?: AuthoringSettings;
  /**
   * Realtime wiring. Present only when a WebSocket adaptor is available (the Node
   * server in index.ts, or a WS integration test). Omitted in plain unit tests —
   * the realtime route is then simply not mounted.
   */
  realtime?: { hub: RealtimeHub; upgradeWebSocket: UpgradeWebSocket };
}

/**
 * Canvas-facing runtime API (§11.4, plan 007 / M6), mounted at `/v1/c/:slug`.
 * Runs after the auth gateway (login enforced, §12.0 #1). Pipeline: resolve +
 * authorize the canvas from the path slug → cross-canvas isolation + CORS
 * (§12.0 #4) → per-route `requireCapability` (plan 006). The primitives (me/kv/
 * files) are thin handlers behind this seam; AI + realtime arrive in M9.
 */
export function canvasApiRoutes(deps: CanvasApiDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // Resolve + authorize the canvas from the path slug into c.get("canvas").
  app.use(
    "*",
    createMiddleware<AppEnv>(async (c, next) => {
      const slug = c.req.param("slug");
      if (!slug) return c.json({ code: "NOT_FOUND" }, 404);
      // Apply credentialed CORS up-front (subdomain mode) for a request from this
      // canvas's own origin, so the EARLY refusals below (STATIC_ONLY on a public
      // canvas, password gate, not-found) reach the SDK as readable JSON errors
      // instead of opaque "blocked by CORS" failures. A mismatched/cross-canvas
      // origin gets no header and is rejected by canvasApiIsolation below.
      const reqOrigin = c.req.header("origin");
      const expectedOrigin = expectedCanvasOrigin(deps.config, slug);
      if (reqOrigin && expectedOrigin && reqOrigin === expectedOrigin) {
        applyCors(c, reqOrigin);
      }
      const canvas = await deps.canvases.findBySlug(slug);
      const principal = requestPrincipal(c);
      const ctx = await resolveAccessContext(
        deps.canvases,
        deps.teams ?? { teamMatch: async () => false },
        canvas,
        principal,
        { publicLinksEnabled: deps.publicLinksEnabled, tenancyActive: !!deps.config.org.name },
      );
      const decision = decideCanvasAccess(canvas, principal, Date.now(), {
        ...ctx,
        tenancyActive: !!deps.config.org.name,
      });
      if (decision.action === "deny") {
        return c.json({ code: decision.reason.toUpperCase() }, decision.status);
      }
      // Password gate: a shared, password-protected canvas's API stays closed
      // until the viewer has satisfied the gate (same lock as the content path —
      // §12.0 #3). The owner bypasses it (needsPasswordGate is false for them); a
      // non-owner admin faces the gate like any other member.
      if (
        decision.needsPasswordGate &&
        !verifyGrant(deps.config.sessionSecret, canvas as Canvas, getCookie(c, GATE_COOKIE))
      ) {
        return c.json({ code: "PASSWORD_REQUIRED" }, 403);
      }
      if (decision.needsPasswordGate)
        c.set("verifiedPasswordVersion", (canvas as Canvas).passwordVersion);
      c.set("canvas", canvas as Canvas);
      c.set(
        "runtimeRole",
        principal.kind === "member" && isOwnerOf(canvas as Canvas, principal.id)
          ? "owner"
          : ctx.editorMatch
            ? "editor"
            : "viewer",
      );
      c.set("staticOnly", decision.staticOnly);
      // Public Connections are the only opt-in exception to the static-only gate.
      // Their handlers require an explicit admin grant; identity/storage stay closed.
      if (decision.staticOnly && !(deps.connections && isConnectionRuntimeRoute(c))) {
        return c.json(
          { code: "STATIC_ONLY", message: "This canvas is public and static-only." },
          403,
        );
      }
      // A guest reaches the primitives as a known, attributable principal (U9). The
      // downstream routes attribute by `c.get("user").id`; set a synthetic user so
      // KV/files/realtime/usage are attributed to `guest:<inviteId>` (KTD2) and
      // `me()` returns the guest's email. AI is gated separately (canvas-ai.ts).
      if (principal.kind === "guest") {
        // A complete, guest-safe synthetic User (no `as` escape hatch, so a new User
        // column forces a guest-safe default here rather than silently reading
        // `undefined`). A guest never holds org capabilities (isAdmin / canPublishPublic).
        const guestUser: User = {
          id: principal.id,
          providerSub: principal.id,
          email: principal.email,
          name: principal.email,
          avatarUrl: null,
          isAdmin: false,
          isBlocked: false,
          canPublishPublic: false,
          createdAt: Date.now(),
          lastSeenAt: null,
        };
        c.set("user", guestUser);
      }
      await next();
    }),
  );

  // Cross-canvas isolation + credentialed CORS (§12.0 #4, §9.4).
  app.use("*", canvasApiIsolation(deps.config));

  // Identity primitive (U5): minimal projection (NO isAdmin), identity-capability
  // gated (→ 403 when backend is off). Explicit fields, never a row spread.
  app.get("/me", requireCapability("identity", deps.config), async (c) => {
    const u = c.get("user");
    // `kind` lets canvas code branch on member vs guest (anonymous never reaches
    // the runtime API — it's refused above as static-only). U9.
    const kind = c.get("principal")?.kind === "guest" ? "guest" : "member";
    const canvas = c.get("canvas") as Canvas;
    const canvasRole = c.get("runtimeRole") ?? "viewer";
    const globals = capabilityGlobals(deps.config);
    if (deps.settings) globals.aiEnabled = await deps.settings.aiEnabled();
    // The authoring instance switch is read per request from the admin settings, exactly as
    // the authoring route reads it — otherwise `permissions.canCreateCanvas` reports false on
    // an instance whose operator enabled authoring in Admin → Settings rather than by env.
    if (deps.authoringSettings)
      globals.authoringEnabled = await deps.authoringSettings.authoringEnabled();
    const connections = (await deps.connections?.service.listForCanvas(canvas.id)) ?? [];
    const policy = parseRuntimePolicy(canvas.runtimePolicy);
    const permissions = runtimePermissions(
      canvas,
      canvasRole,
      globals,
      connections.some((connection) => connection.available),
    );
    permissions.canCreateCanvas &&= kind === "member";
    const dataPermissions = (entries: typeof policy.collections, enabled: boolean) =>
      Object.fromEntries(
        Object.entries(entries).map(([name, entry]) => [
          name,
          projectDataPermissions(entry, canvasRole, u.id, enabled),
        ]),
      );
    const connectionPermissions = Object.fromEntries(
      connections.map((connection) => {
        const setting = policy.connections[connection.key];
        const allowed =
          connection.available &&
          rightAllows(
            setting?.audience ?? (canvas.connectionsAudience as "editors" | "viewers"),
            canvasRole,
            u.id,
          );
        const methods = allowed
          ? connection.allowedMethods.filter(
              (method) => !setting?.methods || setting.methods.includes(method),
            )
          : [];
        return [
          connection.key,
          {
            invoke: allowed && methods.length > 0,
            methods,
          },
        ];
      }),
    );
    permissions.canUseConnections = Object.values(connectionPermissions).some(
      (value) => value.invoke && value.methods.length > 0,
    );
    // Teams on THIS canvas's people-and-teams list that the caller belongs to, with the
    // role each grant carries here — so canvas code can shape its UI per team. Only the
    // caller's own memberships, and only teams granted on this canvas: unrelated
    // memberships never reach the page. A UI hint like `permissions`; every server
    // operation rechecks authority. A team's role is reported as it applies to THIS
    // caller: `canvasRole` is authoritative, so an editor grant that does not lift the
    // caller's role here (the editor predicate also requires the canvas's home org under
    // active tenancy, a personal team's grant does not) reads as `viewer`.
    const editorHere = canvasRole === "owner" || canvasRole === "editor";
    const teams =
      kind === "member" && deps.teams
        ? (
            await deps.teams.listCanvasTeamGrantsForUser(
              canvas.id,
              u.id,
              c.get("orgIds") ?? new Set<string>(),
            )
          )
            .map((grant) => ({
              id: grant.teamId,
              name: grant.teamName,
              role: editorHere ? grant.role : ("viewer" as const),
            }))
            .sort((a, b) => a.name.localeCompare(b.name))
        : [];
    c.header("Cache-Control", "private, no-store");
    return c.json({
      id: u.id,
      email: u.email,
      name: u.name,
      avatarUrl: u.avatarUrl,
      kind,
      canvasRole,
      teams,
      permissions,
      resources: {
        collections: dataPermissions(policy.collections, permissions.canReadSharedData),
        fileGroups: dataPermissions(policy.fileGroups, canvas.backendEnabled && canvas.capFiles),
        channels: Object.fromEntries(
          Object.entries(policy.channels).map(([name, entry]) => [
            name,
            Object.fromEntries(
              Object.entries(entry).map(([op, audience]) => [
                op,
                canvas.backendEnabled &&
                  canvas.capRealtime &&
                  globals.realtimeEnabled &&
                  rightAllows(audience, canvasRole, u.id),
              ]),
            ),
          ]),
        ),
        connections: connectionPermissions,
      },
    });
  });

  // KV primitive (U6) and Files primitive (U7).
  app.route("/kv", canvasKvRoutes(deps));
  app.route("/submissions", canvasSubmissionRoutes(deps));
  app.route("/collections", canvasCollectionRoutes(deps));
  app.route("/files", canvasFilesRoutes(deps));

  if (deps.connections) {
    app.route(
      "/connection-status",
      canvasConnectionStatusRoutes({ config: deps.config, usage: deps.usage, ...deps.connections }),
    );
    app.route(
      "/connections",
      canvasConnectionsRoutes({ config: deps.config, usage: deps.usage, ...deps.connections }),
    );
  }

  // AI primitive (M9, area H). Behind requireCapability("ai") inside the router.
  app.route(
    "/ai",
    canvasAiRoutes({
      config: deps.config,
      aiUsage: deps.aiUsage,
      provider: deps.aiProvider,
      makeProvider: deps.makeAiProvider,
      settings: deps.settings,
    }),
  );

  // Authoring primitive (plan 2026-07-04). Behind requireCapability("authoring") inside
  // the router. Mounted only when the deploy engine + metering repo are wired (always in
  // production; omitted in focused unit suites that don't exercise it).
  if (deps.engine && deps.authoringUsage && deps.audit) {
    app.route(
      "/authoring",
      canvasAuthoringRoutes({
        config: deps.config,
        canvases: deps.canvases,
        engine: deps.engine,
        authoringUsage: deps.authoringUsage,
        audit: deps.audit,
        settings: deps.authoringSettings,
        publicLinksEnabled: deps.publicLinksEnabled,
        teams: deps.teams,
        hub: deps.realtime?.hub,
      }),
    );
  }

  // Realtime primitive (M9, area R). Mounted only when a WebSocket adaptor is wired
  // (Node server / WS integration test). The handshake inherits the resolve +
  // password-gate + isolation middleware above; capability is checked post-101.
  if (deps.realtime) {
    app.route(
      "/realtime",
      canvasRealtimeRoutes({
        config: deps.config,
        hub: deps.realtime.hub,
        usage: deps.usage,
        upgradeWebSocket: deps.realtime.upgradeWebSocket,
      }),
    );
  }

  return app;
}
