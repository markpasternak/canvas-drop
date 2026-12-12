import { useEffect, useId, useState } from "react";
import { api, type Canvas, type LinkCard } from "../lib/api.js";
import { Button } from "./Button.js";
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
  required,
  onSelect,
}: {
  canvas: Canvas;
  selected: string;
  required: boolean;
  onSelect: (path: string) => void;
}) {
  const [expanded, setExpanded] = useState(!!selected || required);
  const fileId = useId();
  const [card, setCard] = useState<LinkCard | null>(null);
  const picked = card?.files?.find((f) => f.path === selected)?.url ?? "";
  const original = handoffMessage(canvas, picked || canvas.url);
  const [note, setNote] = useState({ text: original, original });
  const [unavailable, setUnavailable] = useState(false);
  const stale = note.original !== original;
  const needsFile = card?.files && !card.files.some((f) => f.url === picked);
  const mismatch =
    card &&
    (canvas.currentVersionId !== card.versionId ||
      canvas.url !== card.url ||
      canvas.access !== card.access ||
      canvas.status !== card.status ||
      canvas.hasPassword !== card.hasPassword ||
      canvas.sharedExpiresAt !== card.sharedExpiresAt ||
      !!canvas.publicLinkEnabled !== !!card.publicLinkEnabled ||
      !!(selected && !picked));
  const expired = canvas.sharedExpiresAt !== null && canvas.sharedExpiresAt <= Date.now();
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    setCard(null);
    setUnavailable(false);
    void api.linkCard(canvas.id).then(
      (result) => {
        if (active) {
          setCard(result);
          const choice = result.files?.find((f) => f.path === selected);
          if (choice || !selected) {
            const next = handoffMessage(canvas, choice?.url);
            setNote((prior) =>
              prior.text === prior.original ? { original: next, text: next } : prior,
            );
          }
        }
      },
      () => {
        if (active) setUnavailable(true);
      },
    );
    return () => {
      active = false;
    };
  }, [expanded, canvas, selected]);
  const cover =
    card?.image === "cover" || card?.image === "custom"
      ? `${previewCoverUrl(canvas.url, "og")}&v=${card.updatedAt}&source=${card.image}`
      : "/og.png";
  return (
    <section className="space-y-3">
      <Button
        size="sm"
        variant="secondary"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        Prepare a handoff
      </Button>
      {expanded && (
        <div className="grid gap-5 md:grid-cols-2">
          <div className="space-y-2">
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
                    const next = handoffMessage(canvas, url || canvas.url);
                    if (note.text === note.original) setNote({ text: next, original: next });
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
              value={note.text}
              onChange={(event) => setNote({ ...note, text: event.target.value })}
            />
            <p className="text-xs text-muted">
              Copying sends no email and grants no access. Keep passwords out of this note.
            </p>
            {mismatch ? (
              <p role="alert">
                This canvas changed. Refresh sharing to review the current address.
              </p>
            ) : !card || needsFile ? null : expired ? (
              <p role="alert">Viewer access has expired. Check Protection before sharing.</p>
            ) : stale ? (
              <p role="alert">Sharing changed. Refresh the message before copying.</p>
            ) : (
              note.text.trim() && <CopyButton value={note.text} label="Copy message" />
            )}
            <Button size="sm" variant="ghost" onClick={() => setNote({ text: original, original })}>
              Reset message
            </Button>
          </div>
          <div className="space-y-2 text-sm text-muted">
            <h3 className="font-medium text-fg">Signed-out link preview</h3>
            {unavailable ? (
              <p>Preview unavailable. Check your sharing settings.</p>
            ) : !card ? (
              <p role="status">Checking the preview…</p>
            ) : card.files ? (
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
