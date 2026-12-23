// Best-effort static diagnostics. No document parser, network or script execution.
// Bound work independently from the upload limits, including on malformed input.
export function checkLocalReferences(
  path: string,
  text: string,
  paths: Set<string>,
  pathMode: boolean,
  servedPath = path,
  found?: Set<string>,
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
        if (paths.has(target)) found?.add(target);
        else {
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
    if (!found && issues.size >= 6) break;
  }
  return Array.from(issues).slice(0, 6);
}

/** Static references to selected assets. Never parse markup into the DOM. */
export function referencedFiles(path: string, source: string, paths: Set<string>) {
  const found = new Set<string>();
  checkLocalReferences(path, source, paths, true, path, found);
  return Array.from(found);
}
