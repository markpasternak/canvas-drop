import type { Config } from "@canvas-drop/shared";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { isAnonymouslyReachable } from "../canvas/authorization.js";
import type { CanvasesRepository } from "../db/repositories/canvases.js";
import type { AppEnv } from "../http/types.js";
import { resolveRequest } from "../routing/resolve-request.js";
import { SESSION_COOKIE } from "./session.js";

export interface PublicCanvasResolverDeps {
  config: Config;
  canvases: Pick<CanvasesRepository, "findBySlug" | "findByAlias" | "isOwnerPublishEnabled">;
  publicLinksEnabled?: () => Promise<boolean>;
}

/**
 * Pre-gateway carve-out for anonymous `public_link` canvases only. Legacy guest
 * cookies are intentionally ignored; authorization still flows through
 * `decideCanvasAccess`, where public viewers remain static-only.
 *
 * Password-protected public links are INCLUDED (isAnonymouslyReachable, not
 * isAnonymouslyPublic): the carve-out only grants the anonymous principal so the
 * request reaches the password gate (password-gate.ts) instead of being bounced to
 * org sign-in. The gate, decideCanvasAccess (`needsPasswordGate`), and the
 * password-EXCLUSIVE cache/social predicates still keep gated content private.
 */
export function publicCanvasResolver(deps: PublicCanvasResolverDeps) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (c.get("principal")) return next();

    const { role, canvasSlug } =
      c.get("route") ??
      resolveRequest({ host: c.req.header("host") ?? "", pathname: c.req.path }, deps.config);
    if ((role !== "canvas" && role !== "platform-api") || !canvasSlug) return next();

    // A slug alias of a public canvas must reach canvasAccess anonymously too, so its
    // redirect works signed out (plan 2026-10-30-1815). Canvas content only: the runtime
    // API (`platform-api`) resolves canonical slugs alone (KTD1).
    const reachable = async () => {
      const canvas =
        (await deps.canvases.findBySlug(canvasSlug)) ??
        (role === "canvas" ? await deps.canvases.findByAlias(canvasSlug) : null);
      return (
        !!canvas &&
        canvas.status === "active" &&
        isAnonymouslyReachable(canvas.access, canvas.sharedExpiresAt, Date.now()) &&
        (!deps.publicLinksEnabled || (await deps.publicLinksEnabled())) &&
        (await deps.canvases.isOwnerPublishEnabled(canvas.ownerId))
      );
    };
    // A valid session must never depend on an earlier anonymous lookup.
    // Only consult the public fallback if the normal strategy finds no identity.
    if (deps.config.auth.mode === "proxy" || getCookie(c, SESSION_COOKIE))
      c.set("publicFallbackPrincipal", reachable);
    else if (await reachable()) c.set("principal", { kind: "anonymous" });
    return next();
  });
}

/**
 * Wrap the org `authGateway` so it is skipped once an upstream resolver has
 * established a non-org principal. Member requests still run the gateway.
 */
export function onlyWhenNoPrincipal(
  gateway: ReturnType<typeof createMiddleware<AppEnv>>,
): ReturnType<typeof createMiddleware<AppEnv>> {
  return createMiddleware<AppEnv>((c, next) => (c.get("principal") ? next() : gateway(c, next)));
}
