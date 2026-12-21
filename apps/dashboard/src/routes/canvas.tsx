import { ArrowLeft } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { Badge, PublicationBadge, ScopeBadge } from "../components/Badge.js";
import { Button } from "../components/Button.js";
import { CanvasAudience } from "../components/CanvasAudience.js";
import { CanvasDetailChrome } from "../components/CanvasDetail.js";
import { DeployButton } from "../components/DeployButton.js";
import { EmptyState } from "../components/EmptyState.js";
import { ReadError } from "../components/ReadError.js";
import { Skeleton } from "../components/Skeleton.js";
import { useToast } from "../components/Toast.js";
import { ApiError, api } from "../lib/api.js";
import { isCanvasId } from "../lib/cosmetic-slug.js";
import { useUnarchiveCanvas } from "../lib/mutations.js";
import { useCanvas, useMe } from "../lib/queries.js";

/**
 * Resolve a non-id path param (a pasted cosmetic slug) to the canonical canvas id and
 * redirect to it (rebrand U17). A param shaped like a UUID is already canonical — we
 * never fire a lookup for it. Owner-scoped server-side; an unknown/non-owned slug
 * stays unresolved so the shell falls through to its not-found state (no leak).
 * Returns whether a redirect is pending so the caller can hold the not-found render.
 */
function useSlugRedirect(param: string): { resolving: boolean } {
  const navigate = useNavigate();
  const looksLikeId = isCanvasId(param);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const slugQuery = useQuery({
    queryKey: ["canvas-slug", param],
    queryFn: () => api.resolveSlug(param),
    enabled: !looksLikeId,
    retry: false,
  });

  const resolvedId = looksLikeId ? null : (slugQuery.data?.id ?? null);
  // Capture the sub-route once and fire the redirect a single time. `pathname` updates
  // as the router transitions, so keying the effect off it (or omitting the guard) would
  // re-issue navigate every render and loop the router. Reading it via a ref keeps the
  // sub-route current without making it a redirect trigger.
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  // Latch on the *param we last redirected for*, not a bare boolean. A boolean
  // never resets within one CanvasLayout mount, so a second cosmetic-slug nav
  // (slug A → id → slug B) would early-return on the stale latch and strand the
  // user on the not-found skeleton. Keying off the param re-arms per slug.
  const redirectedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!resolvedId || redirectedForRef.current === param) return;
    redirectedForRef.current = param;
    // Preserve the sub-route (e.g. /editor, /share) when swapping slug → id.
    const rest = pathnameRef.current.slice(`/canvases/${param}`.length);
    void navigate({
      to: `/canvases/${resolvedId}${rest}`,
      search: true,
      hash: true,
      replace: true,
    });
  }, [resolvedId, param, navigate]);

  if (looksLikeId) return { resolving: false };
  // Resolving while the lookup is in flight, or a match was found and the redirect
  // is queued — either way, hold the not-found render until we've left this route.
  return { resolving: slugQuery.isLoading || resolvedId !== null };
}

