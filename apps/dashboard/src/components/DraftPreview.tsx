import {
  ArrowClockwise,
  ArrowSquareOut,
  ArrowsIn,
  ArrowsOut,
  Browser,
  Play,
  X,
} from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { api, type DraftView } from "../lib/api.js";
import { cn } from "../lib/cn.js";
import { draftAssetUrl, mediaKind } from "../lib/file-kind.js";
import { checkLocalReferences } from "../lib/project-inspection.js";
import { useModalLayer } from "../lib/use-modal-layer.js";
import { Button } from "./Button.js";
import { IconButton, IconLink } from "./IconButton.js";
import { DraftMediaPreview } from "./MediaPreview.js";
import { NativeSelect } from "./NativeSelect.js";
import { PaneHeader, WorkspacePane } from "./Surface.js";

export interface DraftPreviewProps {
  canvasId: string;
  /** Bumped by the parent to force a reload (e.g. after a save). */
  refreshKey: number;
  onRefresh: () => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  /** Hide the inline preview (omitted in the fullscreen overlay). */
  onHide?: () => void;
  /**
   * The draft ships JavaScript. The inline frame is sandboxed to an opaque origin
   * (no `allow-same-origin` — that isolation is the R13 invariant and is NOT relaxed),
   * so ES modules are CORS-blocked and the SDK's signed-in calls can't authenticate.
   * Rather than hard-gate the preview off, we start on a notice that explains the
   * caveat and offers an opt-in **Run preview** that loads the draft into the SAME
   * sandbox — classic inline scripts still run there; ES-module / signed-in-SDK
   * features don't. The new-tab preview is sandboxed the same way by the server's
   * CSP, so those features only run once the draft is published. See {@link onHide}.
   */
  usesScripts?: boolean;
  draft?: DraftView;
  pathMode?: boolean;
  /** Explicit direct link when a project has no home page. */
  target?: string;
  liveUrl?: string;
}

const iconBtn = "border-border bg-surface-raised text-muted hover:bg-surface-hover hover:text-fg";

/**
 * Owner-only draft preview (R13) of the **whole draft site** (its entry/index) — not
 * the selected file — pointed at the dashboard-origin preview route (U7). Mirrors
 * the StackBlitz/CodeSandbox preview: refresh, open-in-new-tab, full screen, hide.
 * `allow-same-origin` is intentionally absent so the draft runs in an opaque origin
 * and can't touch the dashboard session. That isolation means JS-driven canvases
 * can't run in the frame (ES modules are CORS-blocked from the null origin; signed-in
 * SDK calls can't send the session cookie), so for those we show a notice first — see
 * {@link usesScripts}.
 */
