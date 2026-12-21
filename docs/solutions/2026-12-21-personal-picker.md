---
title: Keep personal suggestions scoped to the caller
type: architecture
area: sharing
date: 2026-12-21
---

[Plan](../plans/2026-12-21-003-feat-personal-picker.md) · [Issue #229](https://github.com/markpasternak/canvas-drop/issues/229)

An empty result can mean a new address, a guest, an existing grant or an address outside the available suggestions. Only the result of adding the email can tell the caller whether access was granted, is pending or requires an admin. Let a complete address take precedence over a highlighted suggestion, including on blur. Position the menu below the input explicitly. An absolutely positioned list inside a flex column can otherwise cover the address.

In an installation with organizations, first authorize management of the target canvas. For personal suggestions, derive the source canvases from the authenticated caller’s ownership, even for an editor working on another person’s canvas. Match the lifecycle checks for direct shares. A verified login creates the member row needed for a new suggestion. Revoking the last matching grant removes the person from future searches. The same query serves HTTP and MCP without storing an address book or searching audit history.
