import { cn } from "../lib/cn.js";
import { useMediaQuery } from "../lib/use-media-query.js";
import { revealSection } from "../lib/use-section-nav.js";
import { NavDisclosure } from "./NavDisclosure.js";

export function SettingsNav({
  sections,
  active,
  onSelect,
  compactLabel,
  ariaLabel = "Settings sections",
}: {
  sections: readonly { id: string; label: string }[];
  active: string;
  onSelect: (id: string) => void;
  ariaLabel?: string;
  compactLabel?: string;
}) {
  const narrow = useMediaQuery("(width < 64rem)");
  const links = (close?: () => void) => (
    <ul className="flex flex-col gap-1">
      {sections.map((s) => (
        <li key={s.id}>
          <a
            href={`#${s.id}`}
            onClick={(e) => {
              // Scroll the section in ourselves. A bare `#hash` anchor is intercepted by the
              // router (which prevents the fragment scroll and resets to top), so the native
              // behavior is unreliable inside the SPA — drive it explicitly instead.
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              close?.();
              onSelect(s.id);
              // `instant`, not `smooth`: a smooth scrollIntoView is a no-op under some engines
              // (and reduced-motion), so a guaranteed jump beats a sometimes-silent animation.
              const section = document.getElementById(s.id);
              if (!section) return;
              revealSection(section);
              // Keep the fragment shareable without triggering a router transition
              // (and its route-focus reset). Preserve the router's history metadata.
              const url = new URL(window.location.href);
              url.hash = s.id;
              window.history.replaceState(window.history.state, "", url);
            }}
            aria-current={active === s.id ? "true" : undefined}
            className={cn(
              "flex min-h-11 items-center rounded-md px-3 py-2 lg:min-h-9 text-sm transition-colors duration-100 [transition-timing-function:var(--ease-out)]",
              active === s.id
                ? "bg-surface-sunken font-medium text-fg"
                : "text-muted hover:bg-surface-raised hover:text-fg",
            )}
          >
            {s.label}
          </a>
        </li>
      ))}
    </ul>
  );
  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        "min-w-0 lg:sticky lg:top-20 lg:self-start",
        compactLabel
          ? "max-lg:justify-self-end lg:col-start-1 lg:row-span-2 lg:row-start-1"
          : "mb-4 lg:mb-0",
      )}
    >
      {narrow ? (
        <NavDisclosure
          align={compactLabel ? "end" : "start"}
          label={compactLabel ?? `Sections · ${sections.find((s) => s.id === active)?.label ?? ""}`}
        >
          {links}
        </NavDisclosure>
      ) : (
        links()
      )}
    </nav>
  );
}
