import { z } from "zod";

const reference = z
  .string()
  .regex(/^tr_\d+_up_[A-Za-z0-9_-]+$/)
  .max(168);
export const linkInfo = z.object({
  path: z.string(),
  mode: z.enum(["file", "site"]),
  expectedHash: z.string(),
  revision: z.number(),
  portable: z.string().optional(),
});
export const browserAction = z.object({
  reference,
  action: z.enum(["status", "cancel", "begin", "save"]),
  files: z
    .array(
      z.object({
        path: z.string().max(4096),
        hash: z.string().regex(/^[0-9a-f]{64}$/),
        size: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(10000)
    .optional(),
});
export type HandoffAction = z.infer<typeof browserAction>;
export const directMax = 8 * 1024 * 1024;
export const portableFile = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().max(512).optional(),
    mimeType: z.string().min(1).max(128),
    size: z.number().int().min(0).max(directMax),
    data: z.literal("").optional(),
    digest: z.object({ algorithm: z.literal("sha-256"), value: z.string().max(128) }).optional(),
  })
  .meta({ "x-mcp-file": { maxSize: directMax } });
export const transferInput = z.object({
  id: z.string().min(1),
  action: z.enum(["begin", "status", "cancel"]).default("begin"),
  reference: reference.optional(),
  path: z.string().min(1).max(4096).optional(),
  mode: z.enum(["file", "site"]).default("file"),
  portable: portableFile.optional(),
  file: z
    .object({
      download_url: z.string().max(8192),
      file_id: z.string().min(1).max(512),
      file_name: z.string().max(512).optional(),
      mime_type: z.string().max(128).optional(),
    })
    .optional(),
});

export function transferHandle(reference: string) {
  const revision = reference.split("_")[1];
  return `di_${revision}_up_${hashUploadId(`handoff/${reference}`)}`;
}

import { hashUploadId } from "./handle.js";
