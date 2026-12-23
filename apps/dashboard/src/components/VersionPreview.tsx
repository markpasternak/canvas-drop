import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, type VersionInfo } from "../lib/api.js";
import { fullTime } from "../lib/format.js";
import { useModalLayer } from "../lib/use-modal-layer.js";
import { Button } from "./Button.js";
import { MediaPreview } from "./MediaPreview.js";
import { PreviewWidth, SitePreview } from "./SitePreview.js";

export function VersionPreview({
  id,
  number,
  versionId,
  path,
  version,
  onClose,
}: {
  id: string;
  number: number;
  versionId: string;
  path?: string;
  version?: VersionInfo;
  onClose: () => void;
}) {
  const href = useLocation({ select: (l) => l.href });
  const panelRef = useRef<HTMLDivElement>(null);
  useModalLayer({ open: true, panelRef, onClose });
  const [attempt, setAttempt] = useState(0);
  const target = useQuery({
    queryKey: ["version-preview", id, number, versionId, path],
    queryFn: async ({ signal }) => {
      const result = await api.versionPreview(id, number, versionId, path, signal);
      if (result.versionId !== versionId || result.path !== (path ?? version?.entry.path))
        throw Error("Version changed");
      return result;
    },
    enabled: !!version,
    refetchInterval: version?.entry?.reason !== "media" && !path ? 10 * 60 * 1000 : false,
    refetchOnWindowFocus: true,
    retry: false,
    gcTime: 0,
  });
  const data = target.data;
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      aria-labelledby="version-preview-title"
      ref={panelRef}
      className="fixed inset-0 z-50 flex flex-col bg-canvas text-fg"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-h2 font-semibold" id="version-preview-title">
            Previewing version {number}
          </h2>
          {version && (
            <p className="truncate text-sm text-muted" title={data?.path}>
              {fullTime(version.createdAt)} {data && <> · {data.path}</>}
            </p>
          )}
        </div>
        <Button size="sm" variant="secondary" onClick={onClose} data-autofocus>
          Close preview
        </Button>
      </div>
      {!version || target.isError ? (
        <p className="m-auto p-4" role="alert">
          This preview is unavailable. Check your access and refresh version history.
        </p>
      ) : !data ? (
        <p className="m-auto" role="status">
          Opening preview…
        </p>
      ) : data.kind === "site" ? (
        <HistoricalSite
          src={data.src}
          href={href}
          onRefresh={async () => (await target.refetch()).isSuccess}
        />
      ) : (
        <div className="flex min-h-0 flex-1 overflow-auto p-3">
          <div className="m-auto w-full max-w-7xl">
            <MediaPreview
              key={attempt}
              expanded
              path={data.path}
              src={data.src}
              onFailure={() => void target.refetch()}
              onRetry={async () => {
                if ((await target.refetch()).isSuccess) setAttempt((n) => n + 1);
              }}
            />
            <a
              className="mx-auto mt-3 block w-fit text-sm font-medium text-accent hover:underline"
              href={href}
              target="_blank"
              rel="noreferrer"
            >
              Open in new tab
            </a>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

function HistoricalSite({
  src,
  href,
  onRefresh,
}: {
  src: string;
  href: string;
  onRefresh: () => Promise<boolean>;
}) {
  const [width, setWidth] = useState("fit");
  const [scripts, setScripts] = useState(false);
  const [reload, setReload] = useState(0);
  // A separate run prefix keeps the policy on every page navigation.
  const source = scripts ? src.replace(/\/site(?=-|\/$)/, "/run") : src;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-surface px-4 py-2 text-sm">
        <PreviewWidth width={width} onChange={setWidth} />
        <Button variant="secondary" size="sm" onClick={() => setScripts((enabled) => !enabled)}>
          {scripts ? "Stop scripts" : "Run scripts"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            if (await onRefresh()) setReload((n) => n + 1);
          }}
        >
          Refresh preview
        </Button>
        <span className="text-xs text-muted">
          Saved files only · {scripts ? "Scripts on" : "Scripts off"} · No signed-in access or
          external data
        </span>
      </div>
      <div className="min-h-0 flex-1">
        <SitePreview
          frameKey={`${source}:${reload}`}
          history
          title="Version site"
          src={source}
          width={width}
          scripts={scripts}
        />
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border bg-surface px-4 py-2 text-xs text-muted">
        <span>Some features may be unavailable. Play individual recordings in Inspect.</span>
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 font-medium text-accent hover:underline"
        >
          Open in new tab
        </a>
      </div>
    </>
  );
}
