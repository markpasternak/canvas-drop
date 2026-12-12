import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

export function revealSection(section: HTMLElement) {
  if (section instanceof HTMLDetailsElement) section.open = true;
  section.tabIndex = -1;
  section.focus({ preventScroll: true });
  section.scrollIntoView?.({ behavior: "instant", block: "start" });
}

/**
 * Drives a floating in-page nav's active state. Active = the last section whose
 * top has scrolled past a line just below the sticky bar — EXCEPT:
 *   - at the page bottom, the last section wins (the lower sections can never
 *     reach the line otherwise, since there's no scroll room beneath them);
 *   - a click selects its target immediately and briefly suppresses the scroll
 *     computation so the smooth-scroll can settle without the highlight flicking.
 * `select` is what the nav links call. `ready` waits for the sections to mount.
 */
export function useSectionNav(ids: readonly string[], ready: boolean) {
  const [active, setActive] = useState(ids[0] ?? "");
  const suppressUntil = useRef(0);
  useSectionDestination(ids, ready);

  useEffect(() => {
    if (!ready) return;
    const compute = () => {
      if (Date.now() < suppressUntil.current) return;
      const doc = document.documentElement;
      const scrollable = doc.scrollHeight > window.innerHeight + 4;
      // Bottom guard: reaching the end always lands on the final section.
      if (scrollable && window.scrollY + window.innerHeight >= doc.scrollHeight - 2) {
        setActive(ids[ids.length - 1] ?? "");
        return;
      }
      const line = 96; // just below the sticky top bar (h-14) + a little breathing room
      let current = ids[0] ?? "";
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= line) current = id;
      }
      setActive(current);
    };
    compute();
    window.addEventListener("scroll", compute, { passive: true });
    window.addEventListener("resize", compute);
    return () => {
      window.removeEventListener("scroll", compute);
      window.removeEventListener("resize", compute);
    };
  }, [ids, ready]);

  const select = (id: string) => {
    setActive(id);
    suppressUntil.current = Date.now() + 700;
  };

  return { active, select };
}

export function useSectionDestination(ids: readonly string[], ready: boolean) {
  const fragment = useRouterState({ select: (state) => state.location.hash });
  const destination = ready && ids.includes(fragment) ? fragment : "";
  const visited = useRef("");

  // The router may try to scroll before the lazy tab or its data has arrived.
  // Reveal known sections after mount. Keep the target in place while the
  // roster above it resolves, stopping as soon as the user takes over.
  useEffect(() => {
    if (visited.current !== fragment) visited.current = "";
    if (!destination || visited.current === destination) return;
    const section = document.getElementById(destination);
    if (!section) return;
    const parent = section.parentElement;
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (document.activeElement === section)
              section.scrollIntoView?.({ behavior: "instant", block: "start" });
          });
    const frame = requestAnimationFrame(() => {
      visited.current = destination;
      revealSection(section);
      if (parent) observer?.observe(parent);
    });
    const stop = () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
    const events = ["pointerdown", "wheel", "keydown", "touchstart"];
    for (const event of events) window.addEventListener(event, stop, { once: true, passive: true });
    return () => {
      stop();
      for (const event of events) window.removeEventListener(event, stop);
    };
  }, [destination, fragment]);
}
