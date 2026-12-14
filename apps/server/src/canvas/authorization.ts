import type { Config } from "@canvas-drop/shared";
import type { Canvas } from "@canvas-drop/shared/db";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { OtherAccountProbe } from "../auth/accounts.js";
import type { CanvasesRepository } from "../db/repositories/canvases.js";
import type { TeamsRepository } from "../db/repositories/teams.js";
import { wantsHtmlError } from "../http/error-pages.js";
import type { AppEnv, Principal } from "../http/types.js";
import { disabledResponse } from "./disabled-page.js";
import { aliasRedirectUrl } from "./url.js";

/**
 * Canvas authorization (BUILD_BRIEF.md §12.0 invariant 3/5, §12.2). The single
 * highest-risk surface in this plan. Evaluated per request with NO cached grants
 * — a revoke/expiry is honored on the very next request.
 *
 * See docs/solutions/2026-06-13-auth-invariant-checklist.md.
 */
export type AccessDecision =
  | { action: "allow"; needsPasswordGate: boolean; staticOnly: boolean }
  | { action: "deny"; status: 404 | 403; reason: string };

/**
 * Context the pure decision table can't compute itself (caller-resolved so the
 * table stays I/O-free, KTD4): whether the principal is on this canvas's people-and-
 * teams list (`isAllowed` / `teamMatch` — consulted at EVERY rung under the restricted
 * access model), and whether public-link access is effectively enabled
 * (`public_link`, resolved by {@link resolveAccessContext} from the global switch
 * and owner's per-user capability; an absent value is treated as not-enabled by the table).
 */
export interface AccessContext {
  isAllowed?: boolean;
  publicEnabled?: boolean;
  /**
   * Whether tenancy is active (plan 002 U4) — i.e. an org is configured. When false
   * (the default — no `CANVAS_DROP_ORG_NAME`), the merge is INERT: `whole_org` keeps its
   * legacy "any signed-in member" meaning and `org_id` is ignored, so deploying the code
   * changes nothing until an operator names an org. When true, `whole_org` is re-scoped
   * to members of the canvas's home org and a null `org_id` is an explicit deny.
   */
  tenancyActive?: boolean;
  /**
   * Whether the principal is a member of a team on this canvas's list (plan 003 U4): a member of
   * a team the canvas is granted to AND of that team's org (the live-orgIds re-join,
   * KTD3). Resolved by {@link resolveAccessContext}; absent ⇒ treated as not-a-match.
   */
  teamMatch?: boolean;
  /**
   * Whether the principal is an EFFECTIVE EDITOR of this canvas (editor-roles plan,
   * KD6/KTD1): an org member with a direct editor row or membership of an editor-role
   * team, under the live org predicate — resolved by {@link resolveAccessContext}
   * through the same repository predicate the owner gates use. An editor is owner-
   * equivalent for view: allowed at ANY rung, no password gate, full content. Absent
   * ⇒ not an editor.
   */
  editorMatch?: boolean;
}

/**
 * Build a member principal from the org-resolved user (the normal gateway path). `orgIds`
 * is REQUIRED (plan 002 U3) so the compiler forces every fabrication site to supply the
 * server-resolved membership — there is no default that could silently widen or narrow
 * the `whole_org` boundary.
 */
export function memberPrincipal(
  user: { id: string; isAdmin: boolean },
  orgIds: Set<string>,
): Principal {
  return { kind: "member", id: user.id, isAdmin: user.isAdmin, orgIds };
}

/**
 * True when a canvas is reachable by an ANONYMOUS request — the `public_link` rung,
 * with no password gate and an unexpired share. This is the single rung a shared CDN
 * may cache (cdn-cache.ts) and the basis of the access-downgrade warning
 * (settings-update.ts). It mirrors {@link decideCanvasAccess}'s `public_link` allow
 * exactly — same password and `sharedExpiresAt <= now` expiry test — so the cache
 * scope can never outlive what the live access decision actually permits.
 * Pure (takes primitives + `now`) so both the serve path and the settings resolver
 * can evaluate it against a current row or a resolved post-patch state.
 */
