# canvas-drop

**Share the tools you build with AI.**

Publish web tools from your laptop, cloud workspace, or AI agent. Give them a stable address, control who can open or edit them, and keep improving them without sending another ZIP.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/markpasternak/canvas-drop/actions/workflows/ci.yml/badge.svg)](https://github.com/markpasternak/canvas-drop/actions/workflows/ci.yml)

[Explore the product](https://canvas-drop.com) · [Read the docs](https://canvas-drop.com/docs) · [Try it locally](#try-it-locally)

<p align="center">
  <img src="docs/site/assets/tour.webp" alt="Animated product tour: the canvas library, shared tools, editor, version comparison, images, media playback, gallery, sharing, backend capabilities, usage, teams, and administration. Screens use example content." width="100%">
</p>

A useful tool should not depend on who has the latest ZIP, which chat created it, or who can open its cloud workspace. canvas-drop gives those artifacts a shared home: a live URL, named viewers and editors, and a version history you can recover from. Keep building in the tools you already use; publish here when someone else needs to use the result.

Self-hosted on your infrastructure. MIT licensed. No telemetry or phone-home.

## Why use it?

- **Share the result, wherever you built it.** Upload a folder or ZIP, paste HTML, or publish from an agent. Updates keep the same address, so colleagues can keep using their existing link.
- **[Host a file](docs/site/authoring/create-and-publish.md#host-a-single-file).** Share an image, PDF, data file, font or ZIP at a stable address. In the [editor](docs/site/authoring/editor.md), inspect documents, trace image references and crop or convert a copy without changing the original.
- **Host a recording.** [Preview video or audio](docs/site/authoring/create-and-publish.md#upload-a-recording) before you upload it. Large files upload in [resumable parts](docs/site/api/deploy-api.md#resumable-file-parts). Publish a single MP4 and the canvas link plays it directly. Replace it at the same path to keep the link.
- **Decide who gets access.** Start Restricted, add people or teams as viewers or editors, or share with your whole org. Admins can allow public links for static content. Named users sign in through your configured authentication.
- **Improve a tool while people use it.** Work in an autosaved draft, preview it, then review the changed files and audience before publishing. [Compare versions](https://canvas-drop.com/docs/authoring/editor#compare-versions) side by side, overlay images or play two recordings in sync. Restore a single file to your draft or bring back a whole release.
- **Turn something useful into a starting point.** Find tools shared with you, list selected canvases in your instance's gallery, and let colleagues clone templates. Hand over ownership when someone else takes a tool forward.
- **Add backend features as needed.** Save data, upload files, call AI, identify viewers, or add live collaboration through the browser SDK. Admin-approved Connections let a canvas call an external service while credentials stay on the server.

## Is it a fit?

canvas-drop works well when you have a browser-based tool that people need to use repeatedly: an interactive report from an AI conversation, a planning tool built in a cloud workspace, or a small internal app that needs a reliable home and controlled access.

A **canvas** is a set of HTML, CSS, JavaScript, and asset files. Plain HTML works; so does the output of a frontend build. Build in your existing tools, then publish the files. canvas-drop serves them as they are, with optional backend capabilities through its SDK.

For apps that need their own server code, build jobs, or database schema, use an application hosting platform. canvas-drop runs static files and a fixed set of backend capabilities. Public visitors get static files by default. An admin can also open a specific [Connection](docs/site/sdk/connections.md#public-connections-opt-in) to them.

## Try it locally

You need **Node 26.15.1 or newer in the 26.x LTS line** and **pnpm 12**.

```bash
git clone https://github.com/markpasternak/canvas-drop.git
cd canvas-drop
pnpm install
cp .env.example .env
pnpm dev
```

Open the dashboard address printed by `pnpm dev` (normally **[localhost:5173](http://localhost:5173)**). You're signed in as a local development user, with three example canvases. Open **Pricing Calculator** and move the seats slider to check your setup. SQLite and local file storage are included; no accounts or external services are needed. Keep the terminal running while you use the app.

On the [local welcome page](http://localhost:5173/welcome), the product tour covers web tools and
[sharing a recording](docs/site/authoring/create-and-publish.md#upload-a-recording).
To try the **Workshop planner**, scroll to **Publish your first tool** and select
**Open the example in Create**, then **Load workshop files**. Review the three
files and save a Restricted draft. You can also [download the ZIP](http://localhost:3000/examples/workshop-planner.zip)
on the default local instance.

### Publish your first canvas

1. Select **Create canvas**, then choose **Paste HTML** or **Upload files** for a folder or ZIP containing `index.html` and its assets.
2. Review the content, set the title, workspace and audience, then select **Create draft**.
3. Check the saved draft. Choose **Continue editing** to work on it, or **Review and publish**, then **Publish canvas** to make it live.
4. Open the published canvas and check its sharing settings. Its address stays the same when you upload another version or publish edits.

For a ready-made example, upload the files in [`examples/hello-static`](examples/hello-static). The [quickstart](https://canvas-drop.com/docs/quickstart) walks through editing, sharing, and version recovery. On your own local instance, the docs are also available at **[localhost:3000/docs](http://localhost:3000/docs)**.

<details>
<summary>Prefer to evaluate with Docker?</summary>

From a clone of this repository, with Docker and Docker Compose v2 installed:

```bash
docker compose up --build
```

Open **[localhost:8080](http://localhost:8080)** and sign in as `demo@example.com` with password `canvasdrop`. This includes Postgres, an identity-aware proxy, and a demo identity provider. The first build takes a few minutes.

The stack is for local evaluation: its credentials are public placeholders and it uses HTTP. Use the [deployment guide](https://canvas-drop.com/docs/self-hosting/deploy) for a real team.

Run `docker compose down` to stop the demo while keeping its data.

</details>

## Bring a canvas into chat

Ask “What would 24 Studio seats cost?” A teammate can change the plan and use the new estimate in a reply. Or publish a monthly report and let them pick which figures to discuss. You can also publish a table, dashboard, venue comparison, break-even scenario or image gallery. All seven use a small `canvas-view.json` file alongside the site. Access follows the published canvas.

[Publish a chat view](docs/site/agents/views.md) · [Calculator project](examples/chat-calculator/) · [Monthly report](examples/chat-report/)

![A published calculator showing a $456 monthly estimate for 24 seats](docs/site/assets/chat-calculator.webp)

With a compatible MCP Apps host, [resume a draft](docs/site/agents/mcp.md#work-inside-a-conversation), browse assets, check sharing, preview a phone layout, mark an area for feedback, compare releases or inspect aggregate usage. Tools-only clients can use the same endpoint and the returned links.

## Publish from your agent or workflow

Choose **Get started** in the account menu. Copy its configured MCP endpoint and
sign in from your MCP client. Ask it to call only `whoami` with `{}`. Verify
the account and `mcpEndpoint` before choosing a project. Use the draft-only
prompt to review an edit before it goes live. The agent can create and publish canvases, edit drafts, manage sharing, inspect usage, and recover versions with the same role checks as the dashboard. See the [MCP setup guide](https://canvas-drop.com/docs/agents/mcp).

With Claude or ChatGPT, ask your agent to find a project from a link and
save the edits as one unpublished draft. For an approved live update it can
send just the changed files. See [short MCP workflows](docs/site/agents/mcp.md#short-workflows-in-claude-and-chatgpt).

In a compatible MCP Apps client, choose a project and compare a staged image, CSV or text file with the live version. Confirm just that file or the reviewed shared draft. For an attachment, ask for a signed-in upload link. Pause and resume large files without putting the bytes into a prompt. Tools-only clients can follow the same steps using IDs and action arguments.

Four focused skills cover publishing, updating, hosting assets and building with the SDK. Hosts can discover them through the beta Skills extension or load the [downloadable packages](docs/site/agents/skill.md).

Your instance also provides an [installable agent skill](https://canvas-drop.com/docs/agents/skill) at `/skill.zip` and an agent-readable reference at `/llms.txt`.

For scripts and other publishing workflows, the Deploy API accepts a ZIP:

```bash
curl -X PUT "$BASE_URL/v1/canvases/$CANVAS_ID/deploy" \
  -H "Authorization: Bearer $CANVAS_KEY" \
  --data-binary @site.zip
```

Create the canvas first and copy its deploy key from the dashboard. Each key publishes only to its own canvas; keep it in your publishing environment, never in the canvas files. A successful API deploy goes live immediately. For repeat uploads, the [staged upload API](https://canvas-drop.com/docs/api/deploy-api) transfers only changed files.

## Give a canvas a backend

In the canvas's **Backend** tab, enable the capabilities it needs.

The backend features (primitives) provide different kinds of named resources:
**Data storage (KV) → collections** of authored records, **Files → file groups**
of uploads, and **Realtime → channels** for messages and presence. Each resource
has its own permission settings. A collection groups data; a policy controls access
to that data. Two collections can have the same or different policies. See
[Data storage](docs/site/sdk/kv.md) to choose shared values, private preferences or collections.

Choose Read only, Participation or Collaboration as the default for new resources.
Collections and file groups have five presets; advanced controls customize individual
operations, realtime channels and Connections. Viewers can contribute and manage their
own items without becoming canvas editors. See [Permissions and defaults](docs/site/sdk/permissions.md).

The Backend tab manages these policies; the admin inspector shows their configuration.
`me()` exposes the caller's role and effective permissions. Existing interactive
canvases need their code, data and policies adapted before rollout so comments,
forms and live signals keep their intended behavior. There is one permission model;
see the [upgrade guide](docs/site/self-hosting/runtime-upgrade.md).

Load the SDK from the canvas page:

```html
<script src="/sdk/v1.js"></script>
<script type="module">
  const viewer = await canvasdrop.me();
  const response = await canvasdrop.submissions.set("poll", { choice: "blue" });
  document.body.textContent = `${viewer.name}: your ${response.value.choice} vote is saved`;
</script>
```

| Capability | Use it to |
|------------|-----------|
| **Key/value storage** | Save shared data or preferences specific to each viewer. |
| **Files** | Upload, list, and retrieve files belonging to a canvas. |
| **AI** | Stream model responses through the server, with model controls and usage quotas. |
| **Identity** | Learn who is using the tool from their signed-in session. |
| **Realtime** | Share live events and presence between viewers. |
| **Connections** | Call an exact HTTPS origin approved by an admin, with credentials held on the server. |

Backend access follows the canvas's permissions. AI requires a configured provider, and Connections require an admin grant. Optional [authoring](https://canvas-drop.com/docs/sdk/authoring) lets a canvas create other canvases as its signed-in user, when enabled by the instance and canvas settings.

Start with the [SDK guide](https://canvas-drop.com/docs/sdk/overview) or the working examples in [`examples/`](examples/).

## Run it for your team

You operate the instance and choose where its data lives. Use your existing identity provider through an identity-aware proxy or OIDC. Choose SQLite or Postgres for the database, and local disk or S3-compatible storage for files. There is no canvas-drop hosted account to create.

For a team deployment, use **subdomain mode with HTTPS** so every canvas has its own browser origin. Local path mode shares an origin and is intended for development or trusted single-user hosting. The [deployment guide](https://canvas-drop.com/docs/self-hosting/deploy) covers DNS, authentication, storage, and startup; [`.env.production.example`](.env.production.example) provides an annotated starting configuration.

Admins can find public canvases without passwords, explain a person's access, search
administrative activity, and hand over canvases during offboarding. Selected bulk actions
include permanent file/data purge after the admin retention window; backups follow their
own policy. Connections show observed failures and latency, with bounded diagnostics and
credential-rotation guidance. See [Administration](https://canvas-drop.com/docs/self-hosting/administration).

People, public-link availability, usage, quotas, AI providers, and appearance remain
manageable from the dashboard. Configured AI providers and outbound Connections can send
data to the services you choose.

In **Admin → Configuration → Design skin**, preview [five styles](https://canvas-drop.com/docs/self-hosting/configuration#design-skins).
Canvas starts with a grid of covers. Index puts access and recent edits side by side
in a list. A saved layout takes priority on each device.

By default a canvas can contain up to **100 MB**, **2,000 files**, and **25 MB per file** (configurable with `CANVAS_DROP_MAX_CANVAS_BYTES`, `CANVAS_DROP_MAX_FILES` and `CANVAS_DROP_MAX_FILE_BYTES`). The last **10 published versions** are retained. Owners and editors can delete selected history or all previous versions after reviewing a deduplicated space estimate. The current version and retained file references are protected. Version recovery restores the published files; live backend data has its own lifecycle. Use the instance backup tools to protect the full database and stored files.

- [Configuration reference](https://canvas-drop.com/docs/self-hosting/configuration)
- [Sharing and access](https://canvas-drop.com/docs/authoring/sharing)
- [Security and isolation](https://canvas-drop.com/docs/self-hosting/security-model)
- [Backup, restore, and maintenance](docs/ops.md)

## Help and contribute

[Open an issue](https://github.com/markpasternak/canvas-drop/issues) for a bug, a feature request, or feedback from running your own instance. Include what you tried and what happened. Report security vulnerabilities through [SECURITY.md](SECURITY.md).

To work on the project, start with [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests, and the contribution workflow.

Inspired by Shopify's [Quick](https://shopify.engineering/quick), created by Daniel Beauchamp and Alex Pilon. Not affiliated with Shopify. Released under the [MIT license](LICENSE).
