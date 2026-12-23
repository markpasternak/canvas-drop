import { useEffect, useRef, useState } from "react";
import { mediaKind } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import { Button } from "./Button.js";
import { MediaTools } from "./MediaTools.js";

type Media = {
  draft?: { canvasId: string; size: number };
  path: string;
  src: string;
  onRetry?: () => void;
  onFailure?: () => void;
  expanded?: boolean;
};

/** No autoplay or script execution. A fresh URL resets the player after replacement. */
export function MediaPreview(props: Media) {
  return <Player key={props.src} {...props} />;
}

function Player({ path, src, onRetry, draft, onFailure, expanded }: Media) {
  const [failed, setFailed] = useState(false);
  const [dimensions, setDimensions] = useState("");
  const ref = useRef<HTMLVideoElement>(null);
  const kind = mediaKind(path);
  useEffect(() => {
    const player = ref.current;
    if (!player) return;
    // The editor keeps panes mounted when switching tabs on small screens.
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (!player.getClientRects().length && !player.paused) player.pause();
          });
    observer?.observe(player);
    return () => {
      observer?.disconnect();
      if (!player.paused) player.pause();
    };
  }, []);
  if (!kind) return null;
  const props = {
    src,
    controls: true,
    "data-media-preview": true,
    preload: "metadata" as const,
    "aria-label": `Preview ${path}`,
    onError: () => {
      setFailed(true);
      onFailure?.();
    },
    onLoadedMetadata: () => {
      setFailed(false);
      const video = ref.current;
      if (video?.videoWidth) setDimensions(`${video.videoWidth} × ${video.videoHeight}`);
    },
  };
  return (
    <div className="w-full min-w-0 space-y-2 text-center">
      {kind === "video" ? (
        <video
          {...props}
          playsInline
          ref={ref}
          className={
            expanded
              ? "mx-auto max-h-[72dvh] w-full bg-black object-contain"
              : "mx-auto max-h-[58dvh] w-full rounded-md bg-black object-contain"
          }
        />
      ) : (
        <audio {...props} ref={ref} className="mx-auto w-full max-w-lg" />
      )}
      {draft && !failed && (
        <MediaTools player={ref} src={src} video={kind === "video"} {...draft} />
      )}
      {failed ? (
        <div role="status" className="space-y-2">
          <p className="text-sm text-muted">
            This browser couldn’t play the file. Check the connection or try a different format.
          </p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={onRetry ?? (() => ref.current?.load())}
          >
            Retry preview
          </Button>
        </div>
      ) : dimensions ? (
        <p className="text-xs tabular-nums text-muted">{dimensions}</p>
      ) : null}
    </div>
  );
}

export function UploadMediaPreview({ file }: { file: { path: string; body: Blob } }) {
  const [local, setLocal] = useState<{ body: Blob; url: string } | null>(null);
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return;
    const url = URL.createObjectURL(file.body);
    setLocal({ body: file.body, url });
    return () => URL.revokeObjectURL(url);
  }, [file.body]);
  if (local?.body !== file.body) return null;
  return <MediaPreview src={local.url} path={file.path} />;
}

export function DraftMediaPreview({
  file,
  src,
  onRetry,
}: {
  file: { path: string; size: number };
  src: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex h-full flex-col overflow-auto bg-surface-sunken p-3">
      <div className="m-auto w-full space-y-3">
        <MediaPreview src={src} path={file.path} onRetry={onRetry} />
        <p className="break-all text-center text-sm text-muted">
          {file.path} · {formatBytes(file.size)}
        </p>
        <a
          className="block text-center text-sm font-medium text-accent underline"
          download={file.path.split("/").pop()}
          href={src}
        >
          Download file
        </a>
      </div>
    </div>
  );
}
