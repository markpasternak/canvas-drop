import { button, call, el, field, link, main, openPanel, section, show, status } from "./app.mjs";

async function fresh(c) {
  const row = (await call("choose_canvas", { id: c.id, intent: "workspace" })).structuredContent
    .canvases[0];
  if (!row.manage || row.versionId !== c.versionId)
    throw Error("Access or version changed. Refresh Resume work.");
  return row;
}
export async function workspace(c) {
  const row = await fresh(c);
  const { id, progress: p } = row;
  const actions = el(
    "div",
    "bar",
    button("Recent projects", async () =>
      show(await call("choose_canvas", { intent: "workspace" })),
    ),
    button(row.pinned ? "Unpin" : "Pin", async () => {
      const r = (await call("update_pin", { id, action: row.pinned ? "unpin" : "pin" }))
        .structuredContent;
      if (!Array.isArray(r.canvases) || r.canvases.some((x) => x.id === id) === row.pinned)
        throw Error("Refresh pins to verify this change.");
      await workspace(row);
      status(row.pinned ? "Removed from your pins." : "Pinned for your account.");
    }),
  );
  section(
    row,
    "Resume work",
    actions,
    el("small", "", [row.workspace, row.role, row.access].filter(Boolean).join(" · ")),
  );
  const review = async (path) => {
    const check = await fresh(row);
    if (check.progress?.updatedAt !== p?.updatedAt)
      throw Error("The shared draft changed. Reopen Resume work.");
    show(await call("review_canvas", { id, path }));
  };
  if (p) {
    main.append(
      el(
        "strong",
        "",
        p.changed
          ? `${p.changed} changed ${p.changed === 1 ? "file" : "files"}`
          : "No file changes",
      ),
      el("small", "", `Shared draft · ${new Date(p.updatedAt).toLocaleString()}`),
    );
    if (p.stale)
      main.append(
        el(
          "p",
          "pending",
          "The live version changed since this draft began. Compare before publishing.",
        ),
      );
    for (const f of p.recent) {
      main.append(
        button(
          el(
            "span",
            "grow",
            f.path,
            el(
              "small",
              "",
              [f.kind, f.writer, f.at ? new Date(f.at).toLocaleString() : ""]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
          () => review(f.path),
          "item",
        ),
      );
    }
    if (p.changed > p.recent.length)
      main.append(el("small", "", "Review the draft for all changes."));
  } else
    main.append(
      el("p", "", p === null ? "No shared draft yet." : "Check the draft in the editor."),
    );
  main.append(
    el(
      "div",
      "bar",
      ...(p ? [button("Review draft", () => review(), "primary")] : []),
      link("Open editor", row.editor),
      button("Preview", () => openPanel(row, "preview")),
      button("Versions", () => openPanel(row, "versions")),
      button("Usage", () => openPanel(row, "usage")),
    ),
  );
  const list = (await call("list_versions", { id })).structuredContent.versions;
  const live = list.find((v) => v.current);
  if ((live?.id ?? null) !== row.versionId)
    throw Error("Live version changed. Refresh Resume work.");
  main.append(
    el(
      "small",
      "",
      live
        ? `Live · v${live.number} created ${new Date(live.createdAt).toLocaleString()}${live.createdByName ? ` by ${live.createdByName}` : ""}`
        : "No live version",
    ),
  );
  status("");
}
function day(ms) {
  return new Date(ms).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" });
}
const total = (rows) => rows.reduce((n, r) => n + r.count, 0);
const number = (n) => n.toLocaleString();
export async function usage(c) {
  const [stats, list] = await Promise.all(
    ["get_canvas_usage", "list_versions"].map(
      async (name) => (await call(name, { id: c.id })).structuredContent,
    ),
  );
  if (
    !Array.isArray(stats.viewsByDay) ||
    stats.viewsByDay.length < 30 ||
    !Array.isArray(list.versions)
  )
    throw Error("Usage is incomplete. Check the dashboard.");
  const ready = list.versions.filter((v) => v.status === "ready");
  const live = ready.find((v) => v.current);
  if ((live?.id ?? null) !== c.versionId) throw Error("Live version changed. Reopen Usage.");
  const range = field(
    "Full days",
    [
      ["7", "7 days"],
      ["14", "14 days"],
    ],
    "7",
  );
  const body = el("div", "stack");
  section(
    c,
    "Usage",
    el(
      "div",
      "bar",
      range,
      button("Refresh", () => usage(c)),
      button("Resume work", () => openPanel(c, "workspace")),
    ),
    body,
  );
  function draw() {
    const span = Number(range.value);
    const days = stats.viewsByDay.slice(1, -1);
    const a = days.slice(-span),
      b = days.slice(-span * 2, -span);
    const now = total(a),
      past = total(b),
      change = now - past;
    const chart = el("div", "trend");
    const peak = Math.max(1, ...a.map((d) => d.count));
    const releases = el("div", "stack");
    const point = el("small", "", "Select a day for views and releases.");
    for (const d of a) {
      const made = ready.filter((v) => v.createdAt >= d.dayMs && v.createdAt < d.dayMs + 86400000);
      const details = `${day(d.dayMs)} · ${number(d.count)} views${made.length ? ` · Created ${made.map((v) => `v${v.number}`).join(", ")}` : ""}`;
      const mark = button(
        "",
        () => {
          point.textContent = details;
          for (const node of chart.children)
            node.setAttribute("aria-pressed", String(node === mark));
          status("");
        },
        "day",
      );
      mark.setAttribute("aria-label", details);
      mark.title = details;
      const bar = el("span", "volume");
      bar.style.height = d.count ? `${Math.max(3, Math.round((100 * d.count) / peak))}%` : "0";
      mark.append(bar);
      if (made.length) {
        mark.classList.add("release");
        releases.append(el("small", "", details));
      }
      chart.append(mark);
    }
    const spanLabel = (period) => `${day(period[0].dayMs)} – ${day(period.at(-1).dayMs)}`;
    body.replaceChildren(
      el("h2", "", `${number(now)} HTML views`),
      el("small", "", `${spanLabel(a)} · Full UTC days`),
      el(
        "p",
        "",
        `${change === 0 ? "Unchanged" : number(Math.abs(change)) + (change > 0 ? " more" : " fewer")} compared with ${spanLabel(b)} (${number(past)})`,
      ),
      chart,
      point,
      releases,
      el("small", "", "Dots mark version creation, including versions that may no longer be live."),
    );
  }
  range.onchange = draw;
  draw();
  const summary = el("dl", "usage");
  for (const [k, v] of [
    ["HTML views", stats.totalViews],
    ["Distinct identities", stats.uniqueViewers],
    ["KV operations", stats.kvOps],
    ["File operations", stats.fileOps],
    ["Files stored", stats.fileCount],
    ["Storage", `${number(stats.fileBytes)} B`],
    ["Realtime connections", stats.realtimeConnects],
    ["AI calls", stats.aiCalls],
    ["Tokens", stats.aiTokens],
    [
      "AI cost",
      stats.aiCostUsd == null
        ? "Unavailable"
        : stats.aiCostUsd.toLocaleString("en", {
            style: "currency",
            currency: "USD",
            maximumFractionDigits: 4,
          }),
    ],
  ])
    summary.append(el("div", "", el("dt", "", k), el("dd", "", number(v))));
  main.append(
    el("h2", "", "Usage totals"),
    summary,
    el(
      "small",
      "",
      "HTML views group repeat visits. Anonymous visits share one identity. Direct media and file downloads are excluded. Counts reflect retained events. Storage is current.",
    ),
    el(
      "small",
      "",
      stats.lastViewedAt
        ? `Last HTML view ${new Date(stats.lastViewedAt).toLocaleString()}`
        : "No recorded HTML views",
    ),
    link("Open usage", `${c.dashboard}/usage`),
  );
  status("");
}
