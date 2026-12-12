# A legible team roadmap across the four skins

[Plan](../plans/2026-12-12-010-feat-team-tools-homepage-plan.md) · [#187](https://github.com/markpasternak/canvas-drop/issues/187)

The hero and the seeded Roadmap Timeline app use the same months and workstreams
from `apps/server/src/http/landing-content.ts`. Render the example as a single
labelled image with CSS grid. The example address and audience are illustrative.
Keep it independent of user content, sign-in state and client scripts. The first
product screenshot can load immediately after the hero.

The Workshop skin uses a wider monospaced display face. A viewport-only font
size wrapped the last word even on wide screens once the content reached its
maximum width. Size this face against the width of the copy column. The roadmap
also responds to its own width because a narrow tablet column can be smaller
than a phone screen.

The handoff checks cover each skin and the script-free walkthrough. Check
the keyboard path into the recording instructions, the native capabilities
disclosure and the real Workshop planner in Create. The standalone MP4 remains
in the tour. Changing the lead artwork does not require changing the media fixture.

Run `pnpm og:build` after changing the static social artwork and inspect the
output at both sizes. Search metadata and the heading use the same headline.
