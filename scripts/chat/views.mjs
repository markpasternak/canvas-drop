import { app, button, call, context, el, link, main, run, show, status } from "./app.mjs";

const amount = (value, unit) =>
  unit === "%"
    ? `${value.toLocaleString("en-US", { maximumSignificantDigits: 17 })}%`
    : unit === "count"
      ? value.toLocaleString("en-US", { maximumSignificantDigits: 17 })
      : new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: unit,
          minimumFractionDigits: 0,
          maximumSignificantDigits: 17,
        }).format(value);
const monthLabel = (month) =>
  new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
function select(label, values, current, describe = (x) => x) {
  const node = el(
    "select",
    "",
    ...values.map((v) => {
      const o = el("option", "", describe(v));
      o.value = v;
      return o;
    }),
  );
  node.value = current;
  return { node, field: el("label", "view-field", el("small", "", label), node) };
}
export function renderView(data) {
  const { id, version, versionId, selection, result, url, title, view } = data;
  const interactive = !!app.getHostCapabilities()?.serverTools;
  const calc = view === "calculator";
  const form = el("div", "view-fields");
  const controls = el("div", "bar");
  const rerun = async (values) => {
    for (const input of main.querySelectorAll("button,input,select")) input.disabled = true;
    try {
      return (await call("open_canvas_view", { id, versionId, ...values })).structuredContent;
    } catch (e) {
      main.replaceChildren(el("h1", "", "Reopen this view in chat"));
      throw e;
    } finally {
      if (form.isConnected)
        for (const input of main.querySelectorAll("button,input,select")) input.disabled = false;
    }
  };
  const submit = el("button", "", "Update");
  submit.type = "button";
  const choice = calc
    ? select("Plan", data.plans, selection.plan)
    : select("Month", data.months, selection.month, monthLabel);
  form.append(choice.field);
  const seats = el("input", "");
  if (calc) {
    seats.type = "number";
    seats.min = "1";
    seats.max = "100000";
    seats.step = "1";
    seats.required = true;
    seats.value = String(selection.seats);
    form.append(el("label", "view-field", el("small", "", "Seats"), seats));
  }
  form.append(submit);
  const output = el("div", "view-output");
  const totals = el("div", "view-metrics");
  const metric = (label, value) => el("div", "", el("small", "", label), el("strong", "", value));
  if (calc) {
    const money = (n) => amount(n / 100, result.currency);
    output.append(
      el(
        "small",
        "",
        `${selection.plan} · ${selection.seats.toLocaleString("en-US")} × ${money(result.perSeatCents)} per seat`,
      ),
      el("p", "view-total", money(result.monthlyCents), el("span", "", " / month")),
      el("p", "", `${money(result.annualCents)} per year`),
    );
  } else {
    totals.append(...result.metrics.map((m) => metric(m.label, amount(m.value, m.unit))));
    output.append(el("small", "", monthLabel(selection.month)), totals);
  }
  main.append(
    el(
      "div",
      "bar",
      el("small", "grow", `Canvas Drop  /  ${data.slug}`),
      el("small", "", `Published v${version}`),
    ),
    el("h1", "", title),
  );
  if (interactive) {
    const use = button(
      calc ? "Use estimate in chat" : "Use month in chat",
      async () => {
        const fresh = await rerun(selection);
        await context(
          { id, versionId, kind: view, selection: fresh.selection, result: fresh.result },
          `${fresh.url ?? fresh.id} · v${fresh.version} · ${fresh.versionId} · ${Object.values(fresh.selection).join(" · ")}`,
        );
      },
      "primary",
    );
    form.oninput = () => {
      use.disabled = true;
      output.hidden = true;
      status("Update to see this selection.");
    };
    seats.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit.click();
      }
    };
    submit.onclick = () => {
      if (calc && !seats.checkValidity()) {
        status("Enter 1 to 100,000 seats as a whole number.");
        seats.focus();
        return;
      }
      run(async () => {
        const values = calc
          ? { plan: choice.node.value, seats: seats.valueAsNumber }
          : { month: choice.node.value };
        const fresh = await rerun(values);
        show({ structuredContent: fresh });
        status(
          calc
            ? `${amount(fresh.result.monthlyCents / 100, fresh.result.currency)} per month.`
            : `${monthLabel(fresh.selection.month)} report updated.`,
        );
        main.querySelector(".view-fields button")?.focus({ preventScroll: true });
      });
    };
    main.append(form);
    controls.append(use);
  }
  if (url) controls.append(link("Open full canvas", url));
  main.append(output, controls);
  if (!interactive) status(`Ask in chat to change the ${calc ? "plan or seat count." : "month."}`);
}
