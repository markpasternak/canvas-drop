/** Identical bytes at one removed path and one added path give a useful
 * rename hint. Never guess which of several copies the author moved. */
export function compareHistory<T extends { path: string; hash: string; size: number }>(
  before: T[],
  after: T[],
) {
  const a = new Map(before.map((f) => [f.path, f]));
  const b = new Map(after.map((f) => [f.path, f]));
  function unique(files: T[], other: Map<string, T>) {
    const found = new Map<string, T | null>();
    for (const f of files)
      if (f.hash && !other.has(f.path)) found.set(f.hash, found.has(f.hash) ? null : f);
    return found;
  }
  const gone = unique(before, b),
    fresh = unique(after, a);
  const changes: Array<{
    path: string;
    kind: "added" | "removed" | "changed" | "unchanged" | "renamed";
    before?: T;
    after?: T;
    delta: number;
  }> = [];
  for (const path of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const right = b.get(path),
      old = a.get(path);
    if (old && !right && gone.get(old.hash) && fresh.get(old.hash)) continue;
    const left =
      old ?? (right && fresh.get(right.hash) ? (gone.get(right.hash) ?? undefined) : undefined);
    changes.push({
      path,
      kind: !left
        ? "added"
        : !right
          ? "removed"
          : left.path !== path
            ? "renamed"
            : left.hash === right.hash
              ? "unchanged"
              : "changed",
      before: left,
      after: right,
      delta: (right?.size ?? 0) - (left?.size ?? 0),
    });
  }
  return changes;
}