export function isAnonymouslyPublic(
  access: Canvas["access"],
  hasPassword: boolean,
  sharedExpiresAt: number | null,
  now: number,
): boolean {
  const expired = sharedExpiresAt !== null && sharedExpiresAt <= now;
  return access === "public_link" && !hasPassword && !expired;
}

/**
 * True when an ANONYMOUS request may be let *through the org gateway* to reach a
 * `public_link` canvas — an active, unexpired public link, REGARDLESS of password.
 *
 * This is the pre-gateway carve-out predicate (public-canvas-resolver.ts). Unlike
 * {@link isAnonymouslyPublic} it does NOT exclude password-protected links: the
 * carve-out only grants the anonymous principal so the request can REACH the
 * password gate (password-gate.ts), which still enforces the password before ANY
 * content is served. Without this, a password-protected public link bounced an
 * anonymous visitor to org sign-in and the password prompt was unreachable.
 *
 * Keep DISTINCT from {@link isAnonymouslyPublic}: CDN-cache scope (serve.ts /
 * cdn-cache.ts), the access-downgrade warning (settings-update.ts), and the
 * per-canvas social card (social-preview.ts) must stay password-EXCLUSIVE, so a
 * password-gated canvas is never cached or surfaced by title to a crawler (§12.2, R5).
 */
export function isAnonymouslyReachable(
  access: Canvas["access"],
  sharedExpiresAt: number | null,
  now: number,
): boolean {
  const expired = sharedExpiresAt !== null && sharedExpiresAt <= now;
  return access === "public_link" && !expired;
}

/**
 * The allowlist lookup key for a principal: a member matches by user id, a guest by
 * email, anyone else matches nothing. The single mapping shared by
 * {@link resolveAccessContext} and the realtime hub's re-auth, so a new principal
 * kind can't be handled one way here and silently fall through to `{}` there.
 */
export function principalLookupKey(principal: Principal): { userId?: string; email?: string } {
  if (principal.kind === "member") return { userId: principal.id };
  // Normalize to match the allowlist's stored form (trim + lowercase, applied at
  // write time by allowlistAddSchema) so casing/whitespace can never cause a
  // spurious denial of a retained legacy guest. Fail-safe either way.
  if (principal.kind === "guest") return { email: principal.email.trim().toLowerCase() };
  return {};
}

/**
 * Pure decision table — no HTTP, no I/O — so every branch is exhaustively
 * unit-testable (KTD4: the single seam shared by the content chain, the runtime
 * API, and the realtime handshake). Order matters (KTD-6):
 *   1. deleted/archived   → 404 (gone / offline; opaque even to the owner)
 *   2. disabled           → 403 (owner/admin still learn why)
 *   3. owner               → allow, full (members only; a non-owner admin gets NO
 *                            content bypass — it falls through to the per-rung check
 *                            at step 5 and is treated like an ordinary member)
 *   4. guest scoped to another canvas → 404 (a guest can't reach an un-invited canvas)
 *   5. per-rung principal check → allow (with expiry + password modifiers) or 404
 *
 * `staticOnly` marks a public_link allow for a non-owner — the serve layer serves
 * files but every primitive is refused (R17, enforced in U9/U11).
 */
