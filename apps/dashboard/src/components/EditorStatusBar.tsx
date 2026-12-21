/** File context for larger workspaces. Binary assets have no text encoding. */
export function EditorStatusBar({
  path,
  fileCount,
  editable,
}: {
  path: string | null;
  fileCount: number;
  editable: boolean;
}) {
  return (
    <div className="cd-statusbar min-w-0 items-center gap-4 border-t border-border bg-surface-sunken px-3 py-1 text-xs text-muted">
      <span className="min-w-0 flex-1 truncate font-mono" title={path ?? undefined}>
        Draft / {path ?? "no file selected"}
      </span>
      {path && editable && <span className="font-mono">UTF-8</span>}
      <span className="shrink-0 tabular-nums">
        {fileCount} {fileCount === 1 ? "file" : "files"}
      </span>
    </div>
  );
}
