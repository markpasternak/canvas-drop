# Agent skill

Give your agent the instructions for the task at hand. Each workflow has a
`SKILL.md` file with a name and a description that helps a compatible host
decide when to load it. Use your instance origin for `{base}`, such as
`http://localhost:3000` for local development.

## Choose a workflow

Use **Publish** for a new project, **Update** for a single live file, **Assets** for media or downloads, and **Build** for browser SDK work. Hosts that support [Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview) can discover the four workflows with `skills/list`, retrieve a manifest with `skills/get` and fetch just the needed files via `resources/read`. Verify each file against the advertised SHA-256 digest and byte size. The host decides whether to use the instructions.

For a plugin host, [download the skills plugin](/canvas-drop-plugin.zip) and unpack it as a local plugin directory. The root `plugin.json` and `skills/` follow the [Agent Plugins package layout](https://developers.openai.com/plugins/build/plugins). Connect your instance's MCP endpoint separately. The package carries no account credentials.

## Install

[Download the skills ZIP](/skill.zip) for the general Canvas Drop skill and
four task-specific workflows. It is public and contains no credentials.
To install all five for your Claude Code user account, run these commands
after replacing `{base}` with your instance origin. The extraction step
overwrites matching files from an earlier installation.

```bash
curl -fL "{base}/skill.zip" -o canvas-drop-skill.zip
unzip -o canvas-drop-skill.zip -d ~/.claude/skills/
ls ~/.claude/skills/canvas-drop*/SKILL.md
```

The archive contains five folders. Each has its own `SKILL.md` entry point.

```text
canvas-drop/
canvas-drop-publish/
canvas-drop-update/
canvas-drop-assets/
canvas-drop-build/
```

To install just one workflow, copy its entire folder so the reference guide
and example stay with it. For one Claude Code project, use `.claude/skills/`
in that repository. For other hosts, copy the folders into the host's skills
directory. Tell your agent which Canvas Drop instance to use.

## The endpoint

| Fact | Value |
|---|---|
| Route | `GET {base}/skill.zip` |
| Auth | None. Served ahead of the sign-in gateway, next to `/docs`, `/llms.txt`, and `/og.png`. |
| Host | The instance's base host only (`CANVAS_DROP_BASE_URL`). In `subdomain` URL mode, `/skill.zip` on a canvas host such as `{slug}.canvases.example.com` belongs to that canvas (its own file, or its 404). In `path` mode every host is the base host, so nothing collides. |
| Response | `200` with `Content-Type: application/zip`, `Content-Disposition: attachment; filename="canvas-drop-skill.zip"`, `Cache-Control: public, max-age=3600`. |
| Contents | The original `canvas-drop/SKILL.md` and Markdown examples, plus four focused workflows with their own reference files. Only trusted, packaged files enter this archive. |
| `404` | The server cannot read `skill/canvas-drop/SKILL.md` on disk. See [Keeping it current](#keeping-it-current). |

## What the skill teaches

Inside, the skill covers the same surface as this docs site, condensed for an agent
that is parsing rather than reading.

| Section | What the agent learns | Full reference |
|---|---|---|
| Rules that always hold | Never put a secret in canvas files. Canvases are static files with no server-side build step. Backend is off by default: a primitive call throws `CapabilityDisabledError` (`code: "CAPABILITY_DISABLED"`, status 403) until an owner or editor turns it on (the Backend tab, or `set_capabilities` over MCP). A deploy is live at once and the last 10 versions are kept. Public visitors get static files and explicitly approved [public Connections](/docs/sdk/connections#public-connections-opt-in). | [Capabilities](/docs/authoring/capabilities) |
| Pick a path | Use `transfer_file` for an attachment, `import_draft` for small generated files or the Deploy API for local automation. Inspect a draft with `review_canvas`. Call `confirm_publication` only for the action the user approved. | [MCP guide](/docs/agents/mcp) |
| Use a published view | Find a calculator, report, dashboard, comparison, scenario, table or gallery with `list_canvas_views` and open the selection with `open_canvas_view`. Access follows the published canvas. | [Chat views](/docs/agents/views) |
| Connect over MCP | Add `{base}/mcp`, sign in once through the instance's own login, then call identity-scoped tools with no key to paste: `whoami`, `list_canvases`, `create_canvas`, `deploy_canvas`, the staged `begin_deploy` / `add_files` / `finalize_deploy` upload, `get_canvas_file` to verify what went live, `rollback_canvas`, the draft-editor loop, sharing and people tools, teams, and `list_canvas_connections`. Canvas-management tools act only on canvases the account owns or edits; anything else reads as `canvas not found`, and an owner-only act (`delete_canvas`, `transfer_canvas`, the guest-AI fields of `update_canvas`) fails with `OWNER_ONLY` for an editor. | [MCP server](/docs/agents/mcp) |
| Deploy over HTTP | A per-canvas `cd_...` key as `Authorization: Bearer`. `PUT {base}/v1/canvases/{id}/deploy` with a ZIP body publishes immediately. For large or repeat deploys, the staged upload (`POST .../uploads`, `PUT .../uploads/{uploadId}/blobs/{hash}`, `POST .../uploads/{uploadId}/finalize`) sends only the blobs the server does not hold. Read-back and recovery routes (`GET .../{id}`, `.../versions`, `.../files[?path=]`, `POST .../rollback`, `POST .../unpublish`) confirm a deploy and undo it. When two publishers may ship the same build, the optional `releaseId` and `expectedPublicationToken` fields make a duplicate an `already_current` success and a stale publication a `409` to reassess. The agent takes the exact URLs from the `deploy` block that `create_canvas` and `get_canvas` return instead of guessing the API host. | [Deploy API](/docs/api/deploy-api) |
| Add backend capability | One `<script src="/sdk/v1.js"></script>` tag defines the global `window.canvasdrop` (there is no `cd` alias) and rides the signed-in session cookie, so the six fixed primitives (KV, files, AI, identity via `me()`, realtime, admin-granted Connections) work with no keys in canvas code. The skill lists the exact signatures that trip agents up, such as `ai.chat(messages, { model })`, `connections.fetch(profile, path, init?)`, and no generic `channel.on(event)`. | [SDK overview](/docs/sdk/overview) |
| Errors | Branch on the stable `err.code` and `err.status`, never on the message. The skill carries the full code table and which codes arrive as typed subclasses. | [Error codes](/docs/api/errors) |
| Verify through the server | The live URL is access-controlled, so an unauthenticated `GET` returns a login page, not the files. The agent confirms a deploy with the returned `{version, fileCount}`, with `list_versions` (`current: true`), or with `get_canvas_file`. | [MCP server](/docs/agents/mcp) |

## Keeping it current

The server combines the general skill in `skill/canvas-drop/` with the four
workflows bundled by `pnpm docs:build`. It caches the archive until restart.
After upgrading an instance, download the ZIP again to update installed copies.

A `404` from `{base}/skill.zip` means the running server cannot read
`skill/canvas-drop/SKILL.md`. The Docker image ships the directory; a hand-rolled
deploy must copy `skill/` next to the server, the same way it copies
`docs/site/assets`. That is an operator fix, not something the agent can work around.

## Lighter alternative

For a copy-into-context version with no install step, use
[`{base}/llms.txt`](/llms.txt), the single-file agent quick reference. It is public
too, served on the same base host. The [llms.txt page](/docs/agents/llms) explains
what it contains.
