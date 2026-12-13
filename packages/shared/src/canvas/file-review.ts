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
/** A window into a delimited file. Empty and quoted cells are literal strings,
 * including spreadsheet formulas. Stop before allocating the rest of the table. */
export function tableWindow(value: string, separator: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false,
    clipped = false;
  const field = () => {
    if (row.length < 48) row.push(cell);
    else clipped = true;
    cell = "";
  };
  const record = () => {
    field();
    rows.push(row);
    row = [];
  };
  const text = value.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && (quoted || !cell)) {
      if (quoted && text[i + 1] === '"') {
        if (cell.length < 2048) cell += '"';
        else clipped = true;
        i++;
      } else quoted = !quoted;
    } else if (!quoted && char === separator) field();
    else if (!quoted && (char === "\r" || char === "\n")) {
      if (char === "\r" && text[i + 1] === "\n") i++;
      record();
      if (rows.length === 201) return { rows, clipped: clipped || i < text.length - 1 };
    } else if (cell.length < 2048) cell += char;
    else clipped = true;
  }
  if (quoted) throw new Error("Unclosed quotation mark. Check the source.");
  if (row.length || cell || text.endsWith(separator)) record();
  return { rows, clipped };
}
