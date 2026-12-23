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

Keep document bytes separate from inline media. Verify the selected kind on the content request, serve PDF, font and ZIP as private attachments and read the capped response with the current workspace headers. Prefix the row key in comparison links so the router preserves numeric headings and the empty positional key as strings.

Use the longer remaining recording as the timeline clock after applying an offset. Stop both players when leaving the comparison and invalidate pending play callbacks. Monitor time while the play promises are still pending so one buffering track cannot silently fall behind. Waveforms use one peak scale across both tracks.
