# Example canvases

The [chat view guide](../docs/site/agents/views.md) walks through seven working sites. Upload a whole folder, including its `canvas-view.json`. These examples run without an assistant too.

[Pricing](chat-calculator/) · [Monthly report](chat-report/) · [Launch table](chat-table/) · [Dashboard](chat-dashboard/) · [Venues](chat-comparison/) · [Break-even](chat-scenario/) · [Gallery](chat-gallery/)

Example canvases that show what a canvas *is* and what the SDK does. Each is
a plain folder of static files — no build step.

| Example | What it shows |
|---------|---------------|
| [`hello-static/`](./hello-static/) | The simplest possible canvas: a single `index.html`. Drop the folder in, get a URL out. |
| [`kv-counter/`](./kv-counter/) | A backend in one `<script>` tag — an atomic shared counter via the KV primitive (`canvasdrop.kv.*`), no secrets in the browser. |
| [`participant-input/`](./participant-input/) | Private poll votes and feedback, editor review, and deliberately published totals using submissions. |
| [`shared-contributions/`](./shared-contributions/) | Shared comments, author-controlled status and deletion, inherited attachment rights, live signals, and export. |
| [`chat-calculator/`](./chat-calculator/) | A per-seat estimate on the web and in an MCP Apps view, using one published price list. |
| [`chat-report/`](./chat-report/) | A monthly store report with the same figures in a browser and in a conversation. |
| [`showcase/`](./showcase/) | The full primitives showcase (identity · KV · files · AI · realtime). |

## Deploy one

Any of the deploy paths work — pick whichever fits:

- **Drag the folder** onto the create flow in the dashboard.
- **Paste HTML** (for `hello-static`, the single file is enough).
- **Deploy API** — zip the folder and `PUT` it with the canvas's key:

  ```bash
  cd examples/kv-counter && zip -r ../kv-counter.zip . && cd ..
  curl -X PUT "$BASE_URL/v1/canvases/$CANVAS_ID/deploy" \
    -H "Authorization: Bearer $CANVAS_KEY" \
    --data-binary @kv-counter.zip
  ```

For `kv-counter`, enable the **KV** capability on the canvas (Settings → backend)
so `canvasdrop.kv.*` is live. `hello-static` needs no backend.

Enable Backend and Key-value storage for `participant-input`. Open as an owner or
editor to set a question, then as a viewer to submit. A viewer cannot edit the
question, inspect another response, or publish totals. Shared counter mutations
in `kv-counter` and `showcase` also require owner/editor. For the showcase AI demo,
choose an AI audience in Backend; viewer AI is off by default.
