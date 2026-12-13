import { z } from "zod";
export const reviewInput = z.object({
  id: z.string().min(1),
  path: z.string().min(1).max(4096).optional(),
  uploadId: z.string().min(1).max(512).optional(),
});
export const confirmInput = reviewInput.extend({
  scope: z.enum(["save", "file", "draft"]),
  expiresAt: z.number().int().positive(),
  stamp: z.string().regex(/^[a-f0-9]{64}$/),
});
