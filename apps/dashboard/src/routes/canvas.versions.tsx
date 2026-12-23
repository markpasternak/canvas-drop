import { ArrowCounterClockwise, DownloadSimple, Trash } from "@phosphor-icons/react";
import { useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Badge } from "../components/Badge.js";
import { Button } from "../components/Button.js";
import { TabContentFrame, TabEmptyState } from "../components/CanvasDetail.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";
import { DeployButton } from "../components/DeployButton.js";
import { ReadError } from "../components/ReadError.js";
import { Section } from "../components/SettingsSection.js";
import { Skeleton } from "../components/Skeleton.js";
import { useToast } from "../components/Toast.js";
import { VersionInspection } from "../components/VersionInspection.js";
import { VersionPreview } from "../components/VersionPreview.js";
import { VersionPruneDialog } from "../components/VersionPruneDialog.js";
import { ApiError, type VersionInfo } from "../lib/api.js";
import { cn } from "../lib/cn.js";
import { formatBytes, fullTime, relativeTime, sourceLabel } from "../lib/format.js";
import { useRestoreToDraft, useRollback } from "../lib/mutations.js";
import { useCanvas, useVersions } from "../lib/queries.js";

/** Versions tab: version history (newest first), forward "Publish files", and
 * per-version "Make current" (re-point the served version in either direction).
 * Confirm-and-await, not optimistic, since it changes the live canvas for all. */
