# Static file hosting and media playback

Tracking issue #178. One unit spans serving and the experience that uses it.
Keep existing deployments, URLs, upload limits and access controls intact.

## U1 · Publish and play a standalone file

- Stream published, raw draft and preview assets through the storage interface.
  Request only the selected bytes from local disk and S3. Avoid an open body on
  HEAD, invalid requests or revalidation. Send accurate MIME, length, range,
  cache and validator headers. Preserve protected content and SVG handling.
  Keep transformed editor HTML outside the raw-byte path.
- Resolve a single video or audio file at the canvas root and at its exact file
  URL. Never apply SPA fallback to media. Keep HTML precedence and explicit
  selection for other projects. Align deploy warnings and management results.
- Show a native player when choosing media, reviewing a draft and editing its
  files. Allow play, seek, download and replacement. Handle unsupported codecs,
  narrow screens, stale files and canceled playback without running a page.
- Existing MCP file, draft and deployment tools use the same manifests and
  published URLs. No new mutation, role, credential or API key is needed.
- Verify rejection and stale reads, GET and HEAD semantics, byte counts,
  cancellation, local and S3 storage, real playback, publication and sharing.
  Run both database suites, dashboard tests, production build and browser journeys.
  Complete independent review and merge only after the required CI matrix passes.
