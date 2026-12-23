import { ArrowCounterClockwise, CheckCircle, DownloadSimple, Trash } from "@phosphor-icons/react";
import { useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { ActionMenu, ActionMenuItem } from "../components/ActionMenu.js";
import { Badge } from "../components/Badge.js";
import { Button } from "../components/Button.js";
import { TabContentFrame, TabEmptyState } from "../components/CanvasDetail.js";
import { CompareWorkspace } from "../components/CompareWorkspace.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";
import { DeployButton } from "../components/DeployButton.js";
import { ReadError } from "../components/ReadError.js";
import { Section } from "../components/SettingsSection.js";
import { Skeleton } from "../components/Skeleton.js";
import { InlineNotice } from "../components/Surface.js";
import { useToast } from "../components/Toast.js";
import { VersionPruneDialog } from "../components/VersionPruneDialog.js";
import { VersionWorkspace } from "../components/VersionWorkspace.js";
import { ApiError, type VersionInfo } from "../lib/api.js";
import { cn } from "../lib/cn.js";
import { formatBytes, fullTime, relativeTime, sourceLabel } from "../lib/format.js";
import { useRestoreToDraft, useRollback } from "../lib/mutations.js";
import { useCanvas, useVersions } from "../lib/queries.js";
import { useMediaQuery } from "../lib/use-media-query.js";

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
  const fromList = useRef(false);
  const siteShown = useRef(false);
  const roomy = useMediaQuery("(min-width: 40rem)");
  function showPreview(
    version: { number: number; versionId: string },
    path?: string,
    rendered = false,
  ) {
    // Moving between files replaces the entry instead of adding one for Back to step through.
    const replace = search.versionId === version.versionId;
    if (!replace) {
      fromList.current = true;
      siteShown.current = false;
    }
    void navigate({
      to: "/canvases/$id/versions",
      params: { id },
      search: {
        preview: version.number,
        versionId: version.versionId,
        path,
        as: rendered ? "page" : undefined,
      },
      replace,
      resetScroll: false,
    });
  }
  function compare(from: string, to: string, path?: string, rowKey?: string) {
    void navigate({
      to: "/canvases/$id/versions",
      params: { id },
      search: { from, to, path, rowKey: rowKey !== undefined ? "key-" + rowKey : undefined },
      replace: !!(search.from || search.preview),
      resetScroll: false,
    });
  }
  function closePreview() {
    // A site can add browser-history entries by following links inside its
    // frame. Back would then navigate only that frame and leave the dialog open.
    // The browser caps history.length, so it cannot show whether that happened.
    if (fromList.current && !siteShown.current) router.history.back();
    else
      void navigate({
        to: "/canvases/$id/versions",
        params: { id },
        search: {},
        replace: true,
        resetScroll: false,
      });
    fromList.current = false;
  }

  const [target, setTarget] = useState<VersionInfo | null>(null);
  // Version awaiting a "this overwrites your unpublished draft" confirmation.
  const [restoreTarget, setRestoreTarget] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<number[] | null>(null);
  // By identity: a deleted number can be used again by a later version.
  const [selected, setSelected] = useState<string[]>([]);
  const current = versions?.find((v) => v.current && v.status === "ready");
  // Deploy + make-live target the live canvas. Disabled while archived/disabled.
  const isActive = canvas?.status === "active";
  const isDisabled = canvas?.status === "disabled";

  if (isLoading) {
    return (
      <TabContentFrame>
        <Skeleton className="h-24 rounded-xl" label="Loading version history" />
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-12" />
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
  const previewing = search.preview && search.versionId ? search.versionId : undefined;
  if ((!versions || versions.length === 0) && !previewing && !search.from) {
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

  const all = versions ?? [];
  const others = all.filter((v) => v !== current);
  const previewed = all.find(
    (v) => v.status === "ready" && v.number === search.preview && v.versionId === previewing,
  );
  const selectable = isDisabled ? [] : others.filter((v) => v.status === "ready");
  const hasNewer = !!current && others.some((v) => v.number > current.number);
  // A selected version can go live or be removed while the page is open. Forget it,
  // so it does not come back selected later.
  const chosen = selectable.filter((v) => selected.includes(identity(v)));
  if (chosen.length !== selected.length) setSelected(chosen.map(identity));

  const previewButton = (v: VersionInfo) => {
    const { versionId } = v;
    return versionId ? (
      <Button
        variant="secondary"
        size="sm"
        onClick={() => showPreview({ number: v.number, versionId })}
      >
        Preview
      </Button>
    ) : (
      <Button variant="ghost" size="sm" onClick={() => void refetch()}>
        Refresh history
      </Button>
    );
  };
  const makeCurrent = (v: VersionInfo, variant: "ghost" | "secondary" = "ghost") =>
    !v.current &&
    isActive && (
      <Button variant={variant} size="sm" onClick={() => setTarget(v)}>
        Make current
      </Button>
    );
  const menu = (v: VersionInfo, inWorkspace = false) => (
    <ActionMenu label={`More actions for version ${v.number}`}>
      {inWorkspace && !roomy && isActive && !v.current && (
        <ActionMenuItem
          restoreFocus
          icon={<CheckCircle size={15} aria-hidden />}
          onSelect={() => setTarget(v)}
        >
          Make current
        </ActionMenuItem>
      )}
      {/* Every restore replaces the draft. Never infer that an unknown or cached draft is clean. */}
      {!isDisabled && (
        <ActionMenuItem
          restoreFocus
          icon={<ArrowCounterClockwise size={15} aria-hidden />}
          onSelect={() => setRestoreTarget(v.number)}
        >
          Restore all files to draft
        </ActionMenuItem>
      )}
      <ActionMenuItem
        href={`/api/canvases/${id}/versions/${v.number}/download`}
        icon={<DownloadSimple size={15} aria-hidden />}
      >
        Download ZIP
      </ActionMenuItem>
      {!isDisabled && !v.current && !inWorkspace && (
        <ActionMenuItem
          danger
          restoreFocus
          icon={<Trash size={15} aria-hidden />}
          onSelect={() => setDeleteTarget([v.number])}
        >
          Delete version
        </ActionMenuItem>
      )}
    </ActionMenu>
  );

  const dialogs = (
    <>
      <ConfirmDialog
        open={target !== null}
        onClose={() => setTarget(null)}
        onConfirm={confirmMakeLive}
        title={`Make version ${target?.number ?? ""} current?`}
        actionLabel="Make current"
        loading={rollback.isPending}
      >
        Visitors will get version {target?.number} immediately at the same link. Your draft files
        are kept.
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
    </>
  );

  return (
    <TabContentFrame>
      {search.from && search.to && (
        <CompareWorkspace
          id={id}
          versions={all}
          rowKey={search.rowKey?.slice(4)}
          from={search.from}
          to={search.to}
          path={search.path}
          change={compare}
          canRestore={isActive}
          onClose={() =>
            void navigate({
              to: "/canvases/$id/versions",
              params: { id },
              search: {},
              replace: true,
            })
          }
        />
      )}
      {search.preview && previewing && (
        <VersionWorkspace
          key={`${id}:${previewing}`}
          id={id}
          number={search.preview}
          versionId={previewing}
          path={search.path}
          version={previewed}
          current={current}
          onCompare={(to) => compare(previewing, to, search.path)}
          canRestore={isActive}
          actions={
            previewed && (
              <>
                {roomy && makeCurrent(previewed, "secondary")}
                {menu(previewed, true)}
              </>
            )
          }
          rendered={search.as === "page"}
          onSelect={(path, rendered) =>
            previewed &&
            showPreview({ number: previewed.number, versionId: previewing }, path, rendered)
          }
          onSiteShown={() => {
            siteShown.current = true;
          }}
          onClose={closePreview}
        >
          {dialogs}
        </VersionWorkspace>
      )}
      <Section
        id="version-history"
        title="Version history"
        description={`${all.length} ${all.length === 1 ? "version" : "versions"} kept. ${
          isActive || isDisabled
            ? "Preview one to browse its files."
            : "Unarchive to publish or change the current version."
        }`}
      >
        {isDisabled && (
          <InlineNotice tone="warning">
            Read-only while disabled. You can still preview and download versions.
          </InlineNotice>
        )}
        {current && (
          <ul aria-label="Current version">
            <li className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-border bg-surface-raised p-4 sm:px-5">
              <div className="min-w-0 flex-1 basis-60 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-h2 font-semibold leading-tight text-fg">
                    v{current.number}
                  </span>
                  <Badge tone="accent">
                    <span className="size-1.5 rounded-full bg-current" aria-hidden />
                    Current
                  </Badge>
                </div>
                <p className="text-sm tabular-nums text-muted [overflow-wrap:anywhere]">
                  <Published version={current} />{" "}
                  <span className="block whitespace-nowrap">
                    {fileCount(current)} · {formatBytes(current.totalBytes)}
                  </span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {current.versionId && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const to = current.versionId;
                      const other = others.find(
                        (v) => v.status === "ready" && v.versionId,
                      )?.versionId;
                      if (to) compare(other ?? to, other ? to : "draft");
                    }}
                  >
                    Compare
                  </Button>
                )}
                {previewButton(current)}
                {menu(current)}
              </div>
            </li>
          </ul>
        )}
        {others.length > 0 && (
          <div>
            <div
              className={cn(
                "flex min-h-11 flex-wrap items-center gap-x-1 gap-y-1 sm:gap-x-3 border-b border-border py-1.5",
                chosen.length > 0 && "sticky top-18 z-10 bg-canvas lg:top-0",
              )}
            >
              {selectable.length > 0 && (
                <SelectBox
                  label="Select all other versions"
                  checked={chosen.length === selectable.length}
                  mixed={chosen.length > 0 && chosen.length < selectable.length}
                  onChange={(on) => setSelected(on ? selectable.map(identity) : [])}
                />
              )}
              <h3 className="text-sm font-semibold text-fg">
                {current ? "Other versions" : "Saved versions"}
              </h3>
              <div className="ml-auto flex min-h-8 items-center gap-2">
                <span role="status" className="text-xs tabular-nums text-muted">
                  {chosen.length > 0 && `${chosen.length} selected`}
                </span>
                {chosen.length > 0 && (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => setSelected([])}>
                      Clear
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => setDeleteTarget(chosen.map((v) => v.number))}
                    >
                      Delete selected
                    </Button>
                  </>
                )}
              </div>
            </div>
            <ul
              aria-label="Other versions"
              className="divide-y divide-border border-b border-border"
            >
              {others.map((v) => {
                const isChosen = chosen.includes(v);
                return (
                  <li
                    key={identity(v)}
                    className={cn(
                      "grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1 gap-y-2 py-3 transition-colors duration-100",
                      "sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:gap-x-3 lg:py-2",
                      hasNewer
                        ? "lg:grid-cols-[auto_6.5rem_minmax(0,1fr)_5.5rem_5rem_auto_auto]"
                        : "lg:grid-cols-[auto_3rem_minmax(0,1fr)_5.5rem_5rem_auto_auto]",
                      isChosen ? "bg-accent-subtle" : "hover:bg-surface-hover/60",
                    )}
                  >
                    {selectable.includes(v) ? (
                      <SelectBox
                        label={`Select version ${v.number}`}
                        checked={isChosen}
                        onChange={(on) =>
                          setSelected(
                            on
                              ? [...selected, identity(v)]
                              : selected.filter((key) => key !== identity(v)),
                          )
                        }
                      />
                    ) : (
                      <span aria-hidden />
                    )}
                    <div className="min-w-0 text-xs tabular-nums text-muted lg:contents">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold text-fg">v{v.number}</span>
                        {current && v.number > current.number && <Badge>Newer</Badge>}
                      </div>
                      <span className="[overflow-wrap:anywhere] lg:text-sm">
                        <Published version={v} />
                      </span>
                      <div className="whitespace-nowrap lg:contents">
                        <span className="lg:text-right lg:text-sm">{fileCount(v)}</span>
                        <span aria-hidden className="lg:hidden">
                          {" · "}
                        </span>
                        <span className="lg:text-right lg:text-sm">
                          {formatBytes(v.totalBytes)}
                        </span>
                      </div>
                    </div>
                    {v.status === "ready" && (
                      <>
                        <div className="col-span-2 col-start-2 row-start-2 flex items-center gap-2 sm:col-span-1 sm:col-start-3 sm:row-start-1 lg:col-start-6 lg:pl-4">
                          {previewButton(v)}
                          {makeCurrent(v)}
                        </div>
                        <div className="col-start-3 row-start-1 sm:col-start-4 lg:col-start-7">
                          {menu(v)}
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </Section>
      {!previewing && dialogs}
    </TabContentFrame>
  );
}

function Published({ version }: { version: VersionInfo }) {
  const by = version.createdByName || version.createdByEmail;
  return (
    <>
      <span className="text-fg" title={fullTime(version.createdAt)}>
        {relativeTime(version.createdAt)}
      </span>
      {by && (
        <>
          {" "}
          by <span title={version.createdByEmail ?? undefined}>{by}</span>
        </>
      )}{" "}
      via {sourceLabel(version.source)}
    </>
  );
}

const identity = (v: VersionInfo) => v.versionId ?? `v${v.number}`;
const fileCount = (v: VersionInfo) => `${v.fileCount} ${v.fileCount === 1 ? "file" : "files"}`;

function SelectBox({
  label,
  checked,
  mixed = false,
  onChange,
}: {
  label: string;
  checked: boolean;
  mixed?: boolean;
  onChange: (on: boolean) => void;
}): ReactNode {
  return (
    <label className="cd-touch-target inline-flex shrink-0 items-center lg:pl-1">
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        ref={(el) => {
          if (el) el.indeterminate = mixed;
        }}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 shrink-0 accent-accent"
      />
    </label>
  );
}
