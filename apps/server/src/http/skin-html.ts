import { type SkinName, skinOverridesCss } from "@canvas-drop/shared";

/** Stamp the resolved skin even for an explicit Editorial selection. */
export function skinnedHtmlTag(skin: SkinName, attrs = ""): string {
  const extra = attrs ? ` ${attrs}` : "";
  return `<html lang="en"${extra} data-skin="${skin}">`;
}

/**
 * The `[data-skin]` token-override CSS block, ready to drop inside a surface's
 * inlined `<style>`. Wraps the canonical {@link skinOverridesCss} so every surface
 * emits the SAME accent-family + display-bundle overrides from one source.
 *
 * `darkToggle` adds the manual `[data-theme="dark"]` skin selectors — pass it for
 * surfaces that expose a theme toggle so a stored dark choice keeps the
 * skin accents; leave it off for OS-only surfaces.
 */
export function skinStyleCss(opts: { darkToggle?: boolean } = {}): string {
  return `/* Design-skin overrides (expression layer): selected by <html data-skin>. */
${skinOverridesCss(opts)}`;
}
