# Design — Editorial Creator OS

The visual system for canvas-drop. This is the **target**, not a transcript of
today's code — where the implementation lags, it's a to-do (see the rebrand plan in
`docs/plans/`). Strategy and voice live in [`PRODUCT.md`](PRODUCT.md); this file is
how it looks. Concrete brand values are mirrored in `design/BRAND-CUES.md`.

Tokens are defined in `apps/dashboard/src/styles/tokens.css` (fed by a shared
`BRAND_TOKENS` source) and consumed through Tailwind v4 utilities (`bg-surface`,
`text-fg`, `font-serif`, …). Components never hard-code a color, font, radius, or
shadow — every value resolves to a semantic variable, so a deployment re-skins by
editing the **brand layer**, never components.

## Theme

**Editorial Creator OS.** A calm, premium workspace for publishing and managing
visual artifacts. One distinctive title, warm neutral surfaces, restrained
color, soft tactile depth, and a three-panel app structure. The system UI stays
**quiet so the canvases carry the visual energy** — color comes from canvas covers,
status pills, the primary CTA, and the selected state, not from the chrome.

It should feel closer to a publishing CMS / creative operating system than an
enterprise admin. Reference feel: a refined design tool — "paper, panels, and
objects." Explicitly **not** gradient-SaaS, **not** Bootstrap admin, and **not** the
default indigo-violet SaaS palette.

- **Light is the default**; dark is the system-driven alternate (`prefers-color-scheme`),
  with a manual override via `[data-theme]`.
- **Color strategy: quiet chrome, expressive canvases.** The homepage and app share
  the active skin's neutral surfaces, display face, and primary accent. The homepage
  leads with a static example of the Roadmap Timeline app, its link and the team
  it is shared with. The illustration adapts to its column and uses the same
  workstreams as the seeded example. The screenshot tour follows immediately
  and includes recordings and Gallery. Marketing never links visitors into
  the authenticated Gallery.
  Avoid introducing a separate hero palette that disconnects marketing from the app.

## Token layering (re-skin contract)

Two layers. Swapping the brand is a brand-layer edit; the system layer is untouched.

- **System layer** — the neutral ramp *geometry*, radii, easing, shadow geometry,
  type scale, spacing. Brand-independent.
- **Brand layer** (`packages/shared` → `BRAND` + `BRAND_TOKENS`) — the accent hue,
  the warm-neutral tint, the fonts, the logo, the product name, theme-color. Every
  surface (dashboard SPA + every server renderer) consumes the single `BRAND_TOKENS`
  source; a **parity test** (modeled on the dual-dialect schema-parity test) fails CI
  if any surface drifts from it. `REBRAND.md` enumerates every seam.

## Color

Authored in **OKLCH** for a perceptually even ramp and predictable contrast. All
pairings target **WCAG 2.1 AA** (body ≥4.5:1, large/UI ≥3:1). Hex values are derived
approximations; OKLCH is canonical.

### Neutral ramp — warm paper (light, default) / graphite (dark)
Light is warm paper (hue ~85, low chroma) — never stark white. Dark is graphite
(hue ~80, very low chroma) — never pure black.

| role | light OKLCH (~hex) | dark OKLCH (~hex) |
|---|---|---|
| `--canvas` | `0.972 0.004 85` (`#f7f6f3`) | `0.205 0.006 80` (`#191714`) |
| `--surface` | `0.992 0.003 85` (`#fdfcfa`) | `0.240 0.006 80` (`#211f1c`) |
| `--surface-raised` | `0.998 0.002 85` (`#fffefd`) | `0.280 0.007 80` (`#2b2925`) |
| `--surface-sunken` | `0.943 0.006 85` | `0.175 0.005 80` |
| `--fg` | `0.250 0.009 75` (`#24211d`) | `0.954 0.005 85` (`#f1f0ec`) |
| `--muted` | `0.460 0.009 75` | `0.740 0.008 85` |
| `--subtle` | `0.500 0.009 75` (AA-tuned) | `0.670 0.008 85` (AA-tuned) |
| `--border` | `0.865 0.007 85` | `0.350 0.008 80` |
| `--border-strong` | `0.770 0.010 75` | `0.440 0.010 80` |

