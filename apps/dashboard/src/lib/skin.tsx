import { useLayoutEffect, useSyncExternalStore } from "react";
import type { DesignSkin } from "./api.js";
import { useMe } from "./queries.js";

/** localStorage key the pre-paint dashboard bootstrap reads to avoid a skin flash. */
const KEY = "canvas-drop-skin";
const SKINS: readonly DesignSkin[] = ["canvas", "editorial", "studio", "workshop", "index"];

/** Cache all choices, including an explicit Editorial selection. */
function applySkin(skin: DesignSkin) {
  document.documentElement.dataset.skin = skin;
  // A real selection must outlive a preview even in a storage-disabled browser.
  document.documentElement.dataset.savedSkin = skin;
  try {
    localStorage.setItem(KEY, skin);
  } catch {
    // The live preference still works without storage.
  }
}

/** Is `v` one of the known skins? (Browser-side mirror; see DesignSkin in api.ts.) */
export function isDesignSkin(v: string): v is DesignSkin {
  return (SKINS as readonly string[]).includes(v);
}

/** Preview a skin live across the whole app WITHOUT persisting it (attribute only).
 *  Used by the admin picker so an admin sees the real thing before committing — a
 *  reload (or {@link restoreSkinFromCache}) reverts it since storage is untouched. */
export function previewSkin(skin: string) {
  const el = document.documentElement;
  if (isDesignSkin(skin)) el.setAttribute("data-skin", skin);
}

/** Commit a previewed skin (attribute + cache) — call after the admin Save succeeds so
 *  the choice sticks immediately, before /api/me refetches. */
export function commitSkin(skin: string) {
  if (isDesignSkin(skin)) applySkin(skin);
}

/** Revert a live preview to the cached real skin (e.g. when the admin leaves without
 *  saving). Reads the persisted value the pre-paint bootstrap also uses. */
export function restoreSkinFromCache() {
  const root = document.documentElement;
  const saved = root.dataset.savedSkin;
  if (saved && isDesignSkin(saved)) {
    previewSkin(saved);
    return;
  }
  let cached: string | null = null;
  try {
    cached = localStorage.getItem(KEY);
  } catch {
    /* private mode */
  }
  previewSkin(cached && isDesignSkin(cached) ? cached : "canvas");
}

/**
 * Applies the instance's design skin (the expression layer) to `<html data-skin>`.
 * The skin is instance-wide config delivered on `/api/me` (admin-set, NOT a per-user
 * preference — that axis is light/dark). Caching it in localStorage lets the
 * pre-paint dashboard bootstrap set the attribute before first paint on reload, so
 * the app never flashes the default before resolving the configured skin. Renders nothing.
 */
export function SkinSync() {
  const skin = useMe().data?.designSkin;
  useLayoutEffect(() => {
    if (skin && SKINS.includes(skin)) applySkin(skin);
  }, [skin]);
  return null;
}

/** The admin picker can change navigation before the next /me request. Watch
 * the same attribute as CSS and keep the routed page mounted across previews. */
function watchSkin(refresh: () => void) {
  const observer = new MutationObserver(refresh);
  observer.observe(document.documentElement, { attributeFilter: ["data-skin"] });
  return () => observer.disconnect();
}
export function useIndexLayout() {
  return useSyncExternalStore(watchSkin, () => document.documentElement.dataset.skin === "index");
}
