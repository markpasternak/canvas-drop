import { app, button, call, context, el, field, link, main, run, show, status } from "./app.mjs";

const amount = (n, u) =>
  u === "%"
    ? `${format(n)}%`
    : u === "count"
      ? format(n)
      : n.toLocaleString("en-US", { style: "currency", currency: u, maximumFractionDigits: 4 });
const format = (n) => n.toLocaleString("en-US", { maximumSignificantDigits: 15 });
const value = (x) =>
  typeof x === "boolean" ? (x ? "Yes" : "No") : typeof x === "number" ? format(x) : x;
const kindNames = {
  table: "Table",
  comparison: "Comparison",
  dashboard: "Dashboard",
  gallery: "Gallery",
  scenario: "Scenario",
};
const label = (name, node) => el("label", "view-field", el("small", "", name), node);
const choose = (name, values, current) =>
  field(
    name,
    values.map((v) => [v, v]),
    current,
  );
function grid(caption, columns, rows) {
  const t = el("table", "");
  t.setAttribute("aria-label", caption);
  const table = el("div", "view-grid", t);
  table.tabIndex = 0;
  const cell = (content, scope) => {
    const th = el("th", "", content);
    th.scope = scope;
    return th;
  };
  t.append(
    el("thead", "", el("tr", "", ...columns.map((c) => cell(c, "col")))),
    el(
      "tbody",
      "",
      ...rows.map(([name, ...rest]) =>
        el("tr", "", cell(name, "row"), ...rest.map((x) => el("td", "", value(x)))),
      ),
    ),
  );
  return table;
}
function valid(d) {
  if (
    !d?.id ||
    !d.title ||
    !d.versionId ||
    !Number.isInteger(d.version) ||
    !d.selection ||
    !d.result ||
    !Object.hasOwn(kindNames, d.view)
  )
    return false;
  const r = d.result,
    s = d.selection;
  if (d.view === "table")
    return (
      Array.isArray(d.rows) &&
      Array.isArray(r.columns) &&
      Array.isArray(r.rows) &&
      Number.isInteger(d.total) &&
      Array.isArray(s.picks)
    );
  if (d.view === "comparison")
    return (
      Array.isArray(r.options) &&
      Array.isArray(r.features) &&
      Array.isArray(d.names) &&
      Array.isArray(s.picks)
    );
  if (d.view === "scenario")
    return (
      Number.isSafeInteger(r.profitCents) &&
      Number.isSafeInteger(r.revenueCents) &&
      r.revenueCents - r.costCents === r.profitCents &&
      d.scenarios?.includes(s.scenario) &&
      Number.isInteger(s.units)
    );
  if (d.view === "dashboard")
    return d.periods?.includes(s.period) && Array.isArray(r.metrics) && Array.isArray(r.trend);
  return Array.isArray(d.items) && Array.isArray(s.picks) && Array.isArray(r.items);
}
export function renderData(d, meta) {
  if (!valid(d)) throw Error("Incomplete view.");
  const { id, versionId, view, selection: s, result: r } = d;
  const live = !!app.getHostCapabilities()?.serverTools;
  main.append(
    el("small", "", `${kindNames[view]} · ${d.slug} · v${d.version}`),
    el("h1", "", d.title),
  );
  const controls = el("div", "view-fields"),
    body = el("div", "stack");
  const footer = el("div", "bar");
  if (live) main.append(controls);
  main.append(body, footer);
  async function get(input) {
    try {
      const response = await call("open_canvas_view", { id, versionId, ...input });
      const next = response.structuredContent;
      if (
        !valid(next) ||
        next.id !== id ||
        next.versionId !== versionId ||
        view !== next.view ||
        Object.keys(input).some(
          (k) => JSON.stringify(next.selection[k]) !== JSON.stringify(input[k]),
        )
      )
        throw Error();
      return response;
    } catch {
      main.replaceChildren(el("h1", "", "Reopen this view in chat"));
      throw Error("The view or access changed, or the request could not be completed.");
    }
  }
  async function update(input) {
    const response = await get(input);
    if (main.contains(body)) show(response);
  }
  let inputs = () => s;
  const picks = [];
  const addPick = (name) => {
    const box = el("input", "");
    box.type = "checkbox";
    box.checked = s.picks.includes(name);
    box.setAttribute("aria-label", name);
    picks.push([name, box]);
    return box;
  };
  const picked = () => {
    const active = picks.filter(([, b]) => b.checked).map(([name]) => name);
    return [
      ...s.picks.filter((n) => active.includes(n)),
      ...active.filter((n) => !s.picks.includes(n)),
    ];
  };
  if (view === "table") {
    const filter = el("input", "");
    controls.classList.add("table-controls");
    filter.type = "search";
    filter.maxLength = 64;
    filter.value = s.filter;
    const sortBy = choose("Sort by", r.columns, s.sortBy);
    const order = choose(
      "Order",
      ["Ascending", "Descending"],
      s.descending ? "Descending" : "Ascending",
    );
    const apply = () =>
      update({
        filter: filter.value.trim(),
        sortBy: sortBy.value,
        descending: order.value === "Descending",
        offset: 0,
        picks: [],
      });
    controls.append(
      label("Filter", filter),
      label("Sort by", sortBy),
      label("Order", order),
      button("Apply", apply),
    );
    filter.onkeydown = (e) => {
      if (e.key === "Enter") run(apply);
    };
    body.append(
      el(
        "small",
        "",
        !live && s.picks.length
          ? `${r.rows.length} selected`
          : `${d.total} matching ${d.total === 1 ? "row" : "rows"}${live ? ". Check rows to include only those." : ""}`,
      ),
    );
    if (d.rows.length)
      body.append(
        grid(
          d.title,
          r.columns,
          (live ? d.rows : r.rows).map((row) => [
            live ? el("label", "bar", addPick(row.name), row.name) : row.name,
            ...row.values,
          ]),
        ),
      );
    if (live) {
      const nav = el("div", "bar");
      if (s.offset > 0)
        nav.append(button("Previous", () => update({ ...s, offset: s.offset - 8, picks: [] })));
      if (d.total > 8)
        nav.append(el("small", "", `${s.offset + 1}–${s.offset + d.rows.length} of ${d.total}`));
      if (s.offset + d.rows.length < d.total)
        nav.append(button("Next", () => update({ ...s, offset: s.offset + 8, picks: [] })));
      body.append(nav);
    }
    inputs = () => {
      if (
        filter.value.trim() !== s.filter ||
        sortBy.value !== s.sortBy ||
        (order.value === "Descending") !== s.descending
      )
        throw Error("Apply the filters before selecting rows.");
      return { ...s, picks: picked() };
    };
  } else if (view === "comparison") {
    const choices = el("div", "bar");
    for (const name of d.names) choices.append(el("label", "bar", addPick(name), name));
    inputs = () => {
      const names = picked();
      if (names.length < 2 || names.length > 3) throw Error("Choose two or three options.");
      return { picks: names };
    };
    controls.append(
      choices,
      button("Compare", () => update(inputs())),
    );
    const differences = el("input", "");
    differences.type = "checkbox";
    const holder = el("div", "");
    function draw() {
      const rows = r.features
        .map((f, i) => [f, ...r.options.map((x) => x.values[i])])
        .filter((row) => !differences.checked || new Set(row.slice(1)).size > 1);
      holder.replaceChildren(
        rows.length
          ? grid(d.title, ["Feature", ...r.options.map((x) => x.name)], rows)
          : el("p", "", "No differences."),
      );
    }
    differences.onchange = draw;
    draw();
    body.append(el("label", "bar", differences, "Only differences"), holder);
  } else if (view === "gallery") {
    const group = el("div", "gallery-options");
    for (const [i, item] of d.items.entries()) {
      if (!live && !r.items.some((r) => r.name === item.name)) continue;
      const tile = el("label", "stack");
      const image = meta?.images?.[i];
      if (image?.startsWith("data:image/webp;base64,")) {
        const img = el("img", "");
        img.src = image;
        img.alt = item.caption ?? item.name;
        tile.append(img);
      } else tile.append(el("small", "reference", item.path));
      tile.append(live ? el("span", "bar", addPick(item.name), item.name) : item.name);
      if (item.caption) tile.append(el("small", "", item.caption));
      group.append(tile);
    }
    body.append(group);
    inputs = () => {
      const names = picked();
      if (!names.length || names.length > 8) throw Error("Choose one to eight images.");
      return { picks: names };
    };
  } else if (view === "dashboard") {
    const period = choose("Period", d.periods, s.period);
    controls.append(label("Period", period));
    period.onchange = () => run(() => update({ period: period.value }));
    inputs = () => ({ period: period.value });
    body.append(
      el("small", "", s.period + (r.previous ? ` compared with ${r.previous.period}` : "")),
    );
    for (const [i, m] of r.metrics.entries()) {
      const prior = r.previous?.metrics[i];
      const history = r.trend.map((a) => a[i]);
      const min = Math.min(...history, 0),
        max = Math.max(...history, 0);
      const trend = el("div", "trend compact");
      trend.setAttribute("role", "img");
      trend.setAttribute(
        "aria-label",
        history
          .map(
            (v, j) =>
              `${d.periods[d.periods.indexOf(s.period) + history.length - 1 - j]}: ${amount(v, m.unit)}`,
          )
          .join(", "),
      );
      for (const v of history) {
        const mark = el("span", "volume");
        mark.style.height = `${Math.max(2, (98 * Math.abs(v)) / (max - min || 1))}%`;
        mark.style.bottom = `${(98 * (Math.min(0, v) - min)) / (max - min || 1)}%`;
        trend.append(el("span", "day", mark));
      }
      body.append(
        el(
          "div",
          "bar result",
          el(
            "div",
            "grow",
            el("small", "", m.label),
            el("strong", "stat", amount(m.value, m.unit)),
            prior ? el("small", "", `Previously ${amount(prior.value, prior.unit)}`) : "",
          ),
          trend,
        ),
      );
    }
  } else {
    const scenario = choose("Scenario", d.scenarios, s.scenario);
    const units = el("input", "");
    units.type = "number";
    units.required = true;
    units.min = 1;
    units.max = 100000;
    units.step = 1;
    units.value = s.units;
    inputs = () => {
      if (!units.checkValidity()) throw Error("Enter 1 to 100,000 units as a whole number.");
      return { scenario: scenario.value, units: units.valueAsNumber };
    };
    controls.append(
      label("Scenario", scenario),
      label("Units", units),
      button("Calculate", () => update(inputs())),
    );
    const cash = (n) => amount(n / 100, r.currency);
    body.append(
      el(
        "div",
        "view-output",
        el("small", "", `${s.scenario} · ${format(s.units)} units · Profit`),
        el("p", "view-total", cash(r.profitCents)),
        el(
          "p",
          "",
          r.breakEvenUnits === null
            ? "No positive contribution per unit."
            : `Break-even at ${format(r.breakEvenUnits)} units`,
        ),
      ),
      grid(
        "Calculation",
        ["Assumption", "Amount"],
        [
          ["Price per unit", cash(r.priceCents)],
          ["Cost per unit", cash(r.unitCostCents)],
          ["Fixed cost", cash(r.fixedCents)],
          ["Revenue", cash(r.revenueCents)],
          ["Total cost", cash(r.costCents)],
        ],
      ),
    );
  }
  if (live)
    footer.append(
      button(
        "Use selection in chat",
        async () => {
          const current = inputs();
          if (
            ["comparison", "scenario", "dashboard"].includes(view) &&
            Object.keys(current).some(
              (key) => JSON.stringify(current[key]) !== JSON.stringify(s[key]),
            )
          )
            throw Error("Update the view before using this selection.");
          const next = (await get(current)).structuredContent;
          if (!main.contains(body) || JSON.stringify(current) !== JSON.stringify(inputs()))
            throw Error("Review your selection again.");
          await context(
            { id, versionId, kind: view, selection: next.selection, result: next.result },
            JSON.stringify({ id, versionId, ...next.selection }),
          );
        },
        "primary",
      ),
    );
  else status("Ask in chat to change this selection.");
  if (d.url) footer.append(link("Open site", d.url));
}
