import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { oklchToHex } from "./contrast.js";
import { SKIN_NAMES, SKINS, SYNTAX_ROLE_ORDER, SYNTAX_TOKENS } from "./skins.js";

const css = readFileSync(
  new URL("../../../../apps/dashboard/src/styles/tokens.css", import.meta.url),
  "utf8",
);
const editor = readFileSync(
  new URL("../../../../apps/dashboard/src/components/CodeEditor.tsx", import.meta.url),
  "utf8",
);
const rgb = (value: string) => {
  const hex = oklchToHex(value);
  return [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
};
const blend = (over: number[], under: number[], alpha: number) =>
  over.map((value, i) => value * alpha + (under[i] ?? 0) * (1 - alpha));
const luminance = (values: number[]) =>
  values
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
    .reduce((sum, value, index) => sum + value * ([0.2126, 0.7152, 0.0722][index] ?? 0), 0);
const ratio = (a: number[], b: number[]) =>
  (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

describe("syntax contrast in the editor and docs", () => {
  it("keeps CSS themes aligned with the canonical syntax palette", () => {
    for (const role of SYNTAX_ROLE_ORDER) {
      const colors = css
        .split(`--${role}: `)
        .slice(1)
        .map((part) => part.split(";")[0]);
      expect(colors, role).toEqual([
        SYNTAX_TOKENS.light[role],
        SYNTAX_TOKENS.dark[role],
        SYNTAX_TOKENS.dark[role],
      ]);
    }
    expect(editor).toContain("var(--accent-subtle) 35%, transparent");
    expect(editor).toContain("var(--accent) 16%, transparent");
  });
  for (const theme of ["light", "dark"] as const) {
    for (const skin of SKIN_NAMES) {
      it(`${theme}/${skin} clears 4.5:1 on plain, active, selected and documentation lines`, () => {
        const surface = rgb(SKINS[skin][theme].surface);
        const active = blend(rgb(SKINS[skin][theme]["accent-subtle"]), surface, 0.35);
        const selected = blend(rgb(SKINS[skin][theme].accent), active, 0.16);
        for (const role of SYNTAX_ROLE_ORDER) {
          const foreground = rgb(SYNTAX_TOKENS[theme][role]);
          for (const background of [
            surface,
            active,
            selected,
            rgb(SKINS[skin][theme]["surface-sunken"]),
          ])
            expect(ratio(foreground, background), role).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  }
});
