import sharp from "sharp";
import { DeployError } from "../deploy/errors.js";
import type { DraftImportRequest } from "./draft-import.js";

type Edit = Extract<DraftImportRequest, { action: "image" }>;
const limitInputPixels = 16_000_000;
const maxInputBytes = 24 * 1024 * 1024;
let active = 0;
const invalid = (message: string) => new DeployError("INVALID_MANIFEST", message);

export function animatedPng(data: Buffer) {
  // The animation control chunk precedes IDAT. Ignore literals inside
  // ancillary chunks and compressed pixel data.
  for (let offset = 8; offset + 12 <= data.length; offset += 12 + data.readUInt32BE(offset)) {
    const type = data.toString("latin1", offset + 4, offset + 8);
    if (type === "acTL") return true;
    if (type === "IDAT" || type === "IEND") break;
  }
  return false;
}
export async function makeImageCopy(
  request: Edit,
  size: number,
  read: () => Promise<Uint8Array | null>,
) {
  if (size > maxInputBytes)
    throw new DeployError("FILE_TOO_LARGE", "Image editing supports files up to 24 MiB.");
  if (active >= 2)
    throw new DeployError("DRAFT_BUSY", "Other images are being processed. Try again shortly.");
  active++;
  try {
    const bytes = await read();
    if (!bytes || bytes.byteLength !== size)
      throw new DeployError("DRAFT_GONE", "Refresh the draft before editing.");
    // Never send SVG, PDFs or unknown bytes to a rasterizer, even with a renamed extension.
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const known =
      data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
      data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")) ||
      (data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") ||
      data.toString("ascii", 4, 12) === "ftypavif";
    if (!known) throw invalid("Use a still PNG, JPEG, WebP or AVIF image.");
    const src = sharp(data, { limitInputPixels, failOn: "error" }).timeout({ seconds: 10 });
    const meta = await src.metadata();
    if (
      !["png", "jpeg", "webp", "heif"].includes(meta.format) ||
      (meta.pages ?? 1) > 1 ||
      (meta.format === "png" && animatedPng(data))
    )
      throw invalid("Use a still image. Animated files stay in the original format.");
    const bounds = meta.autoOrient;
    const crop = request.crop ?? { left: 0, top: 0, width: bounds.width, height: bounds.height };
    if (crop.left + crop.width > bounds.width || crop.top + crop.height > bounds.height)
      throw invalid("Keep the crop inside the original image.");
    const angle = request.rotate ?? 0;
    const width = request.width ?? crop.width;
    const height = Math.max(1, Math.round((crop.height * width) / crop.width));
    if (width > 8192 || height > 8192 || width * height > limitInputPixels)
      throw invalid("Choose a smaller size. The limit is 16 megapixels and 8192 pixels per side.");
    // Separate orientation/crop and rotation so libvips never applies a crop
    // in the rotated coordinate system. Process only a single bounded bitmap.
    const raw = await src
      .autoOrient()
      .extract(crop)
      .resize(width, height, { fit: "fill" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const out = sharp(raw.data, { raw: { width, height, channels: raw.info.channels } })
      .rotate(angle)
      .timeout({ seconds: 12 });
    const q = request.quality ?? 82;
    const ext = request.output.slice(request.output.lastIndexOf(".") + 1).toLowerCase();
    if (ext === "png") out.png({ compressionLevel: 8 });
    else if (ext === "jpg" || ext === "jpeg")
      out.flatten({ background: "white" }).jpeg({ quality: q });
    else if (ext === "webp") out.webp({ quality: q });
    else if (ext === "avif") out.avif({ quality: q, effort: 2 });
    else throw invalid("Use .png, .jpg, .webp or .avif for the new path.");
    return await out.toBuffer({ resolveWithObject: true });
  } catch (e) {
    if (e instanceof DeployError) throw e;
    throw invalid("Couldn’t process this image. Use a valid still image up to 16 megapixels.");
  } finally {
    active--;
  }
}
