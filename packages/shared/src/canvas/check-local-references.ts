// Best-effort static diagnostics. No document parser, network or script execution.
// Bound work independently from the upload limits, including on malformed input.
export function checkLocalReferences(
  path: string,
  text: string,
  paths: Set<string>,
  pathMode: boolean,
  servedPath = path,
) {
  const issues = new Set<string>();
  const byCase = new Map(Array.from(paths, (p) => [p.toLowerCase(), p]));
  const matches = text
    .slice(0, 262144)
    .matchAll(/(?:\b(?:src|href|poster)\s*=\s*["']|url\(\s*["']?)([^"')\s<>]{1,2048})/gi);
  for (const [, value] of matches) {
    if (!value || /^(?:[a-z][\w+.-]*:|\/\/|#|\?)/i.test(value)) continue;
    if (pathMode && value.startsWith("/"))
      issues.add(`${value} starts at the host root. Use a relative path.`);
    else {
      try {
        const url = new URL(
          value,
          `https://canvas.invalid/${servedPath.split("/").map(encodeURIComponent).join("/")}`,
        );
        const target = decodeURIComponent(url.pathname.slice(1)).replace(/(^|\/)$/, "$1index.html");
        if (!paths.has(target)) {
          const exact = byCase.get(target.toLowerCase());
          issues.add(
            exact
              ? `Check capitalization. Found ${exact} instead of ${target}.`
              : `Couldn’t find ${target} referenced by ${path}.`,
          );
        }
      } catch {
        issues.add(`Check the path ${value}.`);
      }
    }
    if (issues.size >= 6) break;
  }
  return Array.from(issues);
}
