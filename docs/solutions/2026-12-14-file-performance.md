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
