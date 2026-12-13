import { describe, expect, it } from "vitest";
import { parseView, sampleViews, serializeView, VIEW_MAX_BYTES } from "./chat-view.js";

it("rejects ambiguous selections, markup and non-local gallery paths", () => {
  const reject = (v: unknown) => expect(() => parseView(JSON.stringify(v))).toThrow();
  for (const path of [
    "../private.webp",
    "a/../b.jpg",
    "/root.png",
    "//x.io/a.png",
    "https://x.io/b.jpg",
    "data:image/png;base64,test",
    "image.svg",
    "x%2fa.jpg",
    "a.png?x=3",
    "a\\b.webp",
  ])
    reject({ ...sampleViews.gallery, items: [{ name: "A", path }] });
  reject({ ...sampleViews.table, columns: ["One"] });
  reject({ ...sampleViews.table, columns: ["One", "one", "Owner"] });
  reject({
    ...sampleViews.comparison,
    options: [sampleViews.comparison.options[0], sampleViews.comparison.options[0]],
  });
  reject({
    ...sampleViews.dashboard,
    periods: [
      sampleViews.dashboard.periods[0],
      { period: "Bad", metrics: [{ label: "Other", value: 0 }] },
    ],
  });
  reject({ ...sampleViews.scenario, defaultUnits: 1.75 });
  reject({ ...sampleViews.scenario, script: "alert()" });
  for (const d of Object.values(sampleViews)) expect(parseView(JSON.stringify(d))).toEqual(d);
});
describe("published chat view definition", () => {
  it("preserves compact fields and budgets on a round trip near the file limit", () => {
    const months = Array.from({ length: 24 }, (_, i) => ({
      month: `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`,
      metrics: Array.from({ length: 6 }, (_, j) => ({
        label: `Product ${j} ${"x".repeat(52)}`,
        value: 12345678,
      })),
    }));
    const content = JSON.stringify({ ...sampleViews.report, months });
    expect(content.length).toBeLessThan(VIEW_MAX_BYTES);
    expect(JSON.stringify(JSON.parse(content), null, 2).length).toBeGreaterThan(VIEW_MAX_BYTES);
    const off = serializeView({ ...parseView(content), enabled: false }, content);
    expect(parseView(off).enabled).toBe(false);
    expect(serializeView({ ...parseView(off), enabled: true }, off)).toEqual(content);
  });
  it("declines executable fields, markup, duplicate labels, oversized, malformed and ambiguous inputs", () => {
    const base = sampleViews.calculator;
    for (const input of [
      { ...base, script: "alert(1)" },
      { ...base, title: "<script>" },
      { ...base, plans: [base.plans[0], base.plans[0]] },
      { ...base, defaultSeats: 1.2 },
      { ...base, schemaVersion: 2 },
      { ...base, enabled: undefined },
      { ...sampleViews.report, months: [] },
    ]) {
      expect(() => parseView(JSON.stringify(input))).toThrow();
    }
    expect(() => parseView(" ".repeat(VIEW_MAX_BYTES + 1))).toThrow();
  });
});
