# From first draft to a team tool · verification

[Plan](../plans/2026-12-12-002-feat-first-draft-to-team-tool-plan.md) · [Tracking issue #166](https://github.com/markpasternak/canvas-drop/issues/166)

Run `pnpm build` and `pnpm test:handoff` from the checkout root with Playwright
Chromium or Chrome installed. The runner uses synthetic examples, isolated
loopback ports and temporary storage. It never uses the working instance.
Each PR records the exact CI run and its own review.

## U1 · First session

The original 125-file upload waited at 118 files for the default rate window.
A bounded retry finished the same unpublished draft. Independent review caught
a blocked navigation dialog hiding Pause, a reset progress value on manual
retry and a first boot that could create a draft before checking configured
limits. The regression suite covers these cases and the corrected sharing text.

After a clean launch with closed stdin, the launcher reported the configured
ports. Pricing Calculator and Service Status appeared as examples, with KPI
Scorecard in Shared. The empty profile skipped seeding. A second boot kept the
same rows. The browser check exercises all three examples, changes the estimate
and checks font and SDK contents, docs and legal pages. The library reflowed at
320, 390, 768, 1024, 1280 and 1440 pixels. Saving a first edit changes the
draft timestamp before the canvas timestamp changes. The example marker
therefore checks both, and clears on a draft save even before publication.

## U2 · Project imports

The built browser test created a Restricted, unpublished draft for each
fixture. With 125 distinct KiB files the local run used three import requests,
195,869 JSON bytes for 128,000 source bytes and 369 ms. For 2,000 files it
used 18 requests, 3,134,694 JSON bytes for 2,048,000 source bytes and
4,375 ms. Timing includes hashing through the draft-ready screen. Counts
exclude canvas creation, inspection of the saved draft and preview reads.
A forced lost commit response recovered after reload with one canvas and
no second batch or commit. Different files were refused. These measurements
describe the local fixtures, not a production load test.

Review caught a same-tab folder selection reset, a publisher missing the
upload-session dependency in its sweep, and a purge that could finish before
the final copy. Unfinished objects stay outside the legacy blob prefix.
A leased import keeps its manifest through expiry and blocks permanent purge.
Local writes replace complete files atomically. Cleanup includes interrupted
temporary writes. Restore checks the staging hash. A stale warning from a
concurrent live deployment survives the draft update. The test matrix also
covers an editor losing access during copy, cancellation, mismatched sizes,
duplicate paths, conflict attribution and the separation from keyed deployment.
The Postgres and S3-compatible import test runs in CI.

## U3 · Publication and access

The browser journey publishes the recovered draft, follows the owner-only
action in a new tab and edits a handoff without sending it. The review and
Share layouts fit 320, 390, 768, 1024, 1280 and 1440 px. A separate CSV-only
upload follows the encoded file link through publication and Share. An
in-process test reads the exact bytes at the link in a captured access
email. Decode raw URL path segments once to preserve literal percent escapes
and reserved characters. Reject encoded separators.

The HTTP and MCP checks use the same point-in-time projection. A roster
the manager cannot view does not contribute membership evidence. Removing
a direct grant can leave another grant in place. The tests cover team
membership, observed and hidden grants, disallowed sign-in, a revoked grant,
legacy guests, pending invitations, the owner, expiry and password checks.
Preview tests distinguish gated custom covers from automatic screenshots.
If a gateway or page supplies its own preview, the UI says so.

Review caught stale grants during first publication, password changes after
saving access, delayed removal checks and a broken file-only handoff.
Recheck visible roles before publishing, compare the verified protection
settings before recommending a copy, and keep a failed publication-link
lookup out of the invitation flow. A fresh preview checks both the URL and
the protection snapshot. No real mail or provider calls are needed.

## U4 · Editing and selective recovery

At 390 × 844, the first editable line moved from about 560 px down to 367 px.
The fifth line ended at 470 px. The selected path and save state remain in view.
Chromium switched the preview between 390 and 1,280 CSS pixels, then entered
full screen and stopped scripts. Keep the same iframe across a layout change.
The earlier two-frame design could leave a script running behind the dialog.
Run the saved entry's local-reference checks relative to the served root, even
when the only HTML file is nested.

With one changed line and a 1 MiB unrelated asset, comparison made four
requests for history. Two read manifests and two read the selected text. No
ZIP, unrelated file or automatic draft write was requested. The bounded line
diff falls back to the two read-only sources. The browser restored 124 seats
to a draft, reopened the dialog to check the destination, verified 140 was
still served, checked a sibling draft note and published 124 at the same link.

The immutable release ID protects against a reused version number. Closing a
comparison on a current-version change and dropping a removed row also prevent
stale previews. The draft write checks the source, actor, live membership,
destination hash and draft revision, with a shared lock on the Postgres
source. Tests cover truncation, pruning, lost grants, account blocking,
removed memberships, absent files and stale writes. A conditional read lets
the reviewer examine the right file. Evict cached draft contents on settlement
even after a dropped response. The HTTP and MCP checks run the same journey
with a viewer denial. The UI review and independent server review led to the
single-frame, membership, truncation and stale-cache regression cases.

## U5 · Search, the library and private pins

Before this round the command palette filtered a limited owner list. The
current query applies authorized scope and search text before the page
boundary. The overlapping two-organization fixture asserts two prepared
statements per repository search page (results plus count), independent of
the result count. The effective public-link setting is resolved separately.
Visibility at the gallery rung checks both the global and per-owner switches.
Turning either off hides stale public rows, including from facets, pins and
template cloning. A separate direct or team grant still works. A single
file with no HTML entry gets an encoded link for an authorized viewer.
A password gate or ambiguity with multiple files keeps filenames private.

Pins store two references and an ordering value. A stale swap must affect
both rows or be rejected. Browser writes are serialized per account. The
initial backup inventory test caught a missing table. Format v2 includes
pins, rejects missing files, and prevents old readers silently dropping them.
The preceding v1 backup restores with no pins. Populated 0049 → 0050 tests
preserve a draft, grant, alias and upload session on both dialects.

Run `pnpm build` then `pnpm test:handoff`. The library fixture uses a fresh
instance so the extra 32 creates stay inside normal rate limits. It locates
a result outside page one, operates menus by keyboard, moves and removes
pins in another browser context and verifies the result after reload.
The selection count stays visible at all six widths in light and dark
layouts. Back returns to the same part of the list. A delayed page cannot
act on a previous selection. Participant-only accounts can manage pins from
Shared. Tests cover a late search, an account switch, a blocked account
and a late mutation. A document whose identity changes stays paused.
Only the original editor with fresh access can copy an unsaved text buffer.
The buffer lives in memory and will not survive a full reload.
