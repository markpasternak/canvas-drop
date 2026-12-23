import { useEffect, useRef, useState } from "react";
import type { CompareProps } from "./CompareWorkspace.js";
import { NativeSelect } from "./NativeSelect.js";
import { usePinnedPreview, VisualPair } from "./VisualPair.js";

export function pixelChanges(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    let delta = 0;
    for (let j = i; j < i + 4; j++) delta = Math.max(delta, Math.abs((a[j] ?? 0) - (b[j] ?? 0)));
    if (delta) changed++;
    a[i] = delta ? 255 : 24;
    a[i + 1] = delta ? Math.min(230, delta * 2) : 30;
    a[i + 2] = delta ? 45 : 33;
    a[i + 3] = 255;
  }
  return changed;
}
type Size = { width: number; height: number };
function Difference({
  first,
  second,
}: {
  first: HTMLImageElement | null;
  second: HTMLImageElement | null;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [summary, setSummary] = useState("Decoding images…");
  useEffect(() => {
    if (!ref.current || !first || !second || !first.naturalWidth || !second.naturalWidth) return;
    const w = Math.max(first.naturalWidth, second.naturalWidth),
      h = Math.max(first.naturalHeight, second.naturalHeight);
    if (w * h > 8_000_000 || w > 8192 || h > 8192) {
      setSummary("Pixel comparison is limited to 8 megapixels and 8,192 px per side.");
      return;
    }
    const canvas = ref.current;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      setSummary("Pixel data unavailable.");
      return;
    }
    const read = (image: HTMLImageElement) => {
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, w, h);
    };
    try {
      const a = read(first),
        b = read(second);
      const changed = pixelChanges(a.data, b.data);
      ctx.putImageData(a, 0, 0);
      setSummary(
        `${changed.toLocaleString()} of ${(w * h).toLocaleString()} pixels differ · aligned at top left`,
      );
    } catch {
      setSummary("Pixel data unavailable. Try Split.");
    }
  }, [first, second]);
  return (
    <figure className="m-0 w-full">
      <figcaption role="status" className="p-2 text-center text-xs">
        {summary}
      </figcaption>
      <canvas
        className="mx-auto max-h-[48dvh] max-w-full object-contain"
        ref={ref}
        aria-label="Pixels that differ are highlighted"
      />
    </figure>
  );
}
export default function ImageCompare({
  id,
  left,
  right,
  selected: { before, after },
}: CompareProps) {
  const a = usePinnedPreview(id, left, before?.path),
    b = usePinnedPreview(id, right, after?.path);
  const [zoom, setZoom] = useState("1");
  const [images, setImages] = useState<Record<string, HTMLImageElement>>({});
  const [broken, setBroken] = useState(false);
  const [center, setCenter] = useState([50, 50]);
  if (a.isError || b.isError || broken)
    return <p role="alert">Couldn’t open both images. Check access and the selected files.</p>;
  if (!a.data || !b.data) return <p role="status">Opening images…</p>;
  const one = images[a.data] ?? null,
    two = images[b.data] ?? null;
  const dimensions = (img: Size | null) => (img ? ` · ${img.width} × ${img.height}` : "");
  const render = (url: string, label: string) => (
    <div className="grid h-[55dvh] min-w-0 place-items-center overflow-hidden bg-surface-sunken">
      <img
        src={url}
        alt={label}
        onLoad={(e) => {
          const el = e.currentTarget;
          setImages((old) => ({ ...old, [url]: el }));
        }}
        onError={() => setBroken(true)}
        className="h-full min-h-0 w-full object-contain"
        style={{ transform: `scale(${zoom})`, transformOrigin: `${center[0]}% ${center[1]}%` }}
      />
    </div>
  );
  const size = (img: HTMLImageElement | null) =>
    img ? dimensions({ width: img.naturalWidth, height: img.naturalHeight }) : "";
  const gif = /\.gif$/i.test(before?.path ?? "") || /\.gif$/i.test(after?.path ?? "");
  return (
    <>
      <VisualPair
        left={left.label + size(one)}
        right={right.label + size(two)}
        first={render(a.data, left.label)}
        second={render(b.data, right.label)}
        tools={
          <NativeSelect
            aria-label="Linked zoom"
            controlSize="sm"
            wrapperClassName="w-auto"
            value={zoom}
            onChange={(e) => setZoom(e.target.value)}
          >
            {[1, 2, 4, 8].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? "Fit" : n + "×"}
              </option>
            ))}
          </NativeSelect>
        }
        difference={!gif && one && two ? <Difference first={one} second={two} /> : undefined}
      />
      {zoom !== "1" && (
        <div className="mt-2 flex flex-wrap gap-4 text-xs">
          {["Horizontal", "Vertical"].map((axis, i) => (
            <label key={axis} className="inline-flex items-center gap-2">
              {axis}
              <input
                type="range"
                min="0"
                max="100"
                value={center[i]}
                onChange={(e) =>
                  setCenter(center.map((v, k) => (k === i ? e.target.valueAsNumber : v)))
                }
              />
            </label>
          ))}
        </div>
      )}
      {gif && (
        <p className="py-2 text-xs text-muted">
          Animated images play independently. Pixel comparison is off.
        </p>
      )}
    </>
  );
}
