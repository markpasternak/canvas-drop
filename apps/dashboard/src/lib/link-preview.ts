import type { Canvas, LinkPreviewChoice, LinkPreviewDefault } from "./api.js";

export const linkPreviewLabels: Record<LinkPreviewDefault, string> = {
  off: "Hidden",
  title: "Title and description",
  cover: "Custom cover only",
  automatic: "Automatic cover",
};

export const previewChoices: Record<LinkPreviewDefault | "inherit", LinkPreviewChoice> = {
  inherit: null,
  off: false,
  title: "title",
  cover: true,
  automatic: "automatic",
};

export function previewPolicy(
  canvas: Pick<Canvas, "access" | "hasPassword" | "linkPreview">,
  defaultPolicy?: LinkPreviewDefault,
) {
  const org = canvas.access === "whole_org";
  const automaticAllowed = org && !canvas.hasPassword;
  const inherited = org
    ? defaultPolicy === "automatic" && !automaticAllowed
      ? "off"
      : defaultPolicy
    : "off";
  const choice = canvas.linkPreview;
  const selected = choice === true ? "cover" : choice === false ? "off" : (choice ?? "inherit");
  const effective =
    selected === "inherit"
      ? inherited
      : selected === "automatic" && !automaticAllowed
        ? "off"
        : selected;
  return { automaticAllowed, inherited, selected, effective };
}
