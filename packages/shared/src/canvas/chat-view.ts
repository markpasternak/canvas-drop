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
  ])
  .superRefine((d, ctx) => {
    const unique = (labels: string[]) =>
      new Set(labels.map((x) => x.toLowerCase())).size === labels.length;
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
