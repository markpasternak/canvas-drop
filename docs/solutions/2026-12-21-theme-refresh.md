# Changing design skins across the dashboard and server

[Plan](../plans/2026-12-21-001-feat-theme-refresh-index.md) · [Issue #225](https://github.com/markpasternak/canvas-drop/issues/225)

The old implementation represented Editorial by removing the HTML attribute.
A different default would have lost that explicit choice. Every valid skin now
gets a name on the server and in the local pre-paint cache. Only the server
decides the saved instance skin. The local value is a hint until `/api/me`
loads. An administrator's preview changes the HTML attribute without changing
the saved choice. Filtering Configuration may remount the field, so restore
an unsaved preview from the draft and revert it after a failed save or discard.

The navigation and the library must read the same active skin. Otherwise an
Index header and a still-cached grid can leave a page without a Create button.
Preserve the outlet while changing the shell, keep a single menu on phones and
return focus to the actions trigger before opening a details drawer.

Run `pnpm skins:build` after editing `packages/shared/src/brand/skins.ts`.
A parity test checks the generated dashboard stylesheet against the registry.
Check foreground and hover colors against the actual surface. Index needs a
dark link on light pages even though its action fill is lime. In CodeMirror
the selection and active line tint stack. Test all syntax roles on the
composited backgrounds for both modes of every skin.

Use only an isolated dev instance with example content for `pnpm skins:shot`.
It changes the instance setting to capture both layouts and restores the
original override afterward. `pnpm docs:screenshots` uses an empty instance.
The [media tour procedure](2026-12-12-editor-and-assets.md) uses populated
data and a separate image fixture. Never point capture commands at production.

The GIF inspector can paint a decoded frame before Playwright finds the
source image. The browser then hides that image from the accessibility tree.
Locate the source by its alt text for decoding and verify the visible frame
and pixel changes separately. Increasing the timeout cannot restore the hidden
image to the tree.
