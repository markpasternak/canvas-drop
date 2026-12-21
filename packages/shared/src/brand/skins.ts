import { BRAND } from "./brand.js";
import type { ThemeName } from "./tokens.js";

/** One registry for instance configuration, server-rendered pages and dashboard
 * palettes. Action fills are separate so lime buttons never force lime links. */
export const SKIN_NAMES = ["canvas", "editorial", "studio", "workshop", "index"] as const;
export type SkinName = (typeof SKIN_NAMES)[number];
export const DEFAULT_SKIN: SkinName = SKIN_NAMES[0];
export function isSkinName(v: unknown): v is SkinName {
  return typeof v === "string" && (SKIN_NAMES as readonly string[]).includes(v);
}
export const ACCENT_ROLE_ORDER = [
  "accent",
  "accent-hover",
  "accent-fg",
  "accent-subtle",
  "ring",
] as const;
export const SKIN_COLOR_ROLES = [
  ...ACCENT_ROLE_ORDER,
  "canvas",
  "surface",
  "surface-raised",
  "surface-sunken",
  "surface-hover",
  "fg",
  "muted",
  "subtle",
  "border",
  "border-strong",
  "rail",
  "action",
  "action-hover",
  "action-fg",
] as const;
type SkinColors = Record<(typeof SKIN_COLOR_ROLES)[number], string>;
export type AccentTokens = Pick<SkinColors, (typeof ACCENT_ROLE_ORDER)[number]>;
export interface DisplayTokens {
  family: string;
  weight: number;
  tracking: string;
}
export interface SkinDef {
  label: string;
  description: string;
  display: DisplayTokens;
  radiusScale: number;
  shadowStrength: number;
  light: SkinColors;
  dark: SkinColors;
}
function palette(
  colors: Omit<SkinColors, "ring" | "subtle" | "action" | "action-hover" | "action-fg">,
  action?: Pick<SkinColors, "action" | "action-hover" | "action-fg">,
): SkinColors {
  return {
    ...colors,
    ring: colors.accent,
    subtle: colors.muted,
    action: colors.accent,
    "action-hover": colors["accent-hover"],
    "action-fg": colors["accent-fg"],
    ...action,
  };
}
export const SKINS: Record<SkinName, SkinDef> = {
  canvas: {
    label: "Canvas",
    description: "Calm violet, soft corners and a clear workspace.",
    display: { family: BRAND.fontSans, weight: 680, tracking: "-0.036em" },
    radiusScale: 0.65,
    shadowStrength: 0.48,
    light: palette({
      canvas: "oklch(1.0 0.0 0)",
      surface: "oklch(1.0 0.0 0)",
      "surface-raised": "oklch(1.0 0.0 0)",
      "surface-sunken": "oklch(0.9585 0.0054 280)",
      "surface-hover": "oklch(0.9762 0.0041 280)",
      fg: "oklch(0.2454 0.0246 284.4)",
      muted: "oklch(0.4994 0.0223 280)",
      border: "oklch(0.9143 0.0109 280.5)",
      "border-strong": "oklch(0.813 0.0169 280)",
      rail: "oklch(0.9746 0.0066 286.3)",
      accent: "oklch(0.4994 0.2106 289.0)",
      "accent-hover": "oklch(0.4338 0.2061 286.7)",
      "accent-subtle": "oklch(0.9336 0.0353 294.5)",
      "accent-fg": "oklch(1.0 0.0 0)",
    }),
    dark: palette({
      canvas: "oklch(0.2166 0.0177 280)",
      surface: "oklch(0.26 0.0206 280.8)",
      "surface-raised": "oklch(0.2928 0.0238 280)",
      "surface-sunken": "oklch(0.1901 0.0183 280)",
      "surface-hover": "oklch(0.2928 0.0238 280)",
      fg: "oklch(0.9561 0.0147 290.3)",
      muted: "oklch(0.7905 0.0283 281.2)",
      border: "oklch(0.3416 0.0245 281.8)",
      "border-strong": "oklch(0.4618 0.0292 280.2)",
      rail: "oklch(0.1985 0.0161 280)",
      accent: "oklch(0.7654 0.132 292.9)",
      "accent-hover": "oklch(0.8254 0.0968 294.2)",
      "accent-subtle": "oklch(0.3308 0.0826 291.8)",
      "accent-fg": "oklch(0.1935 0.0142 280)",
    }),
  },
  editorial: {
    label: "Editorial",
    description: "Forest green navigation and a Newsreader title.",
    display: { family: BRAND.fontSerif, weight: 530, tracking: "-0.032em" },
    radiusScale: 0.45,
    shadowStrength: 0.42,
    light: palette({
      canvas: "oklch(0.9767 0.008 114.2)",
      surface: "oklch(0.9967 0.0054 95.1)",
      "surface-raised": "oklch(0.9992 0.0039 106.5)",
      "surface-sunken": "oklch(0.9325 0.016 130.4)",
      "surface-hover": "oklch(0.9491 0.0119 133.4)",
      fg: "oklch(0.278 0.0358 165.2)",
      muted: "oklch(0.4784 0.0272 156.9)",
      border: "oklch(0.8909 0.0195 133.1)",
      "border-strong": "oklch(0.7741 0.0303 145.3)",
      rail: "oklch(0.3327 0.0472 175.8)",
      accent: "oklch(0.4109 0.0728 166.8)",
      "accent-hover": "oklch(0.3445 0.0605 168.0)",
      "accent-subtle": "oklch(0.9272 0.0226 141.2)",
      "accent-fg": "oklch(1.0 0.0 0)",
    }),
    dark: palette({
      canvas: "oklch(0.2456 0.0279 175.9)",
      surface: "oklch(0.2907 0.0333 176.6)",
      "surface-raised": "oklch(0.3333 0.0405 167.6)",
      "surface-sunken": "oklch(0.2175 0.0261 173.8)",
      "surface-hover": "oklch(0.3333 0.0405 167.6)",
      fg: "oklch(0.9561 0.0183 127.1)",
      muted: "oklch(0.8133 0.0301 153.2)",
      border: "oklch(0.4086 0.0388 170.7)",
      "border-strong": "oklch(0.5258 0.044 166.6)",
      rail: "oklch(0.21 0.0244 176.8)",
      accent: "oklch(0.8558 0.0641 158.2)",
      "accent-hover": "oklch(0.9013 0.0614 153.7)",
      "accent-subtle": "oklch(0.3909 0.0511 164.3)",
      "accent-fg": "oklch(0.1935 0.0142 280)",
    }),
  },
  studio: {
    label: "Studio",
    description: "Warm terracotta with open, captioned covers.",
    display: { family: BRAND.fontSans, weight: 540, tracking: "-0.04em" },
    radiusScale: 0.85,
    shadowStrength: 0.35,
    light: palette({
      canvas: "oklch(0.9878 0.0075 61.5)",
      surface: "oklch(0.9947 0.0045 78.3)",
      "surface-raised": "oklch(1.0 0.0 0)",
      "surface-sunken": "oklch(0.9169 0.0299 56.0)",
      "surface-hover": "oklch(0.9594 0.0168 56.2)",
      fg: "oklch(0.2749 0.0393 42.1)",
      muted: "oklch(0.4627 0.0508 38.2)",
      border: "oklch(0.893 0.0241 55.2)",
      "border-strong": "oklch(0.7885 0.0304 50.5)",
      rail: "oklch(0.9556 0.016 58.6)",
      accent: "oklch(0.4929 0.1478 34.7)",
      "accent-hover": "oklch(0.4205 0.1288 34.3)",
      "accent-subtle": "oklch(0.9033 0.0423 52.1)",
      "accent-fg": "oklch(1.0 0.0 0)",
    }),
    dark: palette({
      canvas: "oklch(0.2307 0.014 41.6)",
      surface: "oklch(0.2731 0.0198 39.2)",
      "surface-raised": "oklch(0.3015 0.0313 41.1)",
      "surface-sunken": "oklch(0.1809 0.0182 37.4)",
      "surface-hover": "oklch(0.3015 0.0313 41.1)",
      fg: "oklch(0.949 0.022 58.8)",
      muted: "oklch(0.795 0.0351 48.3)",
      border: "oklch(0.3659 0.0324 39.2)",
      "border-strong": "oklch(0.4873 0.0462 39.8)",
      rail: "oklch(0.1989 0.013 44.4)",
      accent: "oklch(0.8142 0.1129 46.2)",
      "accent-hover": "oklch(0.8633 0.0821 50.1)",
      "accent-subtle": "oklch(0.3475 0.0631 42.7)",
      "accent-fg": "oklch(0.1935 0.0142 280)",
    }),
  },
  workshop: {
    label: "Workshop",
    description: "Compact blue controls and precise file labels.",
    display: { family: BRAND.fontSans, weight: 650, tracking: "-0.03em" },
    radiusScale: 0.32,
    shadowStrength: 0.22,
    light: palette({
      canvas: "oklch(0.9685 0.0079 253.9)",
      surface: "oklch(1.0 0.0 0)",
      "surface-raised": "oklch(1.0 0.0 0)",
      "surface-sunken": "oklch(0.9179 0.0196 252.9)",
      "surface-hover": "oklch(0.9434 0.0143 254.6)",
      fg: "oklch(0.2528 0.0461 254.5)",
      muted: "oklch(0.4517 0.0485 250.0)",
      border: "oklch(0.865 0.0263 253.6)",
      "border-strong": "oklch(0.759 0.0399 252.0)",
      rail: "oklch(0.9464 0.0143 254.6)",
      accent: "oklch(0.4544 0.1436 256.8)",
      "accent-hover": "oklch(0.3856 0.1199 256.7)",
      "accent-subtle": "oklch(0.9261 0.0357 257.4)",
      "accent-fg": "oklch(1.0 0.0 0)",
    }),
    dark: palette({
      canvas: "oklch(0.2074 0.0269 258.3)",
      surface: "oklch(0.2447 0.0374 255.5)",
      "surface-raised": "oklch(0.2762 0.0536 258.6)",
      "surface-sunken": "oklch(0.1817 0.0271 260.8)",
      "surface-hover": "oklch(0.2762 0.0536 258.6)",
      fg: "oklch(0.972 0.0132 262.4)",
      muted: "oklch(0.8098 0.0464 254.5)",
      border: "oklch(0.3796 0.0561 257.6)",
      "border-strong": "oklch(0.5015 0.0637 256.9)",
      rail: "oklch(0.1862 0.027 260.9)",
      accent: "oklch(0.7939 0.1059 255.0)",
      "accent-hover": "oklch(0.8578 0.071 255.7)",
      "accent-subtle": "oklch(0.3553 0.075 253.5)",
      "accent-fg": "oklch(0.1935 0.0142 280)",
    }),
  },
  index: {
    label: "Index",
    description: "Top navigation, lime actions and a compact project list.",
    display: { family: BRAND.fontSans, weight: 810, tracking: "-0.04em" },
    radiusScale: 0.28,
    shadowStrength: 0.2,
    light: palette(
      {
        canvas: "oklch(0.9753 0.004 106.5)",
        surface: "oklch(1.0 0.0 0)",
        "surface-raised": "oklch(1.0 0.0 0)",
        "surface-sunken": "oklch(0.9179 0.0122 116.8)",
        "surface-hover": "oklch(0.9424 0.0108 118.0)",
        fg: "oklch(0.2152 0.0078 118.5)",
        muted: "oklch(0.4509 0.0163 120.7)",
        border: "oklch(0.8723 0.011 118.0)",
        "border-strong": "oklch(0.758 0.0158 119.2)",
        rail: "oklch(0.2199 0.0059 121.9)",
        accent: "oklch(0.3358 0.061 118.2)",
        "accent-hover": "oklch(0.2172 0.0367 116.2)",
        "accent-subtle": "oklch(0.9326 0.1736 115.2)",
        "accent-fg": "oklch(1.0 0.0 0)",
      },
      {
        action: "oklch(0.9105 0.1842 115.2)",
        "action-hover": "oklch(0.855 0.1821 116.1)",
        "action-fg": "oklch(0.2026 0.0242 115.7)",
      },
    ),
    dark: palette(
      {
        canvas: "oklch(0.2144 0.0065 135.0)",
        surface: "oklch(0.2564 0.0096 124.9)",
        "surface-raised": "oklch(0.3196 0.0128 126.1)",
        "surface-sunken": "oklch(0.1633 0.0021 106.6)",
        "surface-hover": "oklch(0.3249 0.0107 122.0)",
        fg: "oklch(0.9705 0.0093 113.2)",
        muted: "oklch(0.8051 0.0169 118.2)",
        border: "oklch(0.3774 0.0139 123.8)",
        "border-strong": "oklch(0.5101 0.0191 122.1)",
        rail: "oklch(0.1566 0.0064 122.2)",
        accent: "oklch(0.9326 0.1736 115.2)",
        "accent-hover": "oklch(0.9683 0.1376 113.5)",
        "accent-subtle": "oklch(0.3556 0.0594 123.1)",
        "accent-fg": "oklch(0.1935 0.0142 280)",
      },
      {
        action: "oklch(0.9105 0.1842 115.2)",
        "action-hover": "oklch(0.855 0.1821 116.1)",
        "action-fg": "oklch(0.2026 0.0242 115.7)",
      },
    ),
  },
};

