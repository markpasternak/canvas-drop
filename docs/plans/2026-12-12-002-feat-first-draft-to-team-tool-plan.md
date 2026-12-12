# From first draft to a team tool

12 December 2026 · Approved · Six sequential PRs · [Tracking issue #166](https://github.com/markpasternak/canvas-drop/issues/166)

## The release test

A maker brings an AI-built workshop planner to Canvas Drop. They import the
built project, preview it on a phone, publish it privately and give Alex access.
Alex opens the link with the right account, finds it again by title and pins it.
The maker changes the capacity, publishes and restores an earlier version. Alex
keeps the same bookmark. Repeat the maker's content and sharing actions over
MCP with the same identity. An unrelated account learns nothing about private work.

Use one fixture and three isolated accounts to demonstrate the whole story.
Make this an automated browser test and repeat it against the release candidate.
The public homepage will offer a small, clearly labeled simulation of that same
story. No real content, sign-in or write is needed to try the simulation.

## Why this scope

The [November round](2026-11-01-001-feat-full-scope-ux-plan.md) already shipped
draft-first creation, recovery, version inspection, improved discovery and
responsive polish. The December review of `6be502e` found these gaps.

- Three Published starter records opened a missing home page. A local fix now
  seeds three working examples. The first screen still suggests sharing a
  starter the maker never touched.
- A 125-file upload hit the management limit. Local recovery handled the
  59-second wait after file 118. A tiny project should not need that wait.
- A successful publish can still leave the recipient unable to open the link.
  Removing one grant can leave another valid path.
- At 390 px the first editable line was about 560 px down. A one-line change
  required reading two complete sources. The stable link itself worked across
  the verified 124 → 140 → 124 seat sequence.
- Command search pages through the managed library. The user must know to look
  elsewhere for a teammate's tool. The current agent reference also leaves
  organization Gallery browsing explicitly deferred.

### Proposed acceptance targets

| What we measure | Release test |
| --- | --- |
| First useful result | From a fresh development start, every starter opens and one changes visibly when used. Opting out shows the empty library. |
| Draft throughput | With default limits, a 125-file fixture of distinct 1 KiB files needs at most 10 draft import requests. A 2,000-file fixture of the same size fits one default management window. Both end unpublished. |
| Handoff | In separate browser sessions, Alex cannot open the Restricted link before a grant, can open after it, retains team access when direct access is removed and loses access when the last grant goes. |
| Editing | At 390 × 844 the selected file and at least five lines of the example are visible on entry. A one-line edit and restoration can be reviewed without downloading the other assets. |
| Return use | A viewer finds an authorized item beyond the first page by title, opens it from the keyboard, pins it and sees it on a second device. Removing access removes the result on refresh. |
| Public demonstration | A visitor changes 124 to 140 seats and back at the same example address. The demo sends zero network requests after the page assets load. |

Use these thresholds for repeatable tests. The later pilot should record time to the first
successful open by a different person and the first place either person needed
help. Keep measurement local. No product telemetry is part of this release.

## Delivery order

| PR | Branch | Product outcome | Main engineering risk |
| --- | --- | --- | --- |
| 1 | `feat/product-review-2026-12` | A working first session | Existing data and development defaults |
| 2 | `feat/draft-import` | Fast, resumable import | Draft integrity and blob lifetime |
| 3 | `feat/publish-and-share` | A recipient can open the link | Identity, private metadata and overlapping grants |
| 4 | `feat/editor-and-history` | Focused editing and selective recovery | Concurrent edits, pruning and large assets |
| 5 | `feat/find-and-pin` | One place to find and keep tools | Cross-account visibility and pagination |
| 6 | `feat/interactive-first-run` | Public story, agent onboarding and release proof | Preview isolation and docs accuracy |

Merge in this order. PRs 2 and 3 have distinct service boundaries. PR 4 reuses
the draft conflict behavior from PR 2. PR 5 reuses the access distinctions from
PR 3. PR 6 documents actual merged behavior and reruns the whole journey.
Every PR includes its own tests, applicable docs and MCP coverage. Each leaves a
usable product if the following PR has to wait.

## PR 1 · Give the first session a working example

- [x] **U1a** Review and carry forward local commit `a0c8220` from the
  [first-publish evaluation](2026-12-12-001-first-publish-review.md). Preserve
  the three real examples, recovery on a bounded Retry-After, accurate progress,
  clear live versus management links, dev SDK and route fixes, phone layout,
  admin page titles and corrected human and agent documentation.
- [x] **U1b** Identify starter examples explicitly in the local library. Give
  them a useful first action and exclude untouched examples from the personal
  resume prompt. Keep user-created canvases with a similar title or tag
  unaffected. Keep the 100-record fixture opt-in. Print actual ready addresses
  after the services answer, including port overrides.
- [x] **U1c** Add a repeatable, isolated first-launch smoke test with no stdin.
  Verify MIME and body for the SDK and font, a real sample interaction, Shared,
  legal pages and Quickstart. Repeat with seeding disabled and with a populated
  DB. Assert no duplicate starters, permission changes or forced screenshots.
  Recheck interrupt, resume and explicit manual retry on the single-file path.
  Expose the runner as `pnpm test:handoff`. Extend this same test with each
  subsequent PR and run it against the built app in CI. Use temporary database
  and storage paths, isolated ports, synthetic users and deterministic local
  sign-in fixtures. Keep test authentication code out of the production server.

Start with `scripts/dev.mjs`, `apps/server/scripts/seed-demo-apps.ts`, the
dashboard library and Create route. The existing patch is local and tested.
It still needs independent review and the full PR gate on its final head.

## PR 2 · Import a project as one recoverable draft

- [x] **U2a** Preflight paste, ZIP and folder inputs using instance limits.
  Identify a likely source tree versus a built folder, normalized path
  collisions, missing local references and the entry file. Show what will be
  imported before creating a canvas. Offer explicit folder selection or an
  intentional file-only link. Never run the user's build or fetch dependencies.
- [x] **U2b** Implement a draft-only begin, batch, inspect and commit service.
  Compute missing content hashes within this canvas. Register the manifest
  before staging, send bounded batches and atomically attach the complete
  manifest to the expected draft revision. Preserve untouched files and
  authorship. Reject conflicting paths with a reviewable diff. Add HTTP and
  editor-gated MCP operations using the same service.
- [x] **U2c** Connect Create to the service. Show confirmed files and bytes,
  pause, resume, cancel and retry. After a reload require explicit re-selection,
  then match hashes against authorized server state. Keep session handles out
  of URLs, logs and persistent browser state. A lost commit response must be
  reconcilable without creating another canvas or replacing newer work.

**Design decision.** Reuse validation, size checks, blob storage and garbage
collection from `apps/server/src/upload/service.ts`. Use a separate draft
session identity and storage boundary that the live finalizer cannot consume.
Keep unfinished bytes outside the reach of older garbage collectors during
an upgrade. Test cleanup of abandoned data. A draft session must never be accepted by
a deploy endpoint or deploy key. Do not overload `finalize_deploy`. Bind every
operation to the actor and canvas, recheck mutability before commit and expire
abandoned sessions. Use the existing conditional draft manifest write in
`apps/server/src/draft/service.ts`. Preserve the working single-file API.
Keep active staged blobs covered in every sweep and avoid per-file rewrites of
the entire staging record. Test both configured storage drivers.

**Merge evidence.** Record request counts, bytes and elapsed time for both
fixtures. Test duplicate content, a single large file, configured lower limits,
interruption, replay, mixed-purpose handles, expiry, concurrent edits, revoked
access, cleanup and purge races. A failed operation leaves the old draft
intact. Check the live version, publication token, audience and capture queue
are unchanged. Existing ZIP, staged and keyed deployment must still go live.

## PR 3 · Publish, explain access and hand off the link

- [x] **U3a** Put the actual title, destination, entry URL and intended audience
  in review. After a publish choose the next action from verified state. Offer
  **Add a teammate** for owner-only, **Copy link** for confirmed access, and
  **Check sharing** when uncertain. Offer a file link for an intentional
  file-only canvas. Keep the published result if the audience update fails.
- [x] **U3b** Add a narrowly scoped access explanation for a person already
  visible to this manager in this context. Show the effective role, sign-in
  requirement, lifecycle, password or expiry condition, and permitted grant
  explanations. Before removing a grant, show if another path remains. Keep
  unobservable memberships private. Never look up arbitrary emails as a way
  to discover accounts. No impersonation, invitation or message is sent by
  checking an answer.
- [x] **U3c** Show what was granted, what remains pending and whether an
  access email was actually sent. Prepare an editable handoff note with the
  canonical address, intended sign-in and expiry. Show the signed-out link
  card using the same effective preview decision as the server. Keep passwords,
  secrets and membership lists out of copied text.

Use `canvas/authorization.ts`, `role.ts`, `people-service.ts` and
`link-preview.ts` in the server. Reuse existing management operations. Add a
role-gated access explanation through HTTP and MCP with the same redaction.
An explanation is a point-in-time answer, never an authorization credential.
Respect the distinction between an open public link, public Connections and
an authenticated direct or team grant.

**Merge evidence.** Compare explanations to real requests for an owner, editor,
direct viewer, team viewer, guest, pending invite, unlisted member and outsider.
Cross the access modes with password, expiry, disabled public links and a
revocation between review and save. Test a failed second step after a successful
publish. Hidden and unknown subjects must not expose new identity information.
A gated automatic screenshot never appears on the signed-out card.

## PR 4 · Edit comfortably and recover one file

- [x] **U4a** Make the phone header compact, collapse repeated metadata and
  distinguish editing mode from the file, source and preview panes. Keep the
  selected path, save state, exit and review controls reachable with a keyboard.
  Preserve unsaved input, Page text recovery and conflict resolution when the
  layout changes or a background refresh fails.
- [x] **U4b** Show what the current preview can run. Check local references
  without executing imported code. Support a phone and laptop review using the
  existing width controls. Preserve the inert paste preview, opt-in scripted
  draft preview and existing sandbox restrictions.
- [x] **U4c** Compare authorized version manifests first. Fetch bounded text
  only for a file the reviewer selects. Highlight changed lines with an
  accessible plain-text fallback. Identify binaries and oversized files without
  fetching them. Keep the explicit version ZIP download.
- [x] **U4d** Offer **Restore this file to draft** with a preview of the pending
  replacement. Check the immutable source version ID and current destination
  hash, including expected absence. Recheck source eligibility and coordinate
  with pruning before attaching the blob. Preserve other draft edits. Explain
  the separate effects of restoring a file, restoring a whole draft and making
  a release current. A file rollback does not roll back KV records or uploads.

Work in `canvas.editor.tsx`, `VersionInspection.tsx`, `canvas.versions.tsx` and
the shared server draft and history services. Support the same bounded reads
and conditional file restoration through MCP. Keep older content private.

**Merge evidence.** Demonstrate the 124 → 140 → 124 journey on the same live
URL. Compare two releases containing large assets and a one-line edit. Network
inspection must show no ZIP or unrelated asset transfer for the diff. Race
restoration with a later edit, a pruned version, a reused version number and
loss of editor status. Verify visible recovery for each and no implicit publish.

## PR 5 · Find any permitted canvas and pin it privately

- [x] **U5a** Search Your canvases, Shared and Gallery from command search.
  Use the authorized server queries, including Gallery's organization scope.
  Match before limiting. Use deterministic ordering and deduplicate by canvas
  ID across pages. Prefer management actions for owners and editors, live
  links for viewers, and the existing clone decision for templates.
- [x] **U5b** Add private pins for authorized users across devices. Store
  references and ordering only, scoped to the signed-in account. Resolve
  access on every read. Hide unavailable items without retaining stale
  titles or thumbnails. Clearing a pin never changes a grant. Provide
  keyboard reordering and a signed-in empty state.
- [x] **U5c** Show the user's own relationship to an item. Avoid revealing
  private team membership. Make list view denser, keep the page selection
  count visible during bulk actions, and preserve list position on return.
  Invalidate prior results on identity changes, including in-flight searches.

Add an authorized search operation and private pin management to HTTP and MCP.
This explicitly takes up the earlier deferral of organization Gallery discovery
in `apps/server/src/mcp/server.ts`. Preserve the existing list tool contracts.
Use a small account-to-canvas table for pins with uniqueness and additive
migrations on both dialects. Reuse existing permission checks for every result.

**Merge evidence.** Seed overlapping results across multiple pages, including
a private canvas with the same title in another org. Check that results and
counts agree on both dialects and over MCP. Test membership removal, password
and expiry states, archive, deletion, account switching, stale browser caches,
two-device pinning and keyboard navigation. Capture the number of DB queries
for one page and prevent per-result authorization round trips.

## PR 6 · Demonstrate the product and make onboarding executable

- [x] **U6a** Put the workshop planner beside the public headline. Show the
  teammate's live value and the maker's draft at the same time. Allow review,
  simulated publish and restore. Keep a static example without JavaScript,
  keyboard and touch support, reduced motion and responsive layouts for all
  skins. Keep the existing 11-topic tour, including Gallery, as deeper detail.
  Fit the story on phones using readable examples instead of scaled desktop UI.
- [x] **U6b** Offer separate routes for a signed-in member, an evaluator
  installing an instance and someone connecting an agent. Provide the example
  as a downloadable, validated static project. Make a real import explicit,
  authenticated and Restricted. No public sample can create or mutate a canvas.
- [x] **U6c** Give the member a three-step Quickstart. For agents show the
  exact configured MCP endpoint and a copyable read-only `whoami` check for
  account and destination. Label unavailable or unrouted instances truthfully.
  Distinguish user delegation from keyed CI publishing. Add a reviewed
  draft-only handoff prompt that contains no credentials or private content.
- [x] **U6d** Refresh affected screenshots and captions from synthetic data.
  Verify the README, docs search, error recovery links, `/llms.txt`, installable
  skill and client examples against the shipping APIs. Run the release test
  from a fresh database and an upgraded one. Preserve the local test recipe
  and evidence in `docs/solutions/`.

**Merge evidence.** Exercise the demo online, without JavaScript and with
network blocked after loading. Prove it performs no instance mutations. Import
the real example separately. Use isolated authenticated browser contexts and a
test MCP client to create, publish, share, retrieve, update, compare, recover
and remove access. Verify an unrelated account cannot discover the Restricted
tool. Recheck documentation links, generated assets and examples on the final
branch. No real invitations, provider calls or external accounts are needed.

## Execution agreement for the whole round

Approval of this plan authorizes normal repository delivery of all six PRs in
order. It covers the tracking issue, branch pushes, PRs, reviews, CI fixes,
ordinary squash merges, branch cleanup and issue closeout. No routine check-in
is needed between PRs. This file alone does not grant approval.

1. Open one tracking issue with the units above as checkboxes. Keep the plan
   with PR 1. Before each unit, pull current main into the relevant worktree,
   check active claims and inspect relevant learnings. Reconcile any concurrent
   changes without rewriting another contributor's work. Create each subsequent
   worktree from the preceding merge. Keep edits out
   of the shared checkout. Use one local commit per implementation unit.
2. Follow `BUILD_BRIEF.md`, especially §12. Use typed config, static files and
   the existing runtime primitives. Keep both database schemas, generated
   migrations and upgrade tests in lockstep. Exercise existing installs with
   prior drafts, grants, aliases and upload sessions. Never reset live data.
3. Put new account-facing operations behind shared services, register their
   minimum roles in `apps/server/src/mcp/tool-roles.ts`, and cover tool
   inventory, HTTP/MCP role parity, audit attribution and denied requests.
   Personal operations derive identity from the server. Admin-only operations
   stay on admin routes. Keep all existing public API semantics.
4. Gate each unit with `pnpm lint`, `pnpm typecheck` and full `pnpm test`.
   Gate each final PR with `pnpm build`, reproducible generated docs, Mermaid
   and affected landing assets. Run the scoped browser checks at 320, 390,
   768, 1024, 1280 and 1440 px, keyboard navigation, light and dark modes,
   and relevant skin and accessibility checks. Keep before/after evidence.
5. Before each PR, run independent multi-agent code review following the
   repository review process. Cover data and concurrency, identity and MCP,
   and user experience as applicable. Resolve real findings with regression
   tests. Re-review material changes. Record the evidence and any skipped
   environment-dependent checks in the PR.
6. Push the branch, open the PR against main and link it to the tracking
   issue. Wait for the complete CI matrix on the exact PR head, including
   lint and typecheck, SQLite, dashboard, Postgres with real infrastructure,
   build, handoff test, container upgrade smoke, secret scan and applicable code analysis.
   Inspect the advisory dependency audit. A missing, pending or failed
   expected gate blocks the merge. Fix failures, update a stale branch,
   resolve review threads and recheck the final head.
7. Mark ready and use the normal squash merge only after the gates pass.
   Confirm the merged SHA, verify main, delete the merged feature branch and
   tick the issue. If a change breaks main, prioritize a tested corrective PR
   or revert PR. Update `docs/project-status.md` and the verification ledger
   as part of the series. Close the tracking issue after the final green merge.

### GitHub check made during planning

On 12 December, [the active main ruleset](https://github.com/markpasternak/canvas-drop/rules/17763186)
required a PR and resolved review threads. It showed zero minimum approving
reviews, with approval of the last push enabled. It listed no required status
check contexts. The execution loop above explicitly waits for CI regardless.
Recheck the live rules on each PR. If GitHub requires independent approval,
report the exact blocked PR and finish any remaining independent work. Do not
change repository rules or use an administrative override under this plan.

## Deliberate boundaries

This release ends at verified merges to main. It includes a reproducible pilot
script and local multi-account proof. Production deployment, operator changes,
real colleague invitations, the IAP colleague pilot and single-VPS load testing
are separate work. [Preview timeout issue #154](https://github.com/markpasternak/canvas-drop/issues/154)
stays open for its own capture-worker investigation. Template synchronization,
portable exports, a new policy designer and production analytics are also
outside the six-PR commitment.

## Existing contracts to read first

- [First-use findings](../solutions/2026-12-12-first-publish-and-upload-recovery.md)
- [Draft recovery and publication order](../solutions/2026-11-01-editor-recovery-and-draft-first-creation.md)
- [Search and retained work](../solutions/2026-11-01-discovery-search-and-recovery.md)
- [Preview isolation and asset contracts](../solutions/2026-09-04-first-publish-ux-preview-and-asset-contracts.md)
- [Publication identity](../solutions/2026-09-12-publication-token-and-release-identity.md)
- [Restricted access](../solutions/2026-09-02-restricted-access-model-the-list-always-applies.md)
- [Auth checklist](../solutions/2026-06-13-auth-invariant-checklist.md)
- [Database seam](../solutions/2026-06-13-dual-dialect-drizzle-seam.md)

## Proposed next round

See [After the first handoff](2026-12-12-003-proposal-after-the-first-handoff.md) for ideas to review after this release.
