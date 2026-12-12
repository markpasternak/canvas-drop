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

## U3 · Sharing and navigation

In the 390 × 844 Pricing Calculator study the email field starts at 615 px
(previously 961 px). The role and Add person controls finish at 737 px,
both 44 px tall. The audience and link have one home on Share. The
replacement upload stays on Overview. A 13-view sweep including admin,
settings, canvas sections and a protection link covered all six widths and
four skins with no page overflow. At 320 px a long project name, editor
attribution, protection and expiry can push the controls lower. Keep these
facts intact. The browser check measures a typical published example.

The router can finish fragment scrolling while the lazy tab still contains
a skeleton. Reveal a known section after it mounts. Once the person starts
interacting, stop aligning it. Consuming the fragment once also keeps admin
search from losing focus when filtering makes a group disappear and return.
A configuration bookmark opens the full list so read-only groups exist.

Use the published file URL for the link and message. A home page may exist
alongside a selected file. In that case the signed-out preview only describes
the home page and should not represent the file. The router quotes numeric
file names to preserve their string type. Read the parsed string first.
When a selected file is being rechecked, closing the preview must not cancel
the verification or re-enable sending. A conflicting response keeps the
warning visible until refreshed. Keep any manually edited note through
a destination change and require a reset before copying it.

The Share tests cover multiple roles, draft and offline states, file-only
and optional files, changed publications, protection and retained inputs.
The built browser pass checks the form geometry, More and Access settings,
keyboard focus, Escape, a deep link, Back, unsaved edits and admin search.
The combined import and history stress run reached the management rate
limit on the CSV lookup. File-only sharing runs in its own local instance.
It checks the actual published CSV URL, then forces a 429, confirms the
actions are unavailable and retries against the real server.

## U4 · Daily workflows and release

At 390 × 844 the three Create methods fit one row. The API form's Title
starts at 407 px, down from 742 px, and the workspace selector ends at
535 px. The command wraps visually. Copy still uses the original string.
Settings opens the Edit details disclosure on Overview and focuses it.
The two admin directories fit their 348 px container on that viewport.
Before reflow the Canvases table measured 781 px and People measured
490 px. Narrow rows reuse the actual table with the same controls.

Independent review found that utility classes still hid reduced-motion
progress text. Check the rendered cue during a keyboard hold, including
the target width and cancellation. Test both row densities on phones
and inspect an earlier version at 320 px with Compare available.
Prevent overlapping settings switches so a later success cannot hide
a failed privacy change. A late invitation response may clear only its
submitted address. Tests exercise delayed responses and recovery.

The 25-view desktop and phone sweep covered six widths and four skins,
alternating light and dark with a larger text pass. No page overflow
appeared. The built browser checks exercise the Create form, both
directories, action menus, the details link and hold feedback. The
handoff covers version comparison, editing and selective restore.
These are browser checks, without a physical phone or usability study.

Use fresh isolated instances for the screenshots. Capture the three guide
views on a blank one. On another, run the three seeds in `scripts/screenshots.mjs`,
let the worker capture all twelve covers and publish a synthetic public
guide locally without a password. Without that guide the effective-public
admin filter has no matches. Check all eleven frames, the animated tour
and the separate `pnpm skins:shot` image. Keep the synthetic projects and
any admin changes confined to these temporary instances.
