import { useId } from "react";
import type { Canvas, LinkPreviewChoice, LinkPreviewDefault } from "../lib/api.js";
import { linkPreviewLabels, previewChoices, previewPolicy } from "../lib/link-preview.js";
import { NativeSelect } from "./NativeSelect.js";

/** A persistent disclosure choice, independent of how the dashboard cover is made. */
export function LinkPreviewControl({
  canvas,
  defaultPolicy,
  disabled,
  onChange,
}: {
  canvas: Canvas;
  defaultPolicy?: LinkPreviewDefault;
  disabled: boolean;
  onChange: (value: LinkPreviewChoice) => void;
}) {
  const id = useId();
  if (canvas.access === "public_link" && !canvas.hasPassword) return null;
  const { automaticAllowed, inherited, selected, effective } = previewPolicy(canvas, defaultPolicy);
  const note = () => {
    if (
      selected === "inherit" &&
      canvas.access === "whole_org" &&
      canvas.hasPassword &&
      defaultPolicy === "automatic"
    )
      return "Automatic previews are paused while this canvas has a password. Choose Hidden to keep them off when you clear it.";
    if (selected === "automatic" && !automaticAllowed)
      return "Hidden while access is restricted or password protected. Automatic covers resume with whole-organization access and no password.";
    if (!effective)
      return "Check the signed-out preview before sharing. Anyone with the link can see the card.";
    if (effective === "off")
      return selected === "inherit"
        ? "Generic card. The URL can still reveal the name."
        : "The URL can reveal the name. Chat apps may keep older previews.";
    if (effective === "title")
      return "Anyone with the link can see the title and description. New previews omit the cover. Chat apps may keep older copies.";
    if (effective === "cover")
      return canvas.previewMode === "custom"
        ? "Anyone with the link can see the title, description and custom cover."
        : "Anyone with the link can see the title and description. Only a pinned or uploaded cover will appear.";
    if (canvas.previewMode === "off")
      return "Anyone with the link can see the title and description. Turn on screenshots or add a custom cover to show an image.";
    if (canvas.previewMode === "custom")
      return "Anyone with the link can see the title, description and custom cover. Removing it will share future screenshots.";
    return "Anyone with the link can see the title, description and latest published screenshot without signing in. Chat apps may keep copies.";
  };
  return (
    <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,1fr)_16rem] sm:gap-x-6">
      <label htmlFor={id} className="text-sm font-medium text-fg">
        Link preview
      </label>
      <NativeSelect
        id={id}
        aria-describedby={`${id}-description`}
        controlSize="md"
        className="max-sm:h-11"
        wrapperClassName="w-full sm:row-span-2 sm:self-start"
        value={selected}
        disabled={disabled}
        onChange={(event) =>
          onChange(previewChoices[event.currentTarget.value as keyof typeof previewChoices])
        }
      >
        <option value="inherit">
          {inherited ? `Default · ${linkPreviewLabels[inherited]}` : "Use default"}
        </option>
        {(automaticAllowed || selected === "automatic") && (
          <option disabled={!automaticAllowed} value="automatic">
            {automaticAllowed ? linkPreviewLabels.automatic : "Automatic cover (paused)"}
          </option>
        )}
        {(["cover", "title", "off"] as const).map((value) => (
          <option key={value} value={value}>
            {linkPreviewLabels[value]}
          </option>
        ))}
      </NativeSelect>
      <p
        className="col-span-full max-w-prose text-xs text-muted sm:col-span-1 sm:text-sm"
        id={`${id}-description`}
      >
        {note()}
      </p>
    </div>
  );
}
