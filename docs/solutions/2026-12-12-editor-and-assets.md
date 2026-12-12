# Editor and administration release

[Release plan](../plans/2026-12-12-011-feat-editor-and-assets-plan.md) · [#189](https://github.com/markpasternak/canvas-drop/issues/189)

## A stable frame for administration

Keep the navigation in the shell. A nested width and padding wrapper on Connections moved the same tabs 116 px right and 24 px down at 1600 px. In Chromium, Activity and Connections now start at the same coordinates at 320, 390, 1280 and 1600 px. Navigation retains normal links and inspector history.

A profile update targets a connection, but grants and public access changes target a canvas. Filter both shapes before pagination and project only the permitted metadata. The tests cover exact IDs, collisions and exclusion of policy contents on both databases. Opening an inspector preserves mounted credential fields. An unsaved endpoint policy belongs to the inspector itself and needs the leave guard even on a same-page switch.

Local media tests that check headers alone must cancel unread response bodies. Node 26 reports garbage-collected file handles as errors. Keep the stream open while an assertion needs it and cancel it in teardown.

## Editor workspace

Use the selected revision in the source cache key. A path-only hit can pair yesterday's text with today's precondition when a teammate saves during a file switch. Hold the loaded hash while edits are dirty, seed the acknowledged revision on save and invalidate by path prefix.

Use a server search page for saved source and overlay only the current unsaved buffer locally. A request per asset can drain the management allowance needed for saving. The shared text module stays free of server imports. Search has a maximum of 100 files, 8 MiB and 100 lines per response. Resume by revision and offset, and refresh after a change. The same operation is available to agents through get_draft with a search argument.

Only view preferences live in the account and canvas scoped tab memory. Never cache file bodies or test data there.

## File previews

Keep the source editor and file viewer separate from the site iframe. Flush before rendering an editable file and keep its save guard on failure. Use a hash-pinned, account-bound read for document bytes. Render Markdown tokens as inert React text and list archive metadata without extraction. Do not fetch a font, PDF engine, archive or waveform when opening a different type of file.

PDF rendering observes the available width after switching panes. It cancels old work, bounds page pixels and handles one page at a time. A video frame chosen as a cover can be visible through link previews before the draft is published. Confirm on the actual captured frame and hold the confirmation lock from encoding through upload.

## Image inspection

Resolve literal static references against the containing file and label partial text matches separately. Open HTML through its encoded draft preview route. The published comparison requires a current manifest path and hash plus editor access. Treat expired canvases as offline. Display SVG only through an image element and bound both sides of the comparison before requesting any bytes.

Drawing a native animated image to a canvas shows the first frame. Use a single decoder cursor for playback, pause and seeking where supported. Test distinct pixels in both directions. In other browsers explicitly offer the first frame.

## Testing and review

Keep the original sandbox document mounted through autosave. Revoke script permission for the next navigation and mark the previous run. A new run starts a new document. Never serialize or replay form fields in the editor.

Compare saved content against an immutable version and require both the latest reviewed draft revision and the publication token in the activation statement. A metadata-only save with identical bytes can use the refreshed revision. Content changes require review again. Clean up unsuccessful activations before audit, screenshot scheduling or draft reset. The same optional precondition is accepted by publish_draft.

Use a revision path for the entire preview, including late relative assets. A query on the initial document cannot pin a script loaded afterwards. A stale test returns 409. Do not rely on a sandbox attribute change to stop already running code.

Both client surfaces can pass the review returned by get_draft. The draft stamp, publication token, canvas settings revision and current actor are checked in the activation statement. Return the SQL predicate from async permission helpers. Returning a thenable query would execute the subquery before the write.

## Single files and image copies

Resolve a supported single file at its exact path and the root. A second file can change root resolution. Always hand off a segment-encoded file URL and revalidate a single file even if its name looks hashed. Offer link HTML for gated files. A resource policy can block cross-origin embeds when the viewer could still follow a normal link.

Pin the displayed hash when review opens. A fresh manifest alone cannot confirm the user saw the same standalone image. Test replacing that path between inspection and opening review. Remount a failed preview on explicit retry, while preserving an active image edit when the published manifest arrives late.

Process a copy on the server from the existing draft blob. Check input bounds before decode, apply EXIF orientation before pixel coordinates, then resize and rotate. Lease the output hash before writing bytes so a concurrent garbage sweep cannot collect it. The draft import compare-and-swap guards the manifest and the actor. Exercise the actual collector between storage and attach on both dialects.

For the product tour, capture a populated local instance. Set `CANVAS_DROP_TOUR_IMAGE_ID` to a synthetic image canvas in that instance and wait for the visible editor controls. The workspace hides the normal canvas heading. The tour loop is an animated WebP. Capture the three onboarding views with an empty instance. Browser coverage includes narrow screens and an intact ZIP with a space and hash sign in its filename.
