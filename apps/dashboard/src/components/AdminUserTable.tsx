import { Check, Globe, Prohibit, ShieldChevron, XCircle } from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import type { AdminPendingGrant, AdminPersonRow } from "../lib/api.js";
import { ApiError } from "../lib/api.js";
import { relativeTime } from "../lib/format.js";
import {
  useAdminBlockUser,
  useAdminPromoteUser,
  useAdminPublishPublic,
  useCancelPendingInvitation,
} from "../lib/mutations.js";
import { ActionMenu, ActionMenuItem } from "./ActionMenu.js";
import { Badge } from "./Badge.js";
import { Button } from "./Button.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { DataTable, DirectoryCell } from "./DataTable.js";
import { Dialog } from "./Dialog.js";
import { useToast } from "./Toast.js";

const MENU_ICON = 15;

/** Per-row governance actions in one overflow menu: grant/revoke public, promote/
 *  demote, block/unblock. Self-protection is surfaced here (items disabled for your
 *  own row) AND enforced server-side; the last-admin guard can only fail
 *  server-side, so it arrives as a toast. */
function RowActions({
  person,
  meId,
  onOffboard,
}: {
  person: AdminPersonRow;
  meId: string | undefined;
  onOffboard?: (email: string) => void;
}) {
  const block = useAdminBlockUser();
  const promote = useAdminPromoteUser();
  const publishPublic = useAdminPublishPublic();
  const cancelPending = useCancelPendingInvitation();
  const toast = useToast();
  const userId = person.userId;
  const isSelf = userId === meId;
  const navigate = useNavigate();
  const [pendingOpen, setPendingOpen] = useState(false);
  const [selectedGrant, setSelectedGrant] = useState<AdminPendingGrant | null>(null);
  const grantName = (grant: AdminPendingGrant) => grant.targetName || grant.targetId;
  // The destructive directions (block / revoke public) confirm first — they fire
  // from a hover menu, and revoke sweeps every public canvas the person owns back
  // to private. The restorative directions (unblock / restore) stay one-click.
  const [confirming, setConfirming] = useState<"block" | "revoke" | null>(null);

  async function togglePublic() {
    if (!userId) return;
    try {
      await publishPublic.mutateAsync({
        id: userId,
        allowed: person.canPublishPublic !== true,
      });
      setConfirming(null);
      toast(
        person.canPublishPublic === true
          ? "Public publishing revoked"
          : "Public publishing restored",
      );
    } catch (err) {
      setConfirming(null);
      toast(err instanceof ApiError ? err.hint : "Couldn't update", "error");
    }
  }

  async function togglePromote() {
    if (!userId) return;
    try {
      await promote.mutateAsync({ id: userId, admin: !person.isAdmin });
      toast(person.isAdmin ? "Admin access removed" : "Promoted to admin");
    } catch (err) {
      toast(err instanceof ApiError ? err.hint : "Couldn't update admin access", "error");
    }
  }

  async function toggleBlock() {
    if (!userId) return;
    try {
      await block.mutateAsync({ id: userId, blocked: !person.isBlocked });
      setConfirming(null);
      toast(person.isBlocked ? "User unblocked" : "User blocked");
    } catch (err) {
      setConfirming(null);
      toast(err instanceof ApiError ? err.hint : "Couldn't update block status", "error");
    }
  }

  async function cancelSelectedPending() {
    if (!selectedGrant) return;
    try {
      await cancelPending.mutateAsync(selectedGrant.id);
      toast(`Pending access to ${grantName(selectedGrant)} canceled`);
      setSelectedGrant(null);
      setPendingOpen(true);
    } catch (err) {
      toast(err instanceof ApiError ? err.hint : "Couldn't cancel pending access", "error");
    }
  }

  return (
    <>
      <ActionMenu label={`Actions for ${person.name || person.email}`}>
        <ActionMenuItem
          onSelect={() =>
            navigate({ to: "/admin/canvases", search: { person: person.email, page: 1 } })
          }
        >
          Review access
        </ActionMenuItem>
        {onOffboard && (
          <ActionMenuItem danger disabled={isSelf} onSelect={() => onOffboard(person.email)}>
            Offboard person
          </ActionMenuItem>
        )}
        {person.pendingGrants.length > 0 && (
          <ActionMenuItem
            danger
            icon={<XCircle size={MENU_ICON} aria-hidden />}
            title="Choose the exact canvas or team invitation to cancel"
            onSelect={() => setPendingOpen(true)}
          >
            Cancel pending access
          </ActionMenuItem>
        )}
        {userId && (
          <>
            <ActionMenuItem
              icon={<Globe size={MENU_ICON} aria-hidden />}
              title="Revoke or restore this account's ability to publish canvases as static public links"
              onSelect={() =>
                person.canPublishPublic === true ? setConfirming("revoke") : void togglePublic()
              }
            >
              {person.canPublishPublic === true
                ? "Revoke public publishing"
                : "Restore public publishing"}
            </ActionMenuItem>
            <ActionMenuItem
              icon={<ShieldChevron size={MENU_ICON} aria-hidden />}
              // You can't demote yourself; promoting yourself is a no-op but harmless.
              disabled={isSelf && person.isAdmin}
              title={
                isSelf && person.isAdmin ? "You can't remove your own admin access" : undefined
              }
              onSelect={togglePromote}
            >
              {person.isAdmin ? "Remove admin access" : "Promote to admin"}
            </ActionMenuItem>
            <ActionMenuItem
              danger={!person.isBlocked}
              icon={
                person.isBlocked ? (
                  <Check size={MENU_ICON} aria-hidden />
                ) : (
                  <Prohibit size={MENU_ICON} aria-hidden />
                )
              }
              disabled={isSelf}
              title={isSelf ? "You can't block yourself" : undefined}
              onSelect={() => (person.isBlocked ? void toggleBlock() : setConfirming("block"))}
            >
              {person.isBlocked ? "Unblock user" : "Block user"}
            </ActionMenuItem>
          </>
        )}
      </ActionMenu>
      <Dialog
        open={pendingOpen}
        onClose={() => setPendingOpen(false)}
        title={`Pending access for ${person.email}`}
      >
        <p className="mb-3 text-sm text-muted">
          These grants take effect after verified sign-in. Choose one invitation to cancel; other
          grants remain.
        </p>
        <ul className="divide-y divide-border">
          {person.pendingGrants.map((grant) => (
            <li key={grant.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="break-words font-medium">{grantName(grant)}</p>
                <p className="text-xs text-muted">
                  {grant.targetType === "canvas" ? "Canvas" : "Team"} ·{" "}
                  {grant.role ?? (grant.targetType === "canvas" ? "viewer" : "member")} · Pending
                  sign-in
                </p>
                <p className="break-all font-mono text-xs text-subtle">{grant.targetId}</p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setPendingOpen(false);
                  setSelectedGrant(grant);
                }}
              >
                Cancel access to {grantName(grant)}
              </Button>
            </li>
          ))}
        </ul>
        {person.pendingGrants.length === 0 && (
          <p role="status" className="text-sm text-muted">
            No pending grants remain.
          </p>
        )}
        <Button size="sm" variant="secondary" onClick={() => setPendingOpen(false)}>
          Done
        </Button>
      </Dialog>
      <ConfirmDialog
        open={selectedGrant !== null}
        onClose={() => {
          setSelectedGrant(null);
          setPendingOpen(true);
        }}
        onConfirm={cancelSelectedPending}
        title={`Cancel access to ${selectedGrant ? grantName(selectedGrant) : "this target"}?`}
        actionLabel="Cancel this grant"
        destructive
        loading={cancelPending.isPending}
      >
        {person.email} will no longer receive this {selectedGrant?.targetType} grant when signing
        in. Other invitations and existing access stay unchanged.
      </ConfirmDialog>
      {/* Outside the menu: the menu's portal unmounts on close, which would tear
          these down before they ever render. */}
      <ConfirmDialog
        open={confirming === "block"}
        onClose={() => setConfirming(null)}
        onConfirm={toggleBlock}
        title={`Block ${person.name || person.email}?`}
        actionLabel="Block"
        destructive
        loading={block.isPending}
      >
        They'll be signed out and unable to sign in until unblocked. Their canvases stay up.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirming === "revoke"}
        onClose={() => setConfirming(null)}
        onConfirm={togglePublic}
        title={`Revoke public publishing for ${person.name || person.email}?`}
        actionLabel="Revoke"
        destructive
        loading={publishPublic.isPending}
      >
        Every canvas they've shared as a public link becomes Restricted immediately. You can restore
        the permission later, but their links won't re-open on their own.
      </ConfirmDialog>
    </>
  );
}

