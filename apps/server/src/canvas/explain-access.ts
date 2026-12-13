import { type Config, domainOfEmail } from "@canvas-drop/shared";
import type { Canvas } from "@canvas-drop/shared/db";
import { isEmailAllowed } from "../auth/identity-mapping.js";
import type { AllowedEmailsRepository } from "../db/repositories/allowed-emails.js";
import type { CanvasesRepository } from "../db/repositories/canvases.js";
import type { OrgsRepository } from "../db/repositories/orgs.js";
import type { TeamsRepository } from "../db/repositories/teams.js";
import type { UsersRepository } from "../db/repositories/users.js";
import { canSeeTeam } from "../teams/service.js";
import type { PeopleEntry } from "./allowlist-view.js";
import { decideCanvasAccess, memberPrincipal, resolvePublicLinkEnabled } from "./authorization.js";
import { editorOrgPredicate } from "./role.js";

export interface ExplainDeps {
  config: Config;
  allowedEmails?: Pick<AllowedEmailsRepository, "isAllowed">;
  canvases: Pick<CanvasesRepository, "isOwnerPublishEnabled">;
  users: Pick<UsersRepository, "findById">;
  teams?: Pick<TeamsRepository, "isTeamMember" | "listCanvasTeamGrantsForUser" | "findByIds">;
  orgs?: Pick<OrgsRepository, "findByDomain">;
  publicLinksEnabled?: () => Promise<boolean>;
}
interface Actor {
  id: string;
  isAdmin: boolean;
  orgIds: Set<string>;
  tenancyActive: boolean;
}

/** No email lookup, impersonation, invitation or membership materialization.
 * Restrict both the subject and the explanation to information the caller can see.
 * A team hidden from this manager can never change the answer by adding a member. */
export async function explainAccess(
  deps: ExplainDeps,
  canvas: Canvas,
  entries: PeopleEntry[],
  actor: Actor,
  entryId: string,
  memberId?: string,
) {
  const entry = entries.find((e) => e.id === entryId);
  if (!entry || (memberId && entry.kind !== "team")) return null;
  const checkedAt = Date.now();
  const status =
    canvas.status === "active" ? (canvas.currentVersionId ? "published" : "draft") : canvas.status;
  const common = { checkedAt, status, expiresAt: canvas.sharedExpiresAt };
  if (entry.kind === "pending" || entry.kind === "guest")
    return {
      ...common,
      kind: entry.kind,
      role: entry.role,
      access: entry.kind === "pending" ? "pending" : "legacy",
      password: false,
      afterPassword: false,
      paths: [],
      afterRemoval: "unknown",
      hidden: false,
    };
  const visibleTeams = deps.teams
    ? await deps.teams.listCanvasTeamGrantsForUser(canvas.id, actor.id, actor.orgIds)
    : [];
  const visibleIds = new Set(visibleTeams.map((t) => t.teamId));
  if (deps.teams) {
    const granted = await deps.teams.findByIds(
      entries.flatMap((e) => (e.teamId ? [e.teamId] : [])),
    );
    for (const team of granted) if (canSeeTeam(actor, team)) visibleIds.add(team.id);
  }
  const teamEntry = entry.kind === "team";
  if (
    teamEntry &&
    (!entry.teamId ||
      !memberId ||
      !visibleIds.has(entry.teamId) ||
      !(await deps.teams?.isTeamMember(entry.teamId, memberId)))
  )
    return null;
  const userId = teamEntry ? memberId : entry.userId;
  if (!userId) return null;
  const user = await deps.users.findById(userId);
  if (!user) return null;
  // Read-only counterpart to auth/org-membership. Avoid upsertDomainMember:
  // an access explanation must never create a new roster row.
  const unavailable =
    user.isBlocked ||
    !(await isEmailAllowed(
      user.email,
      deps.config,
      deps.allowedEmails ?? { isAllowed: async () => false },
    ));
  const domain = domainOfEmail(user.email);
  const org = domain ? await deps.orgs?.findByDomain(domain) : undefined;
  const ids = new Set(org ? [org.id] : []);
  const principal = memberPrincipal(user, ids);
  const teams = deps.teams
    ? (await deps.teams.listCanvasTeamGrantsForUser(canvas.id, user.id, ids)).filter((t) =>
        visibleIds.has(t.teamId),
      )
    : [];
  const hidden = entries.some((t) => t.kind === "team" && t.teamId && !visibleIds.has(t.teamId));
  const direct = entries.find((e) => e.kind === "member" && e.userId === user.id);
  const publicEnabled = await resolvePublicLinkEnabled(
    deps.canvases,
    canvas,
    deps.publicLinksEnabled,
  );
  const base = { tenancyActive: actor.tenancyActive, publicEnabled };
  const general = decideCanvasAccess(canvas, principal, checkedAt, base);
  const owner = user.id === canvas.ownerId;
  function project(remove: boolean) {
    const row = remove && entryId === direct?.id ? undefined : direct;
    const grants = remove ? teams.filter((t) => `team:${t.teamId}` !== entryId) : teams;
    const editorMatch =
      editorOrgPredicate(canvas, ids, actor.tenancyActive) &&
      (row?.role === "editor" || grants.some((t) => t.role === "editor"));
    const decision = decideCanvasAccess(canvas, principal, checkedAt, {
      ...base,
      isAllowed: !!row,
      teamMatch: grants.length > 0,
      editorMatch,
    });
    const access =
      status !== "published"
        ? "offline"
        : unavailable
          ? "unavailable"
          : decision.action === "allow"
            ? decision.staticOnly
              ? "public"
              : "allowed"
            : hidden
              ? "unknown"
              : decision.reason === "share_expired"
                ? "expired"
                : "denied";
    return {
      access,
      role: owner ? "owner" : editorMatch ? "editor" : "viewer",
      password: decision.action === "allow" && decision.needsPasswordGate,
    };
  }
  const paths = [
    ...(owner ? ["Owner"] : []),
    ...(direct ? ["Direct grant"] : []),
    ...teams.map((t) => `Team · ${t.teamName}`),
    ...(!owner && general.action === "allow"
      ? [general.staticOnly ? "Public link" : "Whole organization"]
      : []),
  ];
  const after = project(true);
  return {
    ...common,
    kind: entry.kind,
    ...project(false),
    paths,
    hidden,
    afterRemoval: owner ? null : after.access,
    afterRole: !owner && after.access === "allowed" ? after.role : null,
    afterPassword: !owner && after.password,
  };
}
