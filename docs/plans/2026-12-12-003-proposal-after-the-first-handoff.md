# After the first handoff

Proposed follow-up to the [six-PR release](2026-12-12-002-feat-first-draft-to-team-tool-plan.md).
These are candidate rounds. They do not change the six delivery gates, approve additional
implementation, authorize production work or authorize invitations.

## First priority for the existing product

### Make the hierarchy easier to scan

Keep the warmth of Editorial. In the first desktop Gallery view with the
12 example projects, Newsreader appears on the page title and six card titles.
In Share the canvas name and the section below it both use 30.4 px display
type. In Create, even the 14 px Audience label inherits the serif. Compare the
following changes with the current design and an all-sans alternative.

- Use the skin's display face on the page title. Keep Newsreader for the main
  public headline and the title of a guide in Editorial. Keep the existing
  self-hosted fonts, warm surfaces, teal accent and independent skin choices.
- Give repeated titles, list items, labels, dialogs and settings headings a
  shared sans-serif style. Try 16 px medium or semibold for canvas names,
  18–20 px for section titles and 14–15 px for labels. Use tabular numbers
  for changing values and mono for paths and code. Change typography without
  changing semantic heading levels.
- In Share, make the project name the primary title. Keep a single audience
  summary close to the people controls. Move the first permission action
  higher on phones. In the library, show title, state and one useful line of
  metadata first. Show more details on request.
- Update the display utility, unstyled heading defaults, server-rendered
  surfaces and `DESIGN.md` together if adopted. Check every skin in light and
  dark, long names, narrow screens, zoom, user text spacing and keyboard focus.
  Compare the time and missed selections when finding a canvas, identifying
  access and making a change. The screenshots alone establish no speed gain.

### Help returning makers

Open the workshop planner a week after someone else edited it. Within a few
seconds, the maker should be able to answer three questions. Where did I stop?
What changed while I was away? What happens if I publish now?

### A. Resume an unfinished change

- On Home, show a single **Continue editing** action with the canvas title, selected
  path, last save and a clear distinction between a private draft and a live release.
  Exclude untouched examples and archived work. A private preference can dismiss it.
- Reopen the last authorized file at the previous line and preview width. Restore
  focus without scrolling past a conflict or covering the save controls. If the file
  disappeared, offer its parent folder and a reason.
- Keep the work visible if a save fails. Describe what is saved on the server and
  what exists only in this tab. Offer **Copy unsaved text** and a retry that checks
  the original file hash.
- Retain the current location through Settings, Help and back. A revoked grant,
  team switch or sign-out clears saved locations and stale search results.

Test two makers alternating edits, a lost connection, deleted paths, browser Back,
keyboard-only operation, a 390 px phone and an account switch on a shared device.
Success means one deliberate action from Home returns the maker to the right file.

### B. Explain the next publish

- Put a plain summary in the existing review. For a one-line change, show
  **Capacity 124 → 140** when that text is actually present in the diff. Use literal
  excerpts and counts for arbitrary code. Never infer a business effect from a guess.
- Show the stable URL, changes to audience and expiry, and changed runtime permissions
  separately from file changes. Mark which values are unchanged and which could not
  be verified. Revalidate the draft revision and live publication token at confirmation.
- Make missing references useful. Jump from a diagnostic to its file and line,
  suggest exact-case matches, offer an explicit fix, and show the pending diff.
  Never execute a project to diagnose it.
- Name a known-good release. Keep a label distinct from a retention guarantee.
  Explain which data and files will stay as they are when restoring.
- Make every new owner operation available to MCP using the same role check.
  Test a concurrent publish, changed audience and an unavailable source version.
  The maker must see a new review before a stale confirmation can change live content.

### C. Reduce support work in existing screens

- In Share show the recipient experience using synthetic sign-in, password, expiry
  and unavailable states. Never impersonate a person. Keep role explanations scoped
  to people the manager can already see.
- Put a tiny working example beside each permission. Show who can read, write,
  edit their own entries and remove them. Highlight the outcome of the proposed
  change before saving.
- Add a local diagnostics view for owners. Show the failing path or operation,
  a safe request ID, a link to the precise recovery guide and a return action.
  Keep credentials, raw user input and private directory information out of reports.
- Support keyboard navigation and a compact mobile layout on each changed screen.
  Measure success with three drills covering a broken asset, an expired link and
  an interrupted save. The maker should recover without re-entering the project.

## Four larger directions

| Direction | First useful release | How we would decide whether to continue |
| --- | --- | --- |
| Reliability and a team pilot | Rehearse a realistic read, edit and upload workload against a disposable single-server install. Restore a backup to a second install and verify links, access, files, versions, drafts and private pins. Provide an opt-in pilot guide. | Record latency percentiles, error counts, resource peaks and restore time. Verify every expected allow and deny result. For a separately authorized pilot, record the first point each participant needed help. |
| Collaboration and review | Let a teammate comment on a specific version and path. Resolve a thread, request a new review and mark a release approved. Invalidate approval after another edit. Leave solo publishing fast. | Two reviewers should be able to tell which version they reviewed after an edit and restore. Revocation must also revoke access to comments and excerpts. |
| App building and agents | Turn the planner into a working RSVP tool with named collections, example data, capacity limits, cancellation and scoped participant rights. Show an agent's proposed content and permission changes before the maker publishes. | Verify two people trying for the final seat cannot overbook. Investigate whether existing primitives can provide that guarantee before committing to the feature. Run a draft-only agent iteration without changing the live tool. |
| Templates and onboarding | Let a visitor try a calculator, event sign-up or project tracker with synthetic data. Start an authenticated, Restricted copy and guide one meaningful change. | Verify the copy transfers no participant records, private assets, credentials or grants. Observe whether a new maker can deliver a useful result to a second account unaided. |

## Recommended order

Start with a focused typography and hierarchy pass on the library, Share
and Create. Follow with A and B alongside a disposable reliability rehearsal. Use the first
pilot observations to prioritize C. Then build one app people will use repeatedly.
Add collaboration when reviewers actually need to coordinate, and promote templates
after the examples work reliably for a new team. Keep measurements local and optional.
