import { type CSSProperties, useEffect, useRef, useState } from "react";
import { api, type DraftFile } from "../lib/api.js";
import { draftAssetUrl, fileLabel } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import { Button } from "./Button.js";
import { GifFrames } from "./GifFrames.js";
import { ImageCopy } from "./ImageCopy.js";

const backgrounds = {
  Grid: {
    backgroundColor: "#eee",
    backgroundImage: "repeating-conic-gradient(#d6d6d6 0 25%,transparent 0 50%)",
    backgroundSize: "20px 20px",
  },
  White: { backgroundColor: "#fff" },
  Dark: { backgroundColor: "#191919" },
};
const zooms = [0.25, 0.5, 1, 1.5, 2, 3, 4, 8];
type Hit = { path: string; line: number; excerpt: string; kind?: string };
// Excerpts can start inside a long URL. Only call a match a resolved
// reference if the whole attribute or CSS url can be resolved.
export function referenceKind(hit: Hit, target: string) {
  const origin = "https://draft.invalid/";
  const base = origin + hit.path.split("/").map(encodeURIComponent).join("/");
  let other = false;
  const name = target.slice(target.lastIndexOf("/") + 1);
  for (const m of hit.excerpt.matchAll(
    /(?:\b(?:src|href|poster)\s*=\s*|\burl\(\s*)(?:"([^"]+)"|'([^']+)'|([^\s"')>]+))/gi,
  )) {
    try {
      const url = new URL(m[1] ?? m[2] ?? m[3] ?? "", base);
      const asset = decodeURIComponent(url.pathname.slice(1));
      if (url.origin === new URL(origin).origin && asset === target) return "Reference";
      if (asset.endsWith(`/${name}`) || asset === name) other = true;
    } catch {
      /* Treat partial URLs as text. */
    }
  }
  return other ? null : "Text match";
}
export function ImageInspector({
  id,
  file,
  live,
  refreshLive,
  revision,
  openFile,
  replace,
  canReplace,
  standalone = false,
}: {
  id: string;
  file: DraftFile;
  live?: DraftFile;
  refreshLive?: () => Promise<void>;
  revision: number;
  openFile: (path: string, line?: number) => void;
  replace: (file: File) => void;
  canReplace: boolean;
  standalone?: boolean;
}) {
  const ref = useRef<HTMLImageElement>(null),
    frozen = useRef<HTMLCanvasElement>(null);

  const [editing, setEditing] = useState(false);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  const [background, setBackground] = useState<keyof typeof backgrounds>("Grid");
  const [zoom, setZoom] = useState(0);
  const [comparedHash, setComparedHash] = useState<string>();
  const [wipe, setWipe] = useState(50);
  const [canvasVisible, setCanvasVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const [liveError, setLiveError] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState<File>();
  const [dropError, setDropError] = useState("");
  const pan = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined);
  const src = draftAssetUrl(id, file, 0),
    kind = fileLabel(file);
  const changed = !!live?.hash && live.hash !== file.hash;
  const budget = (kind === "SVG" ? 2 : kind === "GIF" ? 12 : 24) * 1024 * 1024;
  const show = changed && comparedHash === live.hash && live.size <= budget;
  if (file.size > budget)
    return (
      <div className="p-4 text-sm">
        This {kind} is {formatBytes(file.size)}. Inline previews are limited to{" "}
        {formatBytes(budget)}. Download the original to view it.
      </div>
    );
  const pixels =
    dimensions && zoom
      ? { width: dimensions.width * zoom, height: dimensions.height * zoom }
      : null;
  const style: CSSProperties = pixels ?? { width: "100%", height: "100%" };
  const frame = "absolute inset-0 h-full w-full max-w-none select-none object-contain";
  function accept(incoming: File[]) {
    setPending(undefined);
    const target = incoming[0];
    const ext = (path: string) => fileLabel({ path }).replace(/^JPEG$/, "JPG");
    if (!target || incoming.length !== 1 || ext(target.name) !== ext(file.path)) {
      setDropError(`Drop one ${kind} file to replace this image.`);
      return;
    }
    setPending(target);
    setDropError("");
  }
  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-auto text-left">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border p-2 text-sm">
        <select
          aria-label="Image zoom"
          className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs"
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
        >
          <option value="0">Fit</option>
          {zooms.map((z) => (
            <option key={z} value={z}>
              {z * 100}%
            </option>
          ))}
        </select>
        <fieldset aria-label="Image background" className="mx-1 flex">
          {(Object.keys(backgrounds) as (keyof typeof backgrounds)[]).map((name) => (
            <button
              type="button"
              className="grid h-9 w-8 place-items-center rounded-md hover:bg-surface-hover"
              key={name}
              title={`${name} background`}
              aria-label={`${name} background`}
              aria-pressed={background === name}
              onClick={() => setBackground(name)}
            >
              <span
                className={`size-5 rounded border border-border-strong ${background === name ? "ring-2 ring-accent ring-offset-2 ring-offset-surface" : ""}`}
                style={backgrounds[name]}
              />
            </button>
          ))}
        </fieldset>
        {changed && live.size > budget ? (
          <span className="text-xs text-muted">Live image too large to compare</span>
        ) : (
          changed && (
            <Button
              size="sm"
              variant="secondary"
              aria-pressed={show}
              onClick={() => {
                setComparedHash(show ? undefined : live.hash);
                setLiveError(false);
              }}
            >
              {show ? "Close comparison" : "Compare live"}
            </Button>
          )
        )}
        {kind === "GIF" && dimensions && (
          <GifFrames
            image={ref}
            canvas={frozen}
            src={src}
            bytes={file.size}
            canvasVisible={canvasVisible}
            setCanvasVisible={setCanvasVisible}
          />
        )}
        {canReplace &&
          file.hash &&
          dimensions &&
          /\.(?:jpe?g|webp|png|avif)$/i.test(file.path) &&
          dimensions.width * dimensions.height <= 16_000_000 && (
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              Edit image
            </Button>
          )}
        {editing && ref.current && (
          <ImageCopy
            id={id}
            file={file}
            image={ref.current}
            close={() => setEditing(false)}
            saved={openFile}
            standalone={standalone}
          />
        )}
        <span className="ml-auto pr-2 text-xs tabular-nums text-muted">
          {dimensions && `${dimensions.width} × ${dimensions.height} · `}
          {kind} · {formatBytes(file.size)}
        </span>
      </div>
      {show && (
        <div className="flex items-center gap-3 border-b border-border px-3 py-2 text-xs">
          {liveError ? (
            <p role="status">
              Live version changed or unavailable. Refresh before comparing.{" "}
              {refreshLive && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void refreshLive().then(() => setLiveError(false))}
                >
                  Refresh live
                </Button>
              )}
            </p>
          ) : (
            <>
              Live
              <input
                className="min-w-0 flex-1 accent-accent"
                type="range"
                min="0"
                max="100"
                value={wipe}
                onChange={(e) => setWipe(Number(e.target.value))}
                aria-label="Live and draft divider"
              />
              Draft
            </>
          )}
        </div>
      )}
      {pending && (
        <div className="flex flex-wrap items-center gap-2 p-2 text-sm">
          <p className="break-all">Replace the draft image with {pending.name}?</p>
          <Button size="sm" variant="secondary" onClick={() => setPending(undefined)}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={!canReplace}
            onClick={() => {
              replace(pending);
              setPending(undefined);
            }}
          >
            Replace draft image
          </Button>
        </div>
      )}
      {dropError && (
        <p role="status" className="p-2 text-sm text-danger">
          {dropError}
        </p>
      )}
      {failed ? (
        <p className="p-4 text-sm">Couldn’t load the image. Try downloading the original.</p>
      ) : (
        <section
          aria-label="Image preview"
          tabIndex={zoom ? 0 : undefined}
          style={{
            ...backgrounds[background],
            cursor: zoom ? "grab" : "default",
            touchAction: zoom ? "none" : "auto",
          }}
          className={`relative min-h-48 flex-1 overflow-auto overscroll-contain ${dragging ? "ring-2 ring-inset ring-accent" : ""}`}
          onPointerDown={(e) => {
            if (!zoom || e.button !== 0) return;
            const box = e.currentTarget;
            pan.current = { x: e.clientX, y: e.clientY, left: box.scrollLeft, top: box.scrollTop };
            box.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const origin = pan.current;
            if (!origin) return;
            e.currentTarget.scrollTo(
              origin.left + origin.x - e.clientX,
              origin.top + origin.y - e.clientY,
            );
          }}
          onLostPointerCapture={() => {
            pan.current = undefined;
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = canReplace ? "copy" : "none";
            setDragging(canReplace);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (canReplace) accept([...e.dataTransfer.files]);
          }}
        >
          <div className="flex h-full min-h-full w-full min-w-full">
            <div className="pointer-events-none relative m-auto shrink-0" style={style}>
              {show && !liveError && (
                <img
                  alt="Live version"
                  src={`/api/canvases/${id}/published-image?path=${encodeURIComponent(file.path)}&hash=${encodeURIComponent(live?.hash ?? "")}`}
                  className={frame}
                  style={{ clipPath: `inset(0 ${100 - wipe}% 0 0)` }}
                  onError={() => setLiveError(true)}
                />
              )}
              <div
                className="absolute inset-0"
                style={show && !liveError ? { clipPath: `inset(0 0 0 ${wipe}%)` } : undefined}
              >
                <img
                  ref={ref}
                  src={src}
                  alt={file.path}
                  className={frame}
                  style={{ visibility: canvasVisible ? "hidden" : "visible" }}
                  onLoad={(e) =>
                    setDimensions({
                      width: e.currentTarget.naturalWidth,
                      height: e.currentTarget.naturalHeight,
                    })
                  }
                  onError={() => setFailed(true)}
                />
                <canvas
                  aria-label="GIF frame"
                  className={frame}
                  ref={frozen}
                  hidden={!canvasVisible}
                />
              </div>
              {show && !liveError && (
                <span
                  className="absolute inset-y-0 w-0.5 bg-accent shadow"
                  style={{ left: `${wipe}%` }}
                />
              )}
            </div>
          </div>
        </section>
      )}
      <References key={revision} id={id} path={file.path} revision={revision} openFile={openFile} />
    </div>
  );
}

