import { z } from "zod";

import { VIEW_PATH } from "./draft-text.js";

export { VIEW_PATH };
export const VIEW_MAX_BYTES = 16 * 1024;
// Strict, finite data only. Author-supplied labels are never code, URLs, markup or tool names.
const label = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(
    (text) => !/[<>\p{Cc}\p{Cf}]/u.test(text),
    "Use plain text without markup or control characters.",
  );
const header = { schemaVersion: z.literal(1), enabled: z.boolean(), title: label };
const seats = z.number().int().min(1).max(100000);
const metric = z.strictObject({
  label,
  value: z.number().min(-1e12).max(1e12),
  unit: z.enum(["count", "%", "USD", "EUR", "GBP", "SEK"]).default("count"),
});
const currency = z.enum(["USD", "EUR", "GBP", "SEK"]);
const money = z.number().int().min(0).max(100_000_000);
const cell = z.union([label, z.number().min(-1e12).max(1e12), z.boolean()]);
const named = z.strictObject({ name: label, values: z.array(cell).min(1).max(12) });
const point = z.strictObject({ period: label, metrics: z.array(metric).min(1).max(6) });
const image = z
  .string()
  .max(240)
  .regex(/^[^:/\\?#%<>\p{Cc}\p{Cf}][^:\\?#%<>\p{Cc}\p{Cf}]*\.(?:png|jpe?g|webp|gif|avif)$/iu)
  .refine(
    (p) => p.split("/").every((x) => x.trim() === x && x !== "" && x !== "." && x !== ".."),
    "Use a local raster image path.",
  );
export const viewDefinition = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...header,
      kind: z.literal("calculator"),
      currency: z.enum(["USD", "EUR", "GBP", "SEK"]),
      defaultSeats: seats,
      plans: z
        .array(
          z.strictObject({ name: label, monthlyCents: z.number().int().min(0).max(100000000) }),
        )
        .min(1)
        .max(8),
    }),
    z.strictObject({
      ...header,
      kind: z.literal("report"),
      months: z
        .array(
          z.strictObject({
            month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
            metrics: z.array(metric).min(1).max(6),
          }),
        )
        .min(1)
        .max(24),
    }),
    z.strictObject({
      ...header,
      kind: z.literal("table"),
      columns: z.array(label).min(1).max(8),
      rows: z.array(named).min(1).max(80),
    }),
    z.strictObject({
      ...header,
      kind: z.literal("dashboard"),
      periods: z.array(point).min(1).max(24),
    }),
    z.strictObject({
      ...header,
      kind: z.literal("comparison"),
      features: z.array(label).min(1).max(12),
      options: z.array(named).min(2).max(8),
    }),
    z.strictObject({
      ...header,
      kind: z.literal("scenario"),
      currency,
      defaultUnits: seats,
      scenarios: z
        .array(
          z.strictObject({
            name: label,
            priceCents: money,
            unitCostCents: money,
            fixedCents: money,
          }),
        )
        .min(1)
        .max(8),
    }),
    z.strictObject({
      ...header,
      kind: z.literal("gallery"),
      items: z
        .array(z.strictObject({ name: label, path: image, caption: label.optional() }))
        .min(1)
        .max(12),
    }),
  ])
  .superRefine((d, ctx) => {
    const unique = (labels: string[]) =>
      new Set(labels.map((x) => x.toLowerCase())).size === labels.length;
    const invalid = (message: string) => ctx.addIssue({ code: "custom", message });
    if (d.kind === "table" || d.kind === "comparison") {
      const headers = d.kind === "table" ? d.columns : d.features;
      const rows = d.kind === "table" ? d.rows : d.options;
      if (
        !unique(["Name", ...headers]) ||
        !unique(rows.map((r) => r.name)) ||
        rows.some((r) => r.values.length !== headers.length)
      )
        invalid(
          "Use distinct names and provide one value per column or feature. Name is reserved.",
        );
      return;
    }
    if (d.kind === "dashboard") {
      const signature = (p: (typeof d.periods)[number]) =>
        JSON.stringify(p.metrics.map((m) => [m.label, m.unit]));
      const first = d.periods[0];
      if (
        !first ||
        !unique(d.periods.map((p) => p.period)) ||
        d.periods.some(
          (p) => !unique(p.metrics.map((m) => m.label)) || signature(p) !== signature(first),
        )
      )
        invalid(
          "Use distinct periods and the same ordered set of uniquely named metrics and units.",
        );
      return;
    }
    if (d.kind === "scenario" || d.kind === "gallery") {
      if (!unique((d.kind === "gallery" ? d.items : d.scenarios).map((x) => x.name)))
        invalid("Use a distinct name for each item.");
      return;
    }
    if (
      d.kind === "calculator"
        ? !unique(d.plans.map((p) => p.name))
        : !unique(d.months.map((m) => m.month)) ||
          d.months.some((m) => !unique(m.metrics.map((x) => x.label)))
    )
      ctx.addIssue({
        code: "custom",
        message: "Give every plan, month and metric a distinct name.",
      });
  });
