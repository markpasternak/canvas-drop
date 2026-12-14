import { useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/Button.js";
import { TransferStatus } from "../components/TransferStatus.js";
import { ApiError, api, type ChatTransfer } from "../lib/api.js";
import { DEFAULT_UPLOAD_ARCHIVE_LIMITS } from "../lib/canvas-archive.js";
import {
  BATCH_BYTES,
  type ImportProgress,
  inspectFiles,
  stageMissing,
  uploadOptions,
} from "../lib/draft-import.js";
import { formatBytes } from "../lib/format.js";
import { checkPaths, expandUpload } from "../lib/project-inspection.js";
import { useMe } from "../lib/queries.js";

export default function Upload() {
  const { canvas, transfer } = useSearch({ from: "/upload" });
  const { data: me } = useMe();
  return <Destination key={`${canvas}:${transfer}:${me?.id}`} id={canvas} reference={transfer} />;
}
function Destination({ id, reference }: { id: string; reference: string }) {
  const { data: me } = useMe();
  const [attempt, retry] = useState(0);
  const [details, setDetails] = useState<ChatTransfer>();
  const [file, setFile] = useState<File>();
  const [progress, setProgress] = useState<ImportProgress>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    let stale = false;
    if (attempt > 0) setError("");
    if (!id || !reference) {
      setError("This transfer link is incomplete. Ask for a new upload link.");
      return;
    }
    api
      .chatTransfer(id, reference, "status")
      .then((r) => {
        if (!stale) setDetails(r);
      })
      .catch((e) => {
        if (!stale)
          setError(
            e instanceof ApiError && e.code === "DRAFT_BUSY"
              ? "The project changed. Review the current draft and start a new transfer."
              : e instanceof ApiError &&
                  (["UPLOAD_EXPIRED", "UPLOAD_HANDLE_INVALID"].includes(e.code) ||
                    e.status === 404 ||
                    e.status === 403)
                ? "This link has expired or belongs to a different account. Check your sign-in or ask for a new link."
                : "Couldn't check the transfer. Try again when you're connected.",
          );
      });
    return () => {
      stale = true;
      controller.current?.abort();
    };
  }, [id, reference, attempt]);
  const site = details?.mode === "site";
  const limits = me?.deployLimits ?? DEFAULT_UPLOAD_ARCHIVE_LIMITS;
  const max = me?.resumableUploads?.maxFileBytes ?? limits.maxFileBytes;
  async function act(action: "upload" | "save" | "cancel") {
    if (!details || controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    const signal = abort.signal;
    setBusy(true);
    setError("");
    try {
      if (action === "upload") {
        if (!file) return;
        const extension = (name: string) =>
          name
            .split("/")
            .pop()
            ?.match(/\.([^.]+)$/)?.[1]
            ?.toLowerCase()
            .replace(/^jpeg$/, "jpg") ?? "";
        if (!site && extension(file.name) !== extension(details.path))
          throw Error(
            `Choose a file matching ${details.path} or ask for a link with the correct extension. Uploads keep their original format.`,
          );
        const entries = site
          ? await expandUpload({ kind: "zip", files: [file], paths: [file.name] }, limits, signal)
          : checkPaths([{ path: details.path, body: file }], { ...limits, maxFileBytes: max });
        const options = uploadOptions({
          signal,
          update: setProgress,
          partThreshold: Math.min(BATCH_BYTES, limits.maxFileBytes),
        });
        const project = await inspectFiles(entries, signal, setProgress);
        signal.throwIfAborted();
        const begin = await api.chatTransfer(id, reference, "begin", project.manifest);
        if (begin.state === "saved" || begin.state === "ready") {
          setDetails(begin);
          return;
        }
        if (!begin.uploadId || !begin.missingHashes) throw Error("Transfer no longer available.");
        await stageMissing(
          id,
          "draft/import",
          project,
          begin.uploadId,
          begin.missingHashes,
          options,
        );
        signal.throwIfAborted();
        setDetails(await api.chatTransfer(id, reference, "status"));
      } else setDetails(await api.chatTransfer(id, reference, action));
    } catch (e) {
      setError(
        signal.aborted
          ? "Paused. Resume here or select the same file when you return."
          : e instanceof Error
            ? e.message
            : "Transfer failed. Try again.",
      );
    } finally {
      controller.current = null;
      setProgress(undefined);
      setBusy(false);
    }
  }
  const closed = details?.state === "saved" || details?.state === "cancelled";
  return (
    <section className="mx-auto max-w-xl space-y-6 py-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          {details?.state === "saved"
            ? "Saved to draft"
            : closed
              ? "Transfer cancelled"
              : details?.state === "ready"
                ? "Ready to review"
                : site
                  ? "Upload a ZIP site"
                  : "Upload a file"}
        </h1>
        <p className="break-all text-sm text-muted">{me?.email}</p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {!details && error && id && reference && (
        <Button onClick={() => retry((i) => i + 1)}>Retry status</Button>
      )}
      {!details && !error && <p role="status">Checking destination…</p>}
      {details && (
        <>
          <div className="space-y-3 rounded-xl border border-border bg-surface p-5">
            <h2 className="break-words font-semibold">{details.title}</h2>
            <p className="break-all font-mono text-sm">
              /{details.slug}/{details.path}
            </p>
            <p className="text-sm text-muted">
              {site
                ? "Extract the site into new paths. Existing files are protected."
                : details.replace
                  ? "This will replace the file in the draft when you save."
                  : "Keep the file intact, including ZIP archives."}
            </p>
            {!closed && (
              <p className="text-sm text-muted">
                Link expires {new Date(details.expiresAt).toLocaleString()}.
              </p>
            )}
          </div>
          {closed ? (
            <p role="status">Nothing was published. Return to your conversation.</p>
          ) : (
            <>
              {details.state === "ready" ? (
                <>
                  <ul className="max-h-56 overflow-auto text-sm">
                    {details.files?.map((f) => (
                      <li
                        key={f.path}
                        className="flex justify-between gap-3 border-b border-border py-2"
                      >
                        <span className="break-all">{f.path}</span>
                        <span className="shrink-0 text-muted">{formatBytes(f.size)}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-sm">
                    {site
                      ? "Save these new files together in the draft."
                      : "Return to chat to compare before saving, or save to the draft here."}{" "}
                    The live version stays unchanged.
                  </p>
                </>
              ) : (
                <label className="block space-y-3 rounded-xl border border-dashed border-border p-5">
                  <span className="block text-sm font-medium">
                    {site
                      ? "Choose a ZIP archive"
                      : details.state === "uploading"
                        ? "Select the same file to resume"
                        : `Choose a file up to ${formatBytes(max)}`}
                  </span>
                  <input
                    type="file"
                    className="block w-full text-sm file:mr-3 file:rounded-md file:bg-surface file:px-3 file:py-2"
                    accept={site ? ".zip" : undefined}
                    disabled={busy}
                    onChange={(e) => {
                      setError("");
                      setFile(e.currentTarget.files?.[0]);
                    }}
                  />
                </label>
              )}
              {progress && (
                <TransferStatus progress={progress} pause={() => controller.current?.abort()} />
              )}
              <div className="flex flex-wrap gap-3">
                {details.state === "ready" ? (
                  <Button disabled={busy} onClick={() => act("save")}>
                    Save to draft
                  </Button>
                ) : (
                  <Button disabled={!file || busy} onClick={() => act("upload")}>
                    {error && file ? "Resume upload" : "Upload for review"}
                  </Button>
                )}
                <Button disabled={busy} variant="secondary" onClick={() => act("cancel")}>
                  Cancel transfer
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
