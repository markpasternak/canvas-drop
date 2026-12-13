import type { ViewDefinition } from "@canvas-drop/shared";
import type { Manifest } from "@canvas-drop/shared/db";
import { blobKey } from "../canvas/storage-keys.js";
import type { StorageDriver } from "../storage/driver.js";
import { sample } from "./compare.js";

type Extra = Exclude<ViewDefinition, { kind: "calculator" | "report" }>;
const controls = {
  calculator: ["plan", "seats"],
  report: ["month"],
  table: ["sortBy", "descending", "filter", "offset", "picks"],
  comparison: ["picks"],
  dashboard: ["period"],
  scenario: ["scenario", "units"],
  gallery: ["picks"],
} satisfies Record<ViewDefinition["kind"], string[]>;
export function matchesView(kind: ViewDefinition["kind"], args: object) {
  const allowed: string[] = controls[kind];
  return Object.entries(args).every(
    ([key, v]) => v === undefined || key === "versionId" || key === "id" || allowed.includes(key),
  );
}
function selected<T extends { name: string }>(all: T[], names: string[]) {
  if (new Set(names).size !== names.length) return null;
  const rows = names.map((n) => all.find((r) => r.name === n));
  return rows.every((x) => x !== undefined) ? rows : null;
}
export function project(
  d: Extra,
  input: {
    picks?: string[];
    sortBy?: string;
    descending?: boolean;
    offset?: number;
    filter?: string;
    period?: string;
    scenario?: string;
    units?: number;
  },
) {
  switch (d.kind) {
    case "table": {
      const { filter = "", sortBy = "Name", descending = false, offset = 0, picks = [] } = input;
      const columns = ["Name", ...d.columns];
      const key = columns.indexOf(sortBy);
      if (key < 0 || offset % 8 !== 0) return null;
      const cell = (row: (typeof d.rows)[number]) => [row.name, ...row.values][key];
      const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
      const rows = d.rows
        .filter((r) =>
          [r.name, ...r.values].some(
            (v) =>
              String(v).toLowerCase().includes(filter.toLowerCase()) ||
              (typeof v === "boolean" && (v ? "yes" : "no").includes(filter.toLowerCase())),
          ),
        )
        .sort((a, b) => {
          const x = cell(a),
            y = cell(b);
          const delta =
            typeof x === "number" && typeof y === "number"
              ? x - y
              : collator.compare(String(x), String(y));
          return (descending ? -1 : 1) * delta;
        });
      if (offset && offset >= rows.length) return null;
      const page = rows.slice(offset, offset + 8);
      const chosen = selected(page, picks);
      if (!chosen) return null;
      return {
        selection: { filter, sortBy, descending, offset, picks },
        rows: page,
        total: rows.length,
        result: { columns, rows: picks.length ? chosen : page },
      };
    }
    case "comparison": {
      const names = d.options.map((o) => o.name);
      const picks = input.picks ?? names.slice(0, 2);
      if (picks.length < 2 || picks.length > 3) return null;
      const options = selected(d.options, picks);
      if (!options) return null;
      return { selection: { picks }, names, result: { features: d.features, options } };
    }
    case "dashboard": {
      const index =
        input.period === undefined ? 0 : d.periods.findIndex((p) => p.period === input.period);
      const point = d.periods[index];
      if (!point) return null;
      const previous = d.periods[index + 1];
      return {
        selection: { period: point.period },
        periods: d.periods.map((p) => p.period),
        result: {
          metrics: point.metrics,
          previous: previous ?? null,
          trend: d.periods
            .slice(index)
            .map((p) => p.metrics.map((m) => m.value))
            .reverse(),
        },
      };
    }
    case "scenario": {
      const plan =
        input.scenario === undefined
          ? d.scenarios[0]
          : d.scenarios.find((s) => s.name === input.scenario);
      if (!plan) return null;
      const { name, priceCents, unitCostCents, fixedCents } = plan;
      const units = input.units ?? d.defaultUnits;
      const margin = priceCents - unitCostCents;
      return {
        scenarios: d.scenarios.map((s) => s.name),
        selection: { scenario: name, units },
        result: {
          currency: d.currency,
          priceCents,
          unitCostCents,
          fixedCents,
          revenueCents: priceCents * units,
          costCents: unitCostCents * units + fixedCents,
          profitCents: margin * units - fixedCents,
          breakEvenUnits:
            margin > 0
              ? Math.ceil(fixedCents / margin)
              : margin === 0 && fixedCents === 0
                ? 0
                : null,
        },
      };
    }
    case "gallery": {
      const { picks = [] } = input;
      const items = selected(d.items, picks);
      if (!items) return null;
      return {
        selection: { picks },
        items: d.items,
        result: { items: picks.length ? items : d.items },
      };
    }
  }
}
export async function thumbnails(
  storage: StorageDriver,
  id: string,
  manifest: Manifest,
  d: Extract<Extra, { kind: "gallery" }>,
) {
  let bytes = 24 * 1024 * 1024;
  const images: Array<string | null> = [];
  for (const item of d.items) {
    const entry = Object.hasOwn(manifest, item.path) ? manifest[item.path] : undefined;
    if (!entry || entry.size > bytes || entry.size > 12 * 1024 * 1024) {
      images.push(null);
      continue;
    }
    bytes -= entry.size;
    const asset = await sample(
      storage,
      item.path,
      { entry, key: blobKey(id, entry.hash) },
      true,
    ).catch(() => null);
    images.push(asset?.image ?? null);
  }
  return images;
}
