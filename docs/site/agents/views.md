# Publish a chat view

A teammate asks what 24 Studio seats cost. With a chat view they can change the plan, see the monthly and annual totals, and bring the estimate into their next message. The full site stays at its usual link.

![Team pricing with 24 seats, a monthly estimate and an annual estimate](/docs/assets/chat-calculator.webp)

## Try a complete project

1. Download the [pricing calculator ZIP](/docs/examples/chat-calculator.zip) or [monthly report ZIP](/docs/examples/chat-report.zip). Each archive contains a small working site and its view definition.
2. In Canvas Drop, choose **Create**, upload the ZIP as a site and inspect the draft. Keep access Restricted for the first test. The isolated site preview shows sample figures. The working controls load the published JSON file on the full site.
3. Review all project files and publish the draft. Open the full canvas and try a different plan or month.
4. [Connect your assistant](/docs/agents/mcp). Ask “Open the chat view for my pricing calculator. What do 24 Studio seats cost?” The sample returns $456 a month and $5,472 a year.
5. In a client with MCP Apps and tool calls, change the controls, choose **Update**, then **Use estimate in chat**. Ask “How much for ten more seats?” Some hosts need you to include the displayed reference. A tools-only client can return the same numbers.

## If you only see a text answer

The client decides whether to display controls. If you see a tool receipt and an answer, ask “Recalculate for 30 Studio seats on the same version and give me the site link.” For the sample, that gives $570 a month and $6,840 a year. You can also use the controls on the site. Opening the link checks your access again.

## Add a view to an existing project

Open **Settings** → **Chat view** → **Set up a chat view**. Choose one of seven templates to add to the draft and select **Edit canvas-view.json**. Change the example values in the source editor. Check the draft preview in Settings, then review and publish. Your site can also read that file to keep prices or figures consistent.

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

## Five more working projects

Each ZIP includes a static site and its chat view. Upload the ZIP, check the project and publish it. Ask your assistant to open the view by the canvas link. If the host shows text, the same choices work as follow-up messages.

| Project | Try asking | What the selection returns |
| --- | --- | --- |
| [Launch schedule table](/docs/examples/chat-table.zip) | “Which of Maya’s tasks are still open?” | Filtered, sorted rows from one page |
| [Store dashboard](/docs/examples/chat-dashboard.zip) | “Compare November with October.” | Revenue, orders and return rate with prior values |
| [Venue comparison](/docs/examples/chat-comparison.zip) | “Which venues fit 80 people and have step-free access?” | A side-by-side feature matrix |
| [Event scenario](/docs/examples/chat-scenario.zip) | “What if we sell 100 tickets at the Atrium?” | $800 profit and a break-even point of 75 tickets |
| [Cover gallery](/docs/examples/chat-gallery.zip) | “Select the dark cover for the next draft.” | The selected name and local path. Selection alone changes no files. |

![A comparison of two venues using the same feature list](/docs/assets/chat-comparison562.webp)

## Define a table or comparison

Use `schemaVersion: 1`, `enabled: true`, a plain-text `title` and one `kind` per file. Keep the whole definition within 16 KiB. Labels are 1–64 characters. Use unique names without markup or control characters. Unknown fields are rejected. The following examples are complete files.

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "kind": "table",
  "title": "Launch schedule",
  "columns": [
    "Owner",
    "Week",
    "Approved"
  ],
  "rows": [
    {
      "name": "Product page",
      "values": [
        "Maya",
        12,
        true
      ]
    },
    {
      "name": "Press images",
      "values": [
        "Alex",
        10,
        false
      ]
    },
    {
      "name": "Campaign",
      "values": [
        "Maya",
        14,
        false
      ]
    }
  ]
}
```

A `table` takes 1–8 `columns` and 1–80 named `rows`. Use a consistent data type per column. Each row has one value per column, in order. Values can be plain labels, numbers between −10¹² and 10¹², or booleans. **Name** is reserved. Use `filter` for text search, `sortBy` for a column name, `descending` for direction and `offset` in steps of eight. Pass names in `picks` to select displayed rows. Empty picks return the visible page. Changing page or filter clears the selection.

A `comparison` uses the same value types. Define 1–12 `features` instead of columns and 2–8 named `options` instead of rows. Pass two or three option names in `picks`. **Only differences** hides matching rows on screen. The result still contains the complete comparison.

[Phone table](/docs/assets/chat-table354.webp) · [Read-only comparison](/docs/assets/chat-comparison-read.webp)

## Define a dashboard

Use `kind: "dashboard"` and 1–24 `periods`, newest first. Each has a unique `period` label and 1–6 `metrics` in the same format as the monthly report. Keep names, order and units identical across periods. The first period is the default. Choose a different one with `period`. The next entry supplies prior values. Trends run from the oldest entry to the selection.

![November sales and previous values from the dashboard example](/docs/assets/chat-dashboard562.webp)

## Define a scenario

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "kind": "scenario",
  "title": "Event break-even",
  "currency": "USD",
  "defaultUnits": 100,
  "scenarios": [
    {
      "name": "Studio 12",
      "priceCents": 4500,
      "unitCostCents": 1500,
      "fixedCents": 160000
    },
    {
      "name": "The Atrium",
      "priceCents": 5000,
      "unitCostCents": 1800,
      "fixedCents": 240000
    }
  ]
}
```

Provide 1–8 distinct scenarios and a currency from the calculator list. Prices and costs are integers from 0 to 100,000,000 in hundredths of that currency. Choose a name with `scenario` and a whole `units` count from 1 to 100,000. Profit equals units × (price − cost per unit) − fixed costs. Break-even rounds up to the next whole unit. A nonpositive contribution has no positive break-even threshold. The result is null except when both fixed costs and contribution are zero.

[See the break-even calculation](/docs/assets/chat-scenario562.webp)

## Define a gallery

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "kind": "gallery",
  "title": "Select a cover",
  "items": [
    {
      "name": "Morning",
      "path": "morning.webp",
      "caption": "Light background"
    },
    {
      "name": "Dusk",
      "path": "dusk.webp",
      "caption": "Dark background"
    }
  ]
}
```

Include 1–12 named items with optional captions. Upload the matching PNG, JPEG, GIF, WebP or AVIF files alongside the definition. Paths are literal project paths up to 240 characters. External links, parent segments, URL escapes and SVG are excluded. The app creates small stills within 12 MiB per file, 24 MiB combined and 20 million pixels per decoded image. If a thumbnail is unavailable, the view shows its path. Select up to eight names using `picks`. Confirm any requested change to the canvas separately.

![The cover picker with the light and dark dashboard designs](/docs/assets/chat-gallery562.webp)

## Read and withdraw a view

- Call `list_canvas_views` with an optional project title or slug in `q`. Follow `nextOffset` as `offset` when present. A newly published view uses the same tools as every other project.
- Call `open_canvas_view` with the returned `id`. For another selection include the observed `versionId` and the fields for the chosen kind. For example, pass `plan` and `seats` to the calculator or `month` to the report. If the release changed, reopen the current view before using the figures. Reading a view grants no editing rights.
- The server checks access again on every read. If prompted for a password, open the site in the browser. A browser password session does not transfer to chat.
- In Settings, choose **Turn off in draft** and publish the change. You can also publish the definition with `enabled` set to `false`, or remove it and publish the draft. Withdrawal stops new reads. It cannot remove answers already delivered to conversations. Restoring an older release can restore its view.

For connection checks, attachment transfers and publishing controls, see the [MCP guide](/docs/agents/mcp).
