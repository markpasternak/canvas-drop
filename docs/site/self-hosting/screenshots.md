# Screenshots (canvas previews)

canvas-drop can capture a **preview screenshot of each published canvas** for the
dashboard, Shared and Gallery. Open public links can also use it as their link
preview image. Automatic capture is off by default. You can upload a custom cover
even when automatic capture is off.

## How it works

- **Captured on publish.** Publishing a canvas (editor publish or any deploy) schedules
  a capture. Capture is asynchronous — it never slows down or blocks a publish.
- **Video and busy pages.** For a standalone video, the worker waits for a
  decoded frame and hides the player controls for the screenshot. Video playback
  on the published canvas stays unchanged. HTML pages can finish rendering
  while background requests stay open. Wide pages get a second, wider viewport.
  All steps share the same capture timeout. If the browser cannot decode the
  media, you can [upload a custom cover](#per-canvas-control).
- **One preview per canvas.** A canvas has exactly one current preview, stored as WebP
  renditions (`og`, `card`, `thumb`). On the default `auto` preview mode it is
  replaced after a successful capture. While a new capture is pending or if it fails,
  the old cover can remain visible. See *Per-canvas control* below for alternatives.
- **One browser, a small queue.** A single headless Chromium runs in the server process
  and is reused across captures (a fresh, isolated browser context per job, recycled
  periodically). Jobs are drained from a small database queue one at a time by default
  (`CANVAS_DROP_SCREENSHOTS_CONCURRENCY`), so a burst of publishes just queues up.
- **Access and link previews.** Dashboard covers follow canvas access. For a gated
  canvas, a signed-out chat app can see a title, description or custom cover only
  when the [link preview settings](#link-previews-for-non-public-canvases) allow it.
  An automatic screenshot is never included in a gated link preview.
- **Capture has network and API restrictions.** While a canvas is being captured, its backend primitives
  (AI, realtime, network) are neutered — a capture makes no AI spend and no outbound
  network calls. Dialogs are dismissed and a hard timeout bounds a slow/looping canvas.
  The capture browser itself can only reach this instance: it runs behind a proxy that
  cannot be reached, with only the instance's own loopback address (and, in subdomain
  mode, `*.{baseHost}`, mapped to loopback) exempted. WebRTC may not send UDP around the
  proxy, and service workers are blocked. So a canvas's WebSocket, popup or worker
  can't reach an internal service or the internet either.

## Enablement — two org-wide layers

Auto-capture only runs when **both** org-wide layers say yes (each canvas owner can then
further opt out or override per canvas — see *Per-canvas control* below):

1. **Environment availability** — `CANVAS_DROP_SCREENSHOTS` must be `on`, **and** the
   runtime image must actually contain Chromium (see below). This is the operator's
   "is this capability available at all" switch. Default: `off`.
2. **Admin runtime toggle** — even when available, an admin must turn it **on** in the
   dashboard (Admin → Configuration → *Screenshots enabled*). Default: **off**.

When either layer is off, **no capture browser is launched** and automatic previews
are not served. Custom covers still work.

## Per-canvas control

Owners and editors control the cover from **Settings → Cover image** (and over MCP via
`update_canvas` `previewMode` / `set_canvas_preview`):

- **Automatic** (`auto`, the default) — screenshot on publish, as described above; subject
  to the two org-wide layers.
- **Off** (`off`) — never screenshot this canvas; it shows the generative cover.
- **Custom** (`custom`) — upload a cover image. It's encoded into the same
  `og`/`card`/`thumb` renditions, **pinned so a publish never overwrites it**, and served
  even when the org-wide auto-capture pipeline is off. Removing it reverts to `auto`.

## Link previews for non-public canvases

A link to a canvas that isn't an open public link unfurls (Slack, iMessage, …) with a
generic canvas-drop sign-in card: the unfurler fetches the link signed out, so by default
nothing about the canvas leaves the instance. The card is titled with the canvas name
from the link itself (`workshop-planner`, for example), which the sharer already pasted.
The name is read from the URL, so an unknown name gets the same card. Its
image is the instance's own `/og.png` on the base URL.

The owner or an editor can turn a canvas's preview on or off with **Settings → Cover
image → Show in link previews** (MCP: `update_canvas` `linkPreview: true` or `false`;
`null` follows the instance default again). An admin can also set an instance default
for **whole-org canvases** under **Admin → Configuration → Access → Link previews for
whole-org canvases** (`access.linkPreviewDefault`): `off` (the default), `title` (title
and description, branded image) or `cover` (also the custom cover). It applies to
whole-org canvases that have no choice of their own; restricted canvases and
password-protected public links show a preview only when turned on per canvas. Anyone
holding the link can see what the default allows, in any app, not just your own
workspace's chat.

A live, published, unexpired canvas whose preview is on unfurls with its **title,
description and custom cover**. An automatic
screenshot is never shown, because it can capture real content: without a custom cover
the card uses the branded image. If the screenshot looks right, the owner or an editor
can press **Settings → Cover image → Use as custom cover** (MCP: `set_canvas_preview`
`keepScreenshot: true`). That keeps the current screenshot as the custom cover, exactly
as if it had been uploaded: publishes stop replacing it and link previews may show it.
**Remove custom image** (or switching automatic previews back on) returns the canvas to
automatic and captures a fresh screenshot of the live version right away; the cover
shows the generated placeholder until that capture finishes. The canvas itself stays behind sign-in, and turning the
setting on or off is audited as a `share_change`. This applies in `oidc` auth mode, where
signed-out unfurls are answered at all.

## Turning it on

### 1. Build an image that includes Chromium

The default image does **not** include Chromium (it would add ~300 MB, and the feature
ships disabled). Build with the opt-in build arg:

```sh
docker build --build-arg SCREENSHOTS=1 -t canvas-drop:screenshots .
```

This installs Chromium and its system libraries into the image. The default build
(`SCREENSHOTS=0`) skips this entirely and stays lean.

### 2. Make it available in the environment

Set the env flag on the running container/instance:

```sh
CANVAS_DROP_SCREENSHOTS=on
```

For a production worker, run as a non-root account and test the bundled
Chromium with `CANVAS_DROP_SCREENSHOTS_SANDBOX=on`. This adds Chromium's
process sandbox to the capture restrictions. The worker reports a launch
failure if the host cannot provide it. Check the service account's browser
installation and OS policy before enabling captures. Keep Playwright and its
matching browser up to date together. Test a new capture after every upgrade.

### Worker settings

| Variable | Default | What it does |
|---|---|---|
| `CANVAS_DROP_SCREENSHOTS_SANDBOX` | `off` | Set to `on` to require the bundled Chromium sandbox and disable system browser fallback. |
| `CANVAS_DROP_SCREENSHOTS_CONCURRENCY` | `1` | Captures processed at once (one browser, N contexts) |
| `CANVAS_DROP_SCREENSHOTS_TIMEOUT_MS` | `20000` | Hard per-capture wall-clock timeout |
| `CANVAS_DROP_SCREENSHOTS_RECYCLE_EVERY` | `50` | Relaunch the browser after this many jobs |
| `CANVAS_DROP_SCREENSHOTS_LEASE_MS` | `120000` | Job lease (a crashed worker's job is reclaimed after this) |
| `CANVAS_DROP_SCREENSHOTS_MAX_ATTEMPTS` | `3` | Retries before a capture is marked failed |
| `CANVAS_DROP_SCREENSHOTS_FAILED_TTL_MS` | `86400000` | Failed-job rows reclaimed after this |
| `CANVAS_DROP_SCREENSHOTS_TOKEN_TTL_MS` | `60000` | Lifetime of the internal capture credential |

### 3. Flip the admin toggle

Sign in as an admin → **Admin → Configuration** → turn **Screenshots enabled** on.
New publishes start getting previews immediately; existing canvases get one on their
next publish.

## Turning it off

Flip the admin toggle off (or unset `CANVAS_DROP_SCREENSHOTS`). Capture stops and
automatic previews are no longer served. Canvases without a custom cover fall back
to generative art and the branded link image. Custom covers and link preview
settings remain in effect.

## Memory note

Chromium is memory-heavy. On a small single-VPS deployment, keep concurrency at `1`
(the default) and rely on the per-job timeout and periodic browser recycle to bound
memory. Scale concurrency up only if the host has headroom.
