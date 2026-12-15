import type { Canvas } from "@canvas-drop/shared/db";

import { z } from "zod";

// Existing boolean opt-ins authorize custom covers only. Never reinterpret them
// as permission to disclose a future screenshot. Null inherits for whole_org.
export const LINK_PREVIEW_DEFAULTS = ["off", "title", "cover", "automatic"] as const;
export type LinkPreviewDefault = (typeof LINK_PREVIEW_DEFAULTS)[number];
export type LinkPreviewLevel = "none" | Exclude<LinkPreviewDefault, "off">;
export const linkPreviewInput = z.union([z.boolean(), z.enum(["title", "automatic"])]).nullable();
export type LinkPreviewChoice = z.infer<typeof linkPreviewInput>;

export function isLinkPreviewDefault(v: unknown): v is LinkPreviewDefault {
  return typeof v === "string" && (LINK_PREVIEW_DEFAULTS as readonly string[]).includes(v);
}

/** The stored column value for an API choice (true / false / null = default). */
export function linkPreviewModeOf(choice: LinkPreviewChoice) {
  return typeof choice === "boolean" ? (choice ? "on" : "off") : choice;
}

export function linkPreviewChoice(cv: Pick<Canvas, "linkPreviewMode">): LinkPreviewChoice {
  switch (cv.linkPreviewMode) {
    case "on":
      return true;
    case "off":
      return false;
    case "title":
    case "automatic":
      return cv.linkPreviewMode;
    case null:
      return null;
    default:
      return false;
  }
}

/** Whether a canvas is live enough to unfurl: active, published and unexpired. */
function isLive(
  cv: Pick<Canvas, "status" | "currentVersionId" | "sharedExpiresAt">,
  now: number,
): boolean {
  return (
    cv.status === "active" &&
    cv.currentVersionId !== null &&
    (cv.sharedExpiresAt === null || cv.sharedExpiresAt > now)
  );
}

/**
 * What the canvas's choice resolves to, ignoring liveness. `on` reveals the custom cover
 * too (the per-canvas switch has always meant title + description + custom cover).
 */
export function configuredLinkPreview(
  cv: Pick<Canvas, "linkPreviewMode" | "access"> & Partial<Pick<Canvas, "passwordHash">>,
  instanceDefault: LinkPreviewDefault,
): LinkPreviewLevel {
  const choice = linkPreviewChoice(cv);
  if (choice === true) return "cover";
  if (choice === false) return "none";
  if (choice === "title") return "title";
  // A move to restricted or password-protected sharing immediately suspends
  // automatic disclosure. Explicitly pinned legacy covers keep their meaning.
  if (cv.access !== "whole_org") return "none";
  if (choice === "automatic" || instanceDefault === "automatic")
    return cv.passwordHash ? "none" : "automatic";
  return instanceDefault === "off" ? "none" : instanceDefault;
}

/** The effective preview level a signed-out unfurler gets for this canvas right now. */
export function linkPreviewLevel(
  cv: Pick<
    Canvas,
    "linkPreviewMode" | "access" | "status" | "currentVersionId" | "sharedExpiresAt"
  > &
    Partial<Pick<Canvas, "passwordHash">>,
  instanceDefault: LinkPreviewDefault,
  now: number,
): LinkPreviewLevel {
  if (!isLive(cv, now)) return "none";
  return configuredLinkPreview(cv, instanceDefault);
}
