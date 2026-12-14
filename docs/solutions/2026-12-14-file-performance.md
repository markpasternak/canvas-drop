# File delivery and upload measurements

## Isolate the operation being timed

The Node adapter finishes sending after the Hono chain returns. Use
`request:end.durationMs` for handler time and `request:transfer.elapsedMs`
for the server-side response lifetime. The latter ends when Node closes
the response. It excludes downstream proxy buffering and browser rendering.
Compare gateway, access, manifest and open segments for assets. These include
middleware overhead. Split deploy status, manifest and blob requests. Do not
put paths, filenames, account IDs or query values into metric dimensions.

Use `complete` before aggregating body bytes. Interrupted responses have no
confirmed byte count. Lengthless responses are unknown. HEAD, 204 and 304
count zero. For throughput divide total known bytes by elapsed seconds in
a wall-clock window. The minute log reports RSS and sampled event loop delay
at 20 ms resolution.

## Keep scans inside the requested namespace

On a warm local synthetic fixture of 8,203 files, listing one 48-blob prefix
fell from 34.55 ms median on 039ed68 to 0.19 ms (30 repetitions, three
warmups). This measures filesystem work alone. Validate every directory
component before jumping to the subtree. A partial leaf still filters the
entries inside it. A full backup and the purge option for interrupted writes
retain their original scope. Probe at most eight distinct hashes on local
storage. S3 retains paginated prefix listing rather than one HEAD per key.

## Editor multi-select

For 100 distinct 1 KiB files the editor uses begin, one batch, commit and
one verifying read. Reuse that verified draft in the query cache. If a
network failure leaves the result uncertain, reload the current draft.
Never send concurrent single-file writes to a manifest. Preserve the hash
for every observed replacement and require missing paths to remain absent.
A post-commit mismatch needs a review message, even if the save succeeded.

A local authenticated fixture on SQLite counted 101 versus 4 requests,
1,110 versus 56 statements and 1,551,471 versus 43,466 response bytes.
The batch sends 157,319 bytes instead of 102,400 due to base64 and metadata.
Keep a direct binary upload for a single small file. Use the existing
numbered binary protocol for large files.

## Private responses

With a live OIDC cookie and an org-owned restricted canvas, repeated reads
by its owner went from 15 SQL statements and two changed rows to five
reads and zero changed rows. A 32-request conditional burst fell from 480
statements to 160. Viewer grants, public links and a cold manifest require
additional reads. Never cache those authorization decisions.

The five-minute interval coalesces expiry and last-seen writes. Session
validity, the account, admission and derived org membership are read live.
A file can be the first request to renew a cookie. Hono's raw Response
does not inherit prepared cookies, so carry the session cookies to the
final response and make any such response private and uncacheable.
Otherwise a fresh server expiry would suppress the next JSON renewal and
the browser could sign out early. Cover both 200 and 304.

Only ready manifests are cached, with limits of 128 entries and 8 MiB
serialized. Match the canvas and the currently authorized version. Enforce
the pending-to-ready transition in SQL so a cached payload stays immutable.

## Archive lifetimes

Raw ZIP uploads count bytes into a private file before lazy inflation. The
storage batch holds up to eight small blobs or 8 MiB, with one large entry
processed on its own. Allow memory for the current uncompressed file too.
Inline MCP and page authoring start with buffered payloads and share the
inflation limit. Prefer staged transfers for large data. Recheck authority
after the upload and guard the final conditional update. A disconnect before
commit must not advance the pointer. After commit, read back the publication.

Exports open one input at a time, store precompressed media and use native
asynchronous compression for text. Complete the ZIP before sending headers
so a missing blob never returns a successful partial archive. Keep a private
temporary directory per job and unlink the finished archive before sending.
Bound concurrent uploads, inflation and downloads together to two per process.
Allow space for two largest archives in the OS temporary directory, including
ZIP overhead. A slow reader occupies a slot until finish, abort or the ten
minute deadline. Keep the directory private and subject to normal OS cleanup
in case of a crash during creation.

In three quiet local runs, exporting 32 MiB of random MP4-shaped data took
91 to 102 ms including reading the output, down from 374 to 393 ms. The
maximum gap between 10 ms timer callbacks was 12 ms. Concurrent 1 KiB range
reads completed during export. Verify extracted SHA-256 separately from the
timer. Results depend on disk, CPU and competing work.

## Large transfers and Files

A wave waits for its siblings to settle. Count only server-confirmed parts.
On a permanent failure, keep any confirmed siblings for resume and skip all
retries. On a transient error wait for the longest requested delay. Retry
only failed indices, one at a time. Never parallelize assembly or publication.
When progress drops substantially, try a smaller wave. The scheduler respects
reported data saving, constrained networks and low device memory.

The browser proof used Chromium at 390 by 844 with a signed-in transfer
handoff, local storage and an H.264 sample padded to 10, 100 and 500 MiB
using an MP4 free box. All three SHA-256 digests matched after publication.
The transfer used 2, 13 and 63 parts respectively, with at most three in
flight. Playback started and seeking to 3.25 s succeeded. These loopback
fixtures exercise byte integrity, cancellation paths and media handling.
They do not measure upload bandwidth over a cellular connection.

On local storage promote only matching staged and final immutable digests
within one canvas. Hard links rely on every write using atomic replacement.
If both paths already point to one inode, POSIX rename can leave both
names in place. Explicitly remove the temporary link. Keep copy as the
fallback for unsupported filesystems. Files uploads have independent
identities. Check their runtime permissions on every new range and keep
their existing attachment and MIME safety rules.

## Polling and SQL

Read only the current version ID, number, release ID and timestamp for
deploy status. Authenticate and resolve the current publication before
comparing the ETag of the complete JSON response. A status validator cannot
replace a publication token or prove that the bytes still match. When idle,
check infrequently, verify fully on a schedule and recheck on activity.

On a synthetic history of 137,134 rows with about 94% denied sign-ins, the
partial activity index used 580 KiB on SQLite and 1,120 KiB on PGlite.
Both planners used it for a single action. Median list-and-count times
fell on both engines in the mixed and single-action samples. The filtered
totals stayed at 4,113 and 2,742. Keep the matching literal predicate on
eligible queries. Preserve queries including denied sign-ins and all
existing audit events. A rollout builds the index once. Rehearse on a copy
before restarting a large installation and budget for the index build lock.

## Realtime

In the mixed traffic test, one publish in each of six rooms meant checking
150 recipients at once. Reuse the live domain, allowlist, team and editor
rules with bounded queries by room and organization. Parse the policy once
per check. Grant results expire with that check. Legacy guests still use
their own principal. Serialize overlapping checks per room and wait for any
queued revocation before completing a publish. A former editor must prove
the current password version, just like a new viewer. Only the authenticated
upgrade middleware can attach that proof.

See the [isolated capacity test](../ops.md#isolated-capacity-test) for
limits. Compare the same hardware and traffic. Concurrent compilers and
swapping on a developer laptop can dominate tail latency, even when all
messages arrive.

## Landing page

Regenerate narrow WebP candidates with `pnpm landing:images` after
replacing full-size artwork. The standard chat and landing capture scripts
do this automatically. Keep full-size links, image dimensions and native
lazy loading. Measure cold navigation on mobile and desktop, then check
later slides and the no-script flow.
