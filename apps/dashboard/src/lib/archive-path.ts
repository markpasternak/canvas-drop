export function archivePath(raw: string): string | null {
  const path = raw.replace(/\\/g, "/").replace(/^\.\//, "");
  if (path.startsWith("/") || /^[a-z]:/i.test(path) || path.includes("\0")) {
    throw new Error("A file has an absolute or invalid path. Choose canvas-relative paths.");
  }
  const parts = path.split("/").filter((part) => part !== ".");
  if (parts.some((part) => part === "..")) throw new Error("A file path leaves the canvas folder.");
  if (parts.some((part) => part.startsWith(".")) || path.endsWith("/")) return null;
  if (parts.some((part) => !part) || path === "__proto__") {
    throw new Error("A file has an invalid path.");
  }
  return parts.join("/");
}
