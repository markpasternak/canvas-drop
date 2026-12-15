# Serving a published cover to signed-out readers

The [earlier design](2026-10-01-link-unfurls-and-preview-covers.md) intentionally
ignored automatic screenshots. Pinning the screenshot worked because it changed
the cover type. Keep that meaning for the old `on` setting and `cover` default.
An explicit automatic policy can now release a current screenshot for a whole-org
canvas without a password. New installations start hidden. The nullable text
column already stores the per-canvas policy. No data backfill is needed.

- Keep capture and disclosure independent. Resolve the choice in the shared
  service and check liveness for every card and image. A crawler name selects
  metadata formatting. It conveys no permission.
- A capture job must be done for the current publication, and the OG bytes must
  exist. Skipped jobs relinquish their own lease. A custom upload invalidates
  the completion marker before writing shared keys, even if a later write fails.
  Returning to automatic invalidates old proof before requesting a fresh capture.
- Include a digest of the publication and capture revision in automatic URLs.
  Recheck permission after reading the bytes and reread the canvas after the
  asynchronous policy check. The per-canvas lock assumes the supported single
  application process. Distributed writers would need versioned object keys or
  equivalent coordination.
- Warn before widening the audience. Wait for a settings save before copying.
  In chat, compare the policy and publication again at confirmation. Return
  thumbnail bytes only in app metadata on request. The client can work with
  text when a host omits metadata.
- To stop inheriting automatic covers, set the instance default back to its
  previous value. Check explicit choices separately. Never promise that a chat
  service will revoke an image it already cached.
