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

export { changedLines } from "../../../../packages/shared/src/canvas/file-review.js";