export function DraftPreview({
  canvasId,
  refreshKey,
  onRefresh,
  fullscreen,
  onToggleFullscreen,
  onHide,
  usesScripts = false,
  draft,
  pathMode = true,
  target,
  liveUrl,
}: DraftPreviewProps) {
  const [reset, setReset] = useState(0);
  const root =
    draft?.updatedAt !== undefined
      ? `/api/canvases/${canvasId}/preview-run/${draft.updatedAt}/`
      : `/api/canvases/${canvasId}/preview/`;
  const src = `${root}?r=${refreshKey}&test=${reset}`;
  // The full-size preview in a new tab. The server sandboxes it (opaque origin), so
  // like the frame it runs classic scripts but never with the dashboard session.
  const mediaPath =
    draft?.entry?.reason === "media"
      ? draft.entry.path
      : draft?.entry?.path === null
        ? target
        : undefined;
  const media =
    mediaPath && mediaKind(mediaPath)
      ? draft?.files.find((file) => file.path === mediaPath)
      : undefined;
  const fullSrc = media ? draftAssetUrl(canvasId, media, refreshKey) : root;

  // For a scripted draft we start on the notice and let the owner opt into running it
  // in the sandboxed frame ("Run preview"). Static drafts show the frame immediately.
  // Autosave updates the draft, never the running test. Preserve the old
  // document and its form state in place. Drop permission on its next
  // navigation. Only an explicit run can execute the newly saved source.
  const [test, setTest] = useState<{
    canvasId: string;
    src: string;
    revision: string;
    run: number;
  } | null>(null);
  const revision = JSON.stringify([
    canvasId,
    refreshKey,
    usesScripts,
    draft?.updatedAt,
    draft?.files.map((f) => [f.path, f.hash]),
  ]);
  const pinned = test?.canvasId === canvasId ? test : null;
  const ranScripted = pinned?.revision === revision;
  const previous = !!pinned && !ranScripted;
  const run = () => setTest({ canvasId, src, revision, run: (pinned?.run ?? 0) + 1 });
  const stop = () => {
    setTest(null);
    setReset((n) => n + 1);
  };
  const [width, setWidth] = useState("fit");
  const [checking, setChecking] = useState(false);
  const [diagnosis, setDiagnosis] = useState<{ revision: string; issues: string[] } | null>(null);
  useEffect(() => {
    if (!checking || !draft || media) return;
    const path = draft.entry?.path;
    const file = draft.files.find((f) => f.path === path);
    let active = true;
    const finish = (issues: string[]) => {
      if (active) setDiagnosis({ revision, issues });
    };
    if (!path || !file) finish(["Add a home page before checking references."]);
    else if (file.size > 262144)
      finish(["The home page is larger than 256 KiB. Check the source manually."]);
    else
      void api.getDraftFile(canvasId, path, undefined, file.hash).then(
        (text) =>
          finish(
            checkLocalReferences(
              path,
              text,
              new Set(draft.files.map((f) => f.path)),
              pathMode,
              "index.html",
            ),
          ),
        () => finish(["Couldn’t load the saved home page. Close this check and try again."]),
      );
    return () => {
      active = false;
    };
  }, [draft, canvasId, checking, pathMode, revision, media]);

  // Fullscreen participates in the same focus/Escape/scroll stack as dialogs.
  const overlayRef = useRef<HTMLDivElement>(null);
  useModalLayer({ open: fullscreen, panelRef: overlayRef, onClose: onToggleFullscreen });
  // The sandboxed frame is shown for a static draft, or once the owner runs a scripted one.
  const showFrame = !!media || !usesScripts || !!pinned;

  const openInNewTab = (
    <IconLink
      href={fullSrc}
      target="_blank"
      rel="noreferrer"
      className={iconBtn}
      label="Open full preview in new tab"
    >
      <ArrowSquareOut size={15} weight="bold" aria-hidden />
    </IconLink>
  );

  const hideButton = onHide && (
    <IconButton type="button" className={iconBtn} onClick={onHide} label="Hide preview">
      <X size={15} weight="bold" aria-hidden />
    </IconButton>
  );

  // Refresh/full-screen act on the sandboxed frame, so they appear only while it's
  // shown (a static draft, or a scripted one the owner opted to run). On the notice the
  // only useful controls are open-in-new-tab + hide.
  const controls = (
    <div className="flex shrink-0 items-center gap-1">
      {openInNewTab}
      {(showFrame || fullscreen) && (
        <>
          {showFrame && (
            <IconButton
              type="button"
              className={iconBtn}
              onClick={() => {
                stop();
                onRefresh();
              }}
              label="Refresh preview"
            >
              <ArrowClockwise size={15} weight="bold" aria-hidden />
            </IconButton>
          )}
          <IconButton
            type="button"
            className={iconBtn}
            onClick={onToggleFullscreen}
            label={fullscreen ? "Exit full screen preview" : "Full screen preview"}
          >
            {fullscreen ? (
              <ArrowsIn size={15} weight="bold" aria-hidden />
            ) : (
              <ArrowsOut size={15} weight="bold" aria-hidden />
            )}
          </IconButton>
        </>
      )}
      {!fullscreen && hideButton}
    </div>
  );

  const header = (
    <PaneHeader
      leading={
        <>
          {/* Playful "browser window" traffic-lights — CSS-revealed by the canvas skin. */}
          <span className="cd-window-dots items-center gap-1.5" aria-hidden>
            <span className="size-2 rounded-full bg-danger/70" />
            <span className="size-2 rounded-full bg-warning/80" />
            <span className="size-2 rounded-full bg-success/70" />
          </span>
          <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-surface-sunken text-subtle">
            <Browser size={15} weight="duotone" aria-hidden />
          </span>
        </>
      }
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          <span>Preview</span>
          <span className="rounded border border-border bg-surface-sunken px-1.5 py-0.5 text-[0.625rem] font-medium text-subtle">
            {previous ? "Previous run" : "Draft"}
          </span>
        </span>
      }
      actions={controls}
    />
  );

  const frame = (
    <iframe
      key={pinned ? `run-${pinned.run}` : src}
      title="Draft preview"
      src={pinned?.src ?? src}
      className="h-full w-full bg-surface"
      sandbox={ranScripted ? "allow-scripts allow-forms" : ""}
    />
  );

  // Script-bearing projects require an explicit choice before mounting the frame.
  const scriptsNotice = (
    <div
      data-testid="preview-scripts-notice"
      className="flex min-h-full flex-col items-center justify-center gap-4 p-4 text-center"
    >
      <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-border bg-surface-sunken text-subtle">
        <Browser size={22} weight="duotone" aria-hidden />
      </span>
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-fg">This canvas runs JavaScript</p>
        <p className="mx-auto max-w-[22rem] text-xs leading-relaxed text-subtle">
          Run a limited preview here or full size in a new tab. Modules and signed-in features run
          once you publish. Your draft stays unpublished.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={run}
          className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-accent px-3.5 text-[0.8125rem] font-medium text-accent-fg shadow-[var(--shadow-xs)] transition-colors hover:bg-accent-hover"
        >
          <Play size={15} weight="bold" aria-hidden />
          Run preview
        </button>
        <a
          href={fullSrc}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-border bg-surface-raised px-3.5 text-[0.8125rem] font-medium text-fg shadow-[var(--shadow-xs)] transition-colors hover:bg-surface-hover"
        >
          <ArrowSquareOut size={15} weight="bold" aria-hidden />
          Open full preview
        </a>
      </div>
    </div>
  );

  // Keep the draft distinct from a published link.
  const draftRibbon = showFrame ? (
    <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-surface px-3 py-1.5">
      <span className="inline-flex items-center gap-1.5 text-[0.6875rem] font-medium text-success">
        <span className="relative grid size-2 place-items-center" aria-hidden>
          <span className="absolute inline-flex size-2 motion-safe:animate-ping rounded-full bg-success" />
          <span className="relative inline-flex size-1.5 rounded-full bg-success" />
        </span>
        Draft only
      </span>
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate font-mono text-[0.6875rem] text-subtle">
          {media?.path ?? `/api/canvases/${canvasId}/preview/`}
        </span>
        <a
          href={fullSrc}
          target="_blank"
          rel="noreferrer"
          className="inline-flex shrink-0 items-center gap-1 text-[0.6875rem] font-medium text-accent transition-colors hover:text-accent-hover"
        >
          Open full
          <ArrowSquareOut size={12} weight="bold" aria-hidden />
        </a>
      </span>
    </div>
  ) : null;

  const options = (
    <div className="flex flex-wrap shrink-0 items-center gap-x-3 gap-y-1 px-3 py-1.5 border-b border-border text-xs text-muted">
      <p className="w-full text-xs text-muted">
        {previous
          ? "Previous run · Scripts still running. Run again to test saved edits."
          : ranScripted
            ? "Scripts and forms on · No signed-in access"
            : "Scripts and forms off · No signed-in access"}
      </p>
      {showFrame && (
        <NativeSelect
          aria-label="Preview width"
          wrapperClassName="w-auto"
          controlSize="sm"
          value={width}
          onChange={(event) => setWidth(event.target.value)}
        >
          <option value="fit">Fit pane</option>
          <option value="390">Phone · 390 px</option>
          <option value="1280">Laptop · 1280 px</option>
        </NativeSelect>
      )}
      {showFrame && (
        <button
          type="button"
          className="min-h-9 font-medium text-accent"
          onClick={pinned ? stop : run}
        >
          {pinned ? "Stop scripts" : "Run scripts"}
        </button>
      )}
      {liveUrl && (
        <a
          href={liveUrl}
          className="font-medium text-accent hover:underline"
          target="_blank"
          rel="noopener noreferrer"
        >
          Open live ↗
        </a>
      )}
      {previous && (
        <Button size="sm" onClick={run}>
          Run latest
        </Button>
      )}
      {draft && (
        <button
          type="button"
          aria-expanded={checking}
          className="min-h-9 font-medium text-accent"
          onClick={() => {
            setDiagnosis(null);
            setChecking(!checking);
          }}
        >
          {checking ? "Close checks" : "Check links"}
        </button>
      )}
      {checking && (
        <section
          aria-label="Local link checks"
          aria-live="polite"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard scrolling in the bounded results region
          tabIndex={0}
          className="max-h-28 w-full overflow-auto break-words py-1"
        >
          <p>Checks local references in the saved home page without running code.</p>
          {diagnosis?.revision !== revision ? (
            <p>Checking…</p>
          ) : diagnosis.issues.length ? (
            <ul className="space-y-1 text-warning">
              {diagnosis.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          ) : (
            <p>No missing local references found.</p>
          )}
        </section>
      )}
    </div>
  );
  const body = media ? (
    <DraftMediaPreview file={media} src={fullSrc} onRetry={onRefresh} />
  ) : showFrame ? (
    <div className="h-full overflow-auto bg-surface-sunken">
      <div className="mx-auto h-full" style={{ width: width === "fit" ? "100%" : Number(width) }}>
        {frame}
      </div>
    </div>
  ) : (
    <div className="h-full overflow-auto">{scriptsNotice}</div>
  );

  // Keep the frame mounted during a layout change. A second frame would run
  // a second copy, and remounting would lose the visitor's work in the preview.
  return (
    <div
      ref={overlayRef}
      {...(fullscreen
        ? {
            role: "dialog",
            "aria-modal": true,
            "aria-label": "Draft preview (full screen)",
            tabIndex: -1,
          }
        : {})}
      className={
        fullscreen
          ? "fixed inset-0 z-50 flex flex-col bg-canvas/95 p-4 outline-none backdrop-blur-sm"
          : "h-full min-w-0"
      }
    >
      <WorkspacePane
        className={cn(
          "flex h-full min-w-0 flex-col",
          fullscreen && "rounded-xl shadow-[var(--shadow-popover)]",
        )}
      >
        {header}
        {!media && options}
        <div className="min-h-0 flex-1">{body}</div>
        {draftRibbon}
      </WorkspacePane>
    </div>
  );
}
