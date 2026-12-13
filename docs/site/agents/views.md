# Publish a chat view

A teammate asks what 24 Studio seats cost. With a chat view they can change the plan, see the monthly and annual totals, and bring the estimate into their next message. The full site stays at its usual link.

![Team pricing with 24 seats, a monthly estimate and an annual estimate](/docs/assets/chat-calculator.webp)

## Try a complete project

1. Download the [pricing calculator ZIP](/docs/examples/chat-calculator.zip) or [monthly report ZIP](/docs/examples/chat-report.zip). Each archive contains a small working site and its view definition.
2. In Canvas Drop, choose **Create**, upload the ZIP as a site and inspect the draft. Keep access Restricted for the first test. The isolated site preview shows sample figures. The working controls load the published JSON file on the full site.
3. Review both files and publish the draft. Open the full canvas and try a different plan or month.
4. [Connect your assistant](/docs/agents/mcp). Ask “Open the chat view for my pricing calculator. What do 24 Studio seats cost?” The sample returns $456 a month and $5,472 a year.
5. In a client with MCP Apps and tool calls, change the controls, choose **Update**, then **Use estimate in chat**. Ask “How much for ten more seats?” Some hosts need you to include the displayed reference. A tools-only client can return the same numbers.

## If you only see a text answer

The client decides whether to display controls. If you see a tool receipt and an answer, ask “Recalculate for 30 Studio seats on the same version and give me the site link.” For the sample, that gives $570 a month and $6,840 a year. You can also use the controls on the site. Opening the link checks your access again.

## Add a view to an existing project

Open **Settings** → **Chat view** → **Set up a chat view**. Add a calculator or report to the draft and select **Edit canvas-view.json**. Change the example values in the source editor. Check the draft preview in Settings, then review and publish. Your site can also read that file to keep prices or figures consistent.

An assistant can prepare the same change with `write_draft_file` and `create: true`, or update the file with its observed `expectedHash`. Ask it to show the change with `review_canvas`. If you want only this file released, choose the single-file action. Check the live view after publication.

**Everyone who can open your site can read the entire file.** Include only figures and options that belong with the published site. Keep credentials, private rows and unpublished figures out of the definition. A report returns one selected month to chat. That selection does not restrict access to the other months in the site file.

## Define a calculator

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "kind": "calculator",
  "title": "Team pricing",
  "currency": "USD",
  "defaultSeats": 12,
  "plans": [
    { "name": "Studio", "monthlyCents": 1900 },
    { "name": "Business", "monthlyCents": 3400 }
  ]
}
```

The first plan is selected initially. Supply 1–8 distinct plans and a whole seat count from 1 to 100,000. Each price is a whole number of hundredths of the selected currency, from 0 to 100,000,000. Choose USD, EUR, GBP or SEK. The monthly estimate multiplies seats by the price. The annual estimate covers twelve months at that rate.

## Define a monthly report

![Store performance for November with revenue, orders and return rate](/docs/assets/chat-report.webp)

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "kind": "report",
  "title": "Store performance",
  "months": [
    { "month": "2026-11", "metrics": [
      { "label": "Revenue", "value": 68400, "unit": "USD" },
      { "label": "Orders", "value": 912, "unit": "count" },
      { "label": "Return rate", "value": 2.1, "unit": "%" }
    ] }
  ]
}
```

The first month opens by default. Supply 1–24 distinct months in YYYY-MM format and 1–6 metrics with distinct names per month. Values are numbers in the displayed unit. For example, 2.1 means 2.1%. Units are count, %, USD, EUR, GBP and SEK.

Both definitions use the exact filename `canvas-view.json` at the site root. The limit is 16 KiB of UTF-8 JSON. Use plain text names and labels of up to 64 characters. The trusted view supports these two layouts. It never runs site scripts, arbitrary formulas or embedded tools.

## Read and withdraw a view

- Call `list_canvas_views` with an optional project title or slug in `q`. Follow `nextOffset` as `offset` when present. A newly published view uses the same tools as every other project.
- Call `open_canvas_view` with the returned `id`. For another selection include the observed `versionId` and either `plan` and `seats`, or `month`. If the release changed, reopen the current view before using the figures. Reading a view grants no editing rights.
- The server checks access again on every read. If prompted for a password, open the site in the browser. A browser password session does not transfer to chat.
- In Settings, choose **Turn off in draft** and publish the change. You can also publish the definition with `enabled` set to `false`, or remove it and publish the draft. Withdrawal stops new reads. It cannot remove answers already delivered to conversations. Restoring an older release can restore its view.

For connection checks, attachment transfers and publishing controls, see the [MCP guide](/docs/agents/mcp).
