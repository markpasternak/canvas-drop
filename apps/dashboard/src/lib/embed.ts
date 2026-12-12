import type { DraftFile } from "./api.js";
import { isImage, mediaKind } from "./file-kind.js";

export function embedHtml(file: DraftFile & { url: string }, inline = false) {
  const url = file.url
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const media = mediaKind(file.path);
  if (inline && media)
    return `<${media} controls preload="metadata"${media === "video" ? " playsinline" : ""} src="${url}"></${media}>`;
  if (inline && isImage(file)) return `<img src="${url}" alt="" loading="lazy">`;
  return `<a href="${url}">Open file</a>`;
}
