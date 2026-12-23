# Preview a published version and play its recordings

[Issue #234](https://github.com/markpasternak/canvas-drop/issues/234) · 23 December 2026 · Two units, in order

An editor published a first cut as `film.mp4`, replaced it with a second
cut at the same path and is working on a third. From **Versions**, they
can play and seek through the first cut. Closing the preview leaves the
second cut live and the third in the draft. There is no restore, ZIP
download or temporary publication.

## What people see

| Where | Action | Result |
| --- | --- | --- |
| A version with a standalone recording | **Preview** | Open the player directly. Press Play to start. |
| A version with a home page | **Preview** | Open the site using that version's HTML, styles, scripts and relative assets. |
| Any version containing a recording | **Inspect** → choose a file → **Play recording** | Play just that file, even if the site has no home page or its JavaScript no longer works. |

Use one full-screen view with a persistent header outside the content.

> **Previewing version 7** · 12 December 2026 · film.mp4 | **Close preview**

Show the published date and selected path. Keep **Restore to draft** and
**Make current** in Versions, behind their existing confirmations. Close,
Escape or Back returns to the same row or selected file, preserving focus,
scroll position and any comparison. A direct link closes to Versions.
Stop playback and tear down the frame on exit or a change of target.

Only offer a row preview for a ready version with a supported entry and
an immutable ID. Keep **Inspect** and **Download ZIP** available for other
files. Never load a player or run project code while listing or comparing
versions. Omit the preview action when the ID is missing and offer a refresh.

## U1. Play the exact recording from history

- [x] In [version history](../../apps/server/src/canvas/version-history.ts),
  share the existing inspection lookup. Match canvas, positive version
  number, immutable version ID, ready status and manifest. Derive the
  player target from `rootEntry` or an exact selected audio/video path.
  Use `mimeFor(path)` for older uploads. Read the stored hash and length
  from that version alone. Never resolve a missing file against live or draft.
- [x] Add authenticated GET and HEAD under
  `/api/canvases/:id/versions/:number/preview/:versionId/`. Start with exact
  media paths. Encode each path segment once. Recheck the existing owner
  or editor management grant and version on every request, including seeks
  and retries. Match Inspect's read access on archived and disabled canvases.
  Deny viewers, public visitors and unrelated admins. Keep the public
  serving routes unchanged.
- [x] Stream with [assetResponse](../../apps/server/src/canvas/asset-response.ts)
  and the existing storage driver. Preserve byte ranges, inline media MIME,
  validators, disconnect cancellation and private, no-store responses.
  A seek reads only the requested range. Never assemble a ZIP or buffer a
  full recording in the application. Browser buffering is expected.
- [x] Add the view to [Versions](../../apps/dashboard/src/routes/canvas.versions.tsx)
  and [Inspect](../../apps/dashboard/src/components/VersionInspection.tsx).
  Reuse [MediaPreview](../../apps/dashboard/src/components/MediaPreview.tsx)
  without the draft tools. Use native controls, inline mobile playback,
  fullscreen, metadata preload and no autoplay. Key the player by version
  ID and path. Retry only the same target. Recheck access and availability
  on failure. If the file is still available but playback failed, offer
  Retry and mention browser format support without guessing the cause.
- [x] Support a signed-in dashboard link to the same view using validated
  search fields on `/canvases/$id/versions` for number, ID and optional path.
  Extend MCP `inspect_version` with an opt-in preview request using the
  same service, editor role and target checks. Return the target type,
  path and dashboard link. For clients reading bytes, expose the matching
  range URL behind the [MCP bearer guard](../../apps/server/src/mcp/routes.ts).
  Keep tokens out of URLs and bytes out of tool results. Preserve ordinary
  inspection's bounded reads. Test both transports and the role matrix.

**Proof.** Extend the [browser handoff](../../scripts/test-handoff.mjs)
with two visibly distinct playable clips at the same escaped filename
and a third, unpublished edit. Play, seek, enter fullscreen and close v1.
Verify the decoded clip by dimensions or a known frame and compare returned
range bytes with v1. Repeat inside a multi-file canvas with two recordings.
Verify v2 still plays at the shared link and the draft hashes are unchanged.
Check the network trace for zero restore, publish, draft creation, ZIP or
unrelated media requests.

## U2. Open the whole site with the editor preview

- [x] Extend the same version path and MCP preview request to sites.
  Share [draft preview](../../apps/server/src/routes/draft-api.ts) asset
  resolution and response handling after each source has resolved its own
  manifest. Keep the number and ID in the URL prefix so later requests
  for CSS, scripts, linked pages and embedded films stay on that version.
  Use `decodeAssetPath`, `resolveAsset` and the canvas's present SPA setting
  for site navigation. Explicit file selections always require exact paths.
  Never call `drafts.getOrCreate` or inject the page editing script for history.
- [x] Extract the frame and width controls from
  [DraftPreview](../../apps/dashboard/src/components/DraftPreview.tsx).
  Supply a version source with its own URL and file metadata. Reuse Fit,
  Phone and Laptop, refresh and opt-in classic JavaScript. Keep draft
  autosave, Run latest, link checks, editing and cover controls in the
  editor. A new tab opens the labelled dashboard view with scripts off.
- [x] Keep the editor's opaque sandbox in the frame and server response,
  including direct document loads. Preserve frame restrictions and
  `nosniff`. Reset script consent on a version change. Add a history-only
  content security policy restricting subresources to the selected version
  and embedded assets. Block form submissions and network API calls.
  A hard-coded live film URL must never silently show the newer cut.
  Explain the limits above the frame with “Some features may be unavailable.
  This preview uses saved files only.” Keep the separate player available
  through Inspect.

**Proof.** Open a site with changed CSS, a nested page and a replaced
relative video. Verify the old styling, navigation and playback, then
publish another version while previewing and seek again. Test missing
assets, ambiguous roots, classic scripts before and after consent, blocked
live requests and the existing draft preview workflow. Check phone and
desktop layouts, keyboard navigation and focus return.

## Boundaries and release checks

- History covers retained published files. The existing ten-version policy
  and explicit deletion still apply. No snapshots of runtime uploads,
  KV records, identity, permissions or external services. ES modules and
  signed-in SDK features retain the editor's limitations.
- Test refusal first on both database engines. Cover role loss, mismatched
  canvas or ID, deleted and pruned versions, number reuse, missing blobs and
  invalid paths. Refuse further requests with a private, non-cacheable
  response. When the dashboard detects the loss, close the preview with
  an unavailable message. Already buffered bytes cannot be recalled.
- Check GET, HEAD, partial and unsatisfiable ranges, conditional requests
  and cancellation on local storage and S3-compatible storage. Exercise
  both URL modes. Verify no draft is created when none exists, no live
  view is counted, and the publication token, covers and sharing stay intact.
- After approval, track both units in one issue. For each PR update the
  [editor guide](../site/authoring/editor.md), [MCP guide](../site/agents/mcp.md)
  and [project status](../project-status.md). Rebuild docs and run lint,
  typecheck, both database suites, dashboard tests, build and the browser
  handoff. Complete independent review and required CI before merging.

Design references include [D11 and §12](../../BUILD_BRIEF.md),
[media streaming](../solutions/2026-12-12-static-file-hosting.md) and
[editor preview revisions](../solutions/2026-12-12-editor-and-assets.md).
