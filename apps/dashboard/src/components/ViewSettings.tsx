import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  parseView,
  sampleViews,
  serializeView,
  VIEW_MAX_BYTES,
  VIEW_PATH,
  type ViewDefinition,
} from "../../../../packages/shared/src/canvas/chat-view.js";
import { api } from "../lib/api.js";
import { keys } from "../lib/queries.js";
import { Button } from "./Button.js";

export function ViewSettings({ id }: { id: string }) {
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const cache = useQueryClient();
  const draft = useQuery({
    queryKey: keys.draft(id),
    queryFn: () => api.getDraft(id),
    enabled: expanded,
  });
  const file = draft.data?.files.find((file) => file.path === VIEW_PATH);
  const { data: loaded, error: parseError } = useQuery({
    queryKey: ["view-definition", id, file?.hash],
    enabled: expanded && !!file?.hash,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!file?.hash || file.size > VIEW_MAX_BYTES)
        throw Error("Keep the view definition under 16 KiB.");
      const source = await api.getDraftFile(id, VIEW_PATH, signal, file.hash);
      return { source, view: parseView(source) };
    },
  });
  const view = loaded?.view;
  async function save(next: ViewDefinition) {
    if (busy || (file && !file.hash)) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const updated = await api.putDraftFile(id, VIEW_PATH, serializeView(next, loaded?.source), {
        expectedHash: file?.hash ?? "none",
      });
      cache.setQueryData(keys.draft(id), updated);
      await cache.invalidateQueries({ queryKey: keys.draftFile(id, VIEW_PATH) });
      setMessage(
        next.enabled
          ? "Saved to draft. Review the values and publish when ready."
          : "Withdrawal saved to draft. Publish to remove the view from chat.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save this view. Refresh the draft.");
      await draft.refetch();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4 text-sm">
      <p className="max-w-prose text-muted">
        People who can open your published canvas can use this view in compatible assistants. The
        definition is a site file. Only include information they can see.
      </p>
      {!expanded ? (
        <Button variant="secondary" onClick={() => setExpanded(true)}>
          Set up a chat view
        </Button>
      ) : draft.isError ? (
        <Button variant="secondary" onClick={() => draft.refetch()}>
          Retry draft check
        </Button>
      ) : !draft.data ? (
        <p role="status">Checking the draft…</p>
      ) : !file ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => save(sampleViews.calculator)}>
            Add pricing calculator
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => save(sampleViews.report)}>
            Add monthly report
          </Button>
          {(["table", "dashboard", "comparison", "scenario", "gallery"] as const).map((kind) => (
            <Button
              variant="secondary"
              key={kind}
              disabled={busy}
              onClick={() => save(sampleViews[kind])}
            >
              Add {kind}
            </Button>
          ))}
          <p className="w-full text-muted">
            Each template adds example data to the shared draft. Edit the values and image paths
            before publishing.
          </p>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-border p-4">
          {view ? (
            <>
              <p className="font-medium">
                {view.title} · {view.enabled ? "Enabled in draft" : "Off in draft"}
              </p>
              <p className="text-muted">
                {view.kind === "calculator"
                  ? `${view.plans.length} plans · ${view.currency} per seat · ${view.defaultSeats} seats by default`
                  : view.kind === "report"
                    ? `${view.months.length} months · ${view.months[0]?.metrics.map((m) => m.label).join(", ")}`
                    : view.kind === "gallery"
                      ? `${view.items.length} images · Check that each path exists in the project.`
                      : view.kind === "comparison"
                        ? `${view.options.length} options · ${view.features.length} features`
                        : view.kind === "dashboard"
                          ? `${view.periods.length} periods · Newest first`
                          : view.kind === "table"
                            ? `${view.rows.length} rows · ${view.columns.length} columns`
                            : `${view.scenarios.length} scenarios · ${view.currency}`}
              </p>
            </>
          ) : parseError ? (
            <p role="alert" className="text-danger">
              {parseError.message}
            </p>
          ) : (
            <p>Checking {VIEW_PATH}…</p>
          )}
          <div className="flex flex-wrap items-center gap-4">
            <Link
              className="font-medium text-accent hover:underline"
              to="/canvases/$id/editor"
              params={{ id }}
              search={{ file: VIEW_PATH }}
            >
              Edit {VIEW_PATH}
            </Link>
            {view && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => save({ ...view, enabled: !view.enabled })}
              >
                {view.enabled ? "Turn off in draft" : "Turn on in draft"}
              </Button>
            )}
          </div>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <p>
        <a className="text-accent hover:underline" href="/docs/agents/views">
          How to publish a view
        </a>
      </p>
    </div>
  );
}
