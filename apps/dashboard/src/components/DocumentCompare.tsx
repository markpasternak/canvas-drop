import { useMemo, useState } from "react";
import {
  jsonChanges,
  tableChanges,
} from "../../../../packages/shared/src/canvas/structured-review.js";
import { textView } from "../lib/asset-preview.js";
import { changedLines } from "../lib/history-diff.js";
import { Button } from "./Button.js";
import { NativeSelect } from "./NativeSelect.js";
import { SegmentedControl } from "./SegmentedControl.js";
import SourceDiff from "./SourceDiff.js";
import { markdown } from "./TextAsset.js";
import { VisualPair } from "./VisualPair.js";

type Pair = {
  rowKey?: string;
  onKey?: (key: string) => void;
  path: string;
  before: string;
  after: string;
  left: string;
  right: string;
};
const muted = "text-muted italic";
function show(value?: string) {
  return value === undefined ? (
    <span className={muted}>Absent</span>
  ) : value === "" ? (
    <span className={muted}>Empty</span>
  ) : (
    value
  );
}
function Fields({ before, after, left, right, path, rowKey: key, onKey }: Pair) {
  const [max, setMax] = useState(100);
  const json = textView(path) === "Tree";
  const data = useMemo(() => {
    try {
      return json ? jsonChanges(before, after) : tableChanges(path, before, after, key);
    } catch {
      return null;
    }
  }, [json, path, before, after, key]);
  if (!data)
    return (
      <p role="status">
        {json
          ? "Couldn’t read this JSON safely."
          : "Use unique headings, consistent row lengths and closed quotes."}{" "}
        Open Source to compare the original files.
        {key !== undefined && (
          <Button size="sm" variant="secondary" onClick={() => onKey?.("")}>
            Match by position
          </Button>
        )}
      </p>
    );
  const tab = data.kind === "table" ? data : null;
  const edits = data.changes;
  return (
    <div className="space-y-3 text-sm">
      {tab && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex max-w-full items-center gap-2">
              Match rows by
              <NativeSelect
                aria-label="Match rows by"
                wrapperClassName="w-auto max-w-52"
                controlSize="sm"
                value={tab.key}
                onChange={(e) => {
                  onKey?.(e.target.value);
                  setMax(100);
                }}
              >
                <option value="">Position</option>
                {tab.keys.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <span>
              {tab.added} rows added · {tab.removed} removed · {tab.updated} updated
            </span>
          </div>
          {!tab.key && (
            <p className="text-muted">
              Matching by row number. Only unique columns without blanks can identify rows.
            </p>
          )}
          <div className="break-all">
            {!!tab.addedColumns.length && <p>New columns · {tab.addedColumns.join(", ")}</p>}
            {!!tab.removedColumns.length && (
              <p>Removed columns · {tab.removedColumns.join(", ")}</p>
            )}
          </div>
        </>
      )}
      {data.partial && (
        <p role="status" className="font-medium">
          Partial comparison.{" "}
          {tab
            ? "Limited to the first 200 data rows, 48 columns and 2,048 characters per cell."
            : "Reached the JSON depth, path or change limit."}{" "}
          Check Source for all changes.
        </p>
      )}
      {edits.length === 0 ? (
        <p>
          No {tab ? "cell" : "value"} changes found in the compared data. Source includes ordering
          and formatting.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted">
            {edits.length} changed {tab ? "cells" : "paths"} ·{" "}
            {tab ? "Row and column" : "Object keys and array positions"}
          </p>
          <div className="overflow-auto rounded-lg border border-border">
            <table className="w-full table-fixed text-left text-xs [overflow-wrap:anywhere]">
              <thead className="bg-surface-sunken">
                <tr>
                  <th className="p-2">{tab ? tab.key || "Row" : "JSON path"}</th>
                  {tab && <th className="p-2">Column</th>}
                  <th className="p-2">{left}</th>
                  <th className="p-2">{right}</th>
                </tr>
              </thead>
              <tbody>
                {edits.slice(0, max).map((e) => (
                  <tr
                    key={JSON.stringify([e.path, e.row, e.column])}
                    className="border-t border-border align-top font-mono whitespace-pre-wrap"
                  >
                    <th className="p-2 font-medium">{e.row ?? e.path}</th>
                    {tab && <td className="p-2">{e.column}</td>}
                    <td className="bg-red-500/10 p-2">{show(e.before)}</td>
                    <td className="bg-emerald-500/10 p-2">{show(e.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {edits.length > max && (
            <Button size="sm" variant="secondary" onClick={() => setMax(max + 100)}>
              Show more changes
            </Button>
          )}
        </>
      )}
    </div>
  );
}
function Reading({ before, after, left, right }: Pair) {
  const lines = changedLines(before, after);
  return (
    <>
      <p className="mb-2 text-xs text-muted">
        {lines
          ? "Tinted blocks contain removed or added lines."
          : "This edit is too large to highlight. Both documents are shown."}{" "}
        Links and images are inactive.
      </p>
      <div className="grid gap-3 lg:grid-cols-2">
        {[before, after].map((text, i) => (
          <section className="min-w-0 rounded-lg border border-border" key={i ? right : left}>
            <h4 className="border-b border-border p-3 text-xs font-medium">{i ? right : left}</h4>
            {markdown(text, {
              lines: new Set(
                lines?.filter((l) => l.symbol === (i ? "+" : "-")).map((l) => l.number),
              ),
              className: i ? "bg-emerald-500/15" : "bg-red-500/15",
            })}
          </section>
        ))}
      </div>
    </>
  );
}
function Vector({ source, label }: { source: string; label: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="p-4">Couldn’t draw this SVG. Open Source.</p>;
  return (
    <img
      alt={"SVG in " + label}
      src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(source)}
      className="h-[45dvh] w-full object-contain"
      onError={() => setFailed(true)}
    />
  );
}
export default function DocumentCompare(props: Pair) {
  const [mode, setMode] = useState<"review" | "source">("review");
  const kind = textView(props.path);
  return (
    <div className="space-y-3">
      <SegmentedControl
        aria-label="Document view"
        size="sm"
        value={mode}
        onChange={setMode}
        items={[
          { value: "review", label: kind === "Tree" ? "JSON paths" : (kind ?? "Review") },
          { value: "source", label: "Source" },
        ]}
      />
      {mode === "source" ? (
        <SourceDiff {...props} />
      ) : kind === "Image" ? (
        <VisualPair
          left={props.left}
          right={props.right}
          first={<Vector label={props.left} source={props.before} />}
          second={<Vector label={props.right} source={props.after} />}
        />
      ) : kind === "Read" ? (
        <Reading {...props} />
      ) : (
        <Fields {...props} />
      )}
    </div>
  );
}
