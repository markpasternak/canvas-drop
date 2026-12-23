---
title: Keep comparison reads bound to their selections
type: architecture
area: dashboard
date: 2026-12-23
---

Use the immutable version ID in comparison links. Resolve it against this canvas's ready versions and send both number and ID to inspection. Treat current as a label only. A rollback must not move either side.

Resolve the draft through the existing row without creating one. Replace the initial draft selection in the URL with its revision before reading files. A stale selection needs an explicit refresh. Restoring is a separate action with its own destination hash check.

Keep the dashboard query keys distinct where version preview reads an array and comparison reads a manifest envelope. With a shared key, switching in the middle of a request can return the wrong shape even with zero cache retention.

Match a move only when the removed and added sets each have a single entry for that hash. Use the resulting path in the tree. Opening the original name and swapping sides must still select that pair.
