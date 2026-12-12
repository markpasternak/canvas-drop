# Measure MCP request work separately from model and network time

[Issue #190](https://github.com/markpasternak/canvas-drop/issues/190) · [Plan](../plans/2026-12-12-012-feat-mcp-speed-plan.md) · [Client examples](../site/agents/mcp.md#short-workflows-in-claude-and-chatgpt)

## What changed

The HTTP handler builds a fresh MCP server with the authenticated caller on each
request. Building every Zod input declaration there made even a small `whoami`
call expensive. Keep static schemas, hints and descriptions in
`apps/server/src/mcp/tool-descriptors.ts`. Keep the server, transport, permission
checks and closures per request. Never cache a user, result or token in the
descriptor table.

A full manifest can dwarf a changed file. Read a path and publication token
together. For an explicit publication, merge the changed paths with that
version's manifest, then use the existing staged upload and guarded activation.
Use a separate draft import when publication wasn't requested. Size checks at
finalization run in groups of eight. Drain the group before releasing its lease
on failure. This bounds concurrent storage calls and preserves deterministic
error order.

## Reproduce the comparison

Run `pnpm benchmark:mcp` in this checkout. Run `pnpm benchmark:mcp --baseline`
to exercise the previous call patterns against the updated server. For a
historical comparison, copy only `apps/server/scripts/benchmark-mcp.ts` into
a disposable checkout of `f94af82` after installing its locked dependencies,
then run `pnpm --filter @canvas-drop/server exec tsx scripts/benchmark-mcp.ts --baseline`
there. The script creates an in-memory SQLite database, blob store and synthetic
OAuth identity. It sends HTTP requests in process via Hono and reports only
task labels, counts, body sizes and timing.

The fixture contains 24 owned canvases. One has an HTML page and 47 scripts.
The publish changes one script. The draft adds three short text files.
For a separate search starting with only the project ID, find all occurrences
of one declaration across those 51 draft files. The older server needed a
manifest and a read per file. [Draft search in #193](https://github.com/markpasternak/canvas-drop/pull/193)
does this in a single bounded page for this fixture. Large drafts can need
several pages. The final discovery cost includes draft search, reviewed publication and the image copy schema.
For the historical run, creation returned the one-time key, listing projected
full settings, metadata used the manifest and a separate canvas lookup, the
publish sent a staged manifest and the draft used three conditional creates.
The new flow asks for key-free creation, brief listing, a metadata-only lookup,
`publish_changes` and one inline `import_draft`. Setup and the initial full
deployment are excluded.

| Task | Calls before → after | Request bytes before → after | Response bytes before → after |
|---|---:|---:|---:|
| Discover tools | 1 → 1 | 58 → 58 | 56,082 → 52,557 |
| Create a Restricted canvas | 1 → 1 | 129 → 154 | 2,797 → 482 |
| List 24 managed canvases | 1 → 1 | 105 → 120 | 37,955 → 9,689 |
| Check a file and publication token | 2 → 1 | 275 → 188 | 17,323 → 399 |
| Publish one change across 48 files | 3 → 1 | 6,181 → 276 | 804 → 635 |
| Add three draft files | 3 → 1 | 615 → 335 | 55,836 → 499 |
| Search 51 editable draft files | 52 → 1 | 8,707 → 170 | 84,794 → 300 |

The wire counts include JSON-RPC envelopes and any event framing. The new
publish result includes both structured content and the equivalent JSON text
for clients that consume only text. Running the previous list and draft
requests on the new server returned 27,513 and 44,217 bytes respectively.
Compact serialization benefits existing clients even before they use the
new options.

On Node 26.15.0, three paired runs measured median in-process `whoami`
responses of 6.37, 5.97 and 7.69 ms before the change and 3.25, 5.33 and
4.45 ms after it. Each sample used five warmups followed by 31 timed requests.
Other runs during heavy local testing varied considerably. This harness
excludes hosted client behavior, network latency, model inference, user
approval and external storage. Use sizes and call counts for repeatable
comparisons.
