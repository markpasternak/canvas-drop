import type { HistoryFile } from "./api.js";

export function compareHistory(before: HistoryFile[], after: HistoryFile[]) {
  const a = new Map(before.map((file) => [file.path, file.hash]));
  const b = new Map(after.map((file) => [file.path, file.hash]));
  return [...new Set([...a.keys(), ...b.keys()])].sort().map((path) => ({
    path,
    kind: !a.has(path)
      ? "added"
      : !b.has(path)
        ? "removed"
        : a.get(path) === b.get(path)
          ? "unchanged"
          : "changed",
  }));
}

/** Longest common subsequence, bounded even for minified or newline-heavy source.
 * Large edits fall back to the complete pair of read-only files. */
export function changedLines(before: string, after: string) {
  const a = before.split("\n"),
    b = after.split("\n");
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (start < endA && start < endB && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const rows = endA - start + 1,
    cols = endB - start + 1;
  if (rows * cols > 250000 || rows + cols > 3000) return null;
  const scores = new Uint16Array(rows * cols);
  const score = (i: number, j: number) => scores[(i - start) * cols + (j - start)] ?? 0;
  for (let i = endA - 1; i >= start; i--)
    for (let j = endB - 1; j >= start; j--) {
      scores[(i - start) * cols + (j - start)] =
        a[i] === b[j] ? 1 + score(i + 1, j + 1) : Math.max(score(i, j + 1), score(i + 1, j));
    }
  const lines: Array<{ symbol: "+" | "-"; number: number; value: string }> = [];
  let i = start,
    j = start;
  while (i < endA || j < endB) {
    if (i < endA && j < endB && a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (j >= endB || (i < endA && score(i + 1, j) >= score(i, j + 1))) {
      lines.push({ symbol: "-", number: i + 1, value: a[i] ?? "" });
      i++;
    } else {
      lines.push({ symbol: "+", number: j + 1, value: b[j] ?? "" });
      j++;
    }
  }
  return lines;
}
