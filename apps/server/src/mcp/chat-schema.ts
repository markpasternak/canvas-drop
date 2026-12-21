import { z } from "zod";
export const CHAT_URI = "ui://canvas-drop/workspace-v7.html";
// Match registerAppTool's current and legacy discovery keys. The resource
// remains the same static, account-independent page in either case.
export const chatMeta = {
  ui: { resourceUri: CHAT_URI },
  "ui/resourceUri": CHAT_URI,
  "openai/outputTemplate": CHAT_URI,
};
export const CHAT_MIME = "text/html;profile=mcp-app";
const intent = z.enum([
  "inspect",
  "update",
  "share",
  "assets",
  "preview",
  "versions",
  "workspace",
  "usage",
  "review",
]);
export const chooserInput = z.object({
  q: z.string().trim().max(512).optional(),
  ref: z.string().min(1).max(4096).optional(),
  id: z.string().min(1).max(128).optional(),
  pinned: z.boolean().optional(),
  offset: z.number().int().min(0).max(1_000_000).default(0),
  files: z.boolean().optional(),
  filter: z.string().max(120).optional(),
  path: z.string().min(1).max(4096).optional(),
  intent: intent.default("inspect"),
});
export const chooserOutput = z.object({
  view: z.literal("choose"),
  exact: z.boolean(),
  query: z.object({ q: z.string().optional(), pinned: z.boolean().optional() }).optional(),
  intent,
  offset: z.number(),
  total: z.number(),
  canvases: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      slug: z.string(),
      url: z.string().nullable(),
      manage: z.boolean(),
      role: z.string(),
      workspace: z.string(),
      updatedAt: z.number(),
      pinned: z.boolean(),
      versionId: z.string().nullable(),
      access: z.string().optional(),
      editor: z.string().optional(),
      dashboard: z.string().optional(),
      orgId: z.string().nullable().optional(),
      fallback: z.string().optional(),
      progress: z
        .object({
          changed: z.number(),
          stale: z.boolean(),
          updatedAt: z.number(),
          recent: z.array(
            z.object({
              path: z.string(),
              kind: z.string(),
              writer: z.string().nullable(),
              at: z.number().nullable(),
            }),
          ),
        })
        .nullable()
        .optional(),
    }),
  ),
  files: z
    .array(
      z.object({
        path: z.string(),
        mime: z.string(),
        size: z.number(),
        width: z.number().optional(),
        height: z.number().optional(),
        hash: z.string(),
        url: z.string(),
      }),
    )
    .optional(),
  filter: z.string().optional(),
  fileTotal: z.number().optional(),
  version: z.number().optional(),
});