export type ViewDefinition = z.infer<typeof viewDefinition>;
export function parseView(source: string): ViewDefinition {
  if (new TextEncoder().encode(source).length > VIEW_MAX_BYTES)
    throw Error("Keep the view definition under 16 KiB.");
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch {
    throw Error(`Check the JSON syntax in ${VIEW_PATH}.`);
  }
  const parsed = viewDefinition.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw Error(
      `${issue?.path.join(".") || VIEW_PATH} — ${issue?.message ?? "Check the view definition."}`,
    );
  }
  return parsed.data;
}
export function serializeView(next: ViewDefinition, original?: string) {
  const payload = original ? { ...JSON.parse(original), enabled: next.enabled } : next;
  const pretty = `${JSON.stringify(payload, null, 2)}\n`;
  const content =
    new TextEncoder().encode(pretty).length > VIEW_MAX_BYTES ? JSON.stringify(payload) : pretty;
  parseView(content);
  return content;
}
export const sampleViews = {
  table: {
    schemaVersion: 1,
    enabled: true,
    kind: "table",
    title: "Launch schedule",
    columns: ["Owner", "Week", "Approved"],
    rows: [
      { name: "Product page", values: ["Maya", 12, true] },
      { name: "Press images", values: ["Alex", 10, false] },
      { name: "Campaign", values: ["Maya", 14, false] },
    ],
  },
  dashboard: {
    schemaVersion: 1,
    enabled: true,
    kind: "dashboard",
    title: "Store dashboard",
    periods: [
      {
        period: "November",
        metrics: [
          { label: "Revenue", value: 68400, unit: "USD" },
          { label: "Orders", value: 912, unit: "count" },
          { label: "Return rate", value: 2.1, unit: "%" },
        ],
      },
      {
        period: "October",
        metrics: [
          { label: "Revenue", value: 57525, unit: "USD" },
          { label: "Orders", value: 767, unit: "count" },
          { label: "Return rate", value: 2.4, unit: "%" },
        ],
      },
      {
        period: "September",
        metrics: [
          { label: "Revenue", value: 51150, unit: "USD" },
          { label: "Orders", value: 682, unit: "count" },
          { label: "Return rate", value: 2.8, unit: "%" },
        ],
      },
    ],
  },
  comparison: {
    schemaVersion: 1,
    enabled: true,
    kind: "comparison",
    title: "Choose a venue",
    features: ["Capacity", "Day rate (USD)", "Step-free access", "District"],
    options: [
      { name: "The Atrium", values: [120, 2400, true, "West End"] },
      { name: "Studio 12", values: [80, 1600, true, "Harbor"] },
      { name: "The Loft", values: [70, 1200, false, "East Side"] },
    ],
  },
  scenario: {
    schemaVersion: 1,
    enabled: true,
    kind: "scenario",
    title: "Event break-even",
    currency: "USD",
    defaultUnits: 100,
    scenarios: [
      { name: "Studio 12", priceCents: 4500, unitCostCents: 1500, fixedCents: 160000 },
      { name: "The Atrium", priceCents: 5000, unitCostCents: 1800, fixedCents: 240000 },
    ],
  },
  gallery: {
    schemaVersion: 1,
    enabled: true,
    kind: "gallery",
    title: "Select a cover",
    items: [
      { name: "Morning", path: "morning.webp", caption: "Light background" },
      { name: "Dusk", path: "dusk.webp", caption: "Dark background" },
    ],
  },
  calculator: {
    schemaVersion: 1,
    enabled: true,
    kind: "calculator",
    title: "Team pricing",
    currency: "USD",
    defaultSeats: 12,
    plans: [
      { name: "Studio", monthlyCents: 1900 },
      { name: "Business", monthlyCents: 3400 },
    ],
  },
  report: {
    schemaVersion: 1,
    enabled: true,
    kind: "report",
    title: "Store performance",
    months: [
      {
        month: "2026-11",
        metrics: [
          { label: "Revenue", value: 68400, unit: "USD" },
          { label: "Orders", value: 912, unit: "count" },
          { label: "Return rate", value: 2.1, unit: "%" },
        ],
      },
      {
        month: "2026-10",
        metrics: [
          { label: "Revenue", value: 57525, unit: "USD" },
          { label: "Orders", value: 767, unit: "count" },
          { label: "Return rate", value: 2.4, unit: "%" },
        ],
      },
    ],
  },
} satisfies Record<ViewDefinition["kind"], ViewDefinition>;