export function decideCanvasAccess(
  canvas: Canvas | null,
  principal: Principal,
  now: number,
  ctx: AccessContext = {},
): AccessDecision {
  if (!canvas || canvas.status === "deleted") {
    return { action: "deny", status: 404, reason: "not_found" };
  }
  if (canvas.status === "archived") {
    return { action: "deny", status: 404, reason: "archived" };
  }
  if (canvas.status === "disabled") {
    return { action: "deny", status: 403, reason: "disabled" };
  }
  // Owner (members only) bypasses the rung and the gate. A non-owner admin gets NO
  // bypass for content: it falls through to the per-rung checks below and is treated
  // exactly like an ordinary member — a private (or unlisted specific_people) canvas
  // 404s for them, and a password-protected rung prompts them too. Cross-owner admin
  // power is limited to the dedicated admin routes (list + disable/enable/restore).
  if (principal.kind === "member" && canvas.ownerId === principal.id) {
    return { action: "allow", needsPasswordGate: false, staticOnly: false };
  }
  // Editor (editor-roles plan, KD6): an effective editor — an org member resolved by
  // the caller through the same live predicate as every owner gate — is owner-
  // equivalent for view: allowed whatever the general-access setting, no password
  // gate, full content. Only a MEMBER can be an editor (KD2): a guest's editorMatch
  // is never computed, and the flag is ignored for any other principal kind.
  if (principal.kind === "member" && ctx.editorMatch) {
    return { action: "allow", needsPasswordGate: false, staticOnly: false };
  }
  // Internal capture (plan 004 / U3): the screenshot worker rendering THIS canvas at
  // a pinned version. Set only by the internal capture middleware from a verified
  // server-minted token (§12.0 #1) — never a client header on a public surface. It
  // does NOT bypass the deleted/archived/disabled checks above (those fire first),
  // is scoped to exactly one canvas (a credential for another canvas denies here — no
  // cross-canvas render), and grants only the owner-equivalent VIEW so a private/gated
  // canvas can be captured for its authenticated dashboard cover. No primitive
  // elevation: neutering happens in the capture engine (U4), not here.
  if (principal.kind === "capture") {
    return principal.canvasId === canvas.id && principal.versionId === canvas.currentVersionId
      ? { action: "allow", needsPasswordGate: false, staticOnly: false }
      : { action: "deny", status: 404, reason: "not_found" };
  }
  // A guest session is scoped to exactly the canvas it was invited to (R11/§12.0 #3):
  // a guest invited to X can never reach Y, at any rung.
  if (principal.kind === "guest" && principal.canvasId !== canvas.id) {
    return { action: "deny", status: 404, reason: "not_invited" };
  }

  const expired = canvas.sharedExpiresAt !== null && canvas.sharedExpiresAt <= now;
  // A retained legacy guest session has already passed its invite gate, so guests bypass
  // the per-canvas password. Everyone else — including a non-owner admin — faces it
  // where set (R4/R21); only the owner (handled above) is never prompted.
  const gate = principal.kind === "guest" ? false : canvas.passwordHash !== null;

  // The people-and-teams list ALWAYS applies (restricted access model, plan 2026-09-02):
  // a direct grant (member by id, guest by email — `isAllowed`) or membership of a granted
  // team (`teamMatch`; members only — a PERSONAL team grants by membership alone, an ORG
  // team is re-joined against the LIVE orgIds) opens the canvas at EVERY rung. General
  // access only ever widens beyond the list. Outsiders stay fenced: an anonymous visitor
  // has no lookup key and can never be listed, and only a member can team-match, so a
  // stray flag for any other kind is ignored. The share expiry and the password gate apply
  // exactly as they do to the wider rungs.
  const listed =
    (principal.kind !== "anonymous" && ctx.isAllowed === true) ||
    (principal.kind === "member" && ctx.teamMatch === true);
  if (listed) {
    if (expired) return { action: "deny", status: 404, reason: "share_expired" };
    return { action: "allow", needsPasswordGate: gate, staticOnly: false };
  }

  switch (canvas.access) {
    case "private":
    case "specific_people":
    case "team":
      // Restricted: nobody beyond the owner, the editors and the list — all handled above.
      // `specific_people` and `team` are legacy aliases of `private`: stored and accepted
      // for API compatibility, identical here (§12.0 #3 — the opaque 404 for everyone else).
      return { action: "deny", status: 404, reason: "owner_only" };
    case "whole_org":
      // Org members only — guests/anonymous are outsiders, at any tenancy state.
      if (principal.kind !== "member") return { action: "deny", status: 404, reason: "owner_only" };
      // When tenancy is active (plan 002 U4), scope to the canvas's HOME ORG: a null
      // org_id is an EXPLICIT deny (don't rely on Set.has(null) — a personal/guest-owned
      // whole_org row is never broadly visible, and the cutover clamps these to private),
      // and a member of a DIFFERENT org gets the same opaque 404 (§12.0 #3). When tenancy
      // is INERT (no org configured) this re-scope is skipped and any signed-in member
      // reaches it, exactly as before — so the merge changes nothing until configured.
      if (ctx.tenancyActive && (canvas.orgId === null || !principal.orgIds.has(canvas.orgId))) {
        return { action: "deny", status: 404, reason: "owner_only" };
      }
      if (expired) return { action: "deny", status: 404, reason: "share_expired" };
      return { action: "allow", needsPasswordGate: gate, staticOnly: false };
    case "public_link":
      // Global + per-owner gated: default-deny unless the caller resolved public-link
      // access as enabled (resolveAccessContext). The realtime hub doesn't resolve it,
      // but still drops public-link non-owner sockets on revalidation, so a public_link
      // socket is never left live by this absence.
      if (!ctx.publicEnabled) return { action: "deny", status: 404, reason: "owner_only" };
      if (expired) return { action: "deny", status: 404, reason: "share_expired" };
      // Static-only for every non-owner (anonymous AND org members) — R17.
      return { action: "allow", needsPasswordGate: gate, staticOnly: true };
    default:
      return { action: "deny", status: 404, reason: "owner_only" };
  }
}

