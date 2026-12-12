import type { Config } from "@canvas-drop/shared";
import { accessModeOf, parseRuntimePolicy } from "@canvas-drop/shared";
import { type Canvas, type CanvasStatus, publicationState } from "@canvas-drop/shared/db";
import { linkPreviewChoice } from "../canvas/link-preview.js";
import { canvasUrl } from "../canvas/url.js";
import type { CanvasesRepository } from "../db/repositories/canvases.js";
import { conflictDetail, DeployError, PublicationConflictError } from "../deploy/errors.js";
import { resolveRequest } from "../routing/resolve-request.js";
import { PREVIEW_ASSET_PATH } from "../screenshots/serve.js";

/** The MCP tool return envelope. `isError` marks a tool-level failure. */
export type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

/** Success: compact JSON text for clients that consume only content. */
export function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

/** Failure: a plain `message` (often `CODE: detail`) with `isError`. */
export function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** A refused slug change (create / rename / alias) as a stable `CODE: message` fail —
 *  the MCP face of the HTTP 400/409 `{ error }` bodies (plan 2026-10-30-1815). */
export function slugFailure(error: "invalid_slug" | "slug_taken" | "alias_limit"): ToolResult {
  switch (error) {
    case "invalid_slug":
      return fail("INVALID_SLUG: not a valid slug");
    case "slug_taken":
      return fail("SLUG_TAKEN: that slug is already in use");
    case "alias_limit":
      return fail("ALIAS_LIMIT: a canvas can have at most 10 aliases");
  }
}

/** Surface an upload/deploy `DeployError` as a stable `CODE: message` fail; rethrow
 *  anything else (a real bug, not a client error). Shared by every deploy/draft tool.
 *  A deployment-coordination conflict (KTD9) appends the current publication — and, for
 *  `RELEASE_NOT_CURRENT`, the version holding the release — as JSON after the message so
 *  an agent can reassess from the same text the HTTP 409 body carries. */
export function failDeploy(e: unknown): ToolResult {
  if (e instanceof PublicationConflictError) {
    return fail(`${e.code}: ${e.message} ${JSON.stringify(conflictDetail(e))}`);
  }
  if (e instanceof DeployError) return fail(`${e.code}: ${e.message}`);
  throw e;
}

/** Read-only navigation. Resolve local links as data, never fetch a supplied
 * URL or trust it for access. The caller must pass the id through requireRole. */
export async function resolveReference(
  config: Config,
  canvases: Pick<CanvasesRepository, "findBySlug" | "findByAlias">,
  ref: string,
) {
  let slug = ref;
  if (!/^[a-z0-9-]{1,63}$/.test(slug)) {
    const link = URL.parse(ref);
    if (!link || link.username || link.password) return undefined;
    const base = new URL(config.baseUrl);
    const dashboard = /^\/canvases\/([^/]+)(?:\/|$)/.exec(link.pathname);
    if (link.origin === base.origin && dashboard) return dashboard[1];
    const resolved = resolveRequest(link, config);
    if (
      resolved.role !== "canvas" ||
      !resolved.canvasSlug ||
      !/^[a-z0-9-]{1,63}$/.test(resolved.canvasSlug)
    )
      return undefined;
    slug = resolved.canvasSlug;
    if (link.origin !== new URL(canvasUrl(config, slug)).origin) return undefined;
  }
  return ((await canvases.findBySlug(slug)) ?? (await canvases.findByAlias(slug)))?.id;
}

/** Compact management navigation skips preview, owner, usage and team lookups.
 * Only return this projection after the same ownership/editor checks as full. */
export function briefCanvas(config: Config, cv: Canvas, role: "owner" | "editor") {
  return {
    id: cv.id,
    title: cv.title,
    slug: cv.slug,
    role,
    status: cv.status,
    publicationState: publicationState(cv.status as CanvasStatus, cv.currentVersionId !== null),
    accessMode: accessModeOf(cv.access),
    publicationToken: cv.publicationToken,
    url: canvasUrl({ ...config, baseUrl: new URL(config.baseUrl).origin }, cv.slug),
    dashboardUrl: `${new URL(config.baseUrl).origin}/canvases/${encodeURIComponent(cv.id)}`,
  };
}

/** The owner-facing canvas projection returned by most tools (never a secret). It
 *  echoes every field an agent can set via `update_canvas` / `set_capabilities` so a
 *  write is confirmable from the response (read-your-writes) without a follow-up call —
 *  parity with the HTTP PATCH `/settings` projection. The password hash itself is never
 *  exposed; `hasPassword` reports only whether a gate is set. */
