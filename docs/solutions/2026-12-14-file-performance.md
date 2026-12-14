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
