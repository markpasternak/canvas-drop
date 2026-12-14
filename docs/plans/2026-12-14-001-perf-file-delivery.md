# File delivery, upload and database performance

[Track the six changes](https://github.com/markpasternak/canvas-drop/issues/214).
Baseline 039ed68, synthetic data only. Ship each change through review, both
database suites, dashboard tests and the CI matrix. Deploy together after the
capacity checks. Keep the prior app and a verified pre-start database snapshot.

1. Measure handler, access, manifest, body completion and event loop delay.
   Limit cardinality and exclude private paths. Restrict local prefix reads to
   the target directory and probe short hash lists directly. Exercise partial
   names, symlinks, missing directories, pending writes, purge and backup.
2. Batch editor multi-select using the existing conditional draft protocol.
   Check conflicts, duplicate paths, interruption and recovery. Target at most
   five requests including verification for 100 distinct 1 KiB files.
3. Eliminate routine identity rewrites and duplicate lookups. Keep authorization
   live. Bound immutable manifest reuse by bytes and entries. Check conditional
   reads, ranges, publish, rollback, revocation and session expiry. Target zero
   row changes for a warm private 304.
4. Isolate archive CPU and bound temporary storage and memory during import
   and export. Verify extracted bytes, size limits, cancellation, parallel
   traffic, cleanup and failure before response.
5. Move browser hashing and archive work off the UI thread, adapt part
   concurrency within 1–3, back off under load and resume. Avoid redundant
   copies of immutable local blobs. Stream Files attachments with single ranges.
   Check integrity and media seeking at 10, 100 and 500 MiB.
6. Project smaller status reads, evaluate audit indexes on both dialects,
   improve responsive marketing assets and verify mixed traffic with 150
   synthetic users, 50 requests/s plus realtime on an isolated small host.
   Coordinate the external polling client separately. Keep the freshness
   check, periodic full verification and publication preconditions.

Do not authorize from a cache, expose private content to shared caches, skip
integrity checks or generate load on the live service. Follow BUILD_BRIEF §13.
