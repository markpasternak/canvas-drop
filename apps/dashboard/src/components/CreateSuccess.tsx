import { ArrowSquareOut, CheckCircle } from "@phosphor-icons/react";
import type { LinkAction } from "../lib/publish-handoff.js";
import { Button } from "./Button.js";
import { CodeBox } from "./CodeBox.js";
import { CopyButton } from "./CopyButton.js";
import { InlineNotice, PageHeader } from "./Surface.js";

export interface PublishedCanvasResult {
  id: string;
  url: string;
  apiKey: string;
  audience: string;
  shareFailed: boolean;
  action?: LinkAction;
  file?: string;
}

/** Key stays in this mounted result only. Opening the canvas or Share in a new
 * tab keeps the one-time reveal available until the explicit save/skip choice. */
export function CreateSuccess({
  result,
  onDone,
}: {
  result: PublishedCanvasResult;
  onDone: () => void;
}) {
  return (
    <div className="mx-auto max-w-3xl space-y-7 py-4">
      <CheckCircle size={36} weight="duotone" className="text-accent" aria-hidden />
      <PageHeader title="Your canvas is published" description={result.audience} />
      {result.shareFailed && (
        <InlineNotice tone="warning">
          Your canvas is published. Sharing couldn’t be confirmed. Open Share to check who can
          access it before distributing the link.
        </InlineNotice>
      )}
      <div className="space-y-4">
        {result.file && <p className="text-sm break-all">File link · {result.file}</p>}
        <p className="break-all font-mono text-sm">{result.url}</p>
        <div className="flex flex-wrap items-center gap-5 text-sm">
          {result.action === "copy" && (
            <CopyButton
              value={result.url}
              label="Copy link"
              toastMessage="Canvas link copied"
              className="min-h-11 bg-accent px-4 text-sm text-accent-fg hover:bg-accent/90 hover:text-accent-fg"
            />
          )}
          {result.action === "add" && (
            <a
              href={`/canvases/${result.id}/share${result.file ? `?file=${encodeURIComponent(result.file)}` : ""}#people`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-2 rounded-md bg-accent px-4 font-medium text-accent-fg"
            >
              Add a teammate
              <ArrowSquareOut size={16} aria-label="in a new tab" />
            </a>
          )}
          <Button variant={result.shareFailed ? "primary" : "secondary"} onClick={onDone}>
            {result.shareFailed ? "Check sharing" : "Manage canvas"}
          </Button>
          <a
            href={result.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 font-medium text-accent hover:underline"
          >
            Open live canvas <ArrowSquareOut size={16} aria-label="in a new tab" />
          </a>
          {result.action === "copy" && (
            <a
              href={`/canvases/${result.id}/share${result.file ? `?file=${encodeURIComponent(result.file)}` : ""}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 text-muted hover:text-fg"
            >
              Manage sharing <ArrowSquareOut size={16} aria-label="in a new tab" />
            </a>
          )}
        </div>
      </div>
      {result.apiKey && (
        <div className="space-y-4 border-t border-border pt-6">
          <p className="text-sm text-muted">
            You only need a deploy key for API deployments. Save it now, or continue without it. You
            can generate a replacement in Settings later.
          </p>
          <details className="space-y-4">
            <summary className="cursor-pointer text-sm font-medium text-fg">
              Save your deploy key (shown once)
            </summary>
            <CodeBox value={result.apiKey} copy copyLabel="Copy key" copyToast="Key copied" />
          </details>
        </div>
      )}
    </div>
  );
}
