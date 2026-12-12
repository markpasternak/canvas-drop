import {
  Browser,
  CheckCircle,
  Code,
  Files,
  FloppyDisk,
  TextAa,
  WarningCircle,
} from "@phosphor-icons/react";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "../lib/cn.js";
import { Button } from "./Button.js";
import { SegmentedControl } from "./SegmentedControl.js";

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
  selectedPath: string | null;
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
  selectedPath,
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

  return (
    <div className="sticky top-16 z-20 -mx-2 border-b border-border bg-canvas px-2 py-2 sm:rounded-lg sm:border sm:bg-surface sm:px-3 md:mx-0 lg:top-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1",
            !mediaOnly && "basis-64",
          )}
        >
          {stale && (
            <span
              className="inline-flex items-center gap-1.5 rounded-md border border-warning/25 bg-warning-subtle px-2 py-1 text-xs font-medium text-warning"
              title="An agent or upload published a newer version under your draft."
            >
              <WarningCircle size={15} weight="fill" aria-hidden />A newer version was published
            </span>
          )}
          <span
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className={cn("inline-flex items-center gap-1.5 text-xs font-medium", status.tone)}
          >
            <StatusIcon size={15} weight="bold" aria-hidden />
            {status.label}
          </span>
          {selectedPath && !mediaOnly && (
            <span
              title={selectedPath}
              className="hidden min-w-0 max-w-[24rem] flex-1 basis-20 truncate border-l border-border pl-2 font-mono text-xs text-subtle sm:block"
            >
              {selectedPath}
            </span>
          )}
        </div>

        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-1 sm:w-auto sm:gap-2",
            !mediaOnly && "w-full",
          )}
        >
          {!mediaOnly && (
            <SegmentedControl
              aria-label="Editor mode"
              size="sm"
              value={surface}
              onChange={(next) => (next === "code" ? onCodeMode() : onOnPageMode())}
              items={[
                { value: "code", label: "Code", icon: Code },
                {
                  value: "onpage",
                  label: "Page text",
                  icon: TextAa,
                  disabled: !onPageAvailable,
                  title: onPageAvailable ? "Edit text directly on the rendered page" : onPageHint,
                },
              ]}
            />
          )}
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
      </div>

      <fieldset
        aria-label="Editor panes"
        className={cn(
          "mt-1 grid gap-1 sm:mt-2",
          mediaOnly ? "grid-cols-2 @[44rem]/editor:hidden" : "grid-cols-3 @[68rem]/editor:hidden",
        )}
      >
        <PaneButton active={pane === "files"} onClick={() => onPaneChange("files")}>
          <Files size={15} weight="bold" aria-hidden />
          Files
        </PaneButton>
        <PaneButton active={pane === surface} onClick={() => onPaneChange(surface)}>
          {mediaOnly ? (
            <Browser size={15} weight="bold" aria-hidden />
          ) : surface === "onpage" ? (
            <TextAa size={15} weight="bold" aria-hidden />
          ) : (
            <Code size={15} weight="bold" aria-hidden />
          )}
          {mediaOnly ? "Preview" : surface === "onpage" ? "Page" : "Source"}
        </PaneButton>
        {!mediaOnly && (
          <PaneButton
            active={pane === "preview"}
            onClick={() => onPaneChange("preview")}
            disabled={!previewAvailable}
          >
            <Browser size={15} weight="bold" aria-hidden />
            Preview
          </PaneButton>
        )}
      </fieldset>
    </div>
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
        "inline-flex min-h-11 min-w-0 flex-wrap items-center justify-center gap-x-1.5 rounded-md px-1 text-xs font-medium transition-colors duration-100 [transition-timing-function:var(--ease-out)] disabled:cursor-not-allowed disabled:opacity-40",
        active ? "bg-accent-subtle text-accent" : "text-muted hover:bg-surface-hover hover:text-fg",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
