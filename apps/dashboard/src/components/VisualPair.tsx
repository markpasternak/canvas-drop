import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api } from "../lib/api.js";
import { useMediaQuery } from "../lib/use-media-query.js";
import type { Side } from "./CompareWorkspace.js";
import { SegmentedControl } from "./SegmentedControl.js";

export function usePinnedPreview(
  id: string,
  v: Side,
  path?: string,
  kind: "media" | "document" = "media",
) {
  return useQuery({
    queryKey: ["comparison-preview", id, v.number, v.versionId, path ?? null, kind],
    queryFn: async ({ signal }) => {
      const info = await api.versionPreview(id, v.number, v.versionId, path, signal);
      if (
        info.versionId !== v.versionId ||
        info.path !== (path ?? v.entry.path) ||
        info.kind !== (path ? kind : "site")
      )
        throw Error("Preview changed");
      return info.src;
    },
    retry: false,
    gcTime: 0,
    refetchInterval: path ? false : 10 * 60 * 1000,
  });
}

type Mode = "split" | "swipe" | "overlay" | "difference";
export function VisualPair({
  left,
  right,
  first,
  second,
  difference,
  tools,
  contentWidth = 100,
  lock = false,
}: {
  left: string;
  right: string;
  first: ReactNode;
  second: ReactNode;
  difference?: ReactNode;
  tools?: ReactNode;
  contentWidth?: number;
  lock?: boolean;
}) {
  const small = useMediaQuery("(max-width: 46rem)");
  const [mode, setMode] = useState<Mode>(small ? "swipe" : "split");
  const [amount, setAmount] = useState(50);
  const split = mode === "split";
  const showDiff = mode === "difference" && difference;
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          aria-label="Visual comparison"
          size="sm"
          className="max-w-full flex-wrap"
          value={mode}
          onChange={setMode}
          items={[
            { value: "split", label: "Split" },
            { value: "swipe", label: "Swipe" },
            { value: "overlay", label: "Overlay" },
            ...(difference ? [{ value: "difference" as const, label: "Difference" }] : []),
          ]}
        />
        {tools}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
        <span>{left}</span>
        {!split && !showDiff && (
          <label className="flex flex-1 items-center justify-center gap-2">
            <span className="sr-only">
              {mode === "swipe" ? "Reveal first version" : "First version opacity"}
            </span>
            <input
              aria-label={mode === "swipe" ? "Reveal first version" : "First version opacity"}
              type="range"
              min={0}
              max={100}
              value={amount}
              className="min-w-0 max-w-64 flex-1 accent-accent"
              onChange={(e) => setAmount(e.target.valueAsNumber)}
            />
            <span className="tabular-nums">{amount}%</span>
          </label>
        )}
        <span>{right}</span>
      </div>
      <div className="max-h-[70dvh] overflow-auto">
        <div
          style={{ width: contentWidth + "%" }}
          className={`relative isolate grid overflow-hidden rounded-xl border border-border bg-surface-sunken ${split ? "grid-cols-2 gap-px" : "grid-cols-1"}`}
        >
          <div
            className="relative col-start-1 row-start-1 min-w-0 bg-surface"
            style={{
              zIndex: 1,
              visibility: showDiff ? "hidden" : undefined,
              clipPath: mode === "swipe" ? `inset(0 ${100 - amount}% 0 0)` : undefined,
              opacity: mode === "overlay" ? amount / 100 : 1,
            }}
            inert={lock || !split}
          >
            {first}
          </div>
          <div
            className="row-start-1 min-w-0 bg-surface"
            style={{ gridColumnStart: split ? 2 : 1, visibility: showDiff ? "hidden" : undefined }}
            inert={lock || !split}
          >
            {second}
          </div>
          {mode === "swipe" && (
            <>
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-surface shadow-lg"
                style={{ left: `${amount}%` }}
              >
                <span className="absolute top-1/2 left-1/2 grid size-8 -translate-1/2 place-items-center rounded-full border border-border bg-surface text-lg text-fg shadow-md">
                  ↔
                </span>
              </span>
              <input
                type="range"
                aria-label="Drag comparison divider"
                value={amount}
                min={0}
                max={100}
                onChange={(e) => setAmount(e.target.valueAsNumber)}
                className="absolute inset-0 z-20 h-full w-full cursor-ew-resize touch-pan-y opacity-0 focus-visible:opacity-70"
              />
            </>
          )}
          {showDiff && (
            <div className="absolute inset-0 z-10 grid place-items-center overflow-auto bg-surface-sunken">
              {difference}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
