import { tableWindow } from "./file-review.js";

type Edit = { path: string; before?: string; after?: string; row?: string; column?: string };
const unique = (values: string[]) =>
  new Set(values).size === values.length && values.every((v) => v.trim().length > 0);
const union = (a: string[], b: string[]) => Array.from(new Set([...a, ...b]));
function sheet(text: string, sep: string) {
  const { rows, clipped } = tableWindow(text, sep);
  const [header, ...body] = rows;
  if (!header || !unique(header) || body.some((r) => r.length !== header.length))
    throw Error("Use source for tables with missing or duplicate headings or uneven rows.");
  return { header, body, clipped };
}
export function tableChanges(path: string, before: string, after: string, requested?: string) {
  const sep = /\.tsv$/i.test(path) ? "\t" : ",";
  const a = sheet(before, sep),
    b = sheet(after, sep);
  const keys = a.header.filter((col) =>
    [a, b].every((t) => {
      const i = t.header.indexOf(col);
      return i >= 0 && unique(t.body.map((r) => r[i] ?? ""));
    }),
  );
  const key =
    requested ??
    keys.find((k) => /^id$/i.test(k)) ??
    (keys.includes(a.header[0] ?? "") ? a.header[0] : "") ??
    "";
  if (key && !keys.includes(key))
    throw Error("This key must be unique and non-empty in both tables.");
  const indexed = (t: typeof a) => {
    const col = t.header.indexOf(key);
    return new Map(t.body.map((row, i) => [row[col] ?? String(i + 1), row]));
  };
  const x = indexed(a),
    y = indexed(b);
  const addedColumns = b.header.filter((k) => !a.header.includes(k));
  const removedColumns = a.header.filter((k) => !b.header.includes(k));
  const columns = union(a.header, b.header);
  const changes: Edit[] = [];
  let added = 0,
    removed = 0,
    updated = 0;
  for (const row of union([...x.keys()], [...y.keys()])) {
    const old = x.get(row),
      next = y.get(row);
    const start = changes.length;
    for (const column of columns) {
      const l = old?.[a.header.indexOf(column)],
        r = next?.[b.header.indexOf(column)];
      if (l !== r) changes.push({ row, column, path: row + " · " + column, before: l, after: r });
    }
    if (!old) added++;
    else if (!next) removed++;
    else if (start !== changes.length) updated++;
  }
  return {
    kind: "table" as const,
    keys,
    key,
    changes,
    added,
    removed,
    updated,
    addedColumns,
    removedColumns,
    partial: a.clipped || b.clipped,
  };
}

function parse(text: string) {
  const parsed = JSON.parse(text, (_key, value: unknown) => {
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
    )
      throw Error();
    return value;
  }) as unknown;
  // The text is syntactically valid. Check original keys before JSON.parse's
  // last-value-wins behaviour could hide a changed duplicate (including escapes).
  const stack: Set<string>[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") stack.push(new Set());
    else if (ch === "}") stack.pop();
    else if (ch === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") i++;
      }
      const end = i + 1;
      while (i + 1 < text.length && text.charCodeAt(i + 1) <= 32) i++;
      if (text[i + 1] !== ":") continue;
      const name = JSON.parse(text.slice(start, end));
      const keys = stack.at(-1);
      if (keys?.has(name)) throw Error();
      keys?.add(name);
    }
  }
  return parsed;
}
function describe(v: unknown) {
  if (v === undefined) return undefined;
  if (Array.isArray(v)) return "Array (" + v.length + ")";
  if (v && typeof v === "object") return "Object (" + Object.keys(v).length + ")";
  return JSON.stringify(v);
}
export function jsonChanges(before: string, after: string) {
  const changes: Edit[] = [];
  let partial = false,
    remaining = 10000;
  function walk(a: unknown, b: unknown, path: string, depth: number) {
    if (partial) return;
    if (--remaining < 0 || depth > 48 || changes.length >= 500 || path.length > 2048) {
      partial = true;
      return;
    }
    if (Object.is(a, b)) return;
    if (a === undefined || b === undefined) {
      const value = a ?? b;
      if (value && typeof value === "object" && Object.keys(value).length) {
        const empty = Array.isArray(value) ? [] : {};
        if (a === undefined) a = empty;
        else b = empty;
      }
    }
    if (
      a &&
      b &&
      typeof a === "object" &&
      typeof b === "object" &&
      Array.isArray(a) === Array.isArray(b)
    ) {
      for (const field of union(Object.keys(a), Object.keys(b))) {
        const get = (o: object) =>
          Object.hasOwn(o, field) ? (o as Record<string, unknown>)[field] : undefined;
        const segment = Array.isArray(a)
          ? "[" + field + "]"
          : /^[a-zA-Z_$][a-zA-Z_$0-9]*$/.test(field)
            ? "." + field
            : "[" + JSON.stringify(field) + "]";
        walk(get(a), get(b), path + segment, depth + 1);
        if (partial) break;
      }
    } else changes.push({ path, before: describe(a), after: describe(b) });
  }
  walk(parse(before), parse(after), "$", 0);
  return { kind: "json" as const, changes, partial };
}

/** Bounded agent projection. Never return unbounded path or cell strings. */
export function structuredReview(path: string, a: string, b: string, key?: string) {
  try {
    const result = /\.(json|webmanifest)$/i.test(path)
      ? jsonChanges(a, b)
      : /\.(csv|tsv)$/i.test(path)
        ? tableChanges(path, a, b, key)
        : null;
    if (!result) return undefined;
    const edits = result.changes.slice(0, 50);
    const clipped = edits.some((e) => [e.path, e.before, e.after].some((v) => v && v.length > 200));
    const changes = edits.map((e) => ({
      path: e.path.slice(0, 200),
      before: e.before?.slice(0, 200),
      after: e.after?.slice(0, 200),
    }));
    const extra =
      result.kind === "table"
        ? {
            rowKey: result.key,
            added: result.added,
            removed: result.removed,
            updated: result.updated,
            addedColumns: result.addedColumns.map((k) => k.slice(0, 100)),
            removedColumns: result.removedColumns.map((k) => k.slice(0, 100)),
          }
        : {};
    return {
      kind: result.kind,
      ...extra,
      changes,
      partial:
        result.partial ||
        clipped ||
        changes.length !== result.changes.length ||
        (result.kind === "table" &&
          [...result.addedColumns, ...result.removedColumns].some((k) => k.length > 100)),
    };
  } catch {
    return { unavailable: true };
  }
}
