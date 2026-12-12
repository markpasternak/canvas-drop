# Automatic previews of media and large documents

[Issue #154](https://github.com/markpasternak/canvas-drop/issues/154)
had two different timeout signatures. Test both separately. Use synthetic
content so a private canvas, URL or capture token never enters a fixture.

## What the browser did

A test server returned a standalone VP9 recording as inline MP4, including a
206 response to the player's range request. Chromium reached DOMContentLoaded
after 26 ms and load after 73 ms. The player reached readyState 4. Navigation
waiting for network idle still timed out at 2.3 seconds. A separate HTML page
with pending media and a background request exhibited the same timeout.

The layout case serves 18 MiB of embedded JSON in a 1440 px document with a
different colour at its right edge. Delaying the second real viewport change
by 1200 ms simulates a busy renderer reproducibly. The old one-second limit
aborted that change. Document size alone need not cause the delay.

## How to verify

With the pinned Playwright Chromium installed, run
`CANVAS_DROP_TEST_SCREENSHOTS=1 pnpm exec vitest run apps/server/src/screenshots/capture.integration.test.ts --testTimeout=90000 --hookTimeout=90000`.
The Handoff job runs this suite too.

| Local Chromium fixture | Before | After, including encoding |
| --- | --- | --- |
| Standalone MP4 | Navigation timeout at 6 s | 0.35 s, colour bands and token on range GET |
| Busy HTML page | Navigation timeout at 6 s | 1.79 s, page colour visible |
| Wide JSON document | Resize timeout after 1 s | 2.22 s, right edge visible |

Other cases verify a late application render after a 2.1 s fetch, CSS artwork
and an audio-only WebM served as video/webm. The generated mono fixture is
a quarter second of a 440 Hz tone encoded with Opus.

Context creation and teardown can stall even after a page times out. The
worker gives them the same clock, disposes late handles and recycles between
ticks. Each request must match the published version.
If the live pointer changes, only the matching lease can target the new
version. It cannot mark a discarded frame successful or replace a new job. Inside the supported
single process, the final mode and version check and writes share a per-canvas
queue with custom uploads, mode changes and the gated cover reader. A process
local queue would need a distributed replacement before adding replicas.
Render failures leave the prior files intact. The dashboard's automatic
preview hint still requires a successful job.

These are single observations. Assertions check content and access, with
headroom for CI. Network quiet is a short hint for HTML. Native media needs a
decoded sample. A renderer gets up to four seconds to acknowledge resizing,
within one Node deadline for opening the page through encoding. A failed
render returns no replacement bytes. Preserve existing per-canvas mode checks,
the isolated context and the request fence when changing readiness again.
