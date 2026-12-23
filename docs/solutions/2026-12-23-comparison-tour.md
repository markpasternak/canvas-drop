---
title: Capture two real versions in an isolated dashboard
type: workflow
area: dashboard
date: 2026-12-23
---

The comparison frame needs two known releases and the built dashboard. Run
`pnpm build`, then `pnpm landing:compare && pnpm landing:images && pnpm landing:gif`.
The first command after the build starts a disposable test instance, publishes
both pages and checks the content and styling inside both nested preview frames.
The full landing capture also runs this step before shooting the seeded dashboard.

Check the file list as well as the pages. The shared SearchInput grows to fill
a toolbar. As a direct child in a column it took the spare height, leaving its
absolutely positioned icon halfway down the sidebar. A wrapper keeps it at the
field height. The browser journey checks the icon against the input bounds.
