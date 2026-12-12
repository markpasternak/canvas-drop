# From first draft to a team tool · verification

[Plan](../plans/2026-12-12-002-feat-first-draft-to-team-tool-plan.md) · [Tracking issue #166](https://github.com/markpasternak/canvas-drop/issues/166)

Run `pnpm build` and `pnpm test:handoff` from the checkout root with Playwright
Chromium or Chrome installed. The runner uses synthetic examples, isolated
loopback ports and temporary storage. It never uses the working instance.
Each PR records the exact CI run and its own review.

## U1 · First session

The original 125-file upload waited at 118 files for the default rate window.
A bounded retry finished the same unpublished draft. Independent review caught
a blocked navigation dialog hiding Pause, a reset progress value on manual
retry and a first boot that could create a draft before checking configured
limits. The regression suite covers these cases and the corrected sharing text.

After a clean launch with closed stdin, the launcher reported the configured
ports. Pricing Calculator and Service Status appeared as examples, with KPI
Scorecard in Shared. The empty profile skipped seeding. A second boot kept the
same rows. The browser check exercises all three examples, changes the estimate
and checks font and SDK contents, docs and legal pages. The library reflowed at
320, 390, 768, 1024, 1280 and 1440 pixels. Saving a first edit changes the
draft timestamp before the canvas timestamp changes. The example marker
therefore checks both, and clears on a draft save even before publication.
