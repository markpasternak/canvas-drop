import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { AdminActivityEvent } from "../lib/api.js";
import { useMediaQuery } from "../lib/use-media-query.js";
import { Button } from "./Button.js";

export const activityLabel = (value: string) =>
  value.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

function Target({ event }: { event: AdminActivityEvent }) {
  if (!event.targetId) return <>Workspace</>;
  const style = "text-accent hover:underline [overflow-wrap:anywhere]";
  if (event.targetType === "canvas")
    return (
      <Link className={style} to="/admin/canvases" search={{ inspect: event.targetId }}>
        {event.canvasTitle || event.canvasSlug || event.targetId}
      </Link>
    );
  if (event.targetType === "connection_profile" && event.action !== "connection_profile_delete")
    return (
      <Link className={style} to="/admin/connections" hash={`connection-${event.targetId}`}>
        {String(event.details.key || event.targetId)}
      </Link>
    );
  return <span className="break-all">{event.targetId}</span>;
}
function Data({ event }: { event: AdminActivityEvent }) {
  return (
    <dl className="grid gap-1 text-xs text-muted">
      {Object.entries(event.details).map(([key, value]) => (
        <div key={key} className="flex flex-wrap gap-x-2">
          <dt className="font-medium">{activityLabel(key)}</dt>
          <dd className="break-all">
            {Array.isArray(value)
              ? value.join(", ")
              : typeof value === "boolean"
                ? value
                  ? "Yes"
                  : "No"
                : String(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}
function actor(e: AdminActivityEvent) {
  return e.actorEmail ?? e.actorName ?? e.actorId ?? "System";
}
export function AdminActivityList({
  events,
  showTarget = true,
  emptyMessage = "No administrative changes in this view.",
  selectedId,
  onSelect,
}: {
  events: AdminActivityEvent[];
  showTarget?: boolean;
  emptyMessage?: string;
  selectedId?: string;
  onSelect?: (id?: string) => void;
}) {
  const selected = events.find((e) => e.id === selectedId);
  const wide = useMediaQuery("(min-width: 80rem)");
  const focusId = selected?.id;
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (focusId) document.getElementById(`event-details-${focusId}`)?.focus();
    else if (previous.current) document.getElementById(`event-${previous.current}`)?.focus();
    previous.current = focusId;
  }, [focusId]);
  if (!events.length) return <p className="text-sm text-muted">{emptyMessage}</p>;
  return (
    <div
      className={
        selected ? "grid items-start gap-5 xl:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]" : ""
      }
    >
      <ol className="min-w-0 divide-y divide-border border-y border-border bg-surface">
        {events.map((event, i) => {
          const time = new Date(event.createdAt),
            previous = events[i - 1];
          const sameDay =
            previous && new Date(previous.createdAt).toDateString() === time.toDateString();
          return (
            <li key={event.id} className="text-sm [overflow-wrap:anywhere]">
              {!sameDay && (
                <h3 className="bg-surface-sunken px-3 py-2 text-xs font-medium text-muted">
                  {time.toLocaleDateString(undefined, { dateStyle: "full" })}
                </h3>
              )}
              <div className={selected === event ? "bg-accent-subtle px-3 py-3" : "px-3 py-3"}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  {onSelect ? (
                    <button
                      type="button"
                      className="cursor-pointer text-left font-semibold text-fg hover:underline sm:min-w-36"
                      id={`event-${event.id}`}
                      aria-controls={event === selected ? `event-details-${event.id}` : undefined}
                      aria-expanded={event === selected}
                      onClick={() => onSelect(event === selected ? undefined : event.id)}
                    >
                      {activityLabel(event.action)}
                    </button>
                  ) : (
                    <span className="font-medium text-fg">{activityLabel(event.action)}</span>
                  )}
                  {showTarget && (
                    <span className="min-w-0 flex-1 basis-36">
                      <Target event={event} />
                    </span>
                  )}
                  <span className="min-w-0 flex-1 basis-36 text-muted">{actor(event)}</span>
                  <time className="text-xs tabular-nums text-subtle" dateTime={time.toISOString()}>
                    {time.toLocaleTimeString()}
                  </time>
                </div>
                {!onSelect ? (
                  <Data event={event} />
                ) : (
                  event !== selected &&
                  event.details.reason && (
                    <p className="mt-1 text-xs text-muted">{String(event.details.reason)}</p>
                  )
                )}
                {event === selected && !wide && (
                  <div className="mt-3 xl:hidden">{details(event)}</div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {selected && wide && (
        <aside
          aria-label="Activity details"
          className="sticky top-6 hidden min-w-0 rounded-lg border border-border bg-surface p-4 xl:block"
        >
          {details(selected)}
        </aside>
      )}
    </div>
  );
  function details(e: AdminActivityEvent) {
    const connectionId =
      e.targetType === "connection_profile" ? e.targetId : e.details.connectionId;
    return (
      <div
        tabIndex={-1}
        id={`event-details-${e.id}`}
        className="scroll-mt-20 space-y-3 text-sm [overflow-wrap:anywhere]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{activityLabel(e.action)}</h2>
          <Button size="sm" variant="ghost" onClick={() => onSelect?.()}>
            Close
          </Button>
        </div>
        <p className="text-muted">
          {actor(e)} · {new Date(e.createdAt).toLocaleString()}
        </p>
        <Data event={e} />
        <p className="text-xs text-subtle">
          Record ID <code>{e.id}</code>
        </p>
        <div className="grid gap-2 text-accent">
          {e.targetType === "canvas" && e.targetId && (
            <Link
              to="/admin/activity"
              search={{ canvasId: e.targetId, canvasTitle: e.canvasTitle || undefined }}
            >
              All changes to this canvas
            </Link>
          )}
          {typeof connectionId === "string" && (
            <Link to="/admin/activity" search={{ connectionId }}>
              All changes to this connection
            </Link>
          )}
          {e.actorId && (
            <Link to="/admin/activity" search={{ actor: e.actorId }}>
              All changes by this person
            </Link>
          )}
        </div>
      </div>
    );
  }
}
