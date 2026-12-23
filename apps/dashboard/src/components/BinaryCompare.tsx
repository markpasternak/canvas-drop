import { useState } from "react";
import type { zipDirectory } from "../lib/asset-preview.js";
import { formatBytes } from "../lib/format.js";
import { useBinary } from "./BinaryAsset.js";
import type { CompareProps } from "./CompareWorkspace.js";
import PdfCompare from "./PdfCompare.js";
import { usePinnedPreview, VisualPair } from "./VisualPair.js";

type Zip = ReturnType<typeof zipDirectory>;
type Labels = { left: string; right: string };
function ZipPair({ a, b, left, right }: Labels & { a: Zip; b: Zip }) {
  const map = (z: Zip) => new Map(z.entries.map((e) => [e.path, e]));
  const x = map(a),
    y = map(b);
  if (x.size !== a.count || y.size !== b.count)
    return (
      <p>Directory comparison requires at most 1,000 entries and unique names. See File details.</p>
    );
  const changes = Array.from(new Set([...x.keys(), ...y.keys()])).filter((path) => {
    const l = x.get(path),
      r = y.get(path);
    return (
      !l ||
      !r ||
      l.crc !== r.crc ||
      l.size !== r.size ||
      l.packed !== r.packed ||
      l.encrypted !== r.encrypted
    );
  });
  const entry = (item?: Zip["entries"][number]) =>
    item ? (
      <span>
        {formatBytes(item.size)} · {formatBytes(item.packed)} packed ·{" "}
        {item.crc.toString(16).padStart(8, "0")}
        {item.encrypted ? " · encrypted" : ""}
      </span>
    ) : (
      "Absent"
    );
  return (
    <div className="space-y-3 text-sm">
      <p>
        {changes.length} directory changes · {a.count} → {b.count} entries
      </p>
      <p className="text-xs text-muted">
        Compares names, sizes, CRC and encryption flags. Files stay compressed. Matching metadata
        cannot prove identical contents.
      </p>
      {!!changes.length && (
        <table className="w-full table-fixed text-left text-xs [overflow-wrap:anywhere]">
          <thead>
            <tr>
              <th className="p-2">Entry</th>
              <th>{left}</th>
              <th>{right}</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((path) => (
              <tr className="border-t border-border align-top" key={path}>
                <th className="p-2 font-normal">
                  <span className="block font-medium">
                    {!x.has(path) ? "Added" : !y.has(path) ? "Removed" : "Changed"}
                  </span>
                  <code>{path}</code>
                </th>
                <td className="p-2">{entry(x.get(path))}</td>
                <td className="p-2">{entry(y.get(path))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
function FontPair({ a, b, left, right }: Labels & { a: FontFace; b: FontFace }) {
  const [sample, setSample] = useState("Hamburgefontsiv\nAa Bb Cc · 0123456789\nÅ Ä Ö å ä ö");
  const [size, setSize] = useState(36);
  const preview = (font: FontFace) => (
    <p
      className="min-h-48 p-4 leading-snug whitespace-pre-wrap [overflow-wrap:anywhere]"
      style={{ fontSize: size, fontFamily: font.family }}
    >
      {sample}
    </p>
  );
  return (
    <div className="space-y-3">
      <textarea
        aria-label="Shared font sample"
        maxLength={1024}
        rows={3}
        className="w-full rounded-md border border-border bg-surface p-3 text-sm"
        value={sample}
        onChange={(e) => setSample(e.target.value)}
      />
      <VisualPair
        {...{ left, right }}
        first={preview(a)}
        second={preview(b)}
        tools={
          <label className="flex items-center gap-2 text-sm">
            <input
              aria-label="Sample size"
              type="range"
              min="12"
              max="120"
              value={size}
              onChange={(e) => setSize(e.target.valueAsNumber)}
            />
            {size} px
          </label>
        }
      />
    </div>
  );
}
export default function BinaryCompare({
  id,
  selected: { before, after },
  left,
  right,
}: CompareProps) {
  const x = usePinnedPreview(id, left, before?.path, "document"),
    y = usePinnedPreview(id, right, after?.path, "document");
  const one = useBinary({ src: x.data ?? "", path: before?.path ?? "", size: before?.size ?? 0 });
  const two = useBinary({ src: y.data ?? "", path: after?.path ?? "", size: after?.size ?? 0 });
  const a = one.result,
    b = two.result;
  if (x.isError || y.isError)
    return (
      <p role="alert">This revision is unavailable. Check your access and the selected files.</p>
    );
  if (one.error || two.error || !a || !b)
    return <p role="status">{one.error || two.error || "Opening both files…"}</p>;
  const labels = { left: left.label, right: right.label };
  if ("pdf" in a && "pdf" in b) return <PdfCompare {...labels} a={a.pdf} b={b.pdf} />;
  if ("font" in a && "font" in b) return <FontPair {...labels} a={a.font} b={b.font} />;
  if ("zip" in a && "zip" in b) return <ZipPair {...labels} a={a.zip} b={b.zip} />;
  return <p>These formats cannot be compared together.</p>;
}
