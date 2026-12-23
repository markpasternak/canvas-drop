import { useEffect, useRef, useState } from "react";
import type { Pdf } from "./BinaryAsset.js";
import { Button } from "./Button.js";
import { NativeSelect } from "./NativeSelect.js";
import SourceDiff from "./SourceDiff.js";
import { VisualPair } from "./VisualPair.js";

type Pair = { a: Pdf; b: Pdf; left: string; right: string };
async function draw(pdf: Pdf, n: number, width: number, signal: AbortSignal) {
  if (n > pdf.numPages) return null;
  const page = await pdf.getPage(n);
  signal.throwIfAborted();
  const size = page.getViewport({ scale: 1 });
  const bound = width < 200 ? 200 : 4096;
  const scale = Math.min(
    width / size.width,
    bound / Math.max(size.width, size.height),
    Math.sqrt(6000000 / (size.width * size.height)),
  );
  if (!Number.isFinite(scale) || scale <= 0) throw Error();
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const task = page.render({ canvas, viewport, annotationMode: 0 });
  const cancel = () => task.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await task.promise;
    signal.throwIfAborted();
    return { canvas, size: size.width + "x" + size.height };
  } finally {
    signal.removeEventListener("abort", cancel);
    page.cleanup();
  }
}
function Sheet({ pdf, n, label, zoom }: { pdf: Pdf; n: number; label: string; zoom: number }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ctl = new AbortController();
    el.textContent = "Rendering…";
    draw(pdf, n, Math.min(2600, 14 * zoom), ctl.signal)
      .then((result) => {
        if (ctl.signal.aborted) return;
        if (!result) {
          el.textContent = "No corresponding page";
          return;
        }
        result.canvas.className = "w-full";
        el.replaceChildren(result.canvas);
      })
      .catch(() => {
        if (!ctl.signal.aborted) el.textContent = "Couldn’t render this page.";
      });
    return () => {
      ctl.abort();
      el.replaceChildren();
    };
  }, [pdf, n, zoom]);
  return (
    <div
      ref={host}
      role="img"
      aria-label={label + " page " + n}
      className="min-h-32 text-center text-sm"
    />
  );
}
function Thumbnails({ a, b, select }: { a: Pdf; b: Pdf; select: (n: number) => void }) {
  const count = Math.max(a.numPages, b.numPages);
  const limit = Math.min(count, 40);
  const [message, setMessage] = useState("Checking pages…");
  const [changes, setChanges] = useState<{ n: number; src: string }[]>([]);
  useEffect(() => {
    const ctl = new AbortController();
    async function scan() {
      const results: { n: number; src: string }[] = [];
      for (let n = 1; n <= limit; n++) {
        const [x, y] = await Promise.all([
          draw(a, n, 144, ctl.signal),
          draw(b, n, 144, ctl.signal),
        ]);
        if (ctl.signal.aborted) return;
        const first = x?.canvas.toDataURL(),
          second = y?.canvas.toDataURL();
        if (first !== second || x?.size !== y?.size)
          results.push({ n, src: second ?? first ?? "" });
        setMessage("Checked " + n + " of " + limit);
        setChanges([...results]);
      }
      setMessage(
        results.length +
          " changed page previews" +
          (limit < count ? " · checked only the first 40 pages" : ""),
      );
    }
    void scan().catch(() => {
      if (!ctl.signal.aborted) setMessage("Stopped at an unreadable page. Results are partial.");
    });
    return () => ctl.abort();
  }, [a, b, limit, count]);
  return (
    <div className="space-y-2 text-xs">
      <p role="status">{message}</p>
      <p className="text-muted">
        Checks page size and small renderings by page number. Fine details can be missed.
      </p>
      <div className="flex gap-2 overflow-auto">
        {changes.map(({ n, src }) => (
          <button
            type="button"
            className="shrink-0 rounded-lg border border-border p-1 hover:border-accent"
            key={n}
            onClick={() => select(n)}
          >
            <img width={72} alt="" src={src} />
            Page {n}
          </button>
        ))}
      </div>
    </div>
  );
}
async function extract(pdf: Pdf, n: number, signal: AbortSignal) {
  if (n > pdf.numPages) return "";
  const p = await pdf.getPage(n);
  const stream = p.streamTextContent().getReader();
  const cancel = () => void stream.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  let text = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await stream.read();
      if (done) return text;
      for (const part of value.items)
        if ("str" in part) {
          text += part.str + (part.hasEOL ? "\n" : "");
          if (text.length > 100000) throw Error();
        }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}
function PageText({ a, b, left, right, n }: Pair & { n: number }) {
  const [text, setText] = useState<string[] | null>();
  useEffect(() => {
    const ctl = new AbortController();
    Promise.all([a, b].map((p) => extract(p, n, ctl.signal)))
      .then((data) => {
        if (!ctl.signal.aborted) setText(data);
      })
      .catch(() => {
        if (!ctl.signal.aborted) setText(null);
      });
    return () => ctl.abort();
  }, [a, b, n]);
  return text?.some((t) => t.trim()) ? (
    <SourceDiff
      left={left}
      right={right}
      path="page.txt"
      before={text[0] ?? ""}
      after={text[1] ?? ""}
    />
  ) : (
    <p role="status">
      {text === undefined
        ? "Extracting text…"
        : text === null
          ? "Couldn’t extract this page within the text limit."
          : "No selectable text on these pages."}
    </p>
  );
}
export default function PdfCompare(props: Pair) {
  const { a, b, left, right } = props;
  const [n, setN] = useState(1),
    [zoom, setZoom] = useState(100),
    [scan, setScan] = useState(false),
    [text, setText] = useState(false);
  const count = Math.max(a.numPages, b.numPages);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Button size="sm" variant="secondary" disabled={n <= 1} onClick={() => setN(n - 1)}>
          Previous page
        </Button>
        <label>
          Page{" "}
          <input
            type="number"
            aria-label="PDF page"
            className="w-16 rounded border border-border bg-surface p-1"
            min={1}
            max={count}
            value={n}
            onChange={(e) => {
              const v = e.target.valueAsNumber;
              if (Number.isInteger(v) && v > 0 && v <= count) setN(v);
            }}
          />{" "}
          of {count}
        </label>
        <Button size="sm" variant="secondary" disabled={n >= count} onClick={() => setN(n + 1)}>
          Next page
        </Button>
        <NativeSelect
          aria-label="PDF zoom"
          value={zoom}
          wrapperClassName="w-auto"
          controlSize="sm"
          onChange={(e) => setZoom(Number(e.target.value))}
        >
          {[100, 150, 200].map((z) => (
            <option key={z} value={z}>
              {z}%
            </option>
          ))}
        </NativeSelect>
        <Button size="sm" variant="secondary" onClick={() => setScan(!scan)}>
          {scan ? "Hide page changes" : "Find changed pages"}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setText(!text)}>
          {text ? "Show pages" : "Compare text"}
        </Button>
      </div>
      {scan && <Thumbnails a={a} b={b} select={setN} />}
      {text ? (
        <PageText {...props} key={n} n={n} />
      ) : (
        <VisualPair
          left={left + " · " + a.numPages + " pages"}
          right={right + " · " + b.numPages + " pages"}
          first={<Sheet pdf={a} n={n} zoom={zoom} label={left} />}
          second={<Sheet pdf={b} n={n} zoom={zoom} label={right} />}
          contentWidth={zoom}
        />
      )}
    </div>
  );
}
