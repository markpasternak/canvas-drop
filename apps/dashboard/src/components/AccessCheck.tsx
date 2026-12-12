import { useEffect, useId, useState } from "react";
import { type AccessExplanation, type AllowlistEntry, api, type TeamMember } from "../lib/api.js";
import { NativeSelect } from "./NativeSelect.js";

const explanations = {
  allowed: "Can open after signing in.",
  public: "Can open the public files. Only Connections explicitly available to the public can run.",
  expired: "Viewer access has expired.",
  denied: "No access through the current grants.",
  offline: "The canvas is offline.",
  unknown: "Other grants may apply. The remaining access could not be verified.",
  unavailable: "Access could not be verified for this account.",
  pending:
    "Pending sign-in. This grant activates only after the person signs in with the invited address.",
  legacy:
    "Guest links have retired. This row no longer grants access. Add the person using their sign-in address.",
};
export function AccessCheck({
  canvasId,
  entry,
  removing = false,
  onReady,
}: {
  canvasId: string;
  entry: AllowlistEntry;
  removing?: boolean;
  onReady?: (ready: boolean) => void;
}) {
  const [roster, setRoster] = useState<TeamMember[] | null>(null);
  const [subject, setSubject] = useState("");
  const [details, setDetails] = useState<AccessExplanation | null>(null);
  const [failed, setFailed] = useState(false);
  const label = useId();
  useEffect(() => {
    onReady?.(!!details || failed || !!(entry.teamId && roster && !subject));
  }, [onReady, details, failed, roster, entry.teamId, subject]);
  useEffect(() => {
    let active = true;
    if (entry.teamId)
      void api.teams.listMembers(entry.teamId).then(
        (r) => {
          if (active) setRoster(r.members);
        },
        () => {
          if (active) setFailed(true);
        },
      );
    return () => {
      active = false;
    };
  }, [entry.teamId]);
  useEffect(() => {
    if (entry.teamId && !subject) return;
    let active = true;
    setDetails(null);
    setFailed(false);
    void api.explainAccess(canvasId, entry.id, subject || undefined).then(
      (d) => {
        if (!active) return;
        if (d?.access) setDetails(d);
        else setFailed(true);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [canvasId, entry.id, entry.teamId, subject]);
  return (
    <div className="space-y-3 text-sm text-muted" role="status">
      {removing && (
        <p>
          {entry.kind === "pending"
            ? "This cancels the invitation."
            : entry.kind === "team"
              ? "This removes the team grant for every member. Personal grants and other teams stay in place."
              : "This removes only the selected grant. Files already saved by the recipient stay with them."}
        </p>
      )}
      {entry.teamId && roster && (
        <label htmlFor={label} className="block space-y-1">
          Check one team member
          <NativeSelect
            id={label}
            value={subject}
            onChange={(event) => {
              setDetails(null);
              setSubject(event.target.value);
            }}
          >
            <option value="">Choose a member</option>
            {roster.map((m) => (
              <option key={m.userId} value={m.userId}>
                {[m.name, m.email].filter(Boolean).join(" · ") || "Team member"}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
      {failed ? (
        <p>Couldn’t verify access. Another grant may still apply.</p>
      ) : details ? (
        <>
          <p className="font-medium text-fg">{explanations[details.access]}</p>
          <p className="capitalize">
            {details.status} · {details.role}
          </p>
          {details.password && <p>Requires the canvas password.</p>}
          {details.expiresAt !== null && details.role === "viewer" && (
            <p>Viewer access expires {new Date(details.expiresAt).toLocaleString()}.</p>
          )}
          {details.paths.length > 0 && <p className="break-words">{details.paths.join(" · ")}</p>}
          {details.afterRemoval && (
            <p className="font-medium text-fg">
              After removal · {explanations[details.afterRemoval]}{" "}
              {details.afterPassword ? "A password is required." : ""}
            </p>
          )}
          {details.hidden && (
            <p>
              Only visible grants are included. Another grant might give this person more access.
            </p>
          )}
          <p className="text-xs">
            Checked at {new Date(details.checkedAt).toLocaleTimeString()}. No message was sent.
          </p>
        </>
      ) : !entry.teamId || subject || !roster ? (
        <p>Checking access…</p>
      ) : null}
    </div>
  );
}