function References({
  id,
  path,
  revision,
  openFile,
}: {
  id: string;
  path: string;
  revision: number;
  openFile: (path: string, line?: number) => void;
}) {
  const [hits, setHits] = useState<Hit[]>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const controller = useRef<AbortController | null>(null);
  const [next, setNext] = useState<number | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function check(offset = 0) {
    controller.current?.abort();
    const run = new AbortController();
    controller.current = run;
    setBusy(true);
    setStatus("");
    try {
      const term = path.split("/").pop() ?? path;
      const forms = [...new Set([term, encodeURIComponent(term)])];
      const pages = await Promise.all(
        forms.map((query) =>
          api.searchDraft(
            id,
            { query: query.slice(0, 256), revision, offset, excludePath: path },
            run.signal,
          ),
        ),
      );
      if (run.signal.aborted) return;
      const matches = new Map<string, Hit>();
      let nextOffset: number | null = null,
        limited = false,
        failed = 0;
      for (const page of pages) {
        if (page.changed) {
          setStatus("Draft changed. Refresh files to inspect references.");
          setHits(undefined);
          setNext(null);
          return;
        }
        nextOffset = page.nextOffset;
        limited ||= page.limited;
        failed += page.failed;
        for (const hit of page.hits) {
          const kind = referenceKind(hit, path);
          if (kind) matches.set(JSON.stringify([hit.path, hit.line]), { ...hit, kind });
        }
      }
      const found = [...(offset ? (hits ?? []) : []), ...matches.values()];
      setHits(found.slice(0, 100));
      setNext(found.length < 100 ? nextOffset : null);
      setStatus(
        failed
          ? "Some files couldn’t be read."
          : limited || found.length >= 100
            ? "Limited to the first 100 matches."
            : "",
      );
    } catch {
      if (!run.signal.aborted) setStatus("Couldn’t search the draft.");
    } finally {
      if (!run.signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="shrink-0 border-t border-border text-xs text-muted">
      <div className="flex flex-wrap items-center gap-2 px-2 py-1">
        <Button
          size="sm"
          variant="ghost"
          loading={busy}
          onClick={() => {
            if (hits) {
              setHits(undefined);
              setStatus("");
              setNext(null);
            } else void check();
          }}
        >
          {hits ? "Hide references" : "Find references"}
        </Button>
        {hits && <span>{hits.length} filename matches in saved source</span>}
        {status}
        {next !== null && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void check(next)}>
            Check next files
          </Button>
        )}
      </div>
      {hits && (
        <ul className="max-h-32 divide-y divide-border overflow-auto px-3">
          {hits.map((hit) => (
            <li className="flex items-center gap-2" key={JSON.stringify([hit.path, hit.line])}>
              <button
                type="button"
                onClick={() => openFile(hit.path, hit.line)}
                className="block min-w-0 flex-1 py-2 text-left hover:text-accent"
              >
                <b className="font-medium text-fg">
                  {hit.path} · Line {hit.line}
                </b>
                <span className="block truncate font-mono">{hit.excerpt}</span>
              </button>
              <span>{hit.kind}</span>
              {/\.html?$/i.test(hit.path) && (
                <a
                  className="shrink-0 py-2 text-accent hover:underline"
                  target="_blank"
                  rel="noopener noreferrer"
                  href={`/api/canvases/${id}/preview/${hit.path.split("/").map(encodeURIComponent).join("/")}`}
                >
                  Preview page ↗
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
