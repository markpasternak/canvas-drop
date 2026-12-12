import { CaretDown } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "../lib/cn.js";

/** A disclosure of normal links. Keep Tab order and modified clicks native.
 * The link owner handles navigation, including dirty-form guards. */
export function NavDisclosure({
  label,
  align = "end",
  children,
}: {
  label: string;
  align?: "start" | "end";
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (e: Event) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);
  return (
    <div ref={root} className="relative w-fit max-w-full">
      <button
        ref={trigger}
        type="button"
        className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-md text-sm font-medium text-accent hover:underline"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        {label}
        <CaretDown size={13} weight="bold" aria-hidden />
      </button>
      <div
        id={panelId}
        hidden={!open}
        className={cn(
          "absolute top-full z-30 mt-1 max-h-[60dvh] w-max min-w-44 max-w-[calc(100vw-3rem)] overflow-auto rounded-lg border border-border bg-surface-raised p-1 shadow-[var(--shadow-popover)]",
          align === "end" ? "right-0" : "left-0",
        )}
      >
        {children(() => {
          setOpen(false);
          trigger.current?.focus({ preventScroll: true });
        })}
      </div>
    </div>
  );
}
