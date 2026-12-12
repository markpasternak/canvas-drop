import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, type DraftFile } from "../lib/api.js";
import { normalizeDraftPath } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import { keys } from "../lib/queries.js";
import { Button } from "./Button.js";
import { Dialog } from "./Dialog.js";
import { useToast } from "./Toast.js";

const field =
  "mt-1 h-10 w-full rounded-md border border-border-strong bg-surface px-2 text-sm text-fg";
type Crop = { left: number; top: number; width: number; height: number };
export function centered(width: number, height: number, aspect: number): Crop {
  const w = aspect ? Math.min(width, Math.max(1, Math.round(height * aspect))) : width;
  const h = aspect ? Math.min(height, Math.max(1, Math.round(width / aspect))) : height;
  return {
    left: Math.floor((width - w) / 2),
    top: Math.floor((height - h) / 2),
    width: w,
    height: h,
  };
}

export function ImageCopy({
  id,
  file,
  image,
  close,
  saved,
  standalone,
}: {
  id: string;
  file: DraftFile;
  image: HTMLImageElement;
  close: () => void;
  saved: (path: string) => void;
  standalone: boolean;
}) {
  const w = image.naturalWidth,
    h = image.naturalHeight;
  const [crop, setCrop] = useState(() => centered(w, h, 0));
  const [width, setWidth] = useState(Math.min(8192, w));
  const [angle, setAngle] = useState(0);
  const [quality, setQuality] = useState(82);
  const [format, setFormat] = useState("webp");
  const [name, setName] = useState(`${file.path.slice(0, file.path.lastIndexOf("."))}-edited`);
  const output = `${name}.${format}`;
  const [error, setError] = useState("");
  const toast = useToast(),
    qc = useQueryClient();
  const scaledHeight =
    width > 0 && crop.width > 0 ? Math.round((width * crop.height) / crop.width) : 0;
  const height = Math.max(1, scaledHeight);
  const swap = angle % 180 !== 0;
  const valid =
    Object.values(crop).every(Number.isInteger) &&
    crop.left >= 0 &&
    crop.top >= 0 &&
    crop.width >= 1 &&
    crop.height >= 1 &&
    crop.left + crop.width <= w &&
    crop.top + crop.height <= h &&
    width > 0 &&
    Number.isInteger(width) &&
    Math.max(width, height, crop.width, crop.height) <= 8192 &&
    width * height <= 16_000_000;
  const preview = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = preview.current;
    if (!valid || !c) return;
    const scale = Math.min(1, 800 / Math.max(width, height));
    const a = Math.max(1, Math.round(width * scale)),
      b = Math.max(1, Math.round(height * scale));
    c.width = swap ? b : a;
    c.height = swap ? a : b;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    if (format === "jpg") {
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, c.width, c.height);
    }
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate((angle * Math.PI) / 180);
    ctx.drawImage(image, crop.left, crop.top, crop.width, crop.height, -a / 2, -b / 2, a, b);
  }, [image, crop, width, height, valid, swap, angle, format]);
  const save = useMutation({
    scope: { id: `draft-${id}` },
    mutationFn: async () => {
      if (!file.hash) throw Error();
      const result = await api.createImageCopy(id, {
        action: "image",
        path: file.path,
        expectedHash: file.hash,
        output,
        crop,
        rotate: angle,
        width,
        quality,
      });
      await qc.invalidateQueries({ queryKey: keys.draft(id) });
      return result;
    },
  });
  function submit() {
    if (!valid || save.isPending) return;
    if (
      !name ||
      name.endsWith("/") ||
      normalizeDraftPath(output) !== output ||
      output === file.path
    ) {
      setError("Use a new file name in the draft.");
      return;
    }
    setError("");
    save.mutate(undefined, {
      onSuccess: (result) => {
        toast(`Saved a copy · ${formatBytes(result.size)}`);
        close();
        saved(result.path);
      },
      onError: (e) =>
        setError(
          e instanceof ApiError
            ? e.hint
            : "Couldn’t confirm the edit. Check the draft before trying again.",
        ),
    });
  }
  return (
    <Dialog
      open
      title="Edit image"
      description={`${w} × ${h} · ${formatBytes(file.size)}. The original stays in the draft.`}
      onClose={close}
      dismissable={!save.isPending}
    >
      <fieldset disabled={save.isPending} className="min-w-0 space-y-3 text-xs">
        <div className="flex h-40 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-sunken">
          {valid ? (
            <canvas
              ref={preview}
              aria-label="Crop and rotation preview"
              className="h-full w-full object-contain"
            />
          ) : (
            <p role="status" className="p-3">
              Keep the crop inside the image. Maximum output is 16 MP and 8192 pixels per side.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              ["Original", 0],
              ["1:1", 1],
              ["16:9", 16 / 9],
              ["4:5", 4 / 5],
            ] as const
          ).map(([label, aspect]) => (
            <Button
              size="sm"
              variant="secondary"
              key={label}
              onClick={() => {
                const next = centered(w, h, aspect);
                setCrop(next);
                setWidth(Math.min(8192, next.width));
              }}
            >
              {label}
            </Button>
          ))}
          <Button
            size="sm"
            className="ml-auto"
            variant="ghost"
            onClick={() => setAngle((angle + 90) % 360)}
          >
            Rotate · {angle}°
          </Button>
        </div>
        <div className="grid grid-cols-4 items-end gap-2">
          {(["left", "top", "width", "height"] as const).map((key) => (
            <label key={key} className="min-w-0">
              Crop {key}
              <input
                type="number"
                className={field}
                min={key === "top" || key === "left" ? 0 : 1}
                value={crop[key]}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (key === "width" && width === crop.width) setWidth(n);
                  setCrop({ ...crop, [key]: n });
                }}
              />
            </label>
          ))}
        </div>
        <div className="grid grid-cols-2 items-end gap-3">
          <label>
            Resize width (px)
            <input
              aria-label="Resize width before rotation"
              type="number"
              className={field}
              min="1"
              max="8192"
              value={width || ""}
              onChange={(e) => setWidth(Number(e.target.value))}
            />
          </label>
          <label>
            Format
            <select className={field} value={format} onChange={(e) => setFormat(e.target.value)}>
              <option value="webp">WebP</option>
              <option value="avif">AVIF</option>
              <option value="png">PNG · lossless</option>
              <option value="jpg">JPEG · white background</option>
            </select>
          </label>
        </div>
        {format !== "png" && (
          <label className="flex items-center gap-3">
            Quality
            <input
              aria-label="Quality"
              type="range"
              min="1"
              max="100"
              value={quality}
              onChange={(e) => setQuality(Number(e.target.value))}
              className="min-w-0 flex-1 accent-accent"
            />
            {quality}%
          </label>
        )}
        <label className="block">
          Save a copy as
          <span className="flex items-center gap-1">
            <input
              aria-label="Copy path"
              className={field}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            .{format}
          </span>
        </label>
        <p className="text-muted">
          {valid && `${swap ? height : width} × ${swap ? width : height} px. `}Metadata is removed.{" "}
          {standalone
            ? "Publishing both files will require a direct file link."
            : "Existing references will still use the original."}
        </p>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button disabled={!valid || !file.hash} loading={save.isPending} onClick={submit}>
            Save copy to draft
          </Button>
        </div>
      </fieldset>
    </Dialog>
  );
}