/** Fail-closed teams stub for deps that don't wire teams (no team canvas matches). */
const NO_TEAM_MATCH: Pick<TeamsRepository, "teamMatch"> = { teamMatch: async () => false };

export interface CanvasAccessDeps {
  canvases: CanvasesRepository;
  /** Teams store (plan 003 U4) — resolves `teamMatch` (membership of a team on the list).
   *  Optional: when omitted (suites that don't exercise teams) no team matches (fail-closed). */
  teams?: Pick<TeamsRepository, "teamMatch">;
  /** Whether tenancy is active (plan 002 U4 — an org is configured). Threaded into the
   *  decision so `whole_org` is org-scoped only once an operator names an org. */
  tenancyActive: boolean;
  /** Effective instance-wide public-link gate. Omitted in focused tests: defaults on. */
  publicLinksEnabled?: () => Promise<boolean>;
  /** Multi-account switching (oidc): finds another account signed in on this browser
   *  that may open a canvas the active account can't. Omitted outside oidc mode. */
  otherAccountProbe?: OtherAccountProbe;
  /** Instance config, for the slug-alias redirect target (plan 2026-10-30-1815). When
   *  omitted (focused tests) alias slugs are not resolved and simply 404. */
  config?: Config;
}

/** Current public-sharing policy for a canvas. Shared by serving, HTTP and MCP
 * management views; lifecycle, expiry and password remain separate constraints. */
export async function resolvePublicLinkEnabled(
  canvases: Pick<CanvasesRepository, "isOwnerPublishEnabled">,
  canvas: Pick<Canvas, "access" | "ownerId">,
  publicLinksEnabled?: () => Promise<boolean>,
): Promise<boolean> {
  if (canvas.access !== "public_link") return false;
  const globalEnabled = publicLinksEnabled ? await publicLinksEnabled() : true;
  return globalEnabled && (await canvases.isOwnerPublishEnabled(canvas.ownerId));
}

/**
 * Resolve the parts of {@link AccessContext} that need a DB lookup, for a given
 * principal + canvas. The single canonical allowlist check (KTD4) every caller
 * routes through — keeps the membership predicate from drifting across the content
 * chain, the runtime API, and the realtime handshake. The `public_link` rung checks
 * whether the owner's publish capability is still enabled (`isOwnerPublishEnabled`);
 * the people-and-teams list (`isPrincipalAllowed` + `teamMatch`) is resolved at EVERY
 * rung for any principal that can be on it (restricted access model).
 */