### Accent — deep teal (hue ~190), the primary chromatic identity
Deliberately **not** indigo-violet (the SaaS default). Distinctive, premium, and it
pops on both warm paper and graphite.

- `--accent` — light `0.48 0.085 190` (`#006d68`) · dark `0.76 0.075 190` (`#76c1bc`).
  Primary buttons, current selection, active nav, links, focus ring.
- `--accent-hover`, `--accent-fg` (≥4.5:1 on the fill), `--accent-subtle` (selected /
  badge / info backgrounds; `text-accent` on it clears 4.5:1).

### Legacy marketing accent — warm amber (hue ~72)
`MARKETING_ACCENT` remains available for existing generated artwork. The homepage
now uses the active skin's `--accent` family, including its matched button foreground
and hover state. The app and homepage have one primary accent per active skin.

### Semantic — `success` (green ~152), `warning` (amber ~58/80-dark), `danger` (red ~27)
Each has a foreground + a `-subtle` background. **Never encode state in color alone** —
always pair with a dot, icon, or label (`StatusBadge`).

### Canvas covers
Derive cover gradients from the **accent hue ±offset**, not the full spectrum, so the
gallery reads on-brand even with auto-screenshots off. Covers + canvas content are
where color is allowed to be loud.

## Typography

The page title says where you are. Everything below it helps you decide
what to do. Each typeface is self-hosted.

### Page titles

Use the active skin’s display face on the primary page, guide or canvas title.
Editorial and Studio use Newsreader. Workshop uses Geist Mono and Canvas
uses Geist. Keep the short italic accent on the homepage. Secondary headings
and repeated canvas names stay in the interface font in every skin.

### Workflows

Use Geist for sections, cards, dialogs, labels, navigation, reading and
controls. Keep semantic heading levels independent of the visual treatment.
A nested onboarding checklist and a standalone guide can share content while
using different title styles. Present changing values and statistics in
tabular figures. Use Geist Mono for slugs, paths, URLs, keys, API identifiers,
versions and code.

### Type scale

Use fixed rem steps in the dashboard. Page titles use 1.9rem with the skin's
weight and tracking. A task title can use 1.25rem. Use 1.125rem semibold
for sections, 1rem semibold for canvas names, 0.9375rem for body text and
0.875rem for field labels. Secondary metadata can step down to 0.75rem.
Use at least 1rem for text entry on phones. Allow long headings to wrap.

## Elevation & shape — soft, tactile ("paper & objects")

Retires the old crisp-flat look. Elevation is a **scale** registered as `--shadow-*`
utilities: two layers (close ambient + far diffuse), **warm-tinted in light** (hue ~40),
graphite in dark. Softer and slightly larger than crisp — but never a muddy 60px blur.

- Radii (generous): `sm 0.5rem` (chips), `md 0.75rem` (controls/inputs), `lg 1rem`
  (menus/wells), `xl 1.25rem` (cards), `2xl 1.5rem` (panels/panes/tiles).
- Elevation pairs with a hairline border; a surface is defined by its edge first.
- Buttons are tactile: resting `--shadow-ctrl`, `active:translate-y-px`.

## Motion

State, feedback, reveal — never decoration. `--ease-out` `cubic-bezier(0.16,1,0.3,1)`,
**≤150ms**. A small keyframe set: fade+scale for overlays/menus, slide-up for toasts,
2–3px hover-lift on cards, tactile button press. Animate transform/opacity only. Every
animation has a `prefers-reduced-motion` path (and reduced-motion must preserve
essential feedback — e.g. a "Saving…" label when a spinner is suppressed).

## Layout & structure — three-panel Creator workspace

The dashboard is an **app shell**, not a page:

