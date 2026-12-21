import { useEffect, useId, useRef, useState } from "react";
import {
  type AllowlistEntry,
  ApiError,
  api,
  type Team,
  type TransferCandidate,
} from "../lib/api.js";
import { addPersonFeedback } from "../lib/invite-feedback.js";
import { usePeopleSearch } from "../lib/queries.js";
import { AccessCheck } from "./AccessCheck.js";
import { ActionMenu, ActionMenuItem } from "./ActionMenu.js";
import { ApiKeyReveal } from "./ApiKeyReveal.js";
import { Badge } from "./Badge.js";
import { Button } from "./Button.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { Dialog } from "./Dialog.js";
import { NativeSelect } from "./NativeSelect.js";
import { hasFullEmail, PeopleEmailCombobox } from "./PeopleEmailCombobox.js";
import { ReadError } from "./ReadError.js";
import { Skeleton } from "./Skeleton.js";
import { useToast } from "./Toast.js";

export type AccessRole = "viewer" | "editor";

/** The scope label for a team: a PERSONAL team (no org) vs an org team (named by its org). */
export function TeamScopeBadge({
  team,
  orgs,
}: {
  team: Pick<Team, "orgId">;
  orgs: Array<{ id: string; name: string }>;
}) {
  if (team.orgId === null) return <Badge tone="neutral">Personal</Badge>;
  const orgName = orgs.find((o) => o.id === team.orgId)?.name;
  return <Badge tone="accent">{orgName ?? "Workspace"}</Badge>;
}

export interface PeopleAccessListProps {
  canvasId: string;
  suggestionScope: "personal" | "org" | "instance";
  /** Teams the caller may grant (the ones they belong to). */
  teams: Team[];
  orgs: Array<{ id: string; name: string }>;
  /** Fires with the fresh list after every load/change (the share view mirrors it). */
  onChanged?: (entries: AllowlistEntry[] | null) => void;
  /** Reports server-derived transfer candidates to the owner-only Advanced section. */
  onTransferCandidatesChanged?: (candidates: TransferCandidate[] | null) => void;
  /** Bump after an external mutation (ownership transfer) to refresh the unified list. */
  refreshKey?: number;
  file?: string;
  needsFile?: boolean;
}

const ROLE_LABEL: Record<AccessRole, string> = { viewer: "Viewer", editor: "Editor" };

function NotificationCheckbox({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      className="col-span-full flex min-h-10 w-fit cursor-pointer items-center gap-2 text-sm text-fg"
      lang="sv"
    >
      <input
        type="checkbox"
        className="size-4 accent-accent"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      Skicka e-postavisering
    </label>
  );
}

function entryLabel(e: AllowlistEntry): string {
  if (e.kind === "team") return e.name ?? "Team";
  return e.email ?? e.name ?? "(unknown)";
}

/**
 * The unified people list (editor-roles plan, KD1/KTD5): the owner pinned first, then
 * people, pending invitees, and teams — each with a role control (viewer / editor; guests
 * are always viewers). The People/Teams tabs switch only the add form; the unified list
 * stays in place so changing input mode never changes the user's understanding of access.
 */
export function PeopleAccessList(props: PeopleAccessListProps) {
  return <CanvasPeopleAccessList key={props.canvasId} {...props} />;
}

