# First publish from a clean development instance

## Check the page and its assets

A Published label reflects a version pointer. The volume fixture can produce
one with an empty manifest. Three cards opened from the original fresh seed
all returned “No home page”. Reserve `pnpm seed:canvases` for pagination and
exercise a genuine `index.html` on first boot. Keep the showcase script's
screenshot toggle and enqueue operations out of the default development path.

Run `pnpm dev` with isolated SQLite and storage paths. Check the sample URL
from the dashboard, change the input in Pricing Calculator, then restart.
The same three canvases should remain. Check `CANVAS_DROP_DEV_SEED=0` with a
second empty directory. Existing data is deliberately left alone.

Check MIME types through the development proxy. The SPA fallback can return
HTTP 200 and HTML for a missing font or SDK route. On a clean checkout, also
start development with stdin closed. The SDK watcher must complete the first
build and remain alive for changes.

## Preserve the distinction between saving and publishing

The Create flow uploads individual files into a draft. In a local 125-file
test with the default management rate limit, the server paused the upload at
118 saved files and requested a 59-second wait. The exact count depends on
other traffic. The same draft reached 125 files with no publication.

- Honor a bounded Retry-After on an explicit rate_limited response only.
  Retry the same read or conditional write once with its original precondition.
  A pause, navigation or second rejection must leave normal recovery intact.
- A timeout can hide a successful write. Re-read saved paths and compare hashes
  before resuming an uncertain write. Do not retry create or publish implicitly.
- Count acknowledged files. A complete upload still needs a publish decision.
  The existing staged deploy API activates a version. A faster bulk draft
  uploader would need a separate draft destination and explicit conflict checks.

## Check guidance against the actual resolver

Audit dashboard help, the site, the agent guide and skill together. People and
team grants survive changes to general access. Public visitors can use expressly
approved public Connections. A gated link preview can include an authorized
custom cover but never an automatic screenshot. Successful link checks alone
cannot detect contradictory guidance.
