import { ArrowDown, ArrowUp, PushPin, PushPinSlash } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { api, type PinAction } from "../lib/api.js";
import { useMe } from "../lib/queries.js";
import { relationshipLabel } from "../lib/relationship.js";
import { ActionMenuItem } from "./ActionMenu.js";
import { Button } from "./Button.js";
import { useToast } from "./Toast.js";

function usePrivatePins() {
  const me = useMe(),
    owner = me.data?.id;
  const client = useQueryClient();
  const toast = useToast();
  const key = ["canvases", "pins", owner] as const;
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.getPins(signal),
    enabled: !!owner && !me.isError,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const accountMatches = owner && owner === query.data?.accountId && !me.isError;
  const items = accountMatches && !query.isError ? query.data?.canvases : undefined;
  const mutation = useMutation({
    scope: { id: `private-pins-${owner}` },
    mutationFn: async ({ id, action }: { id: string; action: PinAction }) => {
      if (!owner) throw new Error("Missing account");
      await client.cancelQueries({ queryKey: key });
      return api.updatePin(id, action, owner);
    },
    onSuccess: (result, { action }) => {
      if (result.accountId !== owner) return;
      client.setQueryData(key, result);
      toast(
        action === "pin"
          ? "Pinned for you"
          : action === "unpin"
            ? "Pin removed"
            : "Pin order updated",
      );
    },
    onSettled: () => client.invalidateQueries({ queryKey: key }),
    onError: () => {
      toast("Couldn’t update your pins. Check your access and try again.", "error");
    },
  });
  return { owner, items, query, mutation };
}

export function PinMenuItem({ id }: { id: string }) {
  const { items, query, mutation } = usePrivatePins();
  const pinned = items?.some((item) => item.id === id);
  return (
    <ActionMenuItem
      icon={pinned ? <PushPinSlash size={15} aria-hidden /> : <PushPin size={15} aria-hidden />}
      disabled={!items || query.isFetching || mutation.isPending}
      restoreFocus
      onSelect={() => mutation.mutate({ id, action: pinned ? "unpin" : "pin" })}
    >
      {query.isError ? "Pins unavailable" : pinned ? "Unpin" : "Pin for me"}
    </ActionMenuItem>
  );
}

export function PrivatePins() {
  const { owner, items, query, mutation } = usePrivatePins();
  const [expanded, setExpanded] = useState(false);
  const heading = useRef<HTMLButtonElement>(null);
  if (!owner || query.isPending) return null;
  if (!items || items.length === 0)
    return (
      <div className="text-sm text-muted">
        <button
          type="button"
          ref={heading}
          className="inline-flex min-h-11 items-center gap-2 font-medium text-accent hover:underline"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <PushPin size={16} aria-hidden />
          Private pins
        </button>
        {expanded &&
          (query.isError || !items ? (
            <div>
              Couldn’t load your pins.{" "}
              <Button variant="ghost" size="sm" onClick={() => void query.refetch()}>
                Retry pins
              </Button>
            </div>
          ) : (
            <p>
              Open the actions menu on a canvas here, in Shared or in Gallery. Choose “Pin for me”
              to keep it here on all your devices. Only you can see your pins.
            </p>
          ))}
      </div>
    );
  const shown = expanded ? items : items.slice(0, 4);
  return (
    <section aria-label="Private pins" aria-busy={mutation.isPending} className="w-full space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-fg">Pinned for you</h2>
        <button
          type="button"
          ref={heading}
          className="min-h-10 text-sm text-accent"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Done" : items.length > 4 ? `See all ${items.length} pins` : "Organize pins"}
        </button>
      </div>
      <ol className={expanded ? "divide-y divide-border" : "grid gap-x-5 gap-y-1 sm:grid-cols-2"}>
        {shown.map((item, i) => {
          const label = (
            <span className="flex min-w-0 items-center gap-2">
              <PushPin className="shrink-0 text-muted" size={16} aria-hidden />
              <span className="min-w-0 truncate font-medium">{item.title}</span>
              <span className="truncate text-xs text-subtle">{relationshipLabel(item)}</span>
            </span>
          );
          const link =
            "flex min-h-11 min-w-0 flex-1 items-center text-sm text-fg hover:text-accent";
          const move = (action: PinAction) => {
            if (!mutation.isPending)
              mutation.mutate(
                { id: item.id, action },
                {
                  onSuccess: () => {
                    if (action === "unpin") heading.current?.focus();
                  },
                },
              );
          };
          return (
            <li key={item.id} className="flex min-w-0 flex-wrap items-center justify-between gap-1">
              {item.manage ? (
                <Link className={link} to="/canvases/$id" params={{ id: item.id }}>
                  {label}
                </Link>
              ) : item.url ? (
                <a className={link} href={item.url} target="_blank" rel="noreferrer">
                  {label}
                </a>
              ) : (
                <div className={`${link} flex-wrap gap-2`}>
                  {label}
                  <span className="text-xs text-muted">Ask the sender for the file link</span>
                </div>
              )}
              {expanded && (
                <div className="flex items-center gap-1">
                  <button
                    className="grid size-10 place-items-center text-muted aria-disabled:opacity-40"
                    type="button"
                    aria-label={`Move ${item.title} up`}
                    aria-disabled={i === 0 || mutation.isPending}
                    onClick={() => {
                      if (i > 0) move("up");
                    }}
                  >
                    <ArrowUp aria-hidden />
                  </button>
                  <button
                    className="grid size-10 place-items-center text-muted aria-disabled:opacity-40"
                    type="button"
                    aria-label={`Move ${item.title} down`}
                    aria-disabled={i === items.length - 1 || mutation.isPending}
                    onClick={() => {
                      if (i < items.length - 1) move("down");
                    }}
                  >
                    <ArrowDown aria-hidden />
                  </button>
                  <button
                    className="grid size-10 place-items-center text-muted aria-disabled:opacity-40"
                    type="button"
                    aria-label={`Unpin ${item.title}`}
                    aria-disabled={mutation.isPending}
                    onClick={() => move("unpin")}
                  >
                    <PushPinSlash aria-hidden />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
