# Verify the media walkthrough and the screenshot browser

The product tour has 12 screens. Its third screen comes from the real
Upload files view. The search for a demo canvas needs a local instance seeded
with the example tools. Use `pnpm landing:screenshots --only tour-media`
there to refresh just the new image and rebuild the animation.

The fixture `scripts/fixtures/Sundown.mp4` is an original silent, eight-second
animation of a lake at sunset. It uses layered vector shapes with moving birds
and reflections, rendered at 2000 × 720, 15 fps, and encoded as VP9 in MP4.
The capture seeks to three seconds, checks the local blob and decoded width,
and waits for the seek indicator to clear. It runs last so a pending selection
cannot interfere with other captures. It never submits the form.

Verify both the link targets and the bytes. Check that the signed-out carousel
and README have the same ordering, that all 12 decoded frames are 2560 × 1600
with a three-second delay, and that all 16 stills load. The three documentation
screens and skin comparison are separate from the carousel. Verify the served
animation, including repeat and delay metadata, after a release.

## Browser updates

Playwright's download is separate from the package lockfile. Install the matching
Chromium with the runtime's browser path. Test a real page under the service
account and its OS restrictions. A working launch from an operator shell can
hide a permissions problem in the service. In particular, a restrictive install
umask can leave the binary executable but its parent directory inaccessible.

The app's capture network controls and Chromium's process sandbox are separate.
With `CANVAS_DROP_SCREENSHOTS_SANDBOX=on`, a launch error must surface. Keep
the service unprivileged and grant any necessary OS policy narrowly to the
specific, administrator-owned browser. Retest after a browser revision changes.
Use the opt-in capture suite as well as a service-level screenshot check.
