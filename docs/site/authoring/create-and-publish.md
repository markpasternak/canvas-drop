# Create & publish

Publish a page, a recording or a folder of static files. For an MP4, start with [Upload a recording](#upload-a-recording).

The shortest path, from a signed-in dashboard:

1. Open `/new` and pick **Paste HTML**.
2. Paste your markup and review the document preview. Give it a title, choose its workspace and audience, then click **Create draft**.
3. Review **Your draft is ready**: check the entry page, file count, destination and intended audience. Choose **Continue editing** to open the editor, or **Review and publish**, then **Publish canvas** to make it live.
4. Copy the link or choose **Open live canvas**. Save the optional deploy key if you plan to publish through the API; it is shown once. The **Overview** tab also has the URL: `{base}/c/{slug}/` in `path` mode, `https://{slug}.canvases.example.com/` in `subdomain` mode.

For a direct publish from a terminal, use the canvas ID and key. Set `CANVAS_API` to
`{deploy-base}`, the Deploy API address shown in Settings. It may use a separate host.

```bash
curl -fsS -X PUT "$CANVAS_API/v1/canvases/{id}/deploy" \
  -H "Authorization: Bearer $CANVAS_KEY" \
  --data-binary @site.zip
# 200 {"url":"…","version":1,"fileCount":12,"totalBytes":48213,"warnings":[]}
```

## Ways in

| Source | Where | What it does |
|---|---|---|
| **Paste HTML** | `/new` | Stores your markup as `index.html` in an unpublished draft for review |
| **Files or folder** | `/new` | Uploads to an unpublished draft with relative paths preserved |
| **Upload ZIP** | `/new` | Prepares the archive files as an unpublished draft for review |
| **Upload new version** | An existing canvas’s **Overview** | Publishes pasted HTML, files/folders or a ZIP directly to live |
| **Use the API** | `/new` | Mints an empty canvas plus its key; the first `PUT …/deploy` publishes |
| **Editor** | The **Editor** tab | Autosaves a **draft**; you choose **Review and publish** when ready |
| **Deploy API / MCP** | Scripts and agents | Publishes directly to live with a key or over MCP |

```mermaid
flowchart TD
    subgraph Sources["Ways in"]
      DnD[Files or folder]
      Zip[Upload ZIP]
      Paste[Paste HTML]
      API[Deploy API / MCP]
      Ed[Editor]
    end
    DnD --> Draft[(Draft)]
    Zip --> Draft
    Paste --> Draft
    API --> Pub{Publish}
    Ed --> Draft
    Draft --> Edit[Keep editing]
    Edit --> Draft
    Draft -->|Publish when ready| Pub
    Pub --> V[Immutable version N, content-addressed]
    V --> Live([Served at the canvas URL])
    Live -.->|Make current| Prev[Re-point to an earlier version]
    Prev -.-> Live
```

Every publish writes an **immutable version**: files are stored by content hash, and the live URL is a pointer at one version. Rolling back re-points; nothing is rewritten. The last 10 versions are kept.

Dashboard creation and the editor use a draft step. **Upload new version** on an existing canvas and the Deploy API publish the moment they succeed. Two words for the same event: the dashboard says **publish**, the API and code say **deploy**.

Owners and editors can do everything on this page. A viewer opens the canvas but cannot change it; only the owner can delete it. See [Sharing & access](/docs/authoring/sharing).

## Options at create time

After you pick a source, `/new` asks for:

- **Title** (optional, up to 200 characters). Rename later in **Overview → Edit details**. **Settings → Edit title and description** takes you straight to the same fields.
- **Slug** (under **Optional settings**). Leave it empty for a readable random slug, or choose your own; availability is checked as you type. See [Custom slug](#custom-slug).
- **Workspace**, always visible. **Personal** means only you and the people you specifically add. Picking your org homes the canvas there so it can later open to the **Whole org** rung. This choice is fixed once the canvas exists: a Personal canvas cannot be opened to Whole org later. Accounts without an org can select only Personal.
- **Audience** (not shown for **Use the API**). **Restricted** is the default: only you and people or teams you add can open it. A workspace canvas offers **Everyone in {workspace}** with a **List in Shared** toggle (off by default) so members can find it. A Personal canvas offers **Public link**, when the instance and your account allow public links, with an optional **Require password**. Changing the Workspace resets the audience to Restricted. Creation saves an unpublished, Restricted draft. **Review and publish** shows the planned audience in the final confirmation: publication happens first, then the selected sharing settings are applied. If sharing fails or its response is lost, the result stays **Your canvas is published**, with **Sharing needs verification** and **Check sharing**. Review access there; do not republish or delete the canvas to retry sharing. The full ladder, named people, teams, and expiry live on the **Share** tab.
- **Enable backend** (under **Optional settings**, off by default). Turns on identity and, subject to what your instance allows, KV, files, AI, and realtime. Change it any time on the **Backend** tab. See [Capabilities](/docs/authoring/capabilities).

![Create showing the three workshop planner files unpacked from a ZIP, with a title and Restricted audience](/docs/assets/new-canvas.webp)

**Upload files** accepts files, a folder or one ZIP. Check the paths, size and
home page before choosing **Create draft**. If your project has a build step,
build locally and choose the output folder (often `dist/` or `build/`). The
local check can flag missing references in HTML and CSS. It does not execute
your build, download dependencies or prove that dynamic URLs will work.

On HTTPS or localhost, Canvas Drop checks large files in small slices and uploads
them in 8 MiB parts. Supported browsers prepare large file hashes and extract
ZIP selections in a worker. Transfers start with one part and grow to at most
three concurrent requests. Data Saver and slow connections keep a single
request in flight when the browser reports those hints. If the server is busy,
the uploader shows when it will retry and backs off to one part. It retries
only missing parts on transient failures, up to twice. After you reselect
the same recording it checks the file and skips the parts still on the server.
Each accepted part keeps the transfer open for another 15 minutes. Small files
travel in batches. The counter
tracks confirmed bytes and files. Only a complete import attaches to your
draft. Use **Pause upload** then **Retry draft upload** to resume. After a reload
in the same tab, select the same files and folder and choose **Resume draft
import**. The tab keeps the account-scoped canvas ID, a project fingerprint and
a revision when session storage is available. It keeps no file contents,
passwords or upload handles across reloads. If the draft changed, open the
saved draft to compare it. Cancelling leaves the unpublished canvas in your
library. Older servers and browsers without secure hashing use the individual
file upload path. That path can leave a partial draft for you to inspect.

The published result leads with your canvas link and audience. Open the canvas or manage sharing in a new tab while the result stays available. The deploy key is optional for dashboard use: expand **Save your deploy key (shown once)** to copy it, or explicitly continue without saving it. It is never stored in your browser.

Pasted HTML gets a layout-only document preview, with scripts, navigation, and external assets disabled. Its document title is suggested until you edit the title yourself. Files and ZIPs show a summary; use the editor’s full preview after creation to check the layout. The preview is sandboxed, so modules and signed-in features (`me()`, KV, files, AI, realtime) only run at the published canvas URL.

## Host a single file

Choose **Create** → **Upload files** and select one file. Check the local
preview, choose **Create draft**, then check the saved file and the intended
audience before publishing. To keep a ZIP intact, choose **Host ZIP as a file**.
The default extracts it as a website.

The canvas address works for a single recording, image (PNG, JPG, JPEG, GIF,
WebP, AVIF, BMP, ICO or SVG), PDF, ZIP, font (WOFF, WOFF2, OTF or TTF), CSV,
TSV, Markdown (`.md`), text (`.txt`) or JSON file. ZIP, CSV, TSV and fonts at
the root download. In path mode SVG downloads too. The viewer's browser decides
whether to display a PDF or save it.

For a lasting address, choose **File link** → **Copy URL** in the editor.
This exact path keeps working when you add a second file or a home page.
**Replace file** at the same path and publish to update it. An exact link
always uses the canvas access settings.

For a public image, audio track or video without a password, **Copy embed HTML**
gives you markup for another site. Add useful alt text for an image. Other
files and protected canvases offer **Copy link HTML**. Changing the audience
can stop an existing embed from loading.

## Upload a recording

1. Choose **Create** → **Upload files** and select an MP4 or audio file. Play it locally and check the title suggested from the filename. The file stays in this tab until you choose **Create draft**.
2. Choose a workspace and audience. Leave **Restricted** selected to keep access limited. Check the file and project limits shown in Create. Your instance may allow larger files when uploaded directly than inside a ZIP.
3. Choose **Create draft**. Check playback and seeking in the saved preview, then choose **Review and publish**.
4. Open **Share** and copy the file link. Add people if needed. The canvas link also plays the recording while it remains the only file.

A file URL such as `/c/demo/intro.mp4` keeps working if you add an HTML page later.
Use **Replace file** in the [editor](/docs/authoring/editor) and publish to update
the bytes at the same path. Renaming a file changes its URL.

For several files without a home page, choose **Link directly to a file**. Only
the selected file opens from that link. Access covers the whole canvas.

## Files or folder

Drop individual files or a whole folder, or use the file and folder pickers. Relative paths are preserved at the canvas root, so an `index.html` at the folder root is served at the canvas URL. On Create, select and review first, then click **Create draft**. Progress appears while files transfer.

## Upload a ZIP

Upload a `.zip` to extract a site into a new draft, or choose **Host ZIP as a file** to keep it intact. **Upload new version** and the ZIP Deploy API extract the site on the server and publish directly. Extraction is path-safe: entries that escape the canvas root are rejected (`ZIP_SLIP_REJECTED`, `INVALID_PATH`), an entry that declares more than 25 MB, or inflates past it, is rejected before it can fill memory (`ZIP_BOMB_REJECTED`), and an unreadable archive is `INVALID_ZIP`. As with a folder, an `index.html` at the archive root is the home page.

## Paste HTML

For a one-file canvas, paste HTML directly. Canvas Drop stores it as a single `index.html`. From `/new` this creates an unpublished draft; review and publish when ready. **Upload new version** on an existing canvas publishes the next version directly.

## Upload a new version on an existing canvas

Find **Upload new version** on the **Overview** tab of a canvas you own or edit. It opens the same three sources (**Paste HTML**, **Files or folder**, **ZIP**) and publishes the next version to everyone as soon as it succeeds. Use it when your files are built elsewhere. An archived canvas refuses new versions (`NOT_ACTIVE`) until you unarchive it.

## Editor

Create and edit files in the browser with syntax highlighting. Changes autosave to a **draft** that only you and other editors see; you choose when to **Publish**. See [The editor](/docs/authoring/editor).

If a direct publish (folder, ZIP, paste, or API) lands while the draft has unpublished edits, the draft is marked **stale** rather than overwritten, so nothing you typed is lost. A clean draft simply follows the new version.

## What every publish enforces

| Rule | Detail |
|---|---|
| Size | 100 MB per canvas, 25 MB per file, 2000 files by default (your instance may set other limits). Over the cap fails with `CANVAS_TOO_LARGE`, `FILE_TOO_LARGE`, or `TOO_MANY_FILES`. |
| Dotfiles | Files and directories whose name starts with `.` (`.git`, `.env`, `.DS_Store`) are dropped from every publish. |
| Home page | `index.html` at the root is the home page. If there is no `index.html` but exactly one HTML file, that file is served at the root and the Overview tab reports an inferred home page. A [supported standalone file](#host-a-single-file) also opens at the root. Other projects without a unique home page return 404 there. Their exact file URLs still work. |
| Single-page app mode | Off by default. Turn it on under **Settings** → URL & routing to serve the home page for any path that does not match a file (or a directory's own `index.html`), for client-side routing. |
| Key lint | A text file that contains something shaped like a canvas key (`cd_...`) produces a warning. Remove the key and publish again. |

Warnings never block a publish. They come back in the `warnings[]` array of the deploy response, in three forms: a file that will be served as `text/plain`, a file that may contain a canvas key, and a canvas URL with no home page or standalone recording.

## Custom slug

The slug identifies the canvas in its URL: `{base}/c/{slug}/` in `path` mode, `https://{slug}.canvases.example.com/` in `subdomain` mode. A new canvas gets a readable random slug such as `quiet-otter-x7k2m9p3q1r5t`: an adjective, a noun, and a 13-character random suffix that carries the unguessability. Choose your own at create time, or change it later from **Settings** → URL & routing → **Change slug** (enter a new slug, or leave the field empty for a fresh random one). Over MCP the tool is `set_canvas_slug`.

The grammar is one DNS label: lowercase `a-z`, digits, and hyphen, 1 to 63 characters, no leading or trailing hyphen. Reserved words (`api`, `v1`, `sdk`, `auth`, `mcp`, `healthz`, `welcome`, `docs`, `gallery`, `privacy`, `terms`, `skill`, `www`, `app`, `admin`, `mail`, `static`, `assets`) are refused with `400 invalid_slug`, and a slug someone else holds returns `409 slug_taken`.

A slug change takes effect on the next request and drops live realtime connections so clients reconnect under the new slug. The **Keep the current URL working** box (ticked by default for a custom slug, unticked for a random one) keeps the old slug as an alias, so links you already shared redirect to the new URL; untick it, or regenerate a random slug, when the point is to retire the old URL. A retired slug stays reserved for 30 days: this canvas or another of the owner's can take it back, nobody else can. A custom slug is guessable, so rely on the access rung, not on the URL being secret; the Share tab reminds you of this on a link-reachable canvas. See [Sharing & access](/docs/authoring/sharing).

### Slug aliases

A canvas can answer to up to 10 extra slugs, listed under **Settings** → URL & routing → **Also reachable at**. Opening an alias URL redirects (`302`) to the canvas's main URL, keeping the rest of the path and the query string, so the canvas always runs on one origin. Aliases use the same grammar as a slug and share its namespace: a name held as an alias can't be another canvas's slug, and the reverse. **Make primary** swaps an alias in as the main slug and keeps the outgoing slug as an alias.

An alias changes nothing about who can open the canvas. Someone who may not open it gets the same `404` at the alias as at the main URL, and the main slug is not revealed to them. The runtime API (`/v1/c/{slug}`) and realtime accept the main slug only; the SDK always runs on the main URL, so it never needs to know about aliases. Archiving, unpublishing or deleting a canvas keeps its aliases reserved; a purge releases them. A removed or purged alias is then held for the owner for 30 days, like a retired slug. Over MCP the tools are `add_canvas_alias`, `remove_canvas_alias`, and `set_canvas_slug` with `keepOldAsAlias`; `get_canvas` lists the aliases.

## Deploy API

Ship from CI or an agent with a per-canvas secret key over HTTP; no dashboard session is involved. The body is a ZIP archive and the response is machine-readable. This path publishes **directly to live** with no draft step.

```bash
curl -fsS -X PUT "$CANVAS_API/v1/canvases/{id}/deploy" \
  -H "Authorization: Bearer $CANVAS_KEY" \
  --data-binary @site.zip
```

**The key.** Every canvas has one key, format `cd_...`. It is shown once when the canvas is created (the **Use the API** source shows the id, the key, and a ready-to-run `curl` with the exact URL for your instance), and you can regenerate it any time from **Settings** → Deploy API → **Regenerate key**; the old key stops working on the next request, and when an editor rotates it the owner is emailed. The key is a Bearer secret, not a session cookie, and works only on its own canvas: a key for a different canvas returns `403`, and a missing, unknown, or revoked key returns `401`. A key stops working the moment its canvas is archived, disabled, or deleted. Deploys made with the key are attributed to the canvas owner in the Versions tab.

**Success** returns the new version's details:

```json
{ "url": "…", "version": 7, "fileCount": 12, "totalBytes": 48213, "warnings": [] }
```

**Failure** returns a stable `{ code, message, path? }` body so an agent can repair and retry:

```json
{ "code": "FILE_TOO_LARGE", "message": "…", "path": "media/intro.mp4" }
```

Validation errors (`EMPTY_DEPLOY`, `INVALID_ZIP`, `INVALID_PATH`, `ZIP_SLIP_REJECTED`, and the rest) come back as `400`. A body over the size cap is refused with `413 CANVAS_TOO_LARGE` before it is parsed. Once the key is verified, the endpoint is rate-limited per canvas: 10 deploys per minute by default (the operator sets `CANVAS_DROP_RATELIMIT_DEPLOY_PER_MIN`); over the limit you get `429 {"error":"rate_limited"}` with a `Retry-After` header.

**Staged upload** for large or repeat deploys sends only the files that changed. `POST {deploy-base}/v1/canvases/{id}/uploads` with a manifest of `{ path, hash, size }` entries returns an `uploadId` plus the hashes the server does not already hold; `PUT .../uploads/{uploadId}/blobs/{hash}` each missing blob (`204` per blob); `POST .../uploads/{uploadId}/finalize` publishes the version. For a single large file, [send resumable parts](/docs/api/deploy-api#resumable-file-parts). Each accepted part refreshes the 15-minute session.

**Read-back and lifecycle** on the same key: `GET {deploy-base}/v1/canvases/{id}` (status JSON, including `slug` and `url`), `GET .../versions`, `GET .../files` (the live manifest; `?path=app.js` returns that file's bytes), `POST .../unpublish`, and `POST .../rollback` with body `{ "version": 3 }`. Full contract in the [Deploy API reference](/docs/api/deploy-api); error codes in [Error codes](/docs/api/errors).

**Over MCP**, `deploy_canvas` takes either `zipBase64` or a `files[]` array (text as `utf8`, binary as `base64`), and `begin_deploy` / `add_files` / `finalize_deploy` mirror the staged flow. See [MCP server](/docs/agents/mcp).

## Versions and rollback

Every publish creates a new immutable version and the canvas always serves its **current** one. The **Versions** tab lists them newest first with source, who published, file count, and size. For any version you can:

- **Preview**: open the saved site with its files beside it, compare a file with the current version, or [restore just that file](/docs/authoring/editor#preview-a-version-and-its-files) to the draft.
- **Make current**: roll back (or forward) by re-pointing the live URL. Instant and non-destructive; no new version is written. With the key: `POST {deploy-base}/v1/canvases/{id}/rollback`.
- **Download ZIP**: the exact files of that version.
- **Restore all files to draft**: replace the editor draft with its files, after a confirmation.
- **Delete version**: permanently remove a historical version. The current version cannot be deleted.

[Compare versions](/docs/authoring/editor#compare-versions) to review two releases or a saved draft. [Unchanged files share storage](/docs/authoring/editor#how-version-storage-works) within each canvas. The last 10 versions are kept; older ones are pruned on publish.

To take a canvas offline without deleting it, use **Settings** → Lifecycle → **Unpublish** (or `POST .../unpublish` with the key). The canvas returns to draft state, the URL stops serving, sharing and gallery listing are cleared, and live realtime connections are dropped; publish again to bring it back.
