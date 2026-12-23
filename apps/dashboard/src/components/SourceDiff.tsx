import { syntaxHighlighting } from "@codemirror/language";
import {
  getChunks,
  goToNextChunk,
  goToPreviousChunk,
  MergeView,
  unifiedMergeView,
} from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { useEffect, useMemo, useRef, useState } from "react";
import { changedLines } from "../lib/history-diff.js";
import { useMediaQuery } from "../lib/use-media-query.js";
import { Button } from "./Button.js";
import { cdHighlightStyle, languageFor } from "./CodeEditor.js";
import { SegmentedControl } from "./SegmentedControl.js";

export default function SourceDiff({
  path,
  before,
  after,
  left,
  right,
}: {
  path: string;
  before: string;
  after: string;
  left: string;
  right: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const wide = useMediaQuery("(min-width: 64rem)");
  const [layout, setLayout] = useState<"inline" | "split">(wide ? "split" : "inline");
  const [ignore, setIgnore] = useState(false);
  const [fold, setFold] = useState(true);
  const [count, setCount] = useState(0);
  const normal = (v: string) =>
    ignore
      ? v
          .split("\n")
          .map((line) => line.trim())
          .join("\n")
      : v;
  const a = normal(before),
    b = normal(after);
  const changes = useMemo(() => changedLines(a, b), [a, b]);
  useEffect(() => {
    if (!host.current) return;
    const opts = {
      diffConfig: { scanLimit: 500, timeout: 80 },
      collapseUnchanged: fold ? { margin: 3, minSize: 6 } : undefined,
    };
    function config(doc: string, label: string) {
      return {
        doc,
        extensions: [
          EditorState.readOnly.of(true),
          lineNumbers(),
          EditorView.lineWrapping,
          languageFor(path),
          syntaxHighlighting(cdHighlightStyle),
          EditorView.contentAttributes.of({ "aria-label": label, "aria-readonly": "true" }),
          keymap.of([
            { key: "Alt-ArrowDown", run: goToNextChunk },
            { key: "Alt-ArrowUp", run: goToPreviousChunk },
          ]),
          EditorView.theme({
            "&": { fontSize: "13px", color: "var(--fg)", backgroundColor: "var(--surface)" },
            ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.65" },
            ".cm-gutters": {
              color: "var(--muted)",
              backgroundColor: "var(--surface-sunken)",
              borderColor: "var(--border)",
            },
            ".cm-collapsedLines": {
              color: "var(--muted)",
              backgroundColor: "var(--surface-sunken)",
            },
          }),
        ],
      };
    }
    const base = config(b, right);
    const view =
      layout === "split"
        ? new MergeView({ ...opts, parent: host.current, a: config(a, left), b: base })
        : new EditorView({
            doc: b,
            parent: host.current,
            extensions: [
              ...base.extensions,
              unifiedMergeView({ ...opts, original: a, mergeControls: false }),
            ],
          });
    editor.current = view instanceof MergeView ? view.b : view;
    setCount(getChunks(editor.current.state)?.chunks.length ?? 0);
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [a, b, layout, fold, left, right, path]);
  function move(next: boolean) {
    if (editor.current) {
      editor.current.focus();
      (next ? goToNextChunk : goToPreviousChunk)(editor.current);
    }
  }
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-3 pb-3 text-xs">
        <h4 className="font-semibold">Changed lines</h4>
        <SegmentedControl
          aria-label="Diff layout"
          size="sm"
          value={layout}
          onChange={setLayout}
          items={[
            { value: "inline", label: "Inline" },
            { value: "split", label: "Split" },
          ]}
        />
        <label className="inline-flex items-center gap-1">
          <input type="checkbox" checked={ignore} onChange={(e) => setIgnore(e.target.checked)} />
          Ignore edge whitespace
        </label>
        <label className="inline-flex items-center gap-1">
          <input type="checkbox" checked={fold} onChange={(e) => setFold(e.target.checked)} />
          Fold unchanged
        </label>
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={!count}
            title="Alt + Up in source"
            onClick={() => move(false)}
          >
            Previous change
          </Button>
          <span>{count}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={!count}
            title="Alt + Down in source"
            onClick={() => move(true)}
          >
            Next change
          </Button>
        </div>
      </div>
      <div className="flex justify-between gap-2 pb-2 text-xs font-medium">
        <span>− {left}</span>
        <span>+ {right}</span>
      </div>
      {a === b && (
        <p role="status" className="p-2 text-sm text-muted">
          {before === after
            ? "Same text on both sides."
            : "Only leading or trailing whitespace changed."}
        </p>
      )}
      <div
        className="max-h-[60dvh] min-w-0 overflow-auto rounded-lg border border-border bg-surface [&_.cm-mergeViewEditor]:min-w-0"
        ref={host}
      />
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer">Plain text changes</summary>
        <pre className="whitespace-pre-wrap break-all p-2">
          {changes
            ? changes
                .map(
                  (l) =>
                    (l.symbol === "+" ? "Added" : "Removed") + " line " + l.number + "  " + l.value,
                )
                .join("\n")
            : "Too many lines to list. Use the source comparison above."}
        </pre>
      </details>
    </div>
  );
}
