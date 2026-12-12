# Serve a seek without reading the whole file

The old handler returned the correct 206 after fetching, copying and slicing
a full blob. Exercise the storage boundary too. Use the same authorized
manifest entry for the length, content hash and storage key. Resolve the
current MIME from the path so legacy recordings and cross-extension renames
agree across HTTP, the editor, version inspection and MCP.

- Parse the single range before opening the object. Local reads use inclusive
  offsets on one file handle. Limit the Web stream queue to one chunk.
  Abort pending S3 operations on disconnect and cancel any response whose
  range or length disagrees. Never send mislabeled bytes to a player.
- Send no body on HEAD. A discarded open stream can hold a file or S3 socket.
  Conditional requests precede range selection. Use a GET to test [range
  handling](https://www.rfc-editor.org/rfc/rfc9110.html#section-14.2).
- Preserve the effective public access result through serving. A signed-in
  viewer can still have access while public links are paused. An editor
  shortcut that skips the public check gets private cache headers.
- A native player cannot set the draft editor's custom hash header. Pin its
  URL to the displayed hash, authorize each seek, and request a new manifest
  on explicit refresh. A replacement must never trigger the text query or
  discard another file's unsaved buffer.

## Checks

A local instrumented read of a 22 MiB test object at offsets 23,068,572–73
returned two bytes. Node's underlying file stream counted two bytes read.
After reading one 64 KiB chunk of a separate full stream, waiting 40 ms and
canceling, that stream had read 192 KiB. Both handles closed. The precise
read-ahead depends on the runtime and timing.

The browser handoff uses a synthetic MP4 with a long, escaped name. It checks
local playback metadata, a private draft seek, narrow layouts, pausing
behind other panes and dialogs, publication, HEAD, both range URLs and
Share. Local Chromium also played an MP3 and showed retry for invalid media.
Test the actual browser and codec combination for any production upload.
The CI storage smoke reads a full object and a suffix from the S3-compatible
service. No production content is needed for these checks.