/** Syntax-highlight tokens — theme-dependent, skin-independent (per the prototype). */
export interface SyntaxTokens {
  "syn-tag": string;
  "syn-attr": string;
  "syn-string": string;
  "syn-comment": string;
  "syn-keyword": string;
  "syn-fn": string;
  "syn-num": string;
  "syn-punc": string;
}

export const SYNTAX_ROLE_ORDER = [
  "syn-tag",
  "syn-attr",
  "syn-string",
  "syn-comment",
  "syn-keyword",
  "syn-fn",
  "syn-num",
  "syn-punc",
] as const satisfies readonly (keyof SyntaxTokens)[];

export const SYNTAX_TOKENS: Record<ThemeName, SyntaxTokens> = {
  light: {
    "syn-tag": "oklch(0.49 0.16 25)",
    "syn-attr": "oklch(0.47 0.12 65)",
    "syn-string": "oklch(0.46 0.11 150)",
    "syn-comment": "oklch(0.42 0.02 80)",
    "syn-keyword": "oklch(0.48 0.16 300)",
    "syn-fn": "oklch(0.47 0.14 250)",
    "syn-num": "oklch(0.48 0.13 45)",
    "syn-punc": "oklch(0.47 0.02 75)",
  },
  dark: {
    "syn-tag": "oklch(0.88 0.15 22)",
    "syn-attr": "oklch(0.83 0.12 72)",
    "syn-string": "oklch(0.81 0.12 152)",
    "syn-comment": "oklch(0.88 0.02 82)",
    "syn-keyword": "oklch(0.84 0.14 300)",
    "syn-fn": "oklch(0.83 0.12 250)",
    "syn-num": "oklch(0.84 0.12 52)",
    "syn-punc": "oklch(0.82 0.01 82)",
  },
};

