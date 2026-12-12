# Quieter working screens, distinctive titles

12 December 2026 · Approved direction B · [Tracking issue #173](https://github.com/markpasternak/canvas-drop/issues/173)

The [design study proposal](2026-12-12-003-proposal-after-the-first-handoff.md)
compared eight screens with sample projects on `08f9bdc`. Keep the main
title in the chosen skin's display face. Keep the warm Editorial surfaces,
teal and single italic accent. Give the rest of the interface a common
sans-serif scale, including repeated titles and small headings.

Use four sequential PRs. Each unit delivers a complete part of the design
and includes the corresponding tests and a [verification record](../solutions/2026-12-12-design-refresh-verification.md).
Keep the existing access rules, APIs, links, draft safety, keyboard paths
and operator settings. Static canvas content belongs to its authors.

## U1 · Display hierarchy

- [x] Reserve display typography for page titles. Give plain headings,
  card names, secondary sections, settings, onboarding, control labels,
  dialogs and numeric values explicit roles. Preserve heading levels.
- Apply the same hierarchy to docs, legal, system and marketing surfaces.
  Keep editorial character on the main headline, article title and primary
  project name. Preserve each skin and the self-hosted font contract.
- Update the design guide. Build a reusable browser regression test against
  the built application, including real computed type and narrow layouts.

## U2 · Library and discovery

- [x] Implement the phone study with a compact search and filter toolbar,
  unobtrusive private pins, explicit selection and well-spaced rows. Aim for
  four project names visible at 390 × 844 with the study fixtures.
- Preserve search scope, grid mode, archived actions, detail panel, pins and
  bulk workflows. Present audience once, keep meaningful status and owner
  information and leave tags and descriptions reachable. Carry the hierarchy
  through Shared and Gallery without losing discovery cues or template actions.
- Exercise touch, keyboard, filters, empty results, long names, selection and
  account changes. Check the first and last actions at narrow widths.

## U3 · Sharing and navigation

- [x] Put one audience explanation next to the verified link and handoff.
  Keep password, expiry, destination and publication warnings visible. Group
  permission controls and explain roles where people choose them. Aim to fit
  email, role and Add in the first 390 × 844 viewport of a typical published
  project, preserving room for warnings and long names when necessary.
- Simplify canvas and settings navigation on small screens. Preserve direct
  section links, disabled states, keyboard access, current destination, browser
  history and unsaved-change guards. Keep replacement uploads on Overview.
- Verify draft, published and restricted examples, file-only targets, role
  and team controls, protected states, advanced settings, Escape and focus.

## U4 · Daily workflows and release

- [ ] Follow the hierarchy and density changes through setup, Create,
  onboarding, overview, editing, versions, usage, Backend, settings, team and
  administration tasks. Polish loading, empty, error, success and interaction
  feedback. Respect reduced motion, narrow widths and keyboard focus.
- Refresh the built-in guide and tour imagery with synthetic examples from
  this release. Check the landing page, docs, system surfaces and account flows
  together with the app, in both themes and with all display skins.
- Re-run the cross-account browser and agent handoff, check the published
  examples and inspect actual rendered views against the study.

## Merge and verification

Pull before each unit and use a separate worktree. Give each PR independent
interface and integrity reviews, fix material findings with regression tests,
and run lint, typecheck, both database dialects, dashboard, generated assets,
production build and browser handoff. Check rendered examples at 320, 390,
768, 1024, 1280 and 1440 px, keyboard, zoom or equivalent reflow, large text,
light and dark, reduced motion and alternative skins. Use reproducible browser
assertions on layout, hierarchy and reachable actions alongside image review.
Do not infer usability timing or physical device behavior from screenshots.

Wait for the GitHub matrix including real Postgres and storage, security,
CodeQL, container and handoff jobs. Check review resolution, use a normal
squash merge, remove the remote feature branch and record the result on #173.
Close after checking final main. No administrative bypass, production deploy,
new backend features, pilot or unrelated roadmap work is part of this round.
