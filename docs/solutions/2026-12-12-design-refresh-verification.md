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