/** Emit the skin palette CSS custom properties for a skin + theme. */
export function skinAccentCssVars(skin: SkinName, theme: ThemeName, indent = "  "): string {
  const ramp = SKINS[skin][theme];
  return SKIN_COLOR_ROLES.map((role) => `${indent}--${role}: ${ramp[role]};`).join("\n");
}

/** Emit the display-bundle + radius-scale CSS custom properties for a skin. */
export function skinDisplayCssVars(skin: SkinName, indent = "  "): string {
  const d = SKINS[skin];
  return [
    `${indent}--font-display: ${d.display.family};`,
    `${indent}--display-weight: ${d.display.weight};`,
    `${indent}--display-tracking: ${d.display.tracking};`,
    `${indent}--radius-scale: ${d.radiusScale};`,
    `${indent}--shadow-strength: ${d.shadowStrength};`,
  ].join("\n");
}

/** Emit the syntax-highlight CSS custom properties for a theme. */
export function syntaxCssVars(theme: ThemeName, indent = "  "): string {
  const syn = SYNTAX_TOKENS[theme];
  return SYNTAX_ROLE_ORDER.map((role) => `${indent}--${role}: ${syn[role]};`).join("\n");
}

/** Shared by server HTML and the dashboard's checked-in CSS. Every named skin
 * is explicit. Brand-only surfaces can continue to use the base ramp. */
export function skinOverridesCss(opts: { darkToggle?: boolean } = {}): string {
  const { darkToggle = false } = opts;
  const blocks: string[] = [];
  for (const skin of SKIN_NAMES) {
    blocks.push(
      `:root[data-skin="${skin}"] {\n${skinAccentCssVars(skin, "light")}\n${skinDisplayCssVars(skin)}\n}`,
    );
    blocks.push(
      `@media (prefers-color-scheme: dark) {\n  :root[data-skin="${skin}"]:not([data-theme="light"]) {\n${skinAccentCssVars(skin, "dark", "    ")}\n  }\n}`,
    );
    if (darkToggle) {
      blocks.push(
        `:root[data-skin="${skin}"][data-theme="dark"] {\n${skinAccentCssVars(skin, "dark")}\n}`,
      );
    }
  }
  return blocks.join("\n");
}