/** Admin user-management table (plan 006) — identity + governance facts only.
 *  Columns: user, owned canvases, role, status, last seen, actions. No per-user
 *  behavioral data (governance without surveillance); `Last seen` is a deliberate
 *  admin-hygiene exception. */
export function AdminUserTable({
  people,
  meId,
  onOffboard,
}: {
  people: AdminPersonRow[];
  meId: string | undefined;
  onOffboard?: (email: string) => void;
}) {
  const navigate = useNavigate();

  function viewCanvases(person: AdminPersonRow) {
    if (person.userId)
      navigate({ to: "/admin/canvases", search: () => ({ owner: person.userId, page: 1 }) });
  }

  return (
    <DataTable
      columns={[
        { header: "User" },
        { header: "Owned", align: "right" },
        { header: "Role" },
        { header: "Status" },
        { header: "Public" },
        { header: "Last seen" },
        { srOnly: "Actions" },
      ]}
    >
      {people.map((u) => (
        <tr key={u.email} className="align-middle">
          <DirectoryCell field="name" className="px-3 py-2">
            <div className="font-medium text-fg">
              {u.name || u.email}
              {u.userId === meId && <span className="ml-2 text-xs text-subtle">(you)</span>}
            </div>
            <div className="text-xs text-muted">{u.email}</div>
            <div className="mt-1 flex flex-wrap gap-1">
              <Badge tone={u.kind === "org_member" ? "success" : "neutral"}>
                {u.kind === "org_member"
                  ? "Org member"
                  : u.kind === "pending"
                    ? "Pending sign-in"
                    : "External"}
              </Badge>
              {u.permitId && <Badge tone="accent">Sign-in permit</Badge>}
              {u.pendingCount > 0 && <Badge tone="warning">{u.pendingCount} pending access</Badge>}
            </div>
          </DirectoryCell>
          <DirectoryCell field="metric" label="Owned" className="px-3 py-2 text-right text-muted">
            <div className="cd-directory-count flex items-center justify-end gap-2">
              {!u.userId && <span className="tabular-nums">0</span>}
              {u.userId && (
                <button
                  type="button"
                  onClick={() => viewCanvases(u)}
                  className="cd-touch-target rounded-md py-1 text-sm font-medium text-accent transition-colors hover:bg-accent-subtle hover:underline"
                  aria-label={`View ${u.canvasCount} canvases owned by ${u.email}`}
                >
                  {u.canvasCount.toLocaleString()} · View
                </button>
              )}
            </div>
          </DirectoryCell>
          <DirectoryCell field="metric" label="Role" className="px-3 py-2">
            {u.isAdmin ? (
              <Badge tone="accent">Admin</Badge>
            ) : (
              <span className="text-subtle">—</span>
            )}
          </DirectoryCell>
          <DirectoryCell field="metric" label="Status" className="px-3 py-2">
            {!u.userId ? (
              <Badge tone="warning">Pending</Badge>
            ) : u.isBlocked ? (
              <Badge tone="danger">Blocked</Badge>
            ) : (
              <Badge tone="success">Active</Badge>
            )}
          </DirectoryCell>
          <DirectoryCell field="metric" label="Public" className="px-3 py-2">
            {u.canPublishPublic === null ? (
              <span className="text-subtle">—</span>
            ) : u.canPublishPublic ? (
              <Badge tone="success">Allowed</Badge>
            ) : (
              <Badge tone="danger">Revoked</Badge>
            )}
          </DirectoryCell>
          <DirectoryCell field="metric" label="Last seen" className="px-3 py-2 text-muted">
            {u.lastSeenAt !== null ? relativeTime(u.lastSeenAt) : "never"}
          </DirectoryCell>
          <DirectoryCell field="action" className="px-3 py-2 text-right">
            <RowActions person={u} meId={meId} onOffboard={onOffboard} />
          </DirectoryCell>
        </tr>
      ))}
    </DataTable>
  );
}
