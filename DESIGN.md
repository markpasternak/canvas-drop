# Canvas Drop design system

## Theme

Use Canvas by default. Give the preview the largest uninterrupted area of each
card, with the title and current access below. Keep the primary action close to
the navigation. Index uses the width of the workspace for a project register,
so its navigation runs across the top on desktop. Use the same mobile menu and
the same access checks in every skin.

The active skin sets the surfaces, text, navigation, accents, display face, radius
scale and shadow strength. Use the viewer's light or dark preference across skins.
Keep success, warning and error meanings stable. Published canvases own their CSS.

## Token layering

`packages/shared/src/brand/skins.ts` is the palette registry. Render its CSS on
server pages and run `pnpm skins:build` after changes for the SPA. The generated
`apps/dashboard/src/styles/skins.css` overrides the fallback roles defined in
`tokens.css`. Use Tailwind's semantic utilities. Keep layout rules specific to
the workspace in `workspace.css`. The parity tests compare generated values.
The shared `BRAND_TOKENS` ramp also serves pages without an active skin.

## Color

The canonical colors use OKLCH. Check text against its real surface, including
hover, selected lines and dark mode. Target 4.5:1 for body text and 3:1 for
large text and non-text controls.

### Base ramp for unskinned surfaces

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

### Actions and links

Use `--accent` for links and `--accent-subtle` for selection. Primary actions
pair `--action` or `--action-hover` with `--action-fg`. This keeps Index's
bright lime on filled controls while links stay legible on a light background.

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
Editorial uses Newsreader. Canvas, Studio, Workshop and Index use Geist. Keep the short italic accent on the homepage. Secondary headings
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

## Workspace layout

- The left rail and Index top bar share section links, command search, docs
  and account access. At widths below 64rem, use the mobile menu.
- Put scope and pins above search, filters, sort and layout. Start with a grid
  except in Index, where the initial view is a list. A URL choice takes priority
  over an explicit choice saved in this browser.
- A cover opens the published canvas or resumes draft setup. The name opens
  management. In the grid and Index register the actions menu includes
  **Details**, which opens a rail at 1536px and above or a drawer below.
  Return focus to the trigger on close. Keep phone bulk selection behind
  **Select**. Archived projects keep their dedicated restore and delete actions.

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

### Patterns to avoid

Avoid using color alone for status, serif controls, gradient text, repeated
card frames and uppercase labels over every section.

## Logo

Use the drop-frame SVG in `design/brand/canvas-drop-mark.svg`. The mark on a
navigation tile uses its action foreground. Set the lowercase wordmark in
Geist at weight 600 with tight tracking.

## Accessibility

WCAG 2.1 AA. Always-visible accent focus ring (`:focus-visible`, follows each control's
radius, never removed). Full keyboard reachability, including the three-panel selection
flow and overlays (focus-trap + Escape). Contrast verified on the actual surface in
both themes (the dark ramp is declared once so both dark paths match). Color never the
sole carrier of meaning. Respect reduced motion while preserving essential feedback.
