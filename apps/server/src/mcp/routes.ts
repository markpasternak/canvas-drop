import {
  authenticateClient,
  authorizeHandler,
  clientRegistrationHandler,
  createOAuthMetadata,
  tokenHandler,
  wellKnownRouter,
} from "@hono/mcp/auth";
import {
  InvalidRequestError,
  OAuthError,
  ServerError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import {
  type OAuthClientInformationFull,
  OAuthTokenRevocationRequestSchema,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { makeOrgMembershipResolver } from "../auth/org-membership.js";
import type { AuthStrategy } from "../auth/strategy.js";
import { bearerToken } from "../canvas/api-key.js";
import { memberPrincipal } from "../canvas/authorization.js";
import { classifyMutability } from "../canvas/owner-guard.js";
import { loadManagementGrant } from "../canvas/role.js";
import { VersionHistoryError } from "../canvas/version-history.js";
import { previewRoute, serveVersionPreview } from "../canvas/version-preview.js";
import type { AllowedEmailsRepository } from "../db/repositories/allowed-emails.js";
import type { OauthRepository } from "../db/repositories/oauth.js";
import { ArchiveBusy } from "../deploy/archive.js";
import { errorResponse, wantsHtmlError } from "../http/error-pages.js";
import { HOUR_MS, type RateLimitStore, takeToken } from "../http/rate-limit.js";
import { smallFormLimit } from "../http/small-form.js";
import type { AppEnv } from "../http/types.js";
import { directMax } from "../upload/transfer.js";
import { type McpAuditSink, McpOAuthProvider } from "./provider.js";
import { buildMcpServer, type McpToolDeps } from "./server.js";
import { minRoleOf } from "./tool-roles.js";
import { putPortable } from "./transfer.js";

/**
 * The OAuth-layer deps for the remote MCP routes. Everything the tool server needs
 * comes from {@link McpToolDeps} (extended below) so the two interfaces can't drift —
 * a new tool dependency is added in one place and flows straight through to
 * `buildMcpServer`. This interface adds only the OAuth / transport-layer extras.
 */
export interface McpRoutesDeps extends McpToolDeps {
  strategy: AuthStrategy;
  allowedEmails: Pick<AllowedEmailsRepository, "isAllowed">;
  oauth: OauthRepository;
  /** Optional OAuth-lifecycle audit sink (U6); the tool layer uses `audit` directly. */
  oauthAudit?: McpAuditSink;
  /** Shared rate-limit store (U6) — throttles tool calls per authenticated caller. */
  rateLimitStore?: RateLimitStore;
}

/** Headroom above the configured canvas cap for the JSON-RPC + base64 framing overhead
 *  of the largest in-band MCP payload (a single-call deploy or a custom-preview image). */
const MCP_BODY_HEADROOM_BYTES = 10 * 1024 * 1024;
export function mcpBodySize(limits: { maxCanvasBytes: number; maxFileBytes: number }) {
  return (
    Math.max(limits.maxCanvasBytes, 4 * Math.ceil(limits.maxFileBytes / 3)) +
    MCP_BODY_HEADROOM_BYTES
  );
}

/**
 * The remote MCP surface (U4 + U5), mounted as a native Hono sub-app BEFORE the
 * session gateway with its own auth. `@hono/mcp` supplies the OAuth authorization
 * server (authorize / token / register / revoke + RFC 8414 / 9728 metadata) and the
 * Streamable-HTTP transport; we supply the provider (U3) and the tool server (U5).
 *
 * The whole module is mounted only when `config.mcp.enabled` — when disabled the
 * routes are not present at all (not 403'd), matching the app's "absent when disabled"
 * posture for optional pre-gateway surfaces.
 */
export function mcpRoutes(deps: McpRoutesDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  const provider = new McpOAuthProvider({
    config: deps.config,
    strategy: deps.strategy,
    users: deps.users,
    allowedEmails: deps.allowedEmails,
    oauth: deps.oauth,
    audit: deps.oauthAudit,
  });

  // The unauthenticated OAuth endpoints, throttled per client IP on the app's shared
  // store. `@hono/mcp`'s own limiter is disabled below: it builds a fresh in-memory
  // store per request (so it never limits) and keys every caller alike.
  const oauthLimits: Array<[path: string, limit: number, windowMs: number]> = [
    ["/register", 30, HOUR_MS],
    ["/authorize", 120, 15 * 60_000],
    ["/authorize/consent", 60, 15 * 60_000],
    ["/token", 300, 15 * 60_000],
    ["/revoke", 120, 15 * 60_000],
  ];
  for (const [path, limit, windowMs] of oauthLimits) {
    app.use(path, async (c, next) => {
      if (deps.rateLimitStore && deps.config.rateLimit.enabled) {
        const ip = c.get("clientIp") ?? "unknown";
        const r = takeToken(deps.rateLimitStore, `oauth:${path}:${ip}`, limit, windowMs);
        if (!r.allowed) {
          c.header("Retry-After", String(r.retryAfterSec));
          return c.json({ error: "rate_limited" }, 429);
        }
      }
      await next();
    });
  }

  // The consent form's POST — ahead of the AS router (its `/authorize` POST takes JSON).
  app.post("/authorize/consent", smallFormLimit(), (c) => provider.handleConsent(c));

  // OAuth AS endpoints + authorization-server / protected-resource metadata, at root so
  // the `.well-known/*` discovery documents resolve (RFC 8414/9728).
  app.route("/", oauthServerRouter(provider, new URL(deps.config.baseUrl)));

  // Built from the configured base URL (not the request origin) so the scheme is
  // correct behind a TLS-terminating proxy — the internal hop is plain http, which
  // would otherwise advertise an http:// metadata URL on an https instance. It names
  // the path-inserted document for the `/mcp` resource (RFC 9728 §3.1), which strict
  // clients require to match the MCP endpoint URL.
  const resourceMetadataUrl = `${new URL(deps.config.baseUrl).origin}${MCP_PRM_PATH}`;

  /** Shared live-token + per-caller throttle for JSON-RPC and binary exports. */
  const bearerGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
    const challenge = `Bearer error="Unauthorized", resource_metadata="${resourceMetadataUrl}"`;
    const deny = () => {
      // Browsers often open a copied server URL as a document. Keep OAuth
      // discovery and every programmatic response unchanged.
      if (
        c.req.method === "GET" &&
        c.req.path === "/mcp" &&
        !c.req.header("authorization") &&
        wantsHtmlError(c.req.header("accept"))
      ) {
        const endpoint = new URL("/mcp", deps.config.baseUrl).href;
        return errorResponse(
          c,
          {
            status: 401,
            code: "mcp_sign_in_required",
            title: "Connect Canvas Drop to your assistant",
            message: `Copy ${endpoint} into your assistant’s MCP settings. Choose Connect and sign in to Canvas Drop.`,
            hint: "This address expects an MCP access token. Opening it in a browser returns 401 even when you are signed in to the dashboard.",
            requestPath: "/mcp",
            actionHref: "/docs/agents/mcp#connect",
            actionLabel: "See connection instructions",
            hideIdentity: true,
          },
          { error: "unauthorized" },
          { "WWW-Authenticate": challenge, "Cache-Control": "no-store" },
        );
      }
      c.header("WWW-Authenticate", challenge);
      return c.json({ error: "unauthorized" }, 401);
    };
    const token = bearerToken(c.req.header("authorization"));
    if (!token) return deny();
    let userId: string | undefined;
    try {
      const info = await provider.verifyAccessToken(token);
      userId = (info.extra as { userId?: string } | undefined)?.userId;
      if (!userId) return deny();
      c.set("mcpAuth", { token, clientId: info.clientId, userId, scopes: info.scopes });
    } catch {
      return deny();
    }
    if (deps.rateLimitStore && deps.config.rateLimit.enabled) {
      const r = takeToken(
        deps.rateLimitStore,
        `mcp:${userId}`,
        deps.config.rateLimit.canvasApiPerMin,
      );
      if (!r.allowed) {
        c.header("Retry-After", String(r.retryAfterSec));
        return c.json({ error: "rate_limited" }, 429);
      }
    }
    await next();
  };

  async function managementGrant(id: string, userId: string) {
    const user = await deps.users.findById(userId);
    const orgIds = user
      ? await makeOrgMembershipResolver(deps.orgs, deps.orgMembers)(user)
      : new Set<string>();
    return loadManagementGrant(
      id,
      memberPrincipal({ id: userId, isAdmin: user?.isAdmin ?? false }, orgIds),
      { canvases: deps.canvases, tenancyActive: !!deps.config.org.name },
    );
  }
  app.put(
    "/mcp/transfers/:id/:reference",
    bearerGuard,
    bodyLimit({ maxSize: directMax }),
    async (c) => {
      const auth = c.get("mcpAuth");
      if (!auth) return c.json({ error: "unauthorized" }, 401);
      const gate = classifyMutability(
        await managementGrant(c.req.param("id"), auth.userId),
        minRoleOf("transfer_file"),
      );
      if (gate.kind !== "ok" || gate.canvas.status !== "active")
        return c.json({ error: "not_found" }, 404);
      try {
        await putPortable(
          deps,
          gate.canvas,
          auth.userId,
          c.req.param("reference"),
          new Uint8Array(await c.req.arrayBuffer()),
        );
        return c.body(null, 204);
      } catch {
        return c.json({ error: "transfer_unavailable" }, 400);
      }
    },
  );

  app.get(`/mcp/canvases${previewRoute}`, bearerGuard, async (c) => {
    const auth = c.get("mcpAuth");
    if (!auth) return c.json({ error: "unauthorized" }, 401);
    const grant = await managementGrant(c.req.param("id") ?? "", auth.userId);
    return serveVersionPreview(c, deps, grant?.canvas ?? null, "mcp");
  });

  // Binary handoff for complete version exports. MCP returns this URL rather
  // than the archive bytes; the client streams it with the same OAuth bearer so
  // large canvases never enter model context.
  app.get("/mcp/canvases/:id/versions/:number/download", bearerGuard, async (c) => {
    const auth = c.get("mcpAuth");
    if (!auth) return c.json({ error: "unauthorized" }, 401);
    // Owner OR editor (editor-roles plan, KTD1): the same role gate as the tools, with
    // the caller's org membership resolved server-side exactly as the /mcp handler does.
    const grant = await managementGrant(c.req.param("id"), auth.userId);
    if (!grant) return c.json({ error: "not_found" }, 404);
    const canvas = grant.canvas;
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number < 1) {
      return c.json({ error: "invalid_version" }, 400);
    }
    try {
      const archive = await deps.versionHistory.archive(canvas, number, c.req.raw.signal);
      const head = c.req.method === "HEAD";
      if (head) await archive.body.cancel();
      return new Response(head ? null : archive.body, {
        status: 200,
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${archive.filename}"`,
          "Content-Length": String(archive.size),
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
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
        deps.log.error(
          { err, canvasId: canvas.id, version: number },
          "MCP version archive incomplete",
        );
        return c.json({ code: "VERSION_INCOMPLETE", message: err.message }, 503);
      }
      throw err;
    }
  });

  // The MCP endpoint, guarded by a verified access token. The bearer check resolves
  // the caller's identity from the token store (never the request) and stashes it for
  // the tool layer. A failure returns 401 directly (not a thrown HTTPException, which
  // the app's onError would turn into a 500), carrying the RFC 9728 resource_metadata
  // hint so clients can discover the authorization server.
  app.all(
    "/mcp",
    // Reject an oversized JSON-RPC body BEFORE it is buffered — the per-tool service
    // checks only fire after the whole body is in memory. Mirrors the HTTP deploy
    // routes' deployBodyLimit. Mounted ahead of the bearer check so a giant body is
    // dropped even from an unauthenticated caller.
    bodyLimit({
      maxSize: mcpBodySize(deps.config.deployLimits),
      onError: (c) => c.json({ error: "payload_too_large" }, 413),
    }),
    bearerGuard,
    async (c) => {
      const auth = c.get("mcpAuth");
      if (!auth) return c.json({ error: "unauthorized" }, 401);
      // Resolve the caller's org membership server-side (plan 002 U7) from the verified
      // user — same DI resolver the gateway uses; never anything the client asserted.
      const user = await deps.users.findById(auth.userId);
      const orgIds = user
        ? await makeOrgMembershipResolver(deps.orgs, deps.orgMembers)(user)
        : new Set<string>();
      // Fresh transport + server per request (stateless), bound to the verified caller.
      // `McpRoutesDeps extends McpToolDeps`, so structural subtyping lets us pass the
      // deps straight through — no field-by-field reconstruction to drift out of sync.
      const handler = createMcpHandler(
        () =>
          buildMcpServer(deps, {
            userId: auth.userId,
            isAdmin: user?.isAdmin ?? false,
            orgIds,
            tenancyActive: !!deps.config.org.name,
          }),
        { legacy: "stateless", maxRequestBodySize: mcpBodySize(deps.config.deployLimits) },
      );
      return handler.fetch(c.req.raw);
    },
  );

  return app;
}

/** The RFC 9728 path-inserted metadata document for the `/mcp` resource. */
const MCP_PRM_PATH = "/.well-known/oauth-protected-resource/mcp";

/** The OAuth AS paths a browser-based MCP client may call cross-origin. */
export const OAUTH_CORS_PATHS = [
  "/authorize",
  "/token",
  "/register",
  "/revoke",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource",
  MCP_PRM_PATH,
] as const;

/**
 * Client authentication methods the token and revocation endpoints accept. Public
 * clients (`none`, PKCE S256 only) have always been accepted: `authenticateClient`
 * only demands a secret from a client registered with one. `@hono/mcp`'s metadata
 * advertises `client_secret_post` alone, which made strict clients refuse to register
 * as public clients.
 */
const CLIENT_AUTH_METHODS = ["none", "client_secret_post"];

/**
 * The routes `@hono/mcp`'s `mcpAuthRouter` builds, assembled from its exported
 * handlers. That router opens with `use(cors())`, and mounted at root its wildcard
 * CORS covered every route in the app, not just OAuth. Here CORS is scoped to
 * {@link OAUTH_CORS_PATHS} and the bearer-only `/mcp` endpoint. Rate limiting is ours (`oauthLimits` above), so the
 * library's limiters are not wired in.
 */
function oauthServerRouter(provider: McpOAuthProvider, issuerUrl: URL): Hono {
  const metadata = {
    ...createOAuthMetadata({ provider, issuerUrl, scopesSupported: ["canvas-drop"] }),
    token_endpoint_auth_methods_supported: CLIENT_AUTH_METHODS,
    revocation_endpoint_auth_methods_supported: CLIENT_AUTH_METHODS,
  };
  const router = new Hono();
  for (const path of OAUTH_CORS_PATHS) router.use(path, cors());
  // The MCP endpoint is bearer-only (no cookies), so any origin may call it; browser
  // clients need the auth challenge and session id headers too.
  const mcpCors = cors({ exposeHeaders: ["WWW-Authenticate", "Mcp-Session-Id"] });
  router.use("/mcp", mcpCors);
  router.use("/mcp/*", mcpCors);
  const clientAuth = authenticateClient({ clientsStore: provider.clientsStore });
  router.on(["GET", "POST"], "/authorize", authorizeHandler(provider));
  router.post("/token", clientAuth, tokenHandler(provider));
  router.post("/register", clientRegistrationHandler({ clientsStore: provider.clientsStore }));
  router.post("/revoke", clientAuth, revokeTokenHandler(provider));
  // The root document keeps its `resource` (the origin) for clients that already use
  // it. Tokens are opaque and never audience-checked, so both identifiers reach the
  // same tokens.
  router.route(
    "/",
    wellKnownRouter({
      oauthMetadata: metadata,
      resourceServerUrl: new URL(metadata.issuer),
      scopesSupported: ["canvas-drop"],
      resourceName: "canvas-drop",
    }),
  );
  // The `/mcp` resource's own document (RFC 9728 §3.1). Clients probe this path first
  // and stop at anything but a 200 or 404, so it is served here, ahead of the session
  // gateway that would otherwise answer a signed-out caller with 401.
  const mcpResource = new URL("/mcp", metadata.issuer).href;
  router.get(MCP_PRM_PATH, (c) =>
    c.json({
      resource: mcpResource,
      authorization_servers: [metadata.issuer],
      scopes_supported: ["canvas-drop"],
      resource_name: "canvas-drop",
    }),
  );
  return router;
}

/**
 * Token revocation (RFC 7009). Replaces `@hono/mcp`'s `revokeHandler`, which always
 * parses a JSON body: an RFC 7009 client posts `application/x-www-form-urlencoded`, so
 * every standard revoke answered 500. `authenticateClient` has already parsed the body
 * the same way (Hono caches it) and set the client.
 */
function revokeTokenHandler(provider: McpOAuthProvider) {
  return async (c: Context) => {
    c.header("Cache-Control", "no-store");
    try {
      const body = (c.req.header("Content-Type") ?? "").startsWith("application/json")
        ? await c.req.json()
        : await c.req.parseBody();
      const parsed = OAuthTokenRevocationRequestSchema.safeParse(body);
      if (!parsed.success) throw new InvalidRequestError(parsed.error.message);
      const client = c.get("client") as OAuthClientInformationFull | undefined;
      if (!client) throw new ServerError("Internal Server Error");
      await provider.revokeToken(client, parsed.data);
      return c.json({});
    } catch (error) {
      const err = error instanceof OAuthError ? error : new ServerError("Internal Server Error");
      return c.json(err.toResponseObject(), err instanceof ServerError ? 500 : 400);
    }
  };
}
