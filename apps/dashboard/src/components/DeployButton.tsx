import { useState } from "react";
import { ApiError } from "../lib/api.js";
import { cn } from "../lib/cn.js";
import { type DeployInput, useDeploy } from "../lib/mutations.js";
import { Button } from "./Button.js";
import { FileDropOrProgress } from "./DeployFiles.js";
import { Dialog } from "./Dialog.js";
import { TextareaField } from "./Field.js";
import { InlineNotice } from "./Surface.js";
import { useToast } from "./Toast.js";
import { TransferStatus, useFileTransfer } from "./TransferStatus.js";

type Method = "paste" | "folder" | "zip";
const METHODS: { id: Method; label: string }[] = [
  { id: "paste", label: "Paste HTML" },
  { id: "folder", label: "Files or folder" },
  { id: "zip", label: "ZIP" },
];

/**
 * "New version" opens a dialog that publishes a new version to an EXISTING canvas
 * from pasted HTML or uploaded files (paste / folder / ZIP) — distinct from the
 * editor's "Publish" (which publishes the in-browser draft). Shown on every canvas
 * tab. Self-contained: bundles the trigger, dialog, uploader, and the deploy
 * mutation (which invalidates the canvas + version queries on success). The
 * "deploy" identifiers are the API/code term; the UI verb is Publish.
 */
export function DeployButton({
  canvasId,
  variant = "primary",
  size = "sm",
  label = "New version",
}: {
  canvasId: string;
  variant?: "primary" | "secondary";
  size?: "sm" | "md";
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<Method>("paste");
  const [html, setHtml] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const transfer = useFileTransfer();
  const deploy = useDeploy(canvasId, transfer.run, (f) => setProgress(Math.round(f * 100)));
  const busy = deploy.isPending;

  function close() {
    if (busy) return;
    setOpen(false);
    setMethod("paste");
    setHtml("");
    setProgress(null);
    setError(null);
  }

  async function run(input: DeployInput) {
    setError(null);
    if (input.kind !== "paste") setProgress(0);
    try {
      const res = await deploy.mutateAsync(input);
      toast(`Published version ${res.version}`);
      close();
    } catch (err) {
      setProgress(null);
      setError(
        err instanceof ApiError
          ? err.hint
          : err instanceof Error
            ? err.message
            : "Deploy failed. Try again.",
      );
    }
  }

  return (
    <>
      <Button variant={variant} size={size} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog
        open={open}
        onClose={close}
        dismissable={!busy}
        title="Publish a new version"
        description="Publishes a new version to everyone and adds it to the version history."
      >
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-1.5">
            {METHODS.map((m) => (
              <button
                key={m.id}
                type="button"
                disabled={busy}
                onClick={() => {
                  setMethod(m.id);
                  setError(null);
                }}
                className={cn(
                  "rounded-md border px-3 py-1.5 text-sm font-medium transition-colors duration-100 [transition-timing-function:var(--ease-out)] disabled:opacity-50",
                  method === m.id
                    ? "border-accent bg-accent-subtle/50 text-fg"
                    : "border-border bg-surface-raised text-muted hover:border-border-strong hover:bg-surface-hover",
                )}
              >
                {m.label}
              </button>
            ))}
          </div>

          {error && <InlineNotice tone="danger">{error}</InlineNotice>}

          {transfer.progress ? (
            <TransferStatus progress={transfer.progress} pause={transfer.pause} />
          ) : method === "paste" ? (
            <div className="space-y-3">
              <TextareaField
                label="HTML"
                mono
                rows={9}
                value={html}
                onChange={(e) => setHtml(e.target.value)}
                placeholder={"<!doctype html>\n<h1>Hello</h1>"}
                data-autofocus
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={close} disabled={busy}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  loading={busy}
                  disabled={!html.trim()}
                  onClick={() => run({ kind: "paste", html })}
                >
                  Publish
                </Button>
              </div>
            </div>
          ) : method === "folder" ? (
            <FileDropOrProgress
              busy={busy}
              pct={progress}
              label="Drag files or a folder here"
              variant="folder"
              onFiles={(files) => run({ kind: "folder", files })}
            />
          ) : (
            <FileDropOrProgress
              busy={busy}
              pct={progress}
              label="Drag a .zip here"
              variant="zip"
              onFiles={(files) => {
                const file = files[0];
                if (file) run({ kind: "zip", file });
              }}
            />
          )}
        </div>
      </Dialog>
    </>
  );
}
