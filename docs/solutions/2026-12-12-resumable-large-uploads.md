# Resuming a large file without publishing a partial version

[Plan](../plans/2026-12-12-008-feat-resumable-large-uploads-plan.md) · [#183](https://github.com/markpasternak/canvas-drop/issues/183)

## Storage and request limits

Keep the single-request limit for ZIP entries, whole blobs and runtime Files.
The optional resumable limit only changes the allowed size of a verified
manifest entry. It cannot exceed the total canvas allowance. S3 also needs to
be able to copy the assembled draft object into the canvas store.

The browser hashes in 2 MiB slices. The 8 MiB transfer unit fits S3 multipart.
Retrieve one part at a time, verify the full digest and recheck access on the
iterator's last advance. Local rename and S3 multipart completion happen only
after that advance. A digest error after the last yield must still discard the
temporary file or abort the multipart upload. Configure a bucket lifecycle
rule for incomplete multipart uploads left by a process crash.

## Recovery

Numbered raw writes are idempotent. Retry those on transient errors. A new
session may reuse matching parts for the same canvas, actor, upload channel,
hash and size. Only an accepted part extends the active window. Cleanup checks
the active session set before removing abandoned parts. HEAD can reach a GET
handler in Hono, so only POST may trigger assembly.

Editor selections that include a large file carry the previously observed
hash of each replacement into a single conditional draft commit. A paused
direct publication remembers the original live precondition for this tab,
account and project. A different live version requires a fresh decision.
Renewed sessions must preserve this check even when every byte already exists.
A slow finalize checks the actor again and fences the terminal write and
lease release against the original claim. An older request cannot consume a
newer attempt's lease.

## Verification

The browser suite interrupts an MP4 upload, reloads the tab, checks the
acknowledged indexes, simulates a transient error, replaces the recording,
plays and seeks, then publishes another version with a second file. Tail
reads distinguish the three cuts. A separate local Chromium check at 375 px
saved an exact 524,288,000-byte MP4 with a valid padding box in 63 requests,
matched the source SHA-256 and received a 206 for the last four bytes.

For a release, repeat with a temporary restricted canvas. Check anonymous
access, authenticated ranges and the preview job, then remove the test canvas.
No schema migration is required.
