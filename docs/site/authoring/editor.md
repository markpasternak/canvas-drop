# The editor

Change a canvas's files in the browser, check the result, and publish when you are
ready. Choose **Editor** on any canvas you own or edit. It opens a full-screen
workspace. **Exit editor** takes you back to the canvas.

1. Open the canvas and pick **Editor**. On first open the draft is seeded from the
   current published version, or starts empty for a canvas that has never published.
2. Open **Files** and select a file. Changes autosave to the draft 700 ms after
   you stop typing. `⌘S` / `Ctrl+S` saves at once.
3. Inspect the selected file. For a website, use **Site** to check the page
   or **Split** on a wider screen to keep the page beside the file.
4. Choose **Review and publish** (or `⌘↵` / `Ctrl+Enter`). Any unsaved edit is saved
   first. Review added, changed and removed files, the home page and who can open it.
5. Choose **Publish canvas** or **Publish update** in the review. The draft becomes
   a new immutable version at the same link. The toast names it: `Published version 7`.

Editors get the same tab and the same controls as the owner (see
[Roles: viewers and editors](/docs/authoring/sharing#roles-viewers-and-editors)).
Agents run the same loop over MCP with `get_draft`, `read_draft_file`,
`write_draft_file`, `rename_draft_file`, `delete_draft_file`, `publish_draft`, and
`restore_draft` (see [MCP server](/docs/agents/mcp)).

## Find a file or a line

Use **Find** or `⌘P` / `Ctrl+P` to jump to a file. With `⌘⇧F` / `Ctrl+Shift+F`
you can search the text of editable files, including your unsaved changes in
the current file. Select a match to jump to that line. Use **Search next files**
for a larger project. Returning to a file restores your position in the workspace.

![A file open beside the site in the full-screen editor](/docs/assets/tour-editor.webp)

## Draft and published version

Every canvas has exactly one **draft**: a working copy separate from the version
viewers see. Saving changes the draft only; the canvas URL keeps serving the current
version until you publish.

Autosave runs 700 ms after you stop typing, with a final flush when you leave the
editor or switch files. `⌘S` / `Ctrl+S` in the code editor saves at once. The status
line in the bar above the editor tells you where your edit is, in this order of
precedence:

| Status | Meaning |
|---|---|
| **Saving...** | A save is in flight. |
| **Save conflict** | Someone else saved this file first. See [Two people, one file](#two-people-one-file). |
| **Save failed** | The save errored. Your text stays in the editor; edit again or publish to retry (publishing saves first). |
| **Unsaved changes** | The edit is still in the autosave window. |
| **Unpublished changes** | The draft is saved and differs from the published version. |
| **Behind the published version** | The draft has no edits of its own, but a direct deploy moved the live version under it. See [When a direct deploy lands](#when-a-direct-deploy-lands). |
| **All changes published** | Draft and published version match. |

Whenever the draft is behind, a separate **A newer version was published** notice sits
next to the status line, whatever else the status says.

**Review and publish** is enabled when the draft has at least one file and something to ship:
unpublished changes, an unsaved edit, or a draft that is behind. When it is disabled,
its tooltip says why: **The published version already matches this draft**, or **Add
a file to the draft before publishing**. The `⌘↵` shortcut uses the same gate and is
ignored while a dialog (Add file, Rename, Delete) is open.

Expand a changed file to see its size, image comparison or a bounded source
diff. Select an added line number to return to the editor. Large files keep
their download and version recovery options.

When you confirm, Canvas Drop rechecks the saved content and audience.
A change to the draft, settings or published version during review can require
fresh confirmation. A save conflict keeps your text in the editor. If a
publish response is lost, check **Versions** before retrying.

Publishing snapshots the draft's file list into a new immutable version, points the
canvas at it, and prunes history beyond the last **10** versions. Files are already
stored as you edit, so publishing writes no bytes, only the manifest and the pointer.
A save that lands while a publish is running is kept as new unpublished work, not
erased. When the canvas's preview mode is **auto** and the instance has
[screenshots](/docs/self-hosting/screenshots) on, a fresh cover is captured after each
publish.

The **Upload and publish** / **Upload new version** button on the **Overview** tab is a different thing: it
uploads files (paste, folder, or ZIP) as a direct deploy. The editor and the unpublished Share view use
**Review and publish** to publish the saved draft.

### When a direct deploy lands

Direct deploys (folder, ZIP, paste, the Deploy API, MCP `deploy_canvas`) publish a
version without going through the draft. Afterwards the server reconciles the draft
against what was just deployed:

| Draft before the deploy | After the deploy |
|---|---|
| No draft yet | A draft is created from the new version. |
| Draft matches the version it was seeded from (no real edits) | The draft is replaced with the new version; nothing to lose. |
| Draft has unpublished edits | The edits are kept and the draft is flagged: **A newer version was published**. |

In the flagged case, Publish stays enabled and would replace that newer version with
your draft's content (the newer version stays in history). To build on the newer
version instead, open **Versions**, choose **Restore all files to draft** in its menu,
then reapply your edits.

### Archived and disabled canvases

The Editor tab shows **Editing is paused** while a canvas is archived or disabled by an
admin: no edits, no publish. **Unarchive** from the canvas header to resume. On an
archived canvas the Versions tab still lets you preview a version, download its ZIP,
restore all its files into the draft, and delete a non-current version; **Make current**
and restoring a single file are hidden, and
publishing returns `409 NOT_ACTIVE` until the canvas is active again. A disabled canvas
is read-only throughout: every draft write, restore, rollback, and version deletion
returns `409 DISABLED`, and the Versions tab shows **Read-only while disabled**.

## Two people, one file

The owner and every editor can work on the same draft at once. Saves are checked per
file: each save carries the content hash the editor last loaded, and the server
refuses a save whose file changed underneath it (`409 DRAFT_CONFLICT`, naming who
saved and when). Edits to different files merge without any of this.

On a conflict the editor keeps your text and shows the other person's saved version
beside it under **Someone else saved `path` first**, with three choices:

- **Use their version**: your buffer becomes theirs.
- **Overwrite with mine**: re-save your buffer over theirs. The save is pinned to the
  version you just saw, so a third change in between is still caught.
- **Copy my version**: copy your buffer to the clipboard and decide later.

The conflicted file does not autosave until you choose. Uploading a file over a path
someone else changed is refused the same way; the draft is refreshed so a second
upload carries the current hash.

If your access changes mid-session (you were removed, demoted to viewer, or left the
org), the server stops accepting saves from that session and the editor shows **You no
longer have edit access to this canvas**. Your unsaved edits stay on screen with
**Copy my edits** and **Download my edits** until you leave.

## Files

The **Files** pane covers **Add file**, **Upload files** (or drag files onto the pane),
rename, delete, replace, and download. Paths are relative to the canvas root and stored
as written, so `css/site.css` and `<link href="css/site.css">` line up. Folders start
collapsed; expand the branch you need. Adding or renaming onto an existing path is
refused rather than overwriting it (`PATH_EXISTS`); dotfiles and absolute paths are
rejected (`INVALID_PATH`), and a `..` segment is rejected (`ZIP_SLIP_REJECTED`).

Text files on the editable allowlist (HTML, CSS, JS/TS, JSON, Markdown, SVG, XML, CSV,
YAML, TOML, plain text, and similar) up to **2 MB** open in the code editor
(CodeMirror) with syntax highlighting. Images, video and audio have inline
previews. For these and other non-editable files, including large text files and
spreadsheets, use **Download file** or **Replace file**.

Default limits per canvas (your instance may set others): **25 MB per file** (`FILE_TOO_LARGE`), **100 MB total**
(`CANVAS_TOO_LARGE`), **2,000 files** (`TOO_MANY_FILES`). A save that would cross a
limit is rejected with the reason. A text file that looks like it embeds a canvas API
key is saved but logged as a warning on the server; keys belong server-side only.

### Upload several files

On HTTPS or localhost, select several files or drop a folder onto **Files**.
The editor skips hidden paths before hashing, groups small files and skips bytes already
stored for this canvas. It saves the selection together and checks the
saved file hashes. If someone changed a file or the draft changed during
the transfer, review the latest draft before trying again. Rename files
with duplicate paths first. Older servers and browsers without secure
hashing can save files individually. Check the draft if interrupted.

### Resume an upload

On HTTPS or localhost, large files upload in parts. Use **Pause upload**,
then select the same file again in the same canvas. For **Replace file**, select
the original path first. A changed draft or a newer replacement can stop the
save. Review the current file before trying again. Completed editor saves stay
in the draft until you publish.

**Upload new version** also accepts large files in parts, but it publishes
immediately after the transfer. Reopen the same action and select the entire
file set again to continue. Confirmed parts are retained for 15 minutes after
the last part arrived. ZIPs keep the ordinary per-file limit.

### Documents and data

- Step through PDF pages or change the zoom. Browse or filter a ZIP directory without extracting its files.
- Read Markdown without running embedded HTML or fetching remote images. Expand JSON branches and sort CSV or TSV columns. **Edit source** switches back to the original text.
- Try a font with your own sample text. The editor loads preview tools only when needed.

Previews limit the data they read. If you see a size warning, partial results
or an unsupported format, download the file to check it in full.

### Images

Use the gallery to move between images. Zoom in to check detail, or switch
between the checkerboard, light and dark backgrounds to check transparency.
**Compare live** reveals the published version behind a changed draft with a
slider. **Find references** locates static uses of the file. Links built by a
script can be missed. For SVG, switch between the isolated image and its source.
GIF frame controls depend on browser support.

![Image inspector with zoom, backgrounds and file dimensions](/docs/assets/tour-images.webp)

Choose **Edit image** for a still JPEG, PNG, WebP or AVIF up to 24 MiB and
16 megapixels. Choose a crop preset or enter pixel coordinates, set the width
before rotation, then choose a format and quality. JPEG fills transparent areas
with white. PNG uses lossless compression. **Save copy to draft** creates a new
file without metadata. The server checks the original hash and rejects a name
already in use. The original and any references to it stay unchanged.

After saving, check the new file and update the page to use it. If you publish
two images without a home page, share the [exact file link](/docs/authoring/create-and-publish#host-a-single-file).

### Video and audio

Select a recording in **Files**. The player has native playback, volume and
seeking controls. On a phone, **Preview** returns from the file list to the
standalone player. In a website, select the recording to check it on its own
and use the site preview to see how it fits on the page. When available, use
the waveform to navigate audio. An owner can choose a video frame as a custom
cover. Check who can see that image before confirming.

The player supports MP4, M4V, MOV, WebM and OGV video, and MP3, M4A, AAC,
WAV, FLAC, OGG, OGA, Opus and WebA audio when the browser can decode the file.
Canvas Drop serves the original bytes. If playback fails, try **Retry preview**
or download the file to check it in another player. Renaming the extension
doesn't convert the recording.

If someone replaces the file while you are watching, use **Refresh media preview**
in the editor or **Refresh preview** during creation to check the latest draft.
A seek using an older draft hash cannot read the replacement. Review checks for
a change to the recording before you publish.

### The root page

Name your home page `index.html` at the canvas root. Resolution at the canvas URL:

- `index.html` exists: it is the root page. A folder request such as `docs/` serves
  `docs/index.html`.
- No `index.html` but exactly one HTML file: that file is served at the root,
  whatever its name.
- One [supported standalone file](/docs/authoring/create-and-publish#host-a-single-file) opens at the root. When you add other files, use a home page or an exact file URL.
- Several HTML files and no `index.html`: the root returns 404, because there is no
  way to pick the home page.

With **Single-page app mode** on (Settings, URL & routing), any unmatched path serves
the same HTML page, so client-side routes survive a reload. Standalone files never act as a fallback for other paths.

The editor flags each state above the tree: **No HTML page in this draft** (with
**Add index.html**), **Home page is inferred** (with **Rename to index.html**), and
**Choose the root page** (select the intended page, then **Rename selected**). Publish
is not blocked by these, but a canvas with no root page returns 404 at its URL.

## Preview

On phones, use **Details** for canvas settings and navigation. Switch between
**Files**, the selected file and **Site**. The site preview starts at the saved home page.
Choose **Fit pane**, **Phone** (390 px) or **Laptop** (1,280 px) to check the layout.
Scroll within the pane if the selected width is larger than your screen.

**Check links** compares local references in the saved home page (up to 256 KiB)
with the draft file list. This check runs no project code. It can miss links built
by scripts and does not check remote services.

The inline pane starts with scripts and forms off. Select **Run scripts** or **Run preview** to enable them
for this draft revision in an isolated frame. Run only code you trust.
While scripts run, autosave keeps the last test in view. **Run latest** starts
a fresh test with the saved files and resets form fields. If a running test
requests an older asset after an edit, run the latest version to reload the set.
The frame never has `allow-same-origin`. ES modules, signed-in SDK calls
(`canvasdrop.me()`, `kv`, `files`, `ai`, `realtime`), and self-hosted fonts do not work
inside the sandbox, so a draft that contains JavaScript files starts on the notice
**This canvas runs JavaScript** with two options: **Run preview** (load it in the
sandbox anyway; plain inline scripts run) or **Open full preview** (the same draft in
its own tab at full size).

**Open full preview** is sandboxed too: the response carries a
`Content-Security-Policy: sandbox` header, so the tab runs as an opaque origin with no
access to your dashboard session. The same limits apply there: classic scripts run, but
ES modules and signed-in SDK calls do not. To check those, publish and open the canvas
URL; a version you are unsure of can be rolled back from **Versions** with **Make
current**. Raw draft files opened on their own are sandboxed the same way.

The dashboard serves previews at `/api/canvases/{id}/preview/` and pinned
runs at `/api/canvases/{id}/preview-run/{revision}/`. A browser is redirected
to an address with a session key, which keeps other sites from loading the files. Only the owner and editors
can open these. Anyone else, admins included, gets 404. The public
canvas URL never serves draft content.

## Page text mode

For a single static page you can edit copy directly on the rendered page instead of
in the source. Switch the mode control from **Code** to **Page text**, then click any
text to edit it. A small toolbar on selection covers bold, italic, underline,
strikethrough, heading levels (H1, H2, Body, Quote), bulleted and numbered lists,
link, unlink, and clear formatting. Edits save back to that HTML file through the same
autosave and conflict checks as the code editor.

**Page text** is offered only when the draft has exactly one HTML file and no
JavaScript files. Other assets (CSS, images) are fine. Drafts with zero or several
HTML pages, or with script files, use **Code**; the mode control's tooltip names the
condition that is not met. If a draft stops qualifying while you are in Page text,
the editor returns to Code.

## Versions

Each publish, and each direct deploy, is an immutable version. canvas-drop keeps the
last **10** per canvas.

The **Versions** tab shows the current version first and the others below it, newest
first. Each entry has who published it, when, the source (`editor`, folder upload, ZIP,
paste, the API, or `upload` for the staged upload API), file count and total size.
**Newer** marks a version published after the current one, which happens when you
roll back.

### Preview a version and its files

Choose **Preview** to open a version the way the editor shows a draft: its files on
one side, the site or the chosen file on the other. On a phone, switch with **Files**
and **Site** or **File**. Only the owner and current editors, including team editors,
can open history. Sharing the live canvas gives viewers no access to it, and there is
no public preview link. **Close preview** returns to Versions. Looking around never
changes the draft or the live link.

- **Whole site** opens the saved home page. Follow relative links, try phone and laptop
  widths and play embedded recordings. **Run scripts** enables classic JavaScript for
  this preview. Reopening it or opening a new tab starts with scripts off.
  The sandbox uses saved files only. Links to the live canvas, outside
  services, form submissions and signed-in features are blocked. ES modules
  may fail. Uploaded runtime files and KV data have no historical snapshot.
- **A file** opens on its own: source for text (including SVG), a picture for other
  images and a player for audio and video. For an HTML page, switch between **Page** and **Source**. Text is
  limited to 128 KiB per file. For other types, download the ZIP. Even if a newer cut
  has the same filename, playback stays on the selected version.

### Compare versions

Open **Versions → Compare** and choose a version on each side. In this example,
the launch moved from May 14 to May 21. **Whole site** shows both pages at the
same width. Select `index.html` to see which lines changed.

![Two versions of a launch roadmap side by side, with the release date and timeline updated in v2](/docs/assets/tour-compare.webp)

- Pick **Saved draft** on either side to
  review unpublished work. **Review and publish** links to the same comparison.
  A saved draft must already exist. If someone edits it, choose **Check latest draft**
  to compare again. The address identifies the selected revisions and file.
  Other owners or editors can open it while those revisions remain available.
- **Swap versions** reverses additions and removals. A rename means a unique pair
  of added and removed paths has identical bytes. Filter by either name. **Show
  unchanged files** includes identical paths. Alt + Left or Right steps between
  changed files outside text fields. Use **Inline** or **Split** for source, fold
  unchanged lines, ignore whitespace at line edges or expand **Plain text changes**.
  In source, Alt + Up or Down moves between changes. The first side supplies a
  file restore. Swap sides to take the other version. With a draft, the saved
  version always supplies the file.
- **Whole site** in Compare shows both home pages or a common page at the same
  phone or laptop width. **Split** lets you browse separately. **Swipe** reveals
  one side and **Overlay** blends them. Scripts stay off. Static links in small
  pages lead to changed files. For two images, zoom and pan together. **Difference**
  highlights changed pixels aligned at the top left, up to 8 megapixels and
  8,192 px per side. Compare animated GIFs visually instead.
- For CSV and TSV, match rows by a shared unique column or position. The first
  row supplies column names. A unique ID or first column is picked automatically
  when available. Tables show up to 200 rows, 48 columns and 2,048 characters
  per cell. JSON uses object keys and array positions. Check **Source** for
  formatting, malformed input or incomplete results.
- Read Markdown with changed blocks highlighted. SVG appears as an image.
  Neither runs scripts. Use **Source** for exact edits in either format.
- Page through both PDFs together, zoom, use **Overlay** or **Compare text**.
  **Find changed pages** checks the first 40 page previews by position. Small
  edits can escape this check. Scans may have no selectable text.
- Type a sample once for both fonts. ZIP compares directory entries, sizes,
  encryption flags and CRC without extracting files. Identical metadata does
  not prove identical contents. Previews support up to 24 MiB per PDF,
  4 MiB per font and 32 MiB per ZIP with at most 1,000 unique entry names.
- Select two versions of an audio or video file and press **Play both** to start.
  Use **Listen A**, **Listen B** or **Mute**. Seeking pauses both recordings.
  The longer recording continues after the shorter one ends. Sound follows the
  remaining track unless muted. Seek back to restore the earlier choice.
- In **Timing**, adjust the offset in milliseconds and press Enter. Positive
  values skip the start of B and negative values skip the start of A. For video,
  step by one frame using a selected rate or the estimate from A after playback.
  It starts at 30 fps. Timed seeks can be approximate, especially at variable
  frame rates. **Play separately** opens independent players.
- **Show waveforms** reads both audio files on request and scales the peaks
  together. Each file must be at most 12 MiB and 10 minutes long. Drag over
  either waveform to seek both recordings.
- Choose **Restore v1 file to draft** to copy a file from v1 to its original path.
  The button names the source version. In Preview, choose **Restore this file to draft**.
  Review the incoming file and, for small editable text, the changes to the saved draft.
  Confirm the replacement. If someone edited it or the source release
  disappeared, check the latest draft and versions before trying again.
  Other draft files, uploaded files, KV records and the live link stay as they are.

If a page or film is missing from the site, open the file itself from the list.
With OIDC, embedded pages need a secure, short-lived preview cookie.
Some browsers and sign-in proxies block requests from sandboxed frames.
Try **Refresh preview** if your session is still active.

### Change what is live or in the draft

- **Make current**: point the canvas URL at that version, older or newer, for all
  visitors immediately, after a confirmation. This is the roll back (and roll
  forward) control.

The menu at the end of each row has the rest:

- **Restore all files to draft**: load that version's files into the draft. It asks
  you to **Replace draft**, because this discards any unpublished draft changes.
  The live canvas stays as it is. The editor opens so you can review before publishing.
- **Download ZIP**: every file in that version as one archive, named
  `{slug}-v{version}.zip`.
- **Delete version**: remove a non-current version from history after confirmation. The
  current version cannot be deleted (`409 CURRENT_VERSION`); files still used by
  another version or the draft are kept.

Restore changes only the draft; Make current changes only what visitors see.

### How version storage works

Each version lists its files by path, size and content hash. Within one canvas,
identical files share one stored copy, even if you rename them. **Compare** checks
those lists and reads file contents for previews. Opening a comparison creates
no new version, draft or stored copy of either site.

Suppose ten versions use the same 20 MB video. Each version includes 20 MB in
its displayed size, but the video takes up **20 MB in total**. Changing the page
title adds only the new HTML and version metadata. Replacing the video with a
different 18 MB cut brings the two videos to **38 MB** while both are in use.
Canvas Drop stores each distinct file in full.

[Delete selected](#delete-several-versions) estimates what you could free.
Deleting one version saves no video space if another version, the draft or an
active staged upload still uses that video.

## The draft over HTTP

The editor talks to these same-origin routes with your dashboard session. Every one
needs the owner or editor role; a canvas you hold no role on reads 404.

| Route | What it does |
|---|---|
| `GET /api/canvases/{id}/draft` | Draft view: `files[]` (path, size, mime, hash, last writer), `dirty`, `stale`, `baseVersionId`, `changes[]` (path and added/modified/deleted kind), and home-page `entry`. Creates the draft on first call. |
| `GET /api/canvases/{id}/draft/file?path=` | Raw bytes of one draft file. An optional `If-Draft-File-Hash` header restricts the read to the reviewed revision. A stale hash returns 404. |
| `PUT /api/canvases/{id}/draft/file?path=` | Write or replace a file (raw body). `?mode=create` refuses an existing path. Send `If-Draft-File-Hash` with the hash you loaded (`none` for a new path) to get `409 DRAFT_CONFLICT` instead of overwriting. |
| `DELETE /api/canvases/{id}/draft/file?path=` | Remove a file. Same precondition header. |
| `POST /api/canvases/{id}/draft/rename` | `{from, to}`. Refuses an existing target (`PATH_EXISTS`). |
| `POST /api/canvases/{id}/publish` | New version from the draft: `{version, versionId, fileCount, totalBytes}`. `EMPTY_DEPLOY` on an empty draft; `409 NOT_ACTIVE` when archived. |
| `POST /api/canvases/{id}/restore` | `{version}`. Copies that version's files into the draft. |
| `GET /api/canvases/{id}/versions/{number}/inspect` | Supply `versionId` and optionally `path` as query parameters for the file list or selected source. |
| `POST /api/canvases/{id}/restore-file` | Send `version`, `versionId`, `path` and `expectedHash` (`"none"` if absent) to copy one file into the draft. |
| `GET /api/canvases/{id}/preview/{path}` | Current draft as a sandboxed site. |
| `GET /api/canvases/{id}/preview-run/{revision}/{path}` | Preview a saved revision including its relative assets. A later edit returns 409. |

To publish the reviewed snapshot over HTTP, send `If-Draft-Revision`,
`If-Canvas-Revision` and `If-Publication-Token` together with the respective
`expectedDraftUpdatedAt`, `expectedCanvasUpdatedAt` and `expectedPublicationToken`
from the draft's `review` object. Refresh the review on `PUBLICATION_CHANGED`.

See also [Create & publish](/docs/authoring/create-and-publish) for the direct deploy
paths (folder, ZIP, paste, Deploy API) and [Sharing & access](/docs/authoring/sharing)
for adding editors.

## Delete several versions

Owners and editors can tick versions and choose **Delete selected**. The box beside
**Other versions** ticks every version except the current one. The confirmation lists the exact version
numbers and estimates bytes that could be freed. It counts each content hash once
and excludes blobs referenced by surviving versions, the draft or active staged
uploads. Deleting history does not remove live KV, submissions or runtime files.

The current version cannot be selected or deleted. At confirmation the server
rechecks each version against the current pointer and the preview's immutable
version ID, so a concurrent publish/rollback or a reused version number cannot
expand the approved deletion set. Missing, replaced or current versions are
reported as skipped. Deletion removes recovery history permanently; download any
version you want to keep first. The byte estimate is not verified recovered space.

| Session-authenticated management route | Body / result |
|---|---|
| `POST /api/canvases/{id}/versions/prune-preview` | `{ versions: "previous" }` or `{ versions: [1, 2] }`; returns `{ versions, expectedVersionIds, skipped, estimatedReclaimableBytes }`. |
| `POST /api/canvases/{id}/versions/prune` | Send the preview's explicit `{ versions, expectedVersionIds }`; returns `{ deleted, skipped }`. Never send `"previous"` to execute. |

Selections must contain 1–100 positive integer version numbers. The preview's
`expectedVersionIds` maps those numbers to immutable UUIDs. A batch performs one
blob sweep after deletions, and reports per-version outcomes. If sweeping fails,
history may already have been removed; reload history before retrying. No failure
should be presented as proof that space was recovered. Both operations also exist
as MCP `preview_version_prune` and `prune_versions`, using the same role gates and
service. Disabled canvases remain read-only; archived history may be cleaned up.
