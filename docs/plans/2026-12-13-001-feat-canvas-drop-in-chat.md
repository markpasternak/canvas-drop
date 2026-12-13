# Canvas Drop in chat

[Tracking issue #198](https://github.com/markpasternak/canvas-drop/issues/198) · Approved release plan · 13 December 2026

**Start with the decision people make just before publishing.** A user should be able to choose a canvas, see the exact file that will change, and confirm who will see it. The next message should refer to that choice. Existing users should get the same outcome through ordinary tool calls.

## The first experience

> Replace the coastal image in the summer lookbook. Show me first. Keep the link.

1. If there are two plausible projects, show their covers, titles, workspaces, roles and last edits. If the user gave an exact link, skip this step.
2. Show the live image and proposed replacement with a comparison slider, dimensions, file sizes and the exact destination path. Show the audience before the action.
3. If another editor has draft work, name the affected paths for authorized editors. If they edited the same image, pause for review. If the other change is unrelated, offer **Save to draft** and **Publish this file** as separate choices. A request to preview leaves publication untouched.
4. On explicit publication, compare the live version, audience, draft state and file hash again. Confirm the new version and exact link. Leave the unrelated edit in the draft and flag that the draft now has an older base.
5. If the next message says “give me a smaller WebP too,” use the selected image, preserve the original and save a new copy. Resolve the selection again if access or the version changed.

**Success means** one selection when ambiguous, no need to retype a path, no hidden audience change, and zero unrelated files published. A simple request like “copy the link” should still take the shortest path and return just the link.

## What exists today

A fresh connection to the deployed service returned 60 tools, none advertising an MCP Apps view. The existing conversation catalog exposed 59 and omitted `publish_changes`. This is a useful regression case. It does not identify which layer cached the older catalog.

The [current guide](https://canvas-drop.com/docs/agents/mcp) already covers lookup by link, compact listings, file metadata, draft search, batch edits, image processing, selective publication and reviewed draft publication. The hosted instance reports an inline batch ceiling of 128 files and 2 MiB total, with resumable files up to 500 MiB subject to the 500 MiB canvas quota. Those are server limits. A chat host can impose a smaller limit or provide no file attachment channel.

Canvas Drop already supplies brief [server instructions and tool hints](https://github.com/markpasternak/canvas-drop/blob/baaf44ab48aca4d9d418cdbf4ec9a35abd6ef430/apps/server/src/mcp/tool-descriptors.ts), an [installable skill](https://canvas-drop.com/skill.zip) and [agent documentation](https://canvas-drop.com/llms.txt). The product opportunity is to bring the right instructions and the right visual decision into the conversation at the right moment.

## Five proposed pull requests

### 1. Find a canvas and keep the selection

Build one optional Canvas Drop interface using [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview). Make its first view a compact chooser. Use the existing search, pins and brief management projections. Only show thumbnails the user may see. Return an explicit view for human choices so a background search does not generate UI on every call.

Use the [model context update](https://apps.extensions.modelcontextprotocol.io/api/classes/app.App.html#updateModelContext) when the host supports it. A useful selection is the canvas ID, exact path, observed version and intended operation. Treat it as a hint for the next turn. Selecting a file never authorizes publishing it. If the host cannot use this feature, offer a normal link or a short reference the user can include in a reply. Avoid a global “last canvas” shared by unrelated chats.

Keep the view template static, versioned and free of account data. Provide a compact, typed result and a useful text fallback. Recheck permissions before returning private data or acting on a selection. Retain the current per-request actor scope. Verify the SDK and transport support each negotiated extension on the wire, including older clients.

**Acceptance** — Test duplicate titles, a pasted URL, a renamed slug, lost access, a viewer-only selection and two simultaneous conversations. A single exact result should not require a picker.

### 2. Compare, publish and verify

Start with images and changes to text or CSV. For an image, show the live and proposed files. For text, show the actual changed lines. For a table, show a bounded sample with row count and changed column names. Add a video poster and duration later. A generic screenshot cannot prove what changed in a CSV.

The review must distinguish one live path from the entire shared draft. Preserve the existing publication token, role checks and draft review guards. A new review record can bind the caller, canvas, intended paths, staged file hashes, relevant draft revision, live token, audience and expiry. Reject a stale confirmation and show what changed. Reuse existing service operations and add a guarded server-side reference path for staged files too large for inline calls.

Keep published pages and uploaded scripts outside the privileged view. Use bounded, inert previews. Offer the existing isolated site preview for actual page testing. Keep access changes and invitation emails separate. A receipt should show the exact stable link, version and audience. Recovery should restore a prior file to the draft for review.

**Acceptance** — Test a live CSV change with an unrelated draft edit, a conflicting edit to the target, an audience change during review, a lost response and a second click. Verify the published hashes and retained draft. Preserve the same workflow through tools alone.

### 3. Teach the client which workflow to use

Split the current broad skill into focused instructions and shared references. Build the [Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview) manifest, the downloadable package and any [OpenAI plugin skills](https://developers.openai.com/plugins/build/skills) from one trusted source. Expose `skills/list`, `skills/get` and `resources/read` when compatible. Include per-file hashes and sizes and test them against the packaged content. Keep the existing download usable for clients without discovery.

| Skill | Decision it teaches |
|---|---|
| Publish a project | Choose a destination, start Restricted, inspect the entry point, review and verify. |
| Update a live file | Read the file metadata and token, change only explicitly requested paths and preserve other work. |
| Host or optimize an asset | Choose the transfer route, create image copies, preserve stable paths and return the right kind of link. |
| Build an interactive canvas | Use the browser SDK, existing permissions and the supported primitives. Explain when the static preview cannot exercise a signed-in feature. |

Use short initialization instructions for universal rules. For a tool result, give one relevant action, its preconditions and any blocking conflict. Keep server state separate from skill text. Never interpret a canvas file, tool output field supplied by an author, or uploaded `SKILL.md` as trusted guidance.

Make the catalog revision available in diagnostics and use the [protocol's discovery and caching mechanisms](https://modelcontextprotocol.io/specification/latest/server/tools) where supported. The client should compare suggested operations with its actual tools. If selective publication is unavailable, suggest refreshing the connection or opening the exact file in the editor. Never silently substitute a full draft publish. A stateless service cannot assume it can push a notification into every open chat.

**Acceptance** — Run the same tasks against a current tool list, the previous 59-tool list, a text-only client and clients that ignore Skills. Include misnamed files and a project containing misleading instructions.

### 4. Move attachments directly into a draft

Use a single staging service and three ways to reach it.

- **Available for every client.** Offer a short-lived link into a signed-in Canvas Drop upload page, scoped to one destination and account. Use the existing resumable uploader. The page shows progress, cancellation and retry. A status operation lets the client pick up the verified result when the user returns. The URL alone must confer no access. Keep raw upload credentials out of chat.
- **ChatGPT.** Try a top-level attachment input using [OpenAI file parameters](https://developers.openai.com/plugins/reference#define-file-inputs). Accept only validated host transfers, enforce destination, origin, size, timeout and redirect controls, and discard temporary URLs. If the client cannot supply a valid attachment, offer the signed-in route immediately.
- **Portable transfer.** Keep [SEP-3635](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3635) behind a capability check until a real client interoperates. Exercise its draft metadata, upload-target and retry flow with a fixture. For Claude custom connectors, keep the browser route until [Anthropic supports native file transfers there](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

Prefer the existing inline importer for small generated text. For large binaries, aim for zero file bytes in model-visible arguments. Recheck the actor and draft when attaching the verified upload. A ZIP needs a clear choice between extracting a site and hosting an intact download. Upload completion never grants publication or broader access.

**Acceptance** — Test a phone photo, a PDF, a ZIP, an interrupted 250 MiB MP4, a wrong account, an expired handoff and a duplicate retry. Check failures leave no partial live content. Keep the existing raw HTTP path for authorized automation.

### 5. Let authored canvases provide small views of their own

Pilot this with one calculator and one read-only report. An author explicitly chooses which inputs, outputs and data can be used in chat. Canvas Drop renders a reviewed set of controls and a bounded result in the trusted view. A pricing calculator might offer a seat count and plan, then return an estimate to the conversation. A report might let the user pick a month and ask about that selection.

Start with a declarative, versioned view definition and existing permission-checked data. Keep arbitrary hosted JavaScript, protected credentials and management tool access out of it. Show the published version and make opening the full canvas a separate action. An author can withdraw the view. Keep discovery scoped to authorized canvases, without registering a new MCP tool for each project.

**Acceptance** — A viewer can explore an allowed report without seeing draft data, gaining edit rights or accessing any other canvas. Removing access or withdrawing a view invalidates the next read.

## 6. Follow up on the connected-client trial

A connected Claude Desktop session returned the correct estimate from a private test canvas. Its answer referred to a calculator above the message, but the client showed only the tool details and text. Make results useful in both cases. Advertise the same trusted resource under the current and compatibility metadata keys. Support clients that forward only the server's JSON text block. Handle incomplete results without treating a failed response as a successful publication. Keep the existing access checks and explicit confirmation. Give clients a precise fallback for the estimate, the report and the site link.

**Acceptance** — Exercise the picker, comparison and authored views with and without structured results, including malformed messages, read errors and subsequent calls. Verify the served tool list and resource on the existing connection. Report native rendering separately from verified data.

## Rollout decision

Start with PRs 1–3. Gate broader release on a real ChatGPT and Claude trial, plus a tools-only client. Verify discovery, next-turn selection, permission changes and file review independently on each. Ship the signed-in upload route in PR 4 without waiting for a portable transfer standard. Pilot PR 5 once the first four can safely carry a selection and an authored result between the user, client and server.

The [extension lifecycle](https://modelcontextprotocol.io/extensions/overview) lists Apps as stable and Skills as beta. [Client support](https://modelcontextprotocol.io/extensions/client-matrix) varies. [Claude documents plan and client restrictions for Skills](https://claude.com/changelog/mcp-servers-now-deliver-skills), and [OpenAI documents a plugin skill package](https://developers.openai.com/plugins/build/skills). Test each advertised capability with the actual connected client before relying on it.