export async function resolveAccessContext(
  canvases: Pick<
    CanvasesRepository,
    "isPrincipalAllowed" | "isOwnerPublishEnabled" | "isEffectiveEditor"
  >,
  teams: Pick<TeamsRepository, "teamMatch">,
  canvas: Canvas | null,
  principal: Principal,
  opts: { publicLinksEnabled?: () => Promise<boolean>; tenancyActive?: boolean } = {},
): Promise<AccessContext> {
  // Owners bypass direct/team checks. Preserve the separate public-cache gate.
  if (canvas && principal.kind === "member" && principal.id === canvas.ownerId) {
    return canvas.access === "public_link"
      ? {
          publicEnabled: await resolvePublicLinkEnabled(canvases, canvas, opts.publicLinksEnabled),
        }
      : {};
  }
  // Editor (editor-roles plan, KD6/KTD1): resolved FIRST for a member, at every rung,
  // through the same repository predicate the owner gates use (direct editor row or
  // editor-role team, live org predicate). An editor short-circuits the rung lookups —
  // the decision table's editor branch precedes them. Guests and anonymous visitors are
  // never editors (KD2), so nothing is resolved for them.
  if (canvas && canvas.status === "active" && principal.kind === "member") {
    const editorMatch = await canvases.isEffectiveEditor(canvas.id, principal.id, {
      tenancyActive: opts.tenancyActive ?? false,
      viewerOrgIds: principal.orgIds,
    });
    if (editorMatch) return { editorMatch: true };
  }
  const ctx: AccessContext = {};
  // public_link: resolve the owner's publish capability so the decision table can
  // deny a canvas whose owner lost the grant, independent of the write-time sweep
  // (defense-in-depth; the two layers together honor §12.0 #3/#5).
  if (canvas?.access === "public_link") {
    ctx.publicEnabled = await resolvePublicLinkEnabled(canvases, canvas, opts.publicLinksEnabled);
  }
  // The people-and-teams list (restricted access model): resolved at EVERY rung, for any
  // principal that can be on it — a member (by id) or the canvas's OWN guest (by email).
  // An anonymous visitor has no key and a guest scoped to another canvas is denied before
  // the list is consulted, so neither pays the lookups; nor does a non-active canvas
  // (lifecycle denies first). `teamMatch` is the single widened team predicate (plan 003
  // phase 3): membership is mandatory, a PERSONAL team grants by that alone, an ORG team
  // re-joins the live orgIds (a removed-from-org user is denied even with a stale
  // team_members row). Only a member can be on a team.
  const canBeListed =
    canvas !== null &&
    canvas.status === "active" &&
    (principal.kind === "member" ||
      (principal.kind === "guest" && principal.canvasId === canvas.id));
  if (canvas && canBeListed) {
    ctx.isAllowed = await canvases.isPrincipalAllowed(canvas.id, principalLookupKey(principal));
    if (principal.kind === "member") {
      ctx.teamMatch = await teams.teamMatch(canvas.id, principal.id, principal.orgIds);
    }
  }
  return ctx;
}

/** The acting principal for a canvas-facing request: the resolver-set guest/
 *  anonymous principal (U7) if present, else the org member from the gateway. The
 *  member's `orgIds` come from the gateway-resolved context var (plan 002 U3) — ∅ when
 *  absent (a member in no org), never client-derived. */
export function requestPrincipal(c: {
  get: (k: "principal" | "user" | "orgIds") => unknown;
}): Principal {
  const p = c.get("principal") as Principal | undefined;
  if (p) return p;
  const user = c.get("user") as { id: string; isAdmin: boolean } | undefined;
  // In production the content/runtime path always has one or the other; fall back
  // to anonymous defensively rather than dereferencing an absent user.
  if (!user) return { kind: "anonymous" };
  const orgIds = (c.get("orgIds") as Set<string> | undefined) ?? new Set<string>();
  return memberPrincipal(user, orgIds);
}

/** Attribution id for audit/usage on the canvas content path (U9/U11): a member or
 *  guest by principal id, an anonymous public visitor by a stable sentinel. */
export function principalAttributionId(c: {
  get: (k: "principal" | "user" | "orgIds") => unknown;
}): string {
  const p = requestPrincipal(c);
  if (p.kind === "member" || p.kind === "guest") return p.id;
  // `capture` never reaches the content attribution path (it's the internal worker,
  // which records no usage events) — handle it defensively for exhaustiveness.
  return p.kind === "capture" ? `capture:${p.canvasId}` : "anonymous-via-public-link";
}

/** The full canvas-content decision for one principal: its access context, then the
 *  decision table. Shared by {@link canvasAccess} and the multi-account probe, so
 *  "would this other account be let in?" is answered by exactly the same code. */
