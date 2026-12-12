# Design refresh verification

[Plan](../plans/2026-12-12-004-feat-design-refresh-plan.md) · [Issue #173](https://github.com/markpasternak/canvas-drop/issues/173) · Baseline `08f9bdc`

## U1 · Page and workflow typography

With the twelve synthetic projects on the first 1280 × 844 Gallery viewport,
the page title now stands alone in Newsreader. The six project titles use
Geist at 16 px. At 390 px the homepage headline still occupies two lines
with the teal italic phrase. The demo's changing values use tabular figures.
Browser inspection also covered Create, Share, Quickstart, onboarding, Terms,
Overview, the library, dark administration, the 320 px missing-page layout and Workshop
settings. A local sweep of 25 views × six widths × four skins found no
page-level horizontal overflow. It alternated light and dark by width and
included a 125% root size for Studio at 390 px.

Two sources of display type had to change together. Removing a card utility
alone leaves every unstyled secondary heading inheriting Newsreader.
Keep the semantic outline and use a sans-serif base with explicit primary
titles. Likewise, declaring a family in the account and password layouts
does not load it. At the platform origin those templates share the site's self-hosted faces.
On a canvas subdomain, the tenant owns /fonts. Do not fetch any site fonts
there. Use the same fallback stacks without webfont declarations. Cover
missing and denied pages and the password form. A CSS family is not evidence
of a successful download. The browser test requires loaded faces.

Run `pnpm build && pnpm test:handoff`. The built starter check in
`scripts/design-checks.mjs` inspects computed fonts, card size, numeric
style and horizontal overflow in all four skins on a 390 px viewport.
The separate landing loop covers six widths and both color schemes.
The fixture uses isolated accounts and local browser contexts.

Running the visual sweep and the import/recovery drill on one server
exhausted the management request window. A logged replay returned 429
on the draft file read during restore. Reopen the same temporary starter
store in a separate process for the visual checks. This preserves the
default limits and leaves the end-to-end handoff intact.

## U2 · Library and discovery

The first unfiltered list row in the twelve-project study now starts at
308 px instead of 472 px. At 390 × 844 the fourth row ends at 841 px.
That measurement includes Open and Details. Real filters, warnings, pinned
items, shared projects with long owner names and enlarged text can add
lines. Details keeps the complete description and all tags available.
The grid and the list share one selection and permission model.

Verified the toolbar, both layouts, archived and empty results, Shared and
Gallery in 216 local combinations of route, width and skin. Checked the first
and last menus at 320, 390 and 768 px, including a 350 px high window.
The 320 px sort popup lost its first 10 px with right alignment. Anchor it to
the search edge on phones. A long owner needs the inner span to allow line
breaks as well as the surrounding paragraph.

A captured scroll event inside a menu can make the positioning effect run
again. Move focus only on opening. Keep the menu out of CSS position
transitions, including when reduced motion is enabled. Exercise End, Escape
and focus return in a window shorter than the menu.

Use `pnpm test:handoff` to check the phone fallback, loading width,
page selection across layouts, URL precedence after clearing a search,
the details drawer, sort bounds and long names. The dashboard suite also
covers owner-only deletion, mixed-role selections and disabled rows.
The service remains authoritative if permissions change during a request.