export function canvasView(
  config: Config,
  cv: {
    id: string;
    slug: string;
    ownerId: string;
    title: string;
    description?: string | null;
    // `status`/`previewMode`/`access` are stored as plain text columns (no `$type` on
    // the dual-dialect schema), so they widen to `string` on the inferred `Canvas` type;
    // the cast below narrows at this single boundary. Tightening the columns to
    // `$type<CanvasStatus>()` etc. (schema.pg.ts + schema.sqlite.ts) would let us drop it.
    status: string;
    currentVersionId: string | null;
    previewMode: string;
    access?: string;
    discoverability?: string;
    passwordHash?: string | null;
    sharedExpiresAt?: number | null;
    spaFallback?: boolean;
    linkPreviewMode?: string | null;
    backendEnabled?: boolean;
    aiAudience?: string;
    runtimePolicy?: string | null;
    connectionsAudience?: string;
    authoringAudience?: string;
    disabledReason?: string | null;
    galleryListed?: boolean;
    galleryTemplatable?: boolean;
    tags?: unknown;
    guestAiEnabled?: boolean;
    guestAiCap?: number;
    viewCount: number;
    lastViewedAt: number | null;
  },
  // A captured screenshot preview exists (plan 004). When true, `previewUrl` points at
  // the access-gated cover (`card` rendition) so an agent can surface it the way the
  // dashboard does. Defaults false → no preview (pipeline off / not yet captured).
  hasPreview = false,
  // The teams this canvas is granted to (plan 003), at any rung (restricted access model).
  // Passed (and resolved) only by get_canvas / update_canvas so a write is read-your-writes
  // confirmable; omitted elsewhere (the field is absent rather than a misleading []).
  teamIds?: string[],
  // Whose canvas it is and what the CALLER may do with it (editor-roles plan, KTD9):
  // `role` is 'owner' | 'editor'. Present on list_canvases / get_canvas / update_canvas.
  identity?: {
    owner: { id: string; name: string; email: string } | null;
    role: "owner" | "editor";
  },
) {
  const url = canvasUrl(config, cv.slug);
  return {
    id: cv.id,
    slug: cv.slug,
    url,
    ownerId: cv.ownerId,
    ...(identity ? { owner: identity.owner, role: identity.role } : {}),
    title: cv.title,
    description: cv.description ?? null,
    status: cv.status,
    publicationState: publicationState(cv.status as CanvasStatus, cv.currentVersionId !== null),
    currentVersionId: cv.currentVersionId,
    // Sharing / settings fields (parity with the Settings + Share dashboard tabs) so an
    // agent can confirm an `update_canvas` write from this response, not a second call.
    access: cv.access,
    // Who else can open it beyond the people-and-teams list (restricted access model).
    accessMode: accessModeOf(cv.access ?? "private"),
    discoverability: cv.discoverability,
    ...(teamIds !== undefined ? { teamIds } : {}),
    hasPassword: cv.passwordHash != null,
    sharedExpiresAt: cv.sharedExpiresAt ?? null,
    spaFallback: cv.spaFallback,
    backendEnabled: cv.backendEnabled,
    aiAudience: cv.aiAudience ?? "editors",
    runtimePolicy: parseRuntimePolicy(cv.runtimePolicy),
    runtimePolicyRevision: cv.runtimePolicy ?? null,
    connectionsAudience: cv.connectionsAudience ?? "editors",
    authoringAudience: cv.authoringAudience ?? "viewers",
    disabledReason: cv.disabledReason ?? null,
    galleryListed: cv.galleryListed,
    galleryTemplatable: cv.galleryTemplatable,
    tags: cv.tags,
    guestAiEnabled: cv.guestAiEnabled,
    guestAiCap: cv.guestAiCap,
    // Preview policy (plan 004): auto/off/custom — so an agent can read the current
    // setting before changing it (parity with the dashboard Preview control).
    previewMode: cv.previewMode,
    // Link preview choice (parity with the dashboard Preview control): true = on,
    // false = off, null = follow the admin default for whole-org canvases.
    linkPreview: linkPreviewChoice({ linkPreviewMode: cv.linkPreviewMode ?? null }),
    // Denormalized view rollups (plan 004): lifetime deduped views + last-viewed stamp,
    // so an agent reads the same popularity signal the dashboard shows. Trending
    // (recent-window) counts ride `list_canvases` as `recentViews`.
    viewCount: cv.viewCount,
    lastViewedAt: cv.lastViewedAt,
    hasPreview,
    ...(hasPreview
      ? { previewUrl: `${url.replace(/\/$/, "")}/${PREVIEW_ASSET_PATH}?rendition=card` }
      : {}),
  };
}
