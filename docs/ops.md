# Operations runbook

How to keep a self-hosted canvas-drop instance healthy: **backups**, **restore drills**,
and the **scheduled maintenance** (prune/GC) that bounds its growth. Everything here uses
the server binary's own subcommands — no `pg_dump`, `aws`, or extra tooling — so the same
production image runs the cron jobs.

> The maintenance commands read the same typed config (`CANVAS_DROP_*`) as the server, so
> they act on whichever DB (SQLite/Postgres) and storage (local/S3) the instance is wired
> to. Run them as the app, in the app's container.

> **Turning on the org boundary?** That's a separate one-time cutover (dry-run first, then
> an idempotent backfill) — see the [Tenancy cutover runbook](./tenancy.md).

---

## 1. Backup

Backups from the private pins release use format **v2**. Restore with this
release or newer so that pin references and ordering are preserved. A v1
backup from the preceding release restores with an empty pin list. A missing
pins file in a v2 backup fails validation before restore writes any data.

A backup is a **self-describing directory**:

```
<dir>/meta.json          format version, source dialect, row/blob counts, timestamp
<dir>/db/<table>.ndjson  every row of every table, one JSON object per line
<dir>/blobs/<key>        every content-addressed storage object, verbatim
```

It captures the **whole instance**: the database (all 31 tables) and the content-addressed
storage (every canvas's deployed files). Take one with:

```bash
# Dev (from the repo root):
pnpm backup ./backups/$(date -u +%Y%m%dT%H%M%SZ)

# Production (inside the app container — same binary as the server):
node --conditions=node-dist apps/server/dist/index.js backup /backups/$(date -u +%Y%m%dT%H%M%SZ)
```

> ⚠️ **A backup is sensitive — treat it like the database itself.** It is a cleartext export
> of credential material (password / API-key hashes, `oauth_clients` secrets, session and
> MCP-token rows, plus encrypted Connection credential envelopes) and PII (`allowed_emails`,
> `audit_log` actor IPs). Restrict the backup
> directory to the app user — a `0700` dir on a dedicated volume, not one shared with
> untrusted workloads — and **encrypt the archive before it leaves the host** (`age` / `gpg`,
> or rely on bucket-side encryption + locked-down access). The `backups` volume below is
> deliberately separate from the data volume; keep it just as private.

Compression and off-site copy are yours to own (a backup is a plain directory):

```bash
DEST=/backups/$(date -u +%Y%m%dT%H%M%SZ)
node --conditions=node-dist apps/server/dist/index.js backup "$DEST"
tar -czf "$DEST.tar.gz" -C "$(dirname "$DEST")" "$(basename "$DEST")" && rm -rf "$DEST"
# …then ship "$DEST.tar.gz" to object storage / another host.
```

**Driver-agnostic on both axes.** Because the dump goes through the DB and storage
*interfaces*, a backup taken on `sqlite + local` restores cleanly into `postgres + s3`
and vice-versa. So backup→restore is also the supported way to **migrate** between drivers
(e.g. graduate a trial from SQLite to Postgres, or local disk to S3) — point the target
instance's config at the new drivers and restore.

Connection credentials have one extra recovery dependency. The backup contains their
AES-GCM ciphertext, but deliberately does **not** contain
`CANVAS_DROP_CONNECTIONS_ENCRYPTION_KEY`. Keep that root key in your secret manager and
restore the same value into the target environment before starting it. Without the key,
profile metadata and grants can still be inspected or removed, but any protected profile
fails closed at request time. Recovery is to re-enter each protected header map under
Admin → Connections. In this first release, rotating the root key likewise means replacing
the protected headers on every protected profile; never print or log the old or new key.

---

## 2. Restore (and the drill)

Restore into a **fresh, empty** instance (the command refuses a non-empty database unless
you pass `--force`). It runs migrations first, so the target DB can be brand new:

```bash
node --conditions=node-dist apps/server/dist/index.js restore /backups/20260620T031500Z
```

Restore is **integrity-first**: it pre-flights the whole backup against `meta.json` (every
table's row count, the blob count + total bytes, and the sha256 of every content-addressed
blob) and refuses a truncated or corrupted backup *before* writing anything — so a partial
transfer can't restore silently short.

> **If a restore fails partway,** don't re-point at the same half-filled target. Restore
> writes blobs first (idempotent) then all rows in **one transaction**: on **Postgres** a
> failed insert rolls the database back to empty, so just fix the cause and re-run. On
> **SQLite** (whose driver can't roll back the batched insert) or if the blob copy itself was
> interrupted, reset to a clean slate first — drop the target database / delete the DB file
> and clear the storage directory (or point at a fresh `CANVAS_DROP_DB_PATH` / bucket) — then
> restore again. A re-run on a complete backup is always safe to repeat.

**Run the drill quarterly** (and after any major upgrade) so the backups are known-good:

1. Take a fresh backup (above).
2. Bring up a **throwaway** instance pointed at an empty DB + empty storage
   (e.g. `CANVAS_DROP_DB_PATH=/tmp/drill.db`, `CANVAS_DROP_STORAGE_PATH=/tmp/drill-store`).
3. `… restore <backup-dir>` into it.
4. Sign in and spot-check: a known canvas loads, its files serve, settings/users are intact,
   and an admin-granted Connection still succeeds without exposing its protected headers.
5. Tear the throwaway down.

A green restore is the only proof a backup is real. The automated round-trip
(`apps/server/src/ops/backup.test.ts`) runs this on **both** dialects in CI, but it does
not exercise *your* data or *your* storage backend — the periodic manual drill does.

---

## 3. Scheduled maintenance (prune / GC)

canvas-drop appends as it runs (metering rows on every primitive op; soft-deleted canvases
keep their files as tombstones until reclaimed). One sweep bounds all of it:

```bash
# Reclaim soft-deleted canvases' files + version rows, and prune the metering tables.
node --conditions=node-dist apps/server/dist/index.js purge            # everything eligible
node --conditions=node-dist apps/server/dist/index.js purge 30         # only deleted 30+ days ago
node --conditions=node-dist apps/server/dist/index.js purge 30 dry-run # report only, delete nothing
```

What `purge` does: removes each eligible soft-deleted canvas's actual blob, uploaded-file,
and preview objects, versions, drafts, screenshot jobs, file/KV records, upload sessions,
access grants, and invitations. It retains the canvas identity and audit history as a
permanent tombstone. The CLI also prunes `usage_events` / `ai_usage` older than 90 days.
Per-canvas blob GC (orphaned draft-churn blobs) runs inline after each publish/deploy, so
`purge` is the periodic backstop, not the only reclaimer.

Admins can also preview and confirm individual or selected bulk purges in
**Admin → Canvases**. The UI requires 30 days after deletion; the CLI uses its explicit
`days` argument (zero if omitted). Choose the operator policy deliberately. Both paths
refuse recent pending deployments and mark permanent cleanup before removing storage.
Restore and new publication cannot revive a claimed canvas. A partial failure remains
unavailable and can be retried; filter **Purge state → Cleanup incomplete** to find it.
Completed tombstones are excluded from subsequent maintenance sweeps.

Storage keys are namespaced per canvas, including content-addressed blobs. Cleanup does
not delete another canvas's objects with the same hash. It does not remove separate
backup archives or provider-level object versions. Restoring an old backup can restore
previously purged data; enforce retention on backups and provider versioning separately.
See [Administration](site/self-hosting/administration.md) for preview, confirmation,
offboarding, and Connections procedures.

---

## 4. Recommended cron schedule

A sensible default for a single-VPS install. **Nightly backup, weekly purge**, with local
backup retention so the disk doesn't fill. Times are UTC; stagger them off the hour.

### Option A — host crontab (simplest)

Run on the Docker host (`crontab -e`). Adjust the compose project dir + service name.

```cron
# canvas-drop maintenance — UTC. App service is `app` in /opt/canvas-drop/docker-compose.yml.
CD=/usr/bin/docker compose -f /opt/canvas-drop/docker-compose.yml
BIN=node --conditions=node-dist apps/server/dist/index.js

# 03:15 nightly — full backup into the backups volume, then tar + 14-day retention.
15 3 * * *  $CD exec -T app sh -lc 'D=/backups/$(date -u +\%Y\%m\%dT\%H\%M\%SZ); '"$BIN"' backup "$D" && tar -czf "$D.tar.gz" -C /backups "$(basename "$D")" && rm -rf "$D" && find /backups -name "*.tar.gz" -mtime +14 -delete'

# 03:45 Sunday — reclaim canvases soft-deleted 30+ days ago + prune metering tables.
45 3 * * 0  $CD exec -T app sh -lc ''"$BIN"' purge 30'
```

> `%` must be escaped as `\%` in crontab. `exec -T` disables the TTY so cron can run it
> non-interactively. The backups land on a dedicated `/backups` volume (see below) —
> **never** the same volume as the data it protects.

### Option B — compose maintenance sidecar (self-contained)

`docker-compose.yml` ships a commented‑out `maintenance` service (a tiny `supercronic`
sidecar sharing the app image + volumes) and a `backups` volume. Uncomment them and drop a
crontab at `docker/maintenance.cron` to keep the schedule inside compose — no host crontab,
moves with the stack. The same two jobs as Option A.

### Retention & off-site

- Keep ~14 local daily backups (the `find … -mtime +14 -delete` above); copy at least the
  latest off-host (object storage with versioning, or `rsync` to another machine). A backup
  that lives only on the same host is not a backup.
- If storage is **S3**, the blobs already have a durable home — enable bucket **versioning**
  for point-in-time object recovery and the nightly backup is mainly your **database**
  insurance. With **local** storage, the nightly backup is your only copy: get it off-host.

---

## 5. At a glance

| Job | Command | Suggested cadence |
|---|---|---|
| Backup | `… index.js backup <dir>` | nightly |
| Restore | `… index.js restore <dir>` | on recovery + quarterly drill |
| Purge / prune | `… index.js purge [days]` | weekly |

All three are also available in dev as `pnpm backup`, `pnpm restore`, `pnpm purge`.

## 6. Upgrade checks

Pending migrations run at boot, so upgrading is: back up (§1), deploy the new build,
watch the boot log. A failed migration exits 1 with a `fatal:` line and rolls back
(both dialects wrap each migration file in a transaction), so fix the cause and redeploy.

Migration `0043_deployment-coordination` (September 2026) backfills a publication
token onto every canvas; on Postgres it uses `gen_random_uuid()`, so the server must be
PostgreSQL 13 or newer (the compose stack pins `postgres:16`). After boot, confirm the
backfill on either dialect — expect `0` and two equal counts:

```sql
SELECT count(*) AS bad FROM canvases
  WHERE publication_token = '' OR length(publication_token) <> 32;
SELECT count(*) AS total, count(DISTINCT publication_token) AS distinct_tokens FROM canvases;
```

The boot log line `publication tokens minted …` reports how many rows the repair
touched; it is absent when nothing needed repair. The same repair runs at the end of
`restore`, so a backup taken before 0043 restores cleanly. Upgrade notes per release
live in the install guide (`docs/site/self-hosting/install.md`).

### Unfinished draft imports

A draft upload session lasts 15 minutes. Its temporary objects are stored under
`draft-imports/{canvasId}/`. Run the usual `pnpm purge` maintenance command
to reclaim abandoned staging and expired sessions. Dry runs leave staging alone.
A commit in progress defers permanent cleanup. A later maintenance pass can
retry it. The restored backup verifier checks the hashes of both staged and
permanent content-addressed objects.

## Isolated capacity test

Run the **Isolated performance** workflow manually, or run the command below
from the repository root after installing the locked dependencies. The CI job
runs inside a two-CPU, 4 GiB Linux container with the checkout mounted read-only
and networking limited to loopback. A local run uses the resources of the host.

```sh
(cd apps/server && node --import tsx scripts/benchmark-capacity.mjs)
```

The test creates a temporary local store and SQLite database. It signs in
150 synthetic sessions and joins six rooms of 25, staying within the canvas
connection cap. Over 30 seconds it schedules 50 HTTP requests per second
(HTML, conditional reads, ranges, identity and KV), a broadcast in each
room each second, a paste and a 10 MiB ZIP deployment. It checks every
delivery, range bytes and both published pages. The latency clock starts
at the scheduled dispatch time so a stalled event loop cannot hide latency.
The script exits nonzero on errors, missed throughput or a failed timing
target. Inspect the reported p95, schedule lag, RSS and event loop delay.

This is a short test of a single process including the load generator.
It omits TLS, the external identity provider, screenshot workers, the
minute heartbeat and long-running maintenance. Use a separate test host
for longer soaks, cold clients or regional network measurements. Never
point a load generator at a live instance.