export default function Versions() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { data: versions, isLoading, isError, isFetching, refetch } = useVersions(id);
  const { data: canvas } = useCanvas(id);
  const rollback = useRollback(id);
  const restore = useRestoreToDraft(id);
  const navigate = useNavigate();
  const toast = useToast();
  const router = useRouter();
  const search = useSearch({ from: "/canvases/$id/versions" });
  const fromList = useRef<number | null>(null);
  function openPreview(version: VersionInfo, path?: string) {
    if (!version.versionId) return;
    fromList.current = null;
    void navigate({
      to: "/canvases/$id/versions",
      params: { id },
      search: { preview: version.number, versionId: version.versionId, path },
      resetScroll: false,
    }).then(() => {
      fromList.current = window.history.length;
    });
  }
  function closePreview() {
    // A site can add browser-history entries by following links inside its
    // frame. Back could then navigate only that frame and leave the dialog open.
    const site = versions?.find((v) => v.versionId === search.versionId)?.entry;
    if (
      fromList.current !== null &&
      (search.path || site?.reason === "media" || window.history.length === fromList.current)
    )
      router.history.back();
    else
      void navigate({
        to: "/canvases/$id/versions",
        params: { id },
        search: {},
        replace: true,
        resetScroll: false,
      });
  }

  const [target, setTarget] = useState<VersionInfo | null>(null);
  // Version awaiting a "this overwrites your unpublished draft" confirmation.
  const [restoreTarget, setRestoreTarget] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<number[] | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [inspectId, setInspecting] = useState<string | null>(null);
  const inspecting = inspectId
    ? versions?.find((v) => v.status === "ready" && v.versionId === inspectId)
    : undefined;
  const current = versions?.find((v) => v.current && v.status === "ready");
  // Deploy + make-live target the live canvas. Disabled while archived/disabled.
  const isActive = canvas?.status === "active";
  const isDisabled = canvas?.status === "disabled";

  if (isLoading) {
    return (
      <TabContentFrame>
        {[0, 1].map((i) => (
          <Skeleton
            key={i}
            className="h-20"
            label={i === 0 ? "Loading version history" : undefined}
          />
        ))}
      </TabContentFrame>
    );
  }
  if (isError) {
    return (
      <ReadError
        title="Couldn't load versions"
        retrying={isFetching}
        onRetry={() => void refetch()}
      />
    );
  }
  const preview =
    search.preview && search.versionId ? (
      <VersionPreview
        key={JSON.stringify([id, search.preview, search.versionId, search.path])}
        id={id}
        number={search.preview}
        versionId={search.versionId}
        path={search.path}
        version={versions?.find(
          (v) =>
            v.status === "ready" && v.number === search.preview && v.versionId === search.versionId,
        )}
        onClose={closePreview}
      />
    ) : null;
  if (preview && !versions?.length) return preview;
  if (!versions || versions.length === 0) {
    return (
      <TabEmptyState
        title="No versions yet"
        description={
          isActive
            ? "Publish the draft or add a new version to start the version history."
            : isDisabled
              ? "Publishing is unavailable while this canvas is disabled."
              : "Unarchive this canvas to publish again."
        }
        action={isActive ? <DeployButton canvasId={id} label="New version" /> : undefined}
      />
    );
  }

  async function confirmMakeLive() {
    if (!target) return;
    try {
      await rollback.mutateAsync(target.number);
      toast(`Version ${target.number} is now current`);
      setTarget(null);
    } catch (err) {
      toast(err instanceof ApiError ? err.hint : "Couldn't change the current version", "error");
    }
  }

  // Every restore replaces the draft. Never infer that an unknown or cached draft is clean.
  function requestRestore(version: number) {
    setRestoreTarget(version);
  }

  async function restoreToDraft(version: number) {
    try {
      await restore.mutateAsync(version);
      setRestoreTarget(null);
      toast(`Version ${version} loaded into the draft`);
      navigate({ to: "/canvases/$id/editor", params: { id } });
    } catch (err) {
      toast(err instanceof ApiError ? err.hint : "Couldn't load into the draft", "error");
    }
  }

  return (
    <TabContentFrame>
      {preview}
      {inspectId && !inspecting && (
        <div role="status" className="flex items-center justify-between gap-2 text-sm">
          That version is no longer available.
          <Button variant="ghost" size="sm" onClick={() => setInspecting(null)}>
            Dismiss
          </Button>
        </div>
      )}
      {inspecting && (
        <VersionInspection
          key={`${inspecting.versionId}:${current?.versionId ?? "none"}`}
          canvasId={id}
          version={inspecting}
          canRestore={isActive}
          onPlay={(path) => openPreview(inspecting, path)}
          current={current}
          onClose={() => setInspecting(null)}
        />
      )}
      <Section
        id="version-history"
        title="Version history"
        description={`${versions.length} ${versions.length === 1 ? "version" : "versions"} kept for this canvas.${
          isActive
            ? " Inspect to restore one file. Restore to draft replaces the entire draft. Make current changes the live canvas immediately."
            : isDisabled
              ? " This canvas is read-only while disabled."
              : " Unarchive to publish or change the current version."
        }`}
      >
        {!isDisabled && versions.some((v) => !v.current && v.status === "ready") && (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!selected.length}
              onClick={() => setDeleteTarget([...selected])}
            >
              Delete selected{selected.length ? ` (${selected.length})` : ""}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setDeleteTarget(
                  versions.filter((v) => !v.current && v.status === "ready").map((v) => v.number),
                )
              }
            >
              Delete all previous versions
            </Button>
          </div>
        )}
        <ul className="divide-y divide-border border-y border-border">
          {versions.map((v) => (
            <li
              key={v.number}
              className={cn(
                "flex min-w-0 flex-col gap-3 py-4 transition-colors lg:flex-row lg:items-center lg:gap-4",
                v.current && "bg-surface/60",
              )}
            >
              {!isDisabled && !v.current && v.status === "ready" && (
                <label className="cd-touch-target inline-flex w-fit shrink-0 items-center gap-2 text-sm text-muted">
                  <input
                    type="checkbox"
                    aria-label={`Select version ${v.number}`}
                    checked={selected.includes(v.number)}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...selected, v.number]
                          : selected.filter((n) => n !== v.number),
                      )
                    }
                    className="h-4 w-4 shrink-0 accent-accent"
                  />
                  <span aria-hidden className="lg:hidden">
                    Select version {v.number}
                  </span>
                </label>
              )}
              <div className="min-w-0 flex-1 space-y-1">
                {/* Primary line: version identity + status, baseline-aligned on one row. */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-mono text-sm font-semibold text-fg">v{v.number}</span>
                  {v.current && <Badge tone="accent">Current</Badge>}
                </div>
                {/* Secondary line: calm source + meta as a single muted run. */}
                <div
                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-muted [overflow-wrap:anywhere]"
                  title={fullTime(v.createdAt)}
                >
                  <span className="font-medium text-muted">{sourceLabel(v.source)}</span>
                  <span aria-hidden>·</span>
                  <span>{relativeTime(v.createdAt)}</span>
                  {/* Who published it (editor-roles plan, R18) — Docs-style authorship. */}
                  {(v.createdByName || v.createdByEmail) && (
                    <>
                      <span aria-hidden>·</span>
                      <span title={v.createdByEmail ?? undefined}>
                        by {v.createdByName || v.createdByEmail}
                      </span>
                    </>
                  )}
                  <span aria-hidden>·</span>
                  <span>
                    {v.fileCount} {v.fileCount === 1 ? "file" : "files"}
                  </span>
                  <span aria-hidden>·</span>
                  <span>{formatBytes(v.totalBytes)}</span>
                </div>
              </div>
              {v.status === "ready" && (
                <div className="flex min-w-0 flex-wrap items-center gap-2 lg:max-w-[65%] lg:justify-end">
                  {!v.versionId ? (
                    <Button variant="ghost" size="sm" onClick={() => void refetch()}>
                      Refresh history
                    </Button>
                  ) : (
                    (v.entry?.reason === "media" ||
                      v.entry?.reason === "index" ||
                      v.entry?.reason === "single") && (
                      <Button variant="secondary" size="sm" onClick={() => openPreview(v)}>
                        Preview
                      </Button>
                    )
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setInspecting(v.versionId ?? null)}
                    disabled={!v.versionId}
                  >
                    Inspect
                  </Button>
                  <a
                    href={`/api/canvases/${id}/versions/${v.number}/download`}
                    className="cd-touch-target inline-flex h-8 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-border-strong bg-surface-raised px-3 text-[0.8125rem] font-medium text-fg transition-all duration-100 [transition-timing-function:var(--ease-out)] hover:bg-surface-hover active:translate-y-px"
                    title="Download all files in this version as a ZIP archive"
                  >
                    <DownloadSimple size={15} aria-hidden />
                    Download ZIP
                  </a>
                  {!isDisabled && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => requestRestore(v.number)}
                      title="Restore this version's files to the editable draft"
                    >
                      <ArrowCounterClockwise size={15} aria-hidden />
                      Restore to draft
                    </Button>
                  )}
                  {!v.current && isActive && (
                    <Button variant="secondary" size="sm" onClick={() => setTarget(v)}>
                      Make current
                    </Button>
                  )}
                  {!isDisabled && !v.current && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger hover:bg-danger-subtle hover:text-danger"
                      onClick={() => setDeleteTarget([v.number])}
                    >
                      <Trash size={15} aria-hidden />
                      Delete
                    </Button>
                  )}
                  {v.current && !isDisabled && (
                    <span className="text-xs text-subtle">Current version can't be deleted</span>
                  )}
                  {isDisabled && (
                    <span className="text-xs text-subtle">Read-only while disabled</span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <ConfirmDialog
        open={target !== null}
        onClose={() => setTarget(null)}
        onConfirm={confirmMakeLive}
        title={`Make version ${target?.number ?? ""} current?`}
        actionLabel="Make current"
        loading={rollback.isPending}
      >
        Visitors will get version {target?.number} immediately at the same link. Your draft files
        are kept. To review this version first, cancel and choose Preview or Inspect.
      </ConfirmDialog>

      <ConfirmDialog
        open={restoreTarget !== null}
        onClose={() => setRestoreTarget(null)}
        onConfirm={() => restoreTarget !== null && restoreToDraft(restoreTarget)}
        title={`Restore version ${restoreTarget ?? ""} to the draft?`}
        actionLabel="Replace draft"
        destructive
        loading={restore.isPending}
      >
        This replaces all draft files, including any unpublished changes, with version{" "}
        {restoreTarget}. The live canvas stays as it is. Review the restored draft in the editor,
        then publish when ready.
      </ConfirmDialog>

      {deleteTarget && (
        <VersionPruneDialog
          canvasId={id}
          versions={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={() => {
            setDeleteTarget(null);
            setSelected([]);
          }}
        />
      )}
    </TabContentFrame>
  );
}
