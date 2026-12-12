import { useState } from "react";
import type { DraftFile } from "../lib/api.js";
import { draftAssetUrl, fileLabel, isImage } from "../lib/file-kind.js";
import { Button } from "./Button.js";

export function imageFile(f: DraftFile) {
  return isImage(f) || fileLabel(f) === "SVG";
}
export function Gallery({
  id,
  files,
  selected,
  pick,
}: {
  id: string;
  files: DraftFile[];
  selected: string | null;
  pick: (path: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(24);
  const shown = files.filter(
    (f) => imageFile(f) && f.path.toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <div className="space-y-2 pb-3">
      <input
        aria-label="Filter images"
        type="search"
        className="w-full rounded-md border border-border px-2 py-1.5 text-sm"
        placeholder="Find images"
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value);
          setLimit(24);
        }}
      />
      {shown.length === 0 && <p className="text-sm text-muted">No images match.</p>}
      <ul
        aria-label="Draft images"
        className="grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-1"
      >
        {shown.slice(0, limit).map((f) => (
          <li key={f.path} className="min-w-0">
            <button
              type="button"
              className="block w-full rounded-md p-1 hover:bg-surface-hover aria-current:bg-accent-subtle aria-current:text-accent"
              aria-current={f.path === selected ? "true" : undefined}
              aria-label={f.path}
              title={f.path}
              onClick={() => pick(f.path)}
            >
              <span className="grid aspect-square place-items-center overflow-hidden rounded-sm bg-surface-sunken text-xs">
                {f.size > (fileLabel(f) === "SVG" ? 2 : 4) * 1024 * 1024 ||
                fileLabel(f) === "GIF" ? (
                  fileLabel(f)
                ) : (
                  <img
                    src={draftAssetUrl(id, f, 0)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-contain"
                  />
                )}
              </span>
              <span className="block truncate py-1 text-[11px]">
                {f.path.slice(f.path.lastIndexOf("/") + 1)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length > limit && (
        <Button size="sm" variant="ghost" onClick={() => setLimit((n) => n + 24)}>
          More images
        </Button>
      )}
    </div>
  );
}
