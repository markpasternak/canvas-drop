import { useEffect, useRef, useState } from "react";
import { binaryView, previewBytes, zipDirectory } from "../lib/asset-preview.js";
import { formatBytes } from "../lib/format.js";
import { Button } from "./Button.js";

export type Pdf = import("pdfjs-dist").PDFDocumentProxy;
type Model = { font: FontFace } | { pdf: Pdf } | { zip: ReturnType<typeof zipDirectory> };
const MIB = 1024 * 1024;
export function useBinary({
  src,
  path,
  size,
  local,
}: {
  local?: Blob;
  src: string;
  path: string;
  size: number;
}) {
  const kind = binaryView(path);
  const limit = (kind === "Font" ? 4 : kind === "Document" ? 24 : 32) * MIB;
  const [result, setResult] = useState<Model>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!kind || size > limit || (!src && !local)) return;
    const controller = new AbortController();
    const { signal } = controller;
    let dispose = () => {};
    async function load() {
      const data = local ? await local.arrayBuffer() : await previewBytes(src, limit, signal);
      if (signal.aborted) return;
      if (kind === "Archive") setResult({ zip: zipDirectory(data) });
      if (kind === "Font") {
        const font = await new FontFace(
          `Specimen${crypto.randomUUID().replaceAll("-", "")}`,
          data,
        ).load();
        if (signal.aborted) return;
        document.fonts.add(font);
        dispose = () => {
          document.fonts.delete(font);
        };
        setResult({ font });
      }
      if (kind === "Document") {
        const [library, worker] = await Promise.all([
          import("pdfjs-dist"),
          import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
        ]);
        if (signal.aborted) return;
        library.GlobalWorkerOptions.workerSrc = worker.default;
        const task = library.getDocument({
          data,
          stopAtErrors: true,
          maxImageSize: 16_000_000,
          disableFontFace: true,
          useWorkerFetch: false,
          useWasm: false,
        });
        dispose = () => {
          void task.destroy().catch(() => {});
        };
        task.onPassword = () => {
          setError("This PDF needs a password. Download it to read it privately.");
          dispose();
        };
        const pdf = await task.promise;
        if (!signal.aborted) setResult({ pdf });
      }
    }
    load().catch(() => {
      if (!signal.aborted)
        setError((prev) => prev || "Couldn’t render this file. Download it to open it locally.");
    });
    return () => {
      controller.abort();
      dispose();
    };
  }, [src, kind, size, limit, local]);
  return {
    result,
    error: size > limit ? kind + " previews are limited to " + formatBytes(limit) + "." : error,
  };
}
export function BinaryAsset(props: Parameters<typeof useBinary>[0]) {
  const { result, error } = useBinary(props);
  if (error || !result)
    return (
      <p role="status" className="text-sm text-muted">
        {error || "Preparing preview…"}
      </p>
    );
  if ("pdf" in result) return <DocumentPages pdf={result.pdf} />;
  if ("font" in result) return <Specimen font={result.font} />;
  return <Directory zip={result.zip} />;
}
function DocumentPages({ pdf }: { pdf: Pdf }) {
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  useEffect(() => {
    const box = host.current;
    if (!box) return;
    const update = () => setAvailable(box.clientWidth);
    const observer = new ResizeObserver(update);
    observer.observe(box);
    update();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const box = host.current;
    if (!box || !available) return;
    const canvas = document.createElement("canvas");
    let disposed = false;
    let cancel = () => {};
    setFailed(false);
    async function render() {
      const sheet = await pdf.getPage(page);
      if (disposed || !box) return;
      const size = sheet.getViewport({ scale: 1 });
      const width = Math.max(1, Math.min(available - 24, 900)) * zoom;
      const ratio = Math.min(devicePixelRatio || 1, 2);
      const scale = Math.min(
        (width * ratio) / size.width,
        4096 / Math.max(size.width, size.height),
        Math.sqrt(8_000_000 / (size.width * size.height)),
      );
      if (!Number.isFinite(scale) || scale <= 0) throw new Error();
      const viewport = sheet.getViewport({ scale });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.width = `${width}px`;
      canvas.className = "mx-auto max-w-none shadow-sm";
      const job = sheet.render({ canvas, viewport, annotationMode: 0 });
      cancel = () => job.cancel();
      try {
        await job.promise;
        if (!disposed) box.replaceChildren(canvas);
      } finally {
        sheet.cleanup();
      }
    }
    void render().catch(() => {
      if (!disposed) setFailed(true);
    });
    return () => {
      disposed = true;
      cancel();
      canvas.remove();
      canvas.width = 0;
    };
  }, [pdf, page, zoom, available]);
  return (
    <div className="w-full space-y-2 text-sm">
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={page <= 1}
          onClick={() => setPage((p) => p - 1)}
        >
          Previous
        </Button>
        <span aria-live="polite" className="tabular-nums">
          {page} / {pdf.numPages}
        </span>
        <Button
          size="sm"
          variant="secondary"
          disabled={page >= pdf.numPages}
          onClick={() => setPage((p) => p + 1)}
        >
          Next
        </Button>
        <select
          aria-label="PDF zoom"
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          className="rounded border border-border bg-surface p-1.5"
        >
          <option value="1">Fit width</option>
          <option value="1.5">150%</option>
          <option value="2">200%</option>
        </select>
      </div>
      {failed && <p role="status">Couldn’t render this page.</p>}
      <div
        ref={host}
        role="img"
        aria-label={`PDF page ${page}`}
        className="max-h-[55dvh] w-full overflow-auto bg-surface-sunken p-2"
      />
    </div>
  );
}
function Specimen({ font }: { font: FontFace }) {
  const [text, setText] = useState("A quick walk along the waterfront");
  const [px, setPx] = useState(48);
  return (
    <div className="w-full max-w-3xl space-y-5 text-left">
      <input
        value={text}
        aria-label="Specimen text"
        maxLength={200}
        onChange={(e) => setText(e.target.value)}
        className="w-full rounded-md border border-border bg-surface p-2 text-sm"
      />
      <label className="flex items-center gap-3 text-xs">
        Size{" "}
        <input
          type="range"
          min={12}
          max={120}
          value={px}
          onChange={(e) => setPx(Number(e.target.value))}
        />
        {px} px
      </label>
      <div style={{ fontFamily: font.family }} className="break-words [overflow-wrap:anywhere]">
        <p style={{ fontSize: px }} className="mb-6 leading-tight">
          {text}
        </p>
        <p className="text-2xl">
          ABCDEFGHIJKLMNOPQRSTUVWXYZ
          <br />
          abcdefghijklmnopqrstuvwxyz
          <br />
          0123456789 !?&amp;@
        </p>
      </div>
    </div>
  );
}
function Directory({ zip }: { zip: ReturnType<typeof zipDirectory> }) {
  const [filter, setFilter] = useState("");
  return (
    <div className="w-full max-w-3xl text-left text-sm">
      <label className="flex flex-wrap items-center justify-between gap-2 py-2">
        {zip.count} entries {zip.count > 1000 && "· first 1,000 shown"}
        <input
          type="search"
          aria-label="Find archive entry"
          placeholder="Filter paths"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="rounded-md border border-border bg-surface px-2 py-1.5"
        />
      </label>
      <ul className="max-h-[48dvh] divide-y divide-border overflow-auto">
        {zip.entries
          .filter((f) => f.path.toLowerCase().includes(filter.toLowerCase()))
          .map((f, i) => (
            <li className="flex justify-between gap-3 py-2" key={JSON.stringify([f.path, i])}>
              <bdi className="break-all font-mono text-xs">{f.path}</bdi>
              <span className="shrink-0 text-xs tabular-nums text-muted">
                {f.encrypted && "Encrypted · "}
                {formatBytes(f.size)}
              </span>
            </li>
          ))}
      </ul>
    </div>
  );
}
