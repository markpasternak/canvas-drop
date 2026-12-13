import { describe, expect, it } from "vitest";
import { parseView, sampleViews, serializeView, VIEW_MAX_BYTES } from "./chat-view.js";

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