export async function decideAccessFor(
  deps: Pick<CanvasAccessDeps, "canvases" | "teams" | "tenancyActive" | "publicLinksEnabled">,
  canvas: Canvas | null,
  principal: Principal,
): Promise<AccessDecision & { publicLinkEnabled: boolean }> {
  const ctx = await resolveAccessContext(
    deps.canvases,
    deps.teams ?? NO_TEAM_MATCH,
    canvas,
    principal,
    { publicLinksEnabled: deps.publicLinksEnabled, tenancyActive: deps.tenancyActive },
  );
  const decision = decideCanvasAccess(canvas, principal, Date.now(), {
    ...ctx,
    tenancyActive: deps.tenancyActive,
  });
  // The editor fast path deliberately skips the public settings lookup.
  // It can grant access to this viewer, never permission to populate a shared cache.
  return { ...decision, publicLinkEnabled: ctx.publicEnabled === true };
}

/**
 * Middleware: resolve the slug (set by resolveRequest → `canvasSlug`), run the
 * decision, and on allow place the canvas + a `needsPasswordGate` flag on the
 * context for the gate (U16) and serving (U17). Denials short-circuit here.
 */
export function canvasAccess(deps: CanvasAccessDeps) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const slug = c.get("canvasSlug");
    if (!slug) return c.json({ error: "not_found" }, 404);

    let canvas = await deps.canvases.findBySlug(slug);
    // Slug alias (plan 2026-10-30-1815, KTD1/KTD2): an alias never serves content. It
    // runs the SAME decision as the canonical URL, and only an allowed viewer is sent on
    // to it — a denied one gets exactly the canonical URL's refusal below, so an alias
    // never reveals the canonical slug of a canvas the viewer can't open.
    const viaAlias = !canvas && !!deps.config;
    if (viaAlias) canvas = await deps.canvases.findByAlias(slug);
    const principal = requestPrincipal(c);
    const decision = await decideAccessFor(deps, canvas, principal);

    if (viaAlias && canvas && decision.action !== "deny" && deps.config) {
      const target = aliasRedirectUrl(deps.config, slug, canvas.slug, new URL(c.req.url));
      // 302, not 301: an alias can be removed or re-pointed, and browsers cache a 301
      // indefinitely (KTD3). no-store: the redirect depends on who is asking.
      c.header("Cache-Control", "no-store");
      return c.redirect(target, 302);
    }

    if (decision.action === "deny") {
      if (decision.status === 403) {
        // `disabled` is the only 403 the decision table produces (§6.10.2). Render
        // the content-negotiated "disabled" page (HTML for browsers); the admin is
        // NOT exempted (the disabled branch fires before owner/admin), so even an
        // admin's slug load shows the page, never the content (§12.0 #5).
        if (decision.reason === "disabled") return disabledResponse(c);
        return c.json({ error: decision.reason }, 403);
      }
      await noteCanvasNotFound(c, deps, canvas, principal);
      return c.json({ error: "not_found" }, 404);
    }

    // canvas is non-null on allow
    c.set("canvas", canvas as Canvas);
    c.set("publicLinkEnabled", decision.publicLinkEnabled);
    c.set("needsPasswordGate", decision.needsPasswordGate);
    c.set("staticOnly", decision.staticOnly);
    await next();
  });
}

/**
 * Multi-account hand-off for a canvas 404 (browser navigations by a signed-in member
 * only). The JSON body stays the byte-identical `not_found`; only the branded HTML
 * page reads this. A canvas that doesn't exist and one the active account can't open
 * get the same marker, so the page tells them apart only when one of the visitor's
 * OWN other accounts may open it — something they could learn by switching anyway.
 */
async function noteCanvasNotFound(
  c: Context<AppEnv>,
  deps: CanvasAccessDeps,
  canvas: Canvas | null,
  principal: Principal,
): Promise<void> {
  if (!deps.otherAccountProbe || principal.kind !== "member") return;
  if (c.req.method !== "GET" || !wantsHtmlError(c.req.header("accept"))) return;
  // Probe a missing canvas too, so the work done doesn't hint which slugs exist.
  const { accessibleAs: match, hasOtherAccounts } = await deps.otherAccountProbe(c, canvas);
  c.set(
    "canvasNotFound",
    match
      ? { accessibleAs: { id: match.id, email: match.email }, hasOtherAccounts }
      : { hasOtherAccounts },
  );
}
