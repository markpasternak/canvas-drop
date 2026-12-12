import { Browser, CheckCircle, Files, FloppyDisk, WarningCircle } from "@phosphor-icons/react";
import { type ButtonHTMLAttributes, type ReactNode, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn.js";
import { Button } from "./Button.js";

export type EditorSurface = "code" | "onpage";
export type EditorPane = "files" | "code" | "preview" | "onpage";

/** The editor buffer's local (pre-autosave) state — the truthful counterpart to the
 *  server-side `dirty`: "unsaved" while an edit sits in the debounce window, "failed"
 *  after a flush error (the buffer holds the only copy until a retry lands). */
export type LocalDirtyState = "clean" | "unsaved" | "failed" | "conflict";

export interface PublishBarProps {
  dirty: boolean;
  unavailable?: boolean;
  stale: boolean;
  /** Local buffer state — takes precedence over the server `dirty` in the status line. */
  localDirty?: LocalDirtyState;
  saving: boolean;
  publishing: boolean;
  canPublish: boolean;
  /** Whether the draft has any files — distinguishes "nothing to publish" from "matches live". */
  hasFiles: boolean;
  hasPublishedVersion: boolean;
  search: ReactNode;
  split: boolean;
  onSplit: () => void;
  editable: boolean;
  mediaOnly?: boolean;
  surface: EditorSurface;
  pane: EditorPane;
  onPaneChange: (pane: EditorPane) => void;
  onCodeMode: () => void;
  onOnPageMode: () => void;
  onPageAvailable: boolean;
  onPageHint: string;
  previewAvailable: boolean;
  onPublish: () => void;
}

/**
 * Editor status bar (R18): unpublished-changes indicator, the stale notice (a
 * newer version was published under this draft), live save state, and Publish.
 */
export function PublishBar({
  dirty,
  unavailable,
  stale,
  localDirty = "clean",
  saving,
  publishing,
  canPublish,
  hasFiles,
  hasPublishedVersion,
  search,
  split,
  onSplit,
  editable,
  mediaOnly,
  surface,
  pane,
  onPaneChange,
  onCodeMode,
  onOnPageMode,
  onPageAvailable,
  onPageHint,
  previewAvailable,
  onPublish,
}: PublishBarProps) {
  // Local buffer truth first: never claim "All changes published" while an edit
  // sits unsaved in the buffer (or a save just failed and needs a retry).
  const status = saving
    ? { label: "Saving to draft…", tone: "text-muted", icon: FloppyDisk }
    : localDirty === "conflict"
      ? {
          label: "Save conflict — another editor changed this file",
          tone: "text-danger",
          icon: WarningCircle,
        }
      : localDirty === "failed"
        ? { label: "Save failed — changes not saved", tone: "text-danger", icon: WarningCircle }
        : localDirty === "unsaved"
          ? { label: "Unsaved changes", tone: "text-muted", icon: FloppyDisk }
          : unavailable
            ? { label: "Draft status unavailable", tone: "text-warning", icon: WarningCircle }
            : dirty
              ? {
                  label: "Saved to draft · Unpublished changes",
                  tone: "text-accent",
                  icon: CheckCircle,
                }
              : stale
                ? {
                    label: "Behind the published version",
                    tone: "text-warning",
                    icon: WarningCircle,
                  }
                : {
                    label: hasPublishedVersion ? "All changes published" : "Not published yet",
                    tone: "text-subtle",
                    icon: CheckCircle,
                  };
  const StatusIcon = status.icon;
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setToolbar(document.getElementById("editor-status"));
  }, []);

  const actions = (
    <div className="flex min-w-0 items-center justify-end gap-2 sm:gap-4">
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={cn("flex min-w-0 items-center gap-1.5 text-xs font-medium", status.tone)}
        title={status.label}
      >
        <StatusIcon size={16} weight="bold" className="shrink-0" aria-hidden />
        <span className="max-sm:sr-only">{status.label}</span>
      </div>
      <Button
        size="sm"
        aria-label="Review and publish"
        className="max-sm:min-h-10"
        onClick={onPublish}
        loading={publishing}
        disabled={!canPublish}
        title={
          canPublish
            ? "Review saved changes before publishing a new version"
            : hasFiles
              ? "The published version already matches this draft"
              : "Add a file to the draft before publishing"
        }
      >
        Review<span className="hidden sm:inline"> and publish</span>
      </Button>
    </div>
  );
  return (
    <>
      {toolbar ? createPortal(actions, toolbar) : actions}
      {stale && (
        <span className="block border-b border-warning/25 bg-warning-subtle px-3 py-2 text-xs font-medium text-warning">
          A newer version was published
        </span>
      )}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1 border-b border-border bg-surface px-2 py-1">
        <fieldset aria-label="Editor panes" className="flex min-w-0 flex-wrap items-center gap-0.5">
          <PaneButton
            className={mediaOnly ? "" : "@[44rem]/editor:hidden"}
            active={pane === "files"}
            onClick={() => onPaneChange("files")}
          >
            <Files size={16} aria-hidden /> Files
          </PaneButton>
          <PaneButton active={pane === "code" && !split} onClick={onCodeMode}>
            {mediaOnly ? "Preview" : editable ? "Code" : "File"}
          </PaneButton>
          {!mediaOnly && (
            <>
              <PaneButton
                className={previewAvailable ? "hidden! @[60rem]/editor:inline-flex!" : "hidden!"}
                active={split && surface === "code"}
                onClick={onSplit}
              >
                Split
              </PaneButton>
              <PaneButton
                className={previewAvailable ? "" : "hidden!"}
                active={pane === "preview" && !split}
                onClick={() => onPaneChange("preview")}
                disabled={!previewAvailable}
              >
                <Browser className="max-sm:hidden" size={16} aria-hidden />
                Site
              </PaneButton>
              <PaneButton
                active={surface === "onpage"}
                className={onPageAvailable ? "" : "hidden!"}
                onClick={onOnPageMode}
                disabled={!onPageAvailable}
                title={onPageAvailable ? "Edit text directly on the rendered page" : onPageHint}
              >
                Page text
              </PaneButton>
            </>
          )}
        </fieldset>
        {search}
      </div>
    </>
  );
}
function PaneButton({
  active,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cn(
        "inline-flex min-h-9 min-w-0 flex-wrap items-center justify-center gap-x-1.5 rounded-md px-2 text-xs sm:px-3 sm:text-sm font-medium transition-colors duration-100 [transition-timing-function:var(--ease-out)] disabled:cursor-not-allowed disabled:opacity-40",
        active ? "bg-accent-subtle text-accent" : "text-muted hover:bg-surface-hover hover:text-fg",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
