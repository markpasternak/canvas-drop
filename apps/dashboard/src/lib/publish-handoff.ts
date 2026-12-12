import { type AllowlistEntry, api, type Canvas } from "./api.js";

export function fileAddress(url: string, file?: string) {
  if (!file) return url;
  return `${url.replace(/\/$/, "")}/${file.split("/").map(encodeURIComponent).join("/")}`;
}
export type LinkAction = "add" | "copy" | "check";
export function publicationAction(
  canvas: Canvas,
  entries: AllowlistEntry[] | undefined,
  now = Date.now(),
): LinkAction {
  if (
    canvas.status !== "active" ||
    !canvas.currentVersionId ||
    canvas.publicationState !== "published" ||
    (canvas.sharedExpiresAt !== null && canvas.sharedExpiresAt <= now)
  )
    return "check";
  if (canvas.access === "public_link") return canvas.publicLinkEnabled === true ? "copy" : "check";
  if (canvas.access === "whole_org") return canvas.orgId ? "copy" : "check";
  if (!entries?.some((e) => e.kind === "owner")) return "check";
  if (entries.some((e) => e.kind === "member" || e.kind === "team")) return "copy";
  return entries.every((e) => e.kind === "owner") && canvas.role === "owner" ? "add" : "check";
}
/** Only the last confirmed state drives the next action. An unavailable
 * audience never turns a successful publish into another publish attempt. */
export async function confirmedHandoff(
  id: string,
  fallback: string,
  failed: boolean,
  expected: Canvas["access"],
  target?: string,
  versionId?: string,
  expectedPassword = false,
) {
  const uncertain = { action: "check" as const, url: fileAddress(fallback, target) };
  try {
    const canvas = await api.getCanvas(id);
    const url = fileAddress(canvas.url, target);
    if (
      failed ||
      canvas.access !== expected ||
      canvas.hasPassword !== expectedPassword ||
      canvas.sharedExpiresAt !== null ||
      (versionId && canvas.currentVersionId !== versionId)
    )
      return { ...uncertain, url };
    const entries = canvas.access === "private" ? (await api.listAllowlist(id)).entries : undefined;
    return { action: publicationAction(canvas, entries), url };
  } catch {
    return uncertain;
  }
}
