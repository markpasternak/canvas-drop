# Project status

The [access rules](../BUILD_BRIEF.md#120-threat-model-read-this-first) now document existing [editor permissions](site/authoring/sharing.md#roles-viewers-and-editors). Owners and current editors can open active canvases without a viewer password, even after share expiry. No permissions changed.

[Comparison tour](plans/2026-12-23-003-docs-comparison-tour.md) ([#244](https://github.com/markpasternak/canvas-drop/issues/244)) shows two releases in the homepage and README tours. The [editor guide](site/authoring/editor.md#how-version-storage-works) explains storage and deletion estimates.

[Compare versions](plans/2026-12-23-002-feat-compare-versions.md) ([#239](https://github.com/markpasternak/canvas-drop/issues/239)) opens two retained versions or a saved draft, with rename detection, source review, file restore and MCP `compare_versions`. Compare pages at matched widths and images with split, swipe, overlay and pixel differences. Tables and JSON show changed values. Markdown, SVG, PDF, ZIP and fonts have dedicated comparisons. Audio and video share a timeline, A/B listening and a timing offset, with frame steps for video and optional audio waveforms.

[Version previews](plans/2026-12-23-001-feat-version-preview.md) ([#234](https://github.com/markpasternak/canvas-drop/issues/234)) let owners and editors open a retained version from Versions with its files beside the site, look at one file, compare it with the current version and restore it to the draft. MCP opens the same previews. See the [implementation notes](solutions/2026-12-23-version-preview.md). See the [editor guide](site/authoring/editor.md#versions) and [MCP guide](site/agents/mcp.md#work-inside-a-conversation). Other canvases cannot load drafts, versions or other dashboard API data through an editor's browser. See [embed isolation](solutions/2026-12-23-api-embed-isolation.md).

[Email sharing and personal suggestions](plans/2026-12-21-003-feat-personal-picker.md) ([#229](https://github.com/markpasternak/canvas-drop/issues/229)) clarifies first sign-in and lets people find recipients of their own personal canvases in Share and MCP. See [adding specific people](site/authoring/sharing.md#adding-specific-people) and [implementation notes](solutions/2026-12-21-personal-picker.md).

[Silent sharing](plans/2026-12-21-002-feat-silent-sharing.md) ([#227](https://github.com/markpasternak/canvas-drop/issues/227)) lets owners and editors skip email to the person and owner for one grant or role change. See [sharing](site/authoring/sharing.md#share-with-one-colleague), [HTTP](site/authoring/sharing.md#http-notification-option), [MCP](site/agents/mcp.md) and [implementation notes](solutions/2026-12-21-silent-sharing.md).

[Workspace themes](plans/2026-12-21-001-feat-theme-refresh-index.md) ([#225](https://github.com/markpasternak/canvas-drop/issues/225)) refreshes Canvas, Editorial, Studio and Workshop and adds Index. Canvas is the fallback. Saved settings keep priority. See [configuration](site/self-hosting/configuration.md#design-skins) and [implementation notes](solutions/2026-12-21-theme-refresh.md).

[Link previews](plans/2026-12-15-001-feat-automatic-link-covers.md) ([#221](https://github.com/markpasternak/canvas-drop/issues/221)) include an optional current screenshot for whole-org shares. Owners and editors can review and change the disclosure in Share, Settings, MCP and the chat Share view. See the [sharing guide](site/authoring/sharing.md#link-previews) and [implementation notes](solutions/2026-12-15-link-preview-policy.md).

[File delivery performance](plans/2026-12-14-001-perf-file-delivery.md) is tracked in [#214](https://github.com/markpasternak/canvas-drop/issues/214).
The six changes cover request metrics and scoped local storage, editor batches,
private reads, ZIP streaming, adaptive uploads and range reads, plus cheaper
status checks, activity queries, realtime revalidation and responsive images.
See [measurements and limitations](solutions/2026-12-14-file-performance.md)
and [the isolated capacity test](ops.md#isolated-capacity-test).

[Workspace in chat](plans/2026-12-13-002-feat-chat-workspace.md) ships in eight PRs under [#205](https://github.com/markpasternak/canvas-drop/issues/205). The [workspace guide](site/agents/mcp.md#work-inside-a-conversation) covers navigation, sharing, files, offline previews, feedback, release recovery and usage. [Published views](site/agents/views.md) includes seven working projects. See the [integration notes](solutions/2026-12-13-chat-workspace.md).

[Canvas Drop in chat](plans/2026-12-13-001-feat-canvas-drop-in-chat.md) shipped in five pull requests under [#198](https://github.com/markpasternak/canvas-drop/issues/198). The [MCP guide](site/agents/mcp.md) covers the picker, guarded file review, draft and single-file publication, and signed-in resumable transfers. Four [workflow skills](site/agents/skill.md) share their source with the downloadable packages. Authors can [publish a calculator or monthly report](site/agents/views.md) alongside a site. Inline controls, context updates, skills and native file inputs depend on client support. Portable uploads remain a negotiated protocol experiment. See the [implementation notes](solutions/2026-12-13-canvas-drop-in-chat.md).

[Editor, assets and administration](plans/2026-12-12-011-feat-editor-and-assets-plan.md) shipped in six changes under [#189](https://github.com/markpasternak/canvas-drop/issues/189). See the [editor guide](site/authoring/editor.md), [file hosting](site/authoring/create-and-publish.md#host-a-single-file) and [implementation notes](solutions/2026-12-12-editor-and-assets.md). The [MCP measurements](solutions/2026-12-12-mcp-tool-cost.md) cover discovery, uploads and live updates.

The [team tools homepage](plans/2026-12-12-010-feat-team-tools-homepage-plan.md)
leads with a sample roadmap, the people who can see it and a stable link.
The walkthrough covers supported files and recordings, followed by access,
version history and self-hosting. See the [layout notes](solutions/2026-12-12-team-tools-homepage.md)
for small screens, scripts and design skins.

[Resumable uploads](plans/2026-12-12-008-feat-resumable-large-uploads-plan.md)
cover Create, editor changes, direct publication, keyed HTTP and MCP
([#183](https://github.com/markpasternak/canvas-drop/issues/183)).
See [configuration](site/self-hosting/configuration.md#deploy-size-limits)
and [recovery and verification](solutions/2026-12-12-resumable-large-uploads.md).

[Automatic previews](plans/2026-12-12-007-fix-bounded-media-capture-plan.md)
now wait for a decoded frame on standalone recordings. Busy pages and wide
documents share a single capture deadline. See the [browser tests and timings](solutions/2026-12-12-bounded-media-capture.md)
for [#154](https://github.com/markpasternak/canvas-drop/issues/154).

The [media tour release](plans/2026-12-12-006-release-media-tour-plan.md)
adds recording previews to the landing walkthrough and README animation.
It updates Node, Playwright and Vite and adds a [Chromium sandbox option](site/self-hosting/screenshots.md#worker-settings).
See [release checks](solutions/2026-12-12-release-media-tour.md) and [#180](https://github.com/markpasternak/canvas-drop/issues/180).

[Static file hosting](plans/2026-12-12-005-feat-static-file-hosting-plan.md)
is tracked in [#178](https://github.com/markpasternak/canvas-drop/issues/178).
Published files, draft reads and the keyed deploy readback stream full files
and single ranges. A standalone recording opens at the canvas URL. Upload,
draft review and the editor have native playback. See the [verification notes](solutions/2026-12-12-static-file-hosting.md).

The [design refresh](plans/2026-12-12-004-feat-design-refresh-plan.md)
is tracked in [#173](https://github.com/markpasternak/canvas-drop/issues/173).
The page title follows the selected skin. Working headings and canvas names
use Geist. The phone library starts in List, unless a link or saved layout
takes precedence. Share brings together the verified destination, audience
and people controls. Narrow admin tables show labeled fields in each row.
Setup, editor feedback, settings, versions, usage, teams and the guide and
tour images follow the same hierarchy. See the [rendered checks](solutions/2026-12-12-design-refresh-verification.md).

[From first draft to a team tool](plans/2026-12-12-002-feat-first-draft-to-team-tool-plan.md)
is tracked in [#166](https://github.com/markpasternak/canvas-drop/issues/166).
The six changes cover working starter examples, recoverable imports, sharing
and access checks, mobile editing and one-file recovery, command search and
private pins, and the interactive workshop example. The tracking issue has
the PRs and merge status. [Potential next rounds](plans/2026-12-12-003-proposal-after-the-first-handoff.md)
begin with common return visits and safer publishing.

Run `pnpm build` then `pnpm test:handoff` with Playwright Chromium or Chrome
installed. The checks use temporary stores, ports and synthetic accounts.
Use `pnpm test:journey` to repeat just the three-account browser and MCP
test on clean and upgraded databases. The live pilot and single-server
load test remain separate operator work.

Create checks projects locally and imports confirmed bytes in batches. The
editor-gated `import_draft` MCP operation uses the same service. See the
[verification ledger](solutions/2026-12-12-team-tool-verification.md) for request counts and recovery checks.

Internal status ledger, moved from the README so its entry point stays focused on adoption. Verify current release work against merged pull requests and the relevant tracking issue.

The [full-scope UX round](plans/2026-11-01-001-feat-full-scope-ux-plan.md), tracked in
[issue #148](https://github.com/markpasternak/canvas-drop/issues/148), covers creation
and editor recovery, draft-first publishing, read-only version comparison, discovery,
access and administration, public documentation, and responsive visual polish.
The [verification ledger](solutions/2026-11-01-ux-verification.md) records screen
coverage, independent review findings and test evidence. The round shipped in
[PR #149](https://github.com/markpasternak/canvas-drop/pull/149) after 4,500 local tests
and all required CI checks passed; issue #148 is closed.
This round does not deploy to production or close the deferred M10 pilot/load test.

The separate [dependency maintenance round](plans/2026-11-01-002-chore-dependency-maintenance-plan.md)
is tracked under [issue #150](https://github.com/markpasternak/canvas-drop/issues/150),
whose linked PR records the authoritative CI/merge state. Its implementation updates
52 direct packages and pnpm, reduces 32 advisories to one low KaTeX advisory, and
passes 4,501 local tests plus independent reviews and browser verification.
The [maintenance evidence](solutions/2026-11-01-dependency-maintenance.md) records
the deliberate major-version deferrals. PR #151 merged with green CI; issue #150
is closed. That round did not include production deployment.

The subsequent [major-upgrade round](plans/2026-11-01-003-chore-major-dependency-upgrades-plan.md),
tracked in [issue #152](https://github.com/markpasternak/canvas-drop/issues/152),
moves the deferred major packages and supported runtime to Node 26.13.0, with
4,505 local tests, six additional real-Chromium capture checks, independent review
and a zero-advisory dependency audit. Its [evidence](solutions/2026-11-01-major-dependency-upgrades.md)
records the compatibility work and remaining font hold. The tracking issue and PR
record final CI, merge and the separately authorized Mac/droplet runtime rollout.

**v1 is feature-complete**, built unit by unit from [`BUILD_BRIEF.md`](../BUILD_BRIEF.md) with CI green on both dialects at every merge. Milestones M1 through M9 are shipped: foundation, hosting and deploy, the dashboard, canvas management, the editor and draft/publish model, the original five primitives and the SDK, admin and hardening, the gallery, and AI and realtime.

Post-v1 work merged to `main`: the sharing ladder and **Shared** discovery, usage stats, server-side list filters and search, the docs system (`/docs`, `/llms.txt`, `/skill.zip`), clone-as-template, custom slugs with redirecting slug aliases, the MCP server (dashboard parity), the staged content-addressed upload, the signed-out landing page, preview covers with an optional screenshot pipeline, admin-flippable [design skins](site/self-hosting/configuration.md#design-skins), the org boundary (tenancy) with teams and auth-delegated invites, the [authoring capability](site/sdk/authoring.md) and managed shares, prompt caching for the AI proxy, version download and delete, the org-scoped gallery, popularity sort and bulk actions, **editor roles with ownership transfer**, the simplified **Sharing and permissions** hierarchy with direct/team viewer clone parity, and admin-granted [outbound Connections](site/sdk/connections.md).

The [participant permissions and version cleanup round](plans/2026-09-08-001-feat-runtime-permissions-version-pruning-plan.md)
shipped in [PR #117](https://github.com/markpasternak/canvas-drop/pull/117) and was deployed on 8 September 2026 ([issue #116](https://github.com/markpasternak/canvas-drop/issues/116)).
It adds selected/all-previous version cleanup, runtime identity roles/permissions,
authored collections and inherited attachments, five data/file presets, easy defaults,
advanced operation rights, per-channel realtime rights and per-Connection policies.
The [policy extension plan](plans/2026-09-08-002-feat-primitive-policy-defaults-plan.md)
supersedes the initial narrow submissions model. Its two pruning tools bring the
MCP surface to 49. The production rollout adapted the affected canvases and
migrated authored comments and attachments after a backup and rehearsal.
See the [rollout verification](solutions/2026-09-08-runtime-permissions-rollout.md)
and the [upgrade guide](site/self-hosting/runtime-upgrade.md).
The [rollout-readiness follow-up](plans/2026-09-08-003-feat-permission-admin-and-rollout-readiness-plan.md)
adds read-only permission details to the admin inspector and updates marketing,
README and administration guidance. There is one permission model; affected apps
must be adapted to preserve their intended interactions before rollout.
The [resource-model documentation follow-up](plans/2026-09-08-004-docs-resource-model-explanation-plan.md)
introduces the feature/resource/policy distinction, storage choices and per-resource
settings across the docs, agent skill, examples and Backend help text.

Link previews (1 October 2026): a non-public canvas can opt in (`linkPreview`, Settings →
Cover image, MCP `update_canvas`) to unfurl with its title, description and custom cover
instead of the generic sign-in card; automatic screenshots never leave. The same day fixed
blank screenshot covers on smooth-scrolling canvases and broken unfurl images. See
[the learnings](solutions/2026-10-01-link-unfurls-and-preview-covers.md).
On 31 October 2026 an admin default followed (`access.linkPreviewDefault`: off, title or
cover, whole-org canvases only), the per-canvas choice became on / off / follow the
default, and the generic card is titled with the canvas name from the link itself.

Multi-account sign-in (27 October 2026, oidc mode): a browser can stay signed in with up
to five accounts and switch between them from the account menu. A canvas the active
account can't open offers "Use another account", or "Continue as …" when another account
on that browser can open it. Every account is an ordinary session; no migration. The
same change fixes signing in from a canvas link: sign-ins in several tabs no longer
collide, background requests get a `401` instead of starting a sign-in, and a `#route`
survives sign-in. See
[the plan](plans/2026-10-27-001-feat-multi-account-switching-plan.md) and
[the learnings](solutions/2026-10-27-multi-account-session-jar.md).

Multi-account switcher UI (30 October 2026): the account menu groups the other accounts
under "Switch account", gives every account its own avatar tint, names the account a
sign-out affects, warns at the five-account limit and confirms a switch with a toast. The
wrong-account page is now "Switch account to open this canvas" (or "Can't open this
canvas", worded the same for missing and forbidden canvases), and the account chooser
lists every account the same way, with photos and a Sign out for each other account
(`POST /auth/logout/account`). See
[the plan](plans/2026-10-30-001-feat-multi-account-switcher-ui-plan.md).

The [MCP speed update](plans/2026-12-12-012-feat-mcp-speed-plan.md) adds
compact navigation, safe multi-file draft imports and coordinated publication
of changed files. See the [client guide](site/agents/mcp.md#short-workflows-in-claude-and-chatgpt)
and [benchmark notes](solutions/2026-12-12-mcp-tool-cost.md).

The [deployment coordination round](plans/2026-09-12-1811-feat-deployment-coordination-plan.md)
(12 September 2026) lets two publishers ship the same release to one canvas without a
duplicate version or a stale overwrite: an optional opaque `releaseId` on the deploy
paths and MCP deploy tools, a per-canvas `publicationToken` rotated by every
live-pointer write and passed back as `expectedPublicationToken`, one atomic
conditional activation on both dialects, `already_current` success and the
`PUBLICATION_CHANGED` / `RELEASE_NOT_CURRENT` conflicts, plus the two-publisher recipe
in the [Deploy API](site/api/deploy-api.md#coordinate-two-publishers) page. Learnings in
[`docs/solutions/2026-09-12-publication-token-and-release-identity.md`](solutions/2026-09-12-publication-token-and-release-identity.md).

**M10 ops/packaging is the one open milestone.**

The [admin operations round](plans/2026-09-06-001-feat-admin-operations-plan.md), tracked
in issue #114, adds composed/negative filters, local saved views, a metadata inspector,
live access explanations, safe searchable activity, guided offboarding, bounded bulk
actions, permanent file/data purge, and Connections operations. Its implementation and
local workflow checks and review are complete. The
[verification ledger](solutions/2026-09-06-admin-operations-verification.md) records
implementation evidence; [issue #114](https://github.com/markpasternak/canvas-drop/issues/114)
holds the PR, CI, deployment, and cleanup receipts.
The [administration guide](site/self-hosting/administration.md) documents the workflows
and their retention, backup, and access boundaries.

The [publishing and brand refresh](plans/2026-09-04-001-feat-publishing-experience-plan.md) and [library-to-publish UX round](plans/2026-09-05-001-feat-library-to-publish-ux-plan.md) add clearer library scanning, details for resuming work, audience summaries, publish review, version-recovery guidance, and keyboard/mobile polish. The marketing walkthrough, documentation screenshots, and animated tour above show the refreshed UI with example content.

| Shipped | Still deferred |
|---------|----------------|
| Docker image and compose stack | The single-VPS load test |
| Vendor-neutral deploy docs | A 10 to 15 person colleague pilot behind an IAP |
| Backup/restore tooling with a scheduled-maintenance runbook ([`docs/ops.md`](ops.md)) and an automated round-trip test on both dialects | |
| Security review of the five invariants ([`docs/security/`](security/)) | |
| Secret scan in CI | |
| This README, the quickstart, and three starter examples | |

> **Maturity, honestly:** canvas-drop boots, passes the dual-dialect suite, and self-hosts via Docker, but it has not been load-tested or run through a multi-user pilot yet; those are the open M10 items. Self-host reports, issues, and PRs are welcome.

Not started, and not claimed anywhere above: a CLI, DB-backed custom domains, multi-org tenancy, KV change subscriptions, and a structured-output AI helper. Plans and their status live in [`docs/plans/`](plans/).

The **authoring audience** (17 September 2026) adds `authoringAudience` (`viewers` by default,
`editors` to limit page-driven authoring to a canvas's owners and editors) to the Backend
tab, the management API, MCP `set_capabilities` and `me().permissions.canCreateCanvas`,
enforced on every `/authoring` operation as `PERMISSION_DENIED`.

**Teams in the runtime identity** (17 September 2026): `me().teams` lists the teams on the
canvas's people-and-teams list that the caller belongs to, each with the grant's role, so
canvas code can tailor its interface per team. Scoped to the caller and to this canvas; a
UI hint only, like `permissions`.
