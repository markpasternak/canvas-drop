import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import {
  type AllowlistEntry,
  ApiError,
  api,
  type Canvas,
  type DraftView,
  type PublishResult,
} from "../lib/api.js";
import { mediaKind } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import { usePublishDraft } from "../lib/mutations.js";
import { fileAddress } from "../lib/publish-handoff.js";
import { useMe } from "../lib/queries.js";
import { Button } from "./Button.js";
import { CanvasAudience } from "./CanvasAudience.js";
import { Dialog } from "./Dialog.js";
import { ReviewChange } from "./ReviewChange.js";
import { useToast } from "./Toast.js";

interface Review {
  canvas: Canvas;
  draft: DraftView;
  grants?: AllowlistEntry[];
}

/** Check content, its comparison baseline and audience again before submitting.
 * The server checks both revisions once more at activation. */
function fingerprint({ canvas, draft, grants }: Review) {
  return JSON.stringify([
    canvas.role,
    grants?.map(({ id, kind, role }) => JSON.stringify([id, kind, role])).sort(),
    draft.changes?.map((c) => JSON.stringify([c.path, c.kind])).sort(),
    draft.baseVersionId,
    draft.stale,
    draft.files
      .map(({ path, hash, size, mime }) => [path, hash, size, mime] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
    canvas.title,
    canvas.url,
    canvas.currentVersionId,
    canvas.publicationToken,
    canvas.status,
    canvas.access,
    canvas.orgId,
    canvas.publicLinkEnabled,
    canvas.hasPassword,
    canvas.sharedExpiresAt,
  ]);
}

/** Mounted only while reviewing. A separate short-lived query keeps refreshes from
 * replacing the editor's file buffer, and never reuses a previous review on reopen. */
export function PublishReviewDialog({
  canvasId,
  onClose,
  onJump,
  onPublished,
  plannedAudience,
  selectedFile,
  previewedMedia: displayed,
}: {
  canvasId: string;
  onClose: () => void;
  onJump?: (path: string, line?: number, hash?: string) => void;
  onPublished?: (result: PublishResult) => void | Promise<void>;
  selectedFile?: string;
  previewedMedia?: { path: string; hash?: string };
  /** Creation-only: the selected audience will be applied after the first publish. */
  plannedAudience?: string;
}) {
  const previewedMedia = useRef(displayed).current;
  const query = useQuery({
    queryKey: ["publish-review", canvasId],
    queryFn: async (): Promise<Review> => {
      const [draft, canvas] = await Promise.all([api.getDraft(canvasId), api.getCanvas(canvasId)]);
      if (
        draft.review &&
        (draft.review.expectedCanvasUpdatedAt !== canvas.updatedAt ||
          draft.review.expectedPublicationToken !== canvas.publicationToken)
      )
        throw Error("Review changed");
      const grants = plannedAudience ? (await api.listAllowlist(canvasId)).entries : undefined;
      if (plannedAudience && !grants?.some((g) => g.kind === "owner"))
        throw new Error("Cannot verify sharing");
      return { draft, canvas, grants };
    },
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const me = useMe().data;
  const publish = usePublishDraft(canvasId);
  const toast = useToast();
  const submitting = useRef(false);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const review = query.isError ? undefined : query.data;
  const files = new Map(review?.draft.files.map((f) => [f.path, f]));
  const busy = checking || query.isFetching || publish.isPending;
  const creationChanged =
    !!plannedAudience &&
    !!review &&
    (review.canvas.role !== "owner" ||
      review.canvas.currentVersionId !== null ||
      review.canvas.access !== "private" ||
      review.canvas.hasPassword ||
      review.canvas.sharedExpiresAt !== null ||
      review.grants?.some((g) => g.kind !== "owner"));
  const fileMissing =
    !!selectedFile && !!review && !review.draft.files.some((f) => f.path === selectedFile);
  const mediaChanged =
    !!previewedMedia?.hash &&
    !!review &&
    !fileMissing &&
    review.draft.files.find((f) => f.path === previewedMedia.path)?.hash !== previewedMedia.hash;
  const canPublish =
    !!review &&
    !mediaChanged &&
    !creationChanged &&
    !fileMissing &&
    review.canvas.status === "active" &&
    review.draft.files.length > 0;

  async function confirmPublish() {
    if (!review || !canPublish || busy || submitting.current) return;
    submitting.current = true;
    setChecking(true);
    setError("");
    setNotice("");
    try {
      const latest = await query.refetch();
      if (latest.isError || !latest.data) return;
      if (fingerprint(review) !== fingerprint(latest.data)) {
        setNotice("The draft or its access changed. Review the updated details before publishing.");
        return;
      }
      const result = await publish.mutateAsync({
        canvasRevision: latest.data.canvas.updatedAt,
        revision: latest.data.draft.updatedAt,
        token: latest.data.canvas.publicationToken,
      });
      toast(`Published version ${result.version}`);
      await onPublished?.(result);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === "PUBLICATION_CHANGED") {
        setNotice(
          "Someone updated the draft or published version. Check the latest changes before publishing.",
        );
        await query.refetch();
        return;
      }
      setError(err instanceof ApiError ? err.hint : "The server response did not arrive.");
    } finally {
      submitting.current = false;
      setChecking(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissable={!checking && !publish.isPending}
      title="Review before publishing"
    >
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-muted">
          Publishing makes the saved draft live at this canvas's link. You can recover an earlier
          version from Versions.
        </p>
        {query.isPending && (
          <p role="status" className="text-sm text-muted">
            Checking the saved draft…
          </p>
        )}
        {query.isError && (
          <div role="alert" className="space-y-2 text-sm text-danger">
            <p>
              Couldn't load the latest draft and access details. Refresh them before publishing.
            </p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void query.refetch()}
              loading={query.isFetching}
            >
              Try again
            </Button>
          </div>
        )}
        {review && (
          <>
            <div className="space-y-1 border-y border-border py-3">
              <h3 className="text-base font-semibold break-words">
                {review.canvas.title || review.canvas.slug}
              </h3>
              <p className="text-xs text-muted">
                Destination ·{" "}
                {review.canvas.orgId
                  ? (me?.orgs?.find((o) => o.id === review.canvas.orgId)?.name ?? "Workspace")
                  : "Personal"}
              </p>
              <p className="break-all font-mono text-xs">
                {fileAddress(review.canvas.url, selectedFile)}
              </p>
              {mediaChanged && (
                <p role="alert" className="text-warning text-sm">
                  The {previewedMedia && mediaKind(previewedMedia.path) ? "media file" : "file"}{" "}
                  changed after your preview. Return to the draft and refresh the preview or reopen
                  the editor before publishing.
                </p>
              )}
              {fileMissing && (
                <p role="alert" className="text-warning text-sm">
                  Your selected file was removed. Return to the draft to choose another file.
                </p>
              )}
              <p className="text-sm font-medium text-fg">
                {review.draft.files.length} {review.draft.files.length === 1 ? "file" : "files"} ·{" "}
                {formatBytes(review.draft.files.reduce((total, file) => total + file.size, 0))}
              </p>
              {review.draft.entry?.path &&
                review.draft.entry.reason !== "media" &&
                review.draft.entry.reason !== "file" && (
                  <p className="mt-1 text-xs text-muted">
                    Home page: <code className="break-all">{review.draft.entry.path}</code>
                  </p>
                )}
              {(review.draft.entry?.reason === "media" || review.draft.entry?.reason === "file") &&
                !selectedFile && (
                  <p className="text-sm break-all">
                    The canvas opens {review.draft.entry.path} directly.
                  </p>
                )}
              {selectedFile && (
                <p className="text-sm break-all">The shared link opens {selectedFile} directly.</p>
              )}
              {!selectedFile && review.draft.entry?.path === null && (
                <p className="mt-1 text-xs text-warning">
                  No home page is selected. Add index.html or keep a single HTML file so the canvas
                  link opens a page.
                </p>
              )}
            </div>
            {review.draft.stale && (
              <p className="text-sm text-warning">
                A newer version was published while this draft was being edited. Publishing replaces
                that version with this draft.
              </p>
            )}
            <section aria-label="File changes" className="space-y-2">
              <h3 className="text-xs font-semibold text-fg">Changes from the live version</h3>
              {review.canvas.currentVersionId && review.draft.dirty && (
                <a
                  target="_blank"
                  rel="noreferrer"
                  className="inline-block py-1 text-sm font-medium text-accent hover:underline"
                  href={`/canvases/${canvasId}/versions?from=${encodeURIComponent(review.canvas.currentVersionId)}&to=draft-${review.draft.updatedAt}`}
                >
                  Compare with saved draft ↗
                </a>
              )}
              {review.draft.changes === undefined ? (
                <p className="text-xs text-muted">
                  Change details are unavailable on this server. Check the draft preview before
                  publishing.
                </p>
              ) : review.draft.changes.length === 0 ? (
                <p className="text-xs text-muted">No file changes from the live version.</p>
              ) : (
                <ul
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable changes need keyboard scrolling inside the focus-trapped dialog
                  tabIndex={0}
                  aria-label="Changed files"
                  className="max-h-72 overflow-y-auto overscroll-contain divide-y divide-border rounded-md border border-border"
                >
                  {review.draft.changes.map((change) => (
                    <ReviewChange
                      key={JSON.stringify([
                        change.path,
                        review.draft.updatedAt,
                        review.canvas.currentVersionId,
                      ])}
                      id={canvasId}
                      liveId={review.canvas.currentVersionId}
                      change={change}
                      file={files.get(change.path)}
                      jump={
                        !busy && onJump
                          ? (path, line) => {
                              onClose();
                              onJump(path, line, files.get(path)?.hash);
                            }
                          : undefined
                      }
                    />
                  ))}
                </ul>
              )}
            </section>
            <section className="space-y-1.5" aria-label="Audience after publishing">
              <h3 className="text-xs font-semibold text-fg">Who can open after publishing</h3>
              {plannedAudience ? (
                <>
                  <p className="text-sm font-medium text-fg">
                    {creationChanged
                      ? "The planned audience can no longer be confirmed."
                      : plannedAudience}
                  </p>
                  <p className="text-xs leading-relaxed text-muted">
                    Publication happens first with Restricted access, then your selected audience is
                    applied. If sharing cannot be confirmed, check sharing before sending the link.
                  </p>
                </>
              ) : (
                <CanvasAudience
                  canvas={review.canvas}
                  orgs={me?.orgs}
                  isGuest={me?.isGuest}
                  afterPublish
                />
              )}
            </section>
            {creationChanged && (
              <p role="alert" className="text-sm text-warning">
                This canvas was published or its access changed elsewhere.{" "}
                <Link to="/canvases/$id/share" params={{ id: canvasId }} className="underline">
                  Open sharing to review its current state
                </Link>{" "}
                before continuing.
              </p>
            )}
            {review.draft.files.length === 0 && (
              <p role="alert" className="text-sm text-warning">
                This draft is empty. Add a file before publishing.
              </p>
            )}
          </>
        )}
        {notice && (
          <p role="status" className="text-sm text-warning">
            {notice}
          </p>
        )}
        {error && (
          <div role="alert" className="space-y-1 text-sm text-danger">
            <p>Publishing wasn't confirmed. {error}</p>
            <Link
              to="/canvases/$id/versions"
              params={{ id: canvasId }}
              onClick={onClose}
              className="font-medium underline"
            >
              Check Versions before retrying
            </Link>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            disabled={checking || publish.isPending}
          >
            Back to draft
          </Button>
          <Button
            size="sm"
            onClick={confirmPublish}
            disabled={!canPublish || busy}
            loading={checking || publish.isPending}
          >
            {query.data?.canvas.currentVersionId ? "Publish update" : "Publish canvas"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
