import { useEffect, useRef, useState } from "react";
import { referencedFiles } from "../../../../packages/shared/src/canvas/check-local-references.js";
import { Button } from "./Button.js";
import type { Change, Side } from "./CompareWorkspace.js";
import { NativeSelect } from "./NativeSelect.js";
import { SitePreview } from "./SitePreview.js";
import { useSource } from "./VersionFile.js";
import { usePinnedPreview, VisualPair } from "./VisualPair.js";

function Page({
  side,
  src,
  width,
  path,
}: {
  side: Side;
  src: string;
  width: number;
  path?: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const height = width === 390 ? 760 : 800;
  useEffect(() => {
    if (!wrap.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setScale(Math.min(1, entry.contentRect.width / width));
    });
    observer.observe(wrap.current);
    return () => observer.disconnect();
  }, [width]);
  return (
    <div
      ref={wrap}
      className="relative mx-auto w-full overflow-hidden"
      style={{ height: height * scale, maxWidth: width }}
    >
      <div style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top left" }}>
        <SitePreview
          src={src}
          width={String(width)}
          history
          title={`Page in ${side.label}`}
          scripts={false}
          frameKey={side.versionId + path}
          page={path}
        />
      </div>
    </div>
  );
}

export default function PageCompare({
  id,
  left,
  right,
  files,
  choose,
}: {
  id: string;
  left: Side;
  right: Side;
  files: Change[];
  choose: (path: string) => void;
}) {
  const [reset, setReset] = useState(0);
  const [page, setPage] = useState("");
  const [width, setWidth] = useState("390");
  const a = usePinnedPreview(id, left),
    b = usePinnedPreview(id, right);
  const pages = files.filter(
    (f) => f.before?.mime.startsWith("text/html") && f.after?.mime.startsWith("text/html"),
  );
  const first = page
    ? pages.find((f) => f.path === page)?.before
    : left.files.find((f) => f.path === left.entry.path);
  const second = page
    ? pages.find((f) => f.path === page)?.after
    : right.files.find((f) => f.path === right.entry.path);
  const one = useSource(id, left, first),
    two = useSource(id, right, second);
  if (a.isError || b.isError || !first || !second || one.isError || two.isError)
    return (
      <p role="alert" className="m-auto p-4">
        This preview is unavailable. Check your access and the selected revisions.
      </p>
    );
  if (!a.data || !b.data)
    return (
      <p role="status" className="m-auto">
        Opening both pages…
      </p>
    );
  const refs = new Set([
    ...referencedFiles(
      page ? first.path : "",
      one.data ?? "",
      new Set(left.files.map((f) => f.path)),
    ),
    ...referencedFiles(
      page ? second.path : "",
      two.data ?? "",
      new Set(right.files.map((f) => f.path)),
    ),
  ]);
  const assets = files.filter(
    (f) => f.kind !== "unchanged" && (refs.has(f.path) || (!!f.before && refs.has(f.before.path))),
  );
  return (
    <div className="space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <NativeSelect
          aria-label="Compared page"
          wrapperClassName="w-auto max-w-full"
          value={page}
          controlSize="sm"
          onChange={(e) => setPage(e.target.value)}
        >
          <option value="">Home pages</option>
          {pages.map((f) => (
            <option key={f.path} value={f.path}>
              {f.path}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Both preview widths"
          wrapperClassName="w-auto"
          value={width}
          controlSize="sm"
          onChange={(e) => setWidth(e.target.value)}
        >
          <option value="390">Phone · 390 px</option>
          <option value="1280">Laptop · 1280 px</option>
        </NativeSelect>
      </div>
      <VisualPair
        tools={
          <Button size="sm" variant="secondary" onClick={() => setReset((n) => n + 1)}>
            Reset both pages
          </Button>
        }
        left={left.label}
        right={right.label}
        first={
          <Page
            key={reset}
            src={a.data}
            side={left}
            path={page ? first.path : undefined}
            width={Number(width)}
          />
        }
        second={
          <Page
            key={reset}
            src={b.data}
            side={right}
            path={page ? second.path : undefined}
            width={Number(width)}
          />
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {[...new Set([first.path, second.path])].map((path) => (
          <Button
            key={path}
            variant="secondary"
            size="sm"
            className="max-w-full"
            onClick={() => choose(path)}
          >
            <span className="truncate">Source · {path}</span>
          </Button>
        ))}
        {first.hash === second.hash && <span>Same HTML</span>}
        {assets.length > 0 && <span>Changed references</span>}
        {assets.slice(0, 20).map((f) => (
          <button
            type="button"
            className="break-all rounded-md p-1 font-mono text-accent hover:underline"
            key={f.path}
            onClick={() => choose(f.path)}
          >
            {f.path} ↗
          </button>
        ))}
        {assets.length > 20 && <span>Showing 20 of {assets.length}</span>}
      </div>
      <p className="text-xs text-muted">
        Saved files only. Scripts are off. Split lets you browse each side separately. Reference
        checks use static links in small HTML files.
      </p>
    </div>
  );
}
