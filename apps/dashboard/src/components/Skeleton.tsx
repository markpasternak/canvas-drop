import { cn } from "../lib/cn.js";

/** A shimmer placeholder. Callers size it to match the loaded content so the
 * swap causes no layout shift (§13.4 / §14.3). */
export function Skeleton({ className, label }: { className?: string; label?: string }) {
  return (
    <div
      className={cn("max-w-full rounded-md bg-surface-sunken motion-safe:animate-pulse", className)}
      aria-hidden={label ? undefined : true}
      role={label ? "status" : undefined}
    >
      {label && <span className="sr-only">{label}</span>}
    </div>
  );
}