/** Canvas detail shell: breadcrumb back-affordance, header, routed tabs, Outlet. */
export default function CanvasLayout() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { data: canvas, isLoading, isError, error, refetch, isFetching } = useCanvas(id);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  // Share owns the verified destination and audience. Keep the editor and
  // other working tabs focused, with replacement uploads on Overview.
  const sharing = /\/share\/?$/.test(pathname);
  const overview = pathname.replace(/\/$/, "") === `/canvases/${id}`;
  const editing = pathname.endsWith("/editor");
  const [detailFor, setDetailFor] = useState<string | null>(null);
  const expanded = detailFor === id;
  const detailsId = useId();
  const compact = /\/(editor|versions|usage)$/.test(pathname);
  const me = useMe().data;
  const unarchive = useUnarchiveCanvas(id);
  const toast = useToast();
  // When `id` is actually a cosmetic slug, resolve it to the canonical id + redirect.
  const { resolving } = useSlugRedirect(id);

  if (isError && !canvas && resolving) {
    // The id lookup 404'd because `id` is a slug; a redirect to the real id is in
    // flight (or the slug lookup is still settling). Hold a quiet skeleton rather
    // than flashing "not found" before the canonical route loads.
    return <Skeleton className="h-40 w-full" label="Loading canvas" />;
  }

  if (
    isError &&
    !canvas &&
    !(error instanceof ApiError && (error.status === 403 || error.status === 404))
  ) {
    return (
      <ReadError
        title="Couldn’t load this canvas"
        onRetry={() => void refetch()}
        retrying={isFetching}
      >
        Your connection or the server may be unavailable. Retry to continue.
      </ReadError>
    );
  }

  if (isError && !canvas) {
    return (
      <EmptyState
        title="Canvas not found"
        description="It may have been deleted, or you don't have access to it."
        action={
          <Link to="/" className="text-sm font-medium text-accent">
            Back to your canvases
          </Link>
        }
      />
    );
  }

  const title = canvas?.title?.trim() || canvas?.slug;
  // An admin takedown makes the canvas READ-ONLY to its owner: every owner mutation
  // (editor, settings, share, tags, deploy) is rejected server-side with a DISABLED 409.
  // Surface that up front, on every tab, so the owner understands why their edits bounce.
  const disabled = canvas?.status === "disabled";
  // A live, active canvas is one that has actually been published (a current version
  // exists). An active canvas with no published version is a draft — not reachable at
  // its URL yet — so the header reframes around finishing it. Archived/disabled/deleted
  // keep their existing chrome and never get the draft treatment.
  const isDraft =
    canvas?.status === "active" &&
    (canvas.publicationState !== "published" || canvas.currentVersionId === null);
  const actions =
    canvas?.status === "active" && overview ? (
      isDraft ? (
        // Draft: the two ways forward dominate — open the draft to keep editing, or
        // publish it live. No "New version" (there is no live version to replace yet).
        <>
          <Link
            to="/canvases/$id/editor"
            params={{ id }}
            className="inline-flex h-8 items-center justify-center whitespace-nowrap rounded-md border border-border-strong bg-surface-raised px-3 text-[0.8125rem] font-medium text-fg shadow-[var(--shadow-xs)] transition-colors duration-100 [transition-timing-function:var(--ease-out)] hover:bg-surface-hover"
          >
            Open draft
          </Link>
          <DeployButton canvasId={id} size="sm" label="Upload and publish" />
        </>
      ) : (
        <DeployButton canvasId={id} size="sm" label="Upload new version" />
      )
    ) : canvas?.status === "archived" ? (
      <Button
        size="sm"
        loading={unarchive.isPending}
        onClick={async () => {
          try {
            await unarchive.mutateAsync();
            toast("Canvas unarchived");
          } catch (err) {
            toast(err instanceof ApiError ? err.hint : "Couldn't unarchive", "error");
          }
        }}
      >
        Unarchive
      </Button>
    ) : null;

  return (
    <div className={editing ? "flex h-dvh flex-col bg-surface [&>*]:shrink-0" : "space-y-3"}>
      {editing && (
        <div className="cd-editor-heading flex min-h-12 min-w-0 items-center gap-1 border-b border-border bg-surface px-2 sm:gap-3 sm:px-4">
          <Link
            to="/canvases/$id"
            params={{ id }}
            aria-label="Exit editor"
            title="Exit editor"
            className="inline-flex min-h-11 shrink-0 items-center gap-2 text-sm text-muted hover:text-accent"
          >
            <ArrowLeft size={18} aria-hidden />
            <span className="max-lg:sr-only">Exit editor</span>
          </Link>
          <span className="min-w-0 truncate text-sm font-semibold text-fg sm:text-base">
            {title}
          </span>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={() => setDetailFor(expanded ? null : id)}
          >
            Details
          </Button>
          <div id="editor-status" className="ml-auto min-w-0 max-sm:shrink-0" />
        </div>
      )}
      <nav
        className={`${editing ? "hidden" : "flex"} items-center gap-1.5 text-sm text-subtle`}
        aria-label="Breadcrumb"
      >
        <Link
          to="/"
          className="-my-1 inline-flex min-h-9 max-sm:min-h-11 items-center gap-1 rounded-sm text-accent hover:underline"
        >
          <ArrowLeft size={14} aria-hidden /> Your canvases
        </Link>
      </nav>

      <div
        id={detailsId}
        className={
          editing
            ? expanded
              ? "max-h-[50dvh] overflow-auto border-b border-border p-3"
              : "hidden"
            : undefined
        }
      >
        <CanvasDetailChrome
          id={id}
          compact={compact}
          title={title}
          url={!sharing && canvas?.status === "active" ? canvas.url : undefined}
          draft={isDraft && !sharing}
          audience={
            !sharing &&
            canvas && <CanvasAudience canvas={canvas} orgs={me?.orgs} isGuest={me?.isGuest} />
          }
          isLoading={isLoading}
          actions={actions}
          badge={
            canvas ? (
              <span className="flex flex-wrap items-center gap-1.5">
                <PublicationBadge state={canvas.publicationState} />
                {/* Editing someone else's canvas (editor-roles plan, R15): say whose it is. */}
                {canvas.role === "editor" && (
                  <Badge tone="accent">
                    Editor · owned by {canvas.owner?.name || canvas.owner?.email || "someone else"}
                  </Badge>
                )}
                <ScopeBadge canvas={canvas} orgs={me?.orgs ?? []} />
              </span>
            ) : null
          }
        />
      </div>
      {isError && canvas && (
        <ReadError
          title="Couldn't refresh this canvas"
          onRetry={() => void refetch()}
          retrying={isFetching}
        >
          The last loaded view is still here so you can recover your work. Access may have changed;
          new operations are checked by the server.
        </ReadError>
      )}

      {/* Admin takedown → a shell-level read-only banner on EVERY tab. The owner can still
          read the canvas + see the reason; any edit is rejected with the DISABLED error. */}
      {disabled ? (
        <div
          role="status"
          className="flex flex-col gap-1 rounded-lg border border-danger/30 bg-danger-subtle/40 px-4 py-3 text-sm text-fg"
        >
          <span className="font-medium">This canvas has been disabled by an administrator.</span>
          <span className="text-subtle">
            It is read-only — its canvas URL is offline and editing, settings, sharing, and
            publishing are turned off until an administrator restores it.
            {canvas?.disabledReason ? (
              <>
                {" "}
                Reason: <span className="font-medium text-fg">{canvas.disabledReason}</span>.
              </>
            ) : null}
          </span>
        </div>
      ) : null}

      {/* Every tab's content runs the full width of the shell (consistent across tabs). */}
      <Outlet />
    </div>
  );
}