function CanvasPeopleAccessList({
  canvasId,
  suggestionScope,
  teams,
  orgs,
  onChanged,
  onTransferCandidatesChanged,
  refreshKey = 0,
  file,
  needsFile,
}: PeopleAccessListProps) {
  const toast = useToast();
  const [entries, setEntries] = useState<AllowlistEntry[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [person, setPerson] = useState({ email: "", notify: true });
  const { email } = person;
  const [personRole, setPersonRole] = useState<AccessRole>("viewer");
  const [teamId, setTeamId] = useState("");
  const [teamRole, setTeamRole] = useState<AccessRole>("viewer");
  const [addMode, setAddMode] = useState<"people" | "teams">("people");
  // One flag per action (review #21): adding a person never greys out Add team.
  // The next address can be prepared while the previous grant is in flight.
  // Keep the submitted snapshot so its response cannot reset the next choice.
  const [submitting, setSubmitting] = useState<typeof person | null>(null);
  const personBusy = submitting !== null;
  const [roleChange, setRoleChange] = useState<{
    entry: AllowlistEntry;
    next: AccessRole;
    notify: boolean;
  } | null>(null);
  const [roleBusy, setRoleBusy] = useState(false);
  const [deliveryFeedback, setDeliveryFeedback] = useState<Record<string, string>>({});
  const [teamBusy, setTeamBusy] = useState(false);
  // KTD11 / AE19: after an editor leaves (removed or demoted), offer to rotate the deploy
  // key they may have copied. Declining removes only the grant.
  const [keyPrompt, setKeyPrompt] = useState<string | null>(null);
  // Removal is confirmed first (it is destructive for the person on their next request).
  const [removing, setRemoving] = useState<AllowlistEntry | null>(null);
  const [checking, setChecking] = useState<AllowlistEntry | null>(null);
  const [canRemove, setCanRemove] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  // A canvas change can leave the previous allowlist request in flight. Only the latest
  // request may update either this component or the parent's list-aware copy.
  const requestGeneration = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const peopleTab = useRef<HTMLButtonElement>(null);
  const teamsTab = useRef<HTMLButtonElement>(null);
  const tabsId = useId();
  const search = email.trim();
  const ready = hasFullEmail(search);
  const searchEnabled = addMode === "people" && search.length >= 2 && search.length <= 80 && !ready;
  const { data: suggestions = [], isFetching: searchingPeople } = usePeopleSearch(
    { context: "canvas", canvasId, q: search },
    searchEnabled,
  );

  const reload = () => {
    if (!mounted.current) return Promise.resolve();
    const generation = ++requestGeneration.current;
    setEntries(null);
    setLoadFailed(false);
    onChanged?.(null);
    onTransferCandidatesChanged?.(null);
    return api
      .listAllowlist(canvasId)
      .then((view) => {
        if (!mounted.current || generation !== requestGeneration.current) return;
        setEntries(view.entries);
        setLoadFailed(false);
        onChanged?.(view.entries);
        const directEditors = view.entries
          .filter((e) => e.kind === "member" && e.role === "editor" && e.userId)
          .map((e) => ({ id: e.userId as string, name: e.name ?? "", email: e.email ?? "" }));
        onTransferCandidatesChanged?.(view.transferCandidates ?? directEditors);
      })
      .catch((err) => {
        if (!mounted.current || generation !== requestGeneration.current) return;
        // Surface the failure instead of silently showing an empty list — an
        // inaccessible list must be distinguishable from a real-empty one.
        toast(err instanceof ApiError ? err.hint : "Couldn't load the access list", "error");
        setEntries([]);
        setLoadFailed(true);
        onTransferCandidatesChanged?.(null);
      });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: load on canvas or parent refresh only
  useEffect(() => {
    setDeliveryFeedback({});
    void reload();
    return () => {
      requestGeneration.current += 1;
    };
  }, [canvasId, refreshKey]);

  const grantedTeamIds = new Set(
    (entries ?? []).filter((e) => e.kind === "team").map((e) => e.teamId),
  );
  const addableTeams = teams.filter((t) => !grantedTeamIds.has(t.id));
  const nonOwner = (entries ?? []).filter((e) => e.kind !== "owner");

  async function addPerson() {
    const value = email.trim();
    if (!ready || personBusy || needsFile) return;
    setSubmitting(person);
    try {
      const r = await api.addAllowlistMember(canvasId, value, personRole, file, person.notify);
      if (!mounted.current) return;
      setPerson((current) => (current === person ? { email: "", notify: true } : current));
      await reload();
      if (!mounted.current) return;
      const feedback = addPersonFeedback("canvas", r.status, r.emailDelivery);
      // The row already shows the grant and any pending sign-in. Only add the
      // delivery outcome here, independently of the temporary confirmation.
      const delivery = r.emailDelivery?.status;
      const detail =
        delivery === "sent"
          ? "Email sent."
          : delivery === "failed"
            ? "Email couldn’t be sent. Share the link yourself."
            : delivery === "skipped" ||
                r.status === "already_added" ||
                r.status === "already_pending"
              ? "No email was sent. Share the link yourself."
              : "Email delivery was not reported.";
      setDeliveryFeedback((current) => ({
        ...current,
        [value.toLowerCase()]: detail,
      }));
      toast(feedback.message, feedback.tone);
    } catch (err) {
      if (!mounted.current) return;
      toast(err instanceof ApiError ? err.hint : "Couldn't add that person", "error");
    } finally {
      setSubmitting(null);
    }
  }

  async function addTeam() {
    if (!teamId || teamBusy) return;
    setTeamBusy(true);
    try {
      await api.addAllowlistTeam(canvasId, teamId, teamRole);
      if (!mounted.current) return;
      setTeamId((current) => (current === teamId ? "" : current));
      await reload();
      if (!mounted.current) return;
      toast(teamRole === "editor" ? "Team added as editors" : "Team added");
    } catch (err) {
      if (!mounted.current) return;
      toast(err instanceof ApiError ? err.hint : "Couldn't add that team", "error");
    } finally {
      setTeamBusy(false);
    }
  }

  async function changeRole(e: AllowlistEntry, next: AccessRole, notify?: boolean) {
    if (roleBusy) return;
    setRoleBusy(true);
    try {
      const result = await api.setAllowlistRole(canvasId, e.id, next, notify);
      if (!mounted.current) return;
      setRoleChange(null);
      if (e.email) {
        const address = e.email.toLowerCase();
        setDeliveryFeedback((current) => ({
          ...current,
          [address]:
            result.emailDelivery?.status === "skipped" ? "Role updated. No email was sent." : "",
        }));
      }
      await reload();
      if (!mounted.current) return;
      if (e.role === "editor" && next === "viewer") setKeyPrompt(entryLabel(e));
    } catch (err) {
      if (!mounted.current) return;
      toast(err instanceof ApiError ? err.hint : "Couldn't change the role", "error");
    } finally {
      setRoleBusy(false);
    }
  }

  async function remove(e: AllowlistEntry) {
    setRemoveBusy(true);
    try {
      await api.removeAllowlistEntry(canvasId, e.id);
      if (!mounted.current) return;
      setRemoving(null);
      await reload();
      if (!mounted.current) return;
      if (e.role === "editor") setKeyPrompt(entryLabel(e));
    } catch (err) {
      if (!mounted.current) return;
      toast(err instanceof ApiError ? err.hint : "Couldn't remove", "error");
    } finally {
      setRemoveBusy(false);
    }
  }

  async function regenerateKey() {
    setRegenerating(true);
    try {
      const { apiKey } = await api.regenerateKey(canvasId);
      if (!mounted.current) return;
      setKeyPrompt(null);
      setRevealedKey(apiKey);
    } catch (err) {
      if (!mounted.current) return;
      toast(err instanceof ApiError ? err.hint : "Couldn't regenerate the key", "error");
    } finally {
      setRegenerating(false);
    }
  }

  const roleSelect = (e: AllowlistEntry) => (
    <NativeSelect
      aria-label={`Role for ${entryLabel(e)}`}
      controlSize="sm"
      wrapperClassName="min-w-28"
      value={e.role === "editor" ? "editor" : "viewer"}
      disabled={roleBusy}
      onChange={(event) => {
        const next = event.target.value as AccessRole;
        if (next === (e.role === "editor" ? "editor" : "viewer")) return;
        if (e.kind === "team") void changeRole(e, next);
        else setRoleChange({ entry: e, next, notify: true });
      }}
    >
      <option value="viewer">Viewer</option>
      <option value="editor">Editor</option>
    </NativeSelect>
  );

  function onTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const tabs: Array<"people" | "teams"> = teams.length > 0 ? ["people", "teams"] : ["people"];
    const current = tabs.indexOf(addMode);
    const next =
      event.key === "Home"
        ? tabs[0]
        : event.key === "End"
          ? tabs[tabs.length - 1]
          : event.key === "ArrowRight"
            ? tabs[(current + 1) % tabs.length]
            : tabs[(current - 1 + tabs.length) % tabs.length];
    if (!next) return;
    setAddMode(next);
    (next === "people" ? peopleTab : teamsTab).current?.focus();
  }

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Add direct access" className="flex border-b border-border">
        <button
          ref={peopleTab}
          id={`${tabsId}-people-tab`}
          type="button"
          role="tab"
          aria-selected={addMode === "people"}
          aria-controls={`${tabsId}-people-panel`}
          tabIndex={addMode === "people" ? 0 : -1}
          className={`min-h-11 border-b-2 px-3 py-2 text-sm font-medium ${
            addMode === "people"
              ? "border-accent text-fg"
              : "border-transparent text-muted hover:text-fg"
          }`}
          onClick={() => setAddMode("people")}
          onKeyDown={onTabKeyDown}
        >
          People
        </button>
        <button
          ref={teamsTab}
          id={`${tabsId}-teams-tab`}
          type="button"
          role="tab"
          aria-selected={addMode === "teams"}
          aria-controls={`${tabsId}-teams-panel`}
          tabIndex={addMode === "teams" ? 0 : -1}
          disabled={teams.length === 0}
          className={`min-h-11 border-b-2 px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${
            addMode === "teams"
              ? "border-accent text-fg"
              : "border-transparent text-muted hover:text-fg"
          }`}
          onClick={() => setAddMode("teams")}
          onKeyDown={onTabKeyDown}
        >
          Teams
        </button>
      </div>

      {addMode === "people" ? (
        <div
          id={`${tabsId}-people-panel`}
          role="tabpanel"
          aria-labelledby={`${tabsId}-people-tab`}
          className="grid min-w-0 grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_auto]"
        >
          <div className="min-w-0 max-sm:col-span-full">
            <PeopleEmailCombobox
              label="Person's email"
              placeholder={
                suggestionScope === "personal"
                  ? "Email or name from personal shares"
                  : suggestionScope === "org"
                    ? "Email or name in your organization"
                    : "Email or name"
              }
              descriptionId={`${tabsId}-email-help`}
              value={email}
              onChange={(next) =>
                setPerson((current) => {
                  if (current.email === next) return current;
                  return { email: next, notify: current === submitting ? true : current.notify };
                })
              }
              onSubmit={() => void addPerson()}
              suggestions={suggestions}
              searchEnabled={searchEnabled}
              searching={searchingPeople}
              inputClassName="h-10 max-sm:h-11"
            />
          </div>
          <label
            htmlFor={`${tabsId}-person-role`}
            className="flex flex-col gap-1.5 text-sm font-medium text-fg"
          >
            Role
            <NativeSelect
              id={`${tabsId}-person-role`}
              aria-label="Role for the person to add"
              aria-describedby={`${tabsId}-roles`}
              value={personRole}
              onChange={(event) => setPersonRole(event.target.value as AccessRole)}
            >
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
            </NativeSelect>
          </label>

          <Button
            className="max-sm:px-1"
            size="md"
            loading={personBusy}
            disabled={!ready || needsFile}
            onClick={() => void addPerson()}
          >
            Add person
          </Button>
          <p id={`${tabsId}-email-help`} className="col-span-full text-sm text-muted">
            You can add an email even if it isn’t suggested. New users get access on their first
            verified sign-in with that address.
          </p>
          <NotificationCheckbox
            checked={person.notify}
            disabled={person === submitting}
            onChange={(notify) => setPerson((current) => ({ ...current, notify }))}
          />
        </div>
      ) : (
        <div
          id={`${tabsId}-teams-panel`}
          role="tabpanel"
          aria-labelledby={`${tabsId}-teams-tab`}
          className="grid min-w-0 grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_auto]"
        >
          <label
            htmlFor={`${tabsId}-team`}
            className="flex min-w-0 max-sm:col-span-full flex-col gap-1.5 text-sm font-medium text-fg"
          >
            Team
            <NativeSelect
              id={`${tabsId}-team`}
              aria-label="Team to add"
              value={teamId}
              onChange={(event) => setTeamId(event.target.value)}
            >
              <option value="">Choose a team…</option>
              {addableTeams.map((team) => (
                <option key={team.id} value={team.id}>
                  {team.name}
                  {team.orgId === null ? " (personal)" : ""}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label
            htmlFor={`${tabsId}-team-role`}
            className="flex flex-col gap-1.5 text-sm font-medium text-fg"
          >
            Role
            <NativeSelect
              id={`${tabsId}-team-role`}
              aria-label="Role for the team to add"
              aria-describedby={`${tabsId}-roles`}
              value={teamRole}
              onChange={(event) => setTeamRole(event.target.value as AccessRole)}
            >
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
            </NativeSelect>
          </label>

          <Button
            className="max-sm:px-1"
            size="md"
            loading={teamBusy}
            disabled={!teamId}
            onClick={() => void addTeam()}
          >
            Add team
          </Button>
        </div>
      )}

      <div className="space-y-2 text-[0.8125rem] leading-relaxed text-muted">
        <p id={`${tabsId}-roles`}>
          Viewers can open this canvas. Editors can also change the content, settings and sharing.
          Only org members and teams can be editors.
        </p>
        <p>Changing general access keeps direct grants in place.</p>
      </div>

      {entries === null ? (
        <Skeleton className="h-8" />
      ) : loadFailed ? (
        <ReadError title="Couldn't load the access list" onRetry={() => void reload()}>
          Couldn't load the access list. Try again before relying on who appears here.
        </ReadError>
      ) : (
        <ul className="divide-y divide-border" aria-label="People and teams">
          {entries.map((e) => (
            <li
              key={e.id}
              className="grid grid-cols-1 items-start gap-2 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-3"
            >
              <span className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="break-all text-fg">{entryLabel(e)}</span>
                {e.kind === "team" && (
                  <TeamScopeBadge
                    team={{
                      orgId: e.teamOrgId ?? teams.find((t) => t.id === e.teamId)?.orgId ?? null,
                    }}
                    orgs={orgs}
                  />
                )}
                {e.kind === "team" && <span className="text-xs text-muted">team</span>}
                {e.kind === "pending" && (
                  <span className="basis-full text-xs text-muted">
                    Pending sign-in · Access starts when they first sign in with this exact email.
                  </span>
                )}
                {e.email && deliveryFeedback[e.email.toLowerCase()] && (
                  <span className="basis-full text-xs text-muted" role="status">
                    {deliveryFeedback[e.email.toLowerCase()]}
                  </span>
                )}
                {e.kind === "guest" && <span className="text-xs text-muted">legacy guest</span>}
              </span>
              <span className="flex min-h-8 shrink-0 items-center justify-end gap-1">
                {e.kind === "owner" ? (
                  <span className="text-xs font-medium text-fg">Owner</span>
                ) : e.kind === "guest" ? (
                  <span
                    className="text-xs text-muted"
                    title="Guests can only view — only org members can be editors."
                  >
                    {ROLE_LABEL.viewer}
                  </span>
                ) : (
                  roleSelect(e)
                )}
                {e.kind !== "owner" && (
                  <ActionMenu label={`Actions for ${entryLabel(e)}`}>
                    <ActionMenuItem onSelect={() => setChecking(e)}>Check access</ActionMenuItem>
                    <ActionMenuItem
                      danger
                      onSelect={() => {
                        setCanRemove(false);
                        setRemoving(e);
                      }}
                    >
                      Remove
                    </ActionMenuItem>
                  </ActionMenu>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {entries !== null && !loadFailed && nonOwner.length === 0 && (
        <p className="text-xs text-muted">No one else has direct access yet.</p>
      )}

      <ConfirmDialog
        open={roleChange !== null}
        onClose={() => setRoleChange(null)}
        onConfirm={() => {
          if (roleChange) void changeRole(roleChange.entry, roleChange.next, roleChange.notify);
        }}
        title={
          roleChange
            ? `Give ${entryLabel(roleChange.entry)} ${roleChange.next} access?`
            : "Change role?"
        }
        actionLabel="Save role"
        loading={roleBusy}
      >
        {roleChange && (
          <>
            <p>
              {roleChange.next === "editor"
                ? "Editors can publish and manage sharing."
                : "Other grants can still give this person editing rights."}
            </p>
            <NotificationCheckbox
              checked={roleChange.notify}
              disabled={roleBusy}
              onChange={(notify) => setRoleChange({ ...roleChange, notify })}
            />
          </>
        )}
      </ConfirmDialog>

      {checking && (
        <Dialog open title={`Access for ${entryLabel(checking)}`} onClose={() => setChecking(null)}>
          <AccessCheck canvasId={canvasId} entry={checking} />
          <Button className="mt-4" onClick={() => setChecking(null)}>
            Done
          </Button>
        </Dialog>
      )}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing && canRemove) void remove(removing);
        }}
        title={removing ? `Remove ${entryLabel(removing)}?` : "Remove?"}
        actionLabel="Remove"
        destructive
        disabled={!canRemove}
        loading={removeBusy}
      >
        {removing && (
          <AccessCheck canvasId={canvasId} entry={removing} removing onReady={setCanRemove} />
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={keyPrompt !== null}
        onClose={() => setKeyPrompt(null)}
        onConfirm={() => void regenerateKey()}
        title="Regenerate the deploy key?"
        actionLabel="Regenerate key"
        loading={regenerating}
      >
        {keyPrompt} no longer edits this canvas, but a deploy key they copied keeps working.
        Regenerating invalidates the current key at once; the new key is shown once. Declining
        leaves the key as it is.
      </ConfirmDialog>
      {revealedKey && (
        <ApiKeyReveal
          apiKey={revealedKey}
          onClose={() => setRevealedKey(null)}
          notice={{
            title: "Update your deploy scripts",
            description:
              "Anything still using the old key stops deploying now — give the new key to the people and agents who deploy this canvas.",
          }}
        />
      )}
    </div>
  );
}
