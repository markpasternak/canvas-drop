import { ArrowSquareOut } from "@phosphor-icons/react";
import { useEffect, useId, useLayoutEffect, useState } from "react";
import { api, type Canvas, type LinkCard } from "../lib/api.js";
import { Button } from "./Button.js";
import { useExpired } from "./CanvasAudience.js";
import { coverCrossOrigin, previewCoverUrl } from "./CanvasCover.js";
import { CopyButton } from "./CopyButton.js";
import { TextareaField } from "./Field.js";
import { NativeSelect } from "./NativeSelect.js";

export function handoffMessage(canvas: Canvas, url = canvas.url) {
  const publicLink = canvas.access === "public_link" && canvas.publicLinkEnabled === true;
  return [
    url,
    publicLink
      ? "Open the link to view the public files."
      : "Sign in with the account that has access to this canvas.",
    canvas.hasPassword ? "Ask the owner for the password separately." : "",
    canvas.sharedExpiresAt
      ? `Viewer access expires ${new Date(canvas.sharedExpiresAt).toISOString()}.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}
export function Handoff({
  canvas,
  selected,
  verifiedUrl,
  onConflict,
  onRefresh,
  required,
  autoMedia = false,
  saving = false,
  onSelect,
}: {
  canvas: Canvas;
  selected: string;
  /** Only present after the published-file lookup confirms the destination. */
  verifiedUrl?: string;
  onConflict: (stale: boolean) => void;
  onRefresh: () => Promise<void>;
  required: boolean;
  autoMedia?: boolean;
  saving?: boolean;
  onSelect: (path: string) => void;
}) {
  const [expanded, setExpanded] = useState((!!selected && !autoMedia) || required);
  const fileId = useId();
  const [preview, setPreview] = useState<{
    canvas: Canvas;
    card: LinkCard;
    selected: string;
    recheck: number;
  } | null>(null);
  const card = preview?.canvas === canvas ? preview.card : null;
  const [recheck, setRecheck] = useState(0);
  const [checking, setChecking] = useState(false);
  const picked = card?.files?.find((f) => f.path === selected)?.url ?? "";
  // The link and the suggested message must always use the same verified
  // destination. Preserve a hand-written note across retries and file changes.
  const original = verifiedUrl ? handoffMessage(canvas, verifiedUrl) : "";
  const [edit, setEdit] = useState<{ text: string; original: string } | null>(null);
  const message = edit?.text ?? original;
  const [unavailable, setUnavailable] = useState(false);
  const stale = edit !== null && edit.original !== original;
  const mismatch =
    card &&
    (canvas.currentVersionId !== card.versionId ||
      canvas.url !== card.url ||
      canvas.access !== card.access ||
      canvas.status !== card.status ||
      canvas.hasPassword !== card.hasPassword ||
      (card.linkPreview !== undefined && card.linkPreview !== canvas.linkPreview) ||
      (card.previewMode !== undefined && card.previewMode !== canvas.previewMode) ||
      canvas.sharedExpiresAt !== card.sharedExpiresAt ||
      !!canvas.publicLinkEnabled !== !!card.publicLinkEnabled ||
      (!!verifiedUrl && (required !== !!card.files || (required && picked !== verifiedUrl))));
  const needsCheck = preview?.selected !== selected || preview.recheck !== recheck;
  // Collapsing the preview must not cancel the selected file's verification.
  const inspect = expanded || !!selected;
  const checkingFile = !!selected && (!card || needsCheck || checking || unavailable);
  const blocked = saving || !!mismatch || checkingFile;
  const expired = useExpired(canvas.sharedExpiresAt);
  useLayoutEffect(() => {
    onConflict(blocked);
  }, [blocked, onConflict]);
  useEffect(() => {
    if (required || (selected && !autoMedia)) setExpanded(true);
  }, [autoMedia, required, selected]);
  useEffect(() => {
    if (!inspect || saving) return;
    let active = true;
    setChecking(true);
    setUnavailable(false);
    void api.linkCard(canvas.id).then(
      (result) => {
        if (active) {
          setPreview({ canvas, card: result, selected, recheck });
          setChecking(false);
        }
      },
      () => {
        if (active) {
          setUnavailable(true);
          setChecking(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [inspect, canvas, selected, recheck, saving]);
  const cover =
    card?.image === "cover" || card?.image === "custom"
      ? `${previewCoverUrl(canvas.url, "og")}&v=${card.imageRevision ?? card.updatedAt}&source=${card.image}`
      : "/og.png";
  return (
    <section className="min-w-0 space-y-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {verifiedUrl && !blocked && (
          <>
            <a
              href={verifiedUrl}
              target="_blank"
              rel="noreferrer"
              title={verifiedUrl}
              className="flex min-h-11 min-w-0 basis-full items-center justify-between gap-3 rounded-md border border-border bg-surface px-3 text-accent hover:underline lg:basis-72 lg:grow"
            >
              <span className="truncate font-mono text-xs">{verifiedUrl}</span>
              <ArrowSquareOut size={15} weight="bold" className="shrink-0" aria-hidden />
            </a>
            <CopyButton
              key={verifiedUrl}
              value={verifiedUrl}
              primary
              label="Copy link"
              toastMessage="Link copied"
              className="max-lg:grow"
            />
          </>
        )}
        <Button
          className="max-lg:grow"
          variant="secondary"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          Prepare a handoff
        </Button>
      </div>
      {checkingFile && verifiedUrl && !mismatch && !unavailable && (
        <p role="status" className="text-sm text-muted">
          Checking the file link…
        </p>
      )}
      {(mismatch || (selected && unavailable)) && (
        <p role="alert" className="text-sm text-warning">
          {mismatch
            ? "This canvas changed. Refresh sharing to review the current address."
            : "Couldn’t check this file. Refresh sharing to try again."}{" "}
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              await onRefresh();
              setExpanded(true);
              setRecheck((key) => key + 1);
            }}
          >
            Refresh sharing
          </Button>
        </p>
      )}
      {expanded && (
        <div className="grid min-w-0 grid-cols-1 gap-5 md:grid-cols-2">
          <div className="min-w-0 space-y-2">
            {card?.files && (
              <label htmlFor={fileId} className="block text-sm">
                Choose the file this link opens
                <NativeSelect
                  id={fileId}
                  aria-label="File to share"
                  value={picked}
                  onChange={(event) => {
                    const url = event.target.value;
                    onSelect(card.files?.find((f) => f.url === url)?.path ?? "");
                  }}
                >
                  <option value="">Choose a published file</option>
                  {card.files.map((f) => (
                    <option key={f.path} value={f.url}>
                      {f.path}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            )}
            <TextareaField
              label="Message to copy"
              rows={5}
              value={message}
              placeholder={
                required
                  ? "Choose a file above to prepare the message."
                  : "Waiting for a verified destination…"
              }
              onChange={(event) => {
                const text = event.target.value;
                setEdit(text === original ? null : { text, original: edit?.original ?? original });
              }}
            />
            <p className="text-xs text-muted">
              Copying sends no email and grants no access. Keep passwords out of this note.
            </p>
            {blocked ||
            needsCheck ||
            checking ||
            unavailable ||
            !card ||
            !verifiedUrl ? null : expired ? (
              <p role="alert">Viewer access has expired. Check Protection before sharing.</p>
            ) : stale ? (
              <p role="alert">Sharing changed. Refresh the message before copying.</p>
            ) : (
              message.trim() && <CopyButton value={message} label="Copy message" />
            )}
            <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>
              Reset message
            </Button>
          </div>
          <div className="space-y-2 text-sm text-muted">
            <h3 className="font-medium text-fg">Signed-out link preview</h3>
            {unavailable ? (
              <p>Preview unavailable. Check your sharing settings.</p>
            ) : !card || checking ? (
              <p role="status">Checking the preview…</p>
            ) : mismatch ? null : card.files || (selected && verifiedUrl) ? (
              <p>
                Direct file links open the selected file. The receiving app may use its own preview
                for that format.
              </p>
            ) : card.source === "document" ? (
              <p>The public home page provides its own social metadata.</p>
            ) : card.source === "gateway" ? (
              <p>Sign-in is handled by this instance. A signed-out card cannot be verified here.</p>
            ) : card.source === "password" ? (
              <p>Visitors see a password prompt. No canvas card is published.</p>
            ) : (
              <>
                {card.image !== "none" && (
                  <img
                    alt=""
                    className="w-full aspect-[1.91] rounded-md object-cover"
                    crossOrigin={coverCrossOrigin(cover)}
                    src={cover}
                  />
                )}
                <p className="font-medium text-fg break-words">{card.title}</p>
                <p className="break-words">{card.description}</p>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