- **Left rail** — primary navigation to Canvases, Shared, Gallery, Teams and
  administration where available, with account controls nearby.
- **Center** holds the working library. Default to Grid on desktop and List on
  phones. Honor links and saved choices. Keep search, filters, scope, sort and
  layout above the results. Phone selection begins with **Select**.
- **Right detail rail** — the selected canvas as a living object: cover, status, primary
  actions (Open / Share / Duplicate / More), Details (Access / Visibility / Status /
  edited / created), and recent activity. Selecting a card populates the rail (no
  navigation); the full detail route holds the deep surfaces (editor, versions, usage,
  settings, share management, backend). The rail is the inline "overview."

**Responsive collapse:** ≥1280 all three panels · 1024–1280 right rail → slide-in
drawer on selection · 768–1024 left rail → icon/hamburger, right → drawer · <768 single
column, card tap → bottom sheet, gallery 1–2 col. Reuse the existing mobile-menu +
`Dialog` focus-trap patterns.

### Narrow screens and focus

- Keep the current canvas or admin page visible alongside **More**. On a
  direct section link, wait for the data, open the target and focus it once.
  A search or a manual collapse must keep the user's focus.
- Admin directories reflow at the table container width. Keep one table,
  its headings and the same controls. Repeat column names visually where
  needed in the stacked row. Preserve optional columns and density.
- Keep the link and its audience together in Share. Warnings can take extra
  space. Preserve the full explanation before asking for a decision.
- For reduced motion, show static progress text in place of animated
  spinners and a stationary cue during a hold. Check computed styles in
  the built app so utility classes cannot hide essential feedback.

## Components

Every interactive component ships the full state set: **default, hover, focus-visible,
active, disabled, loading**. Half a set is a bug. Shared primitives + layout scaffolds
own the patterns so a concept changes in one place:

- **Primitives:** `Button`, `IconButton`, `Badge`/`StatusBadge`, `Field`/`SearchInput`,
  `Toggle`, `SegmentedControl`, `TabNav`, `DataTable`, `Tag`, `CodeBox`, `Dialog`,
  `ActionMenu` — one shared `Variant`/`Tone` + `Size` vocabulary; ARIA baked in once
  (`aria-pressed` on segments, `aria-current`/`activeProps` on tabs).
- **Layout scaffolds:** `AppLayout` (the three-panel shell, `apps/dashboard/src/app-layout.tsx`), `DetailPanel` (right rail),
  `CanvasCard` (the hero card), the `Surface` family (`PageHeader`/`Panel`/`Section`).
- **Empty states** teach the next action (icon + one line + a verb). **Loading** uses
  skeletons matched to the real layout, never a centered spinner mid-content.

### Patterns to avoid (slop tells)
Side-stripe accent borders; the hero-metric template (8 identical stat cards — use a
divided strip); identical card grids; gradient text; glassmorphism; per-section tracked
eyebrows; numbered section scaffolding; modal-as-first-thought; **indigo-violet**; pure
white / pure black; serif on controls or dense data; state-by-color-alone.

## Logo

The **drop-frame** mark: a rounded-square frame, a bold download arrow dropping in
through the top, and `</>` filling the body (drop a web tool in). Frame in ink, arrow +
`</>` in teal; on the accent tile the whole mark goes white. Drawn as SVG paths (no
font dependency) — see `design/brand/canvas-drop-mark.svg`. Wordmark "canvas-drop":
Geist 600, lowercase, `-0.03em` tracking. One source feeds the favicon, PWA icons, and
the app tile.

## Accessibility

WCAG 2.1 AA. Always-visible accent focus ring (`:focus-visible`, follows each control's
radius, never removed). Full keyboard reachability, including the three-panel selection
flow and overlays (focus-trap + Escape). Contrast verified on the actual surface in
both themes (the dark ramp is declared once so both dark paths match). Color never the
sole carrier of meaning. Respect reduced motion while preserving essential feedback.
