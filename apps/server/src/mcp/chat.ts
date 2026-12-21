import { Buffer } from "node:buffer";
import { accessModeOf } from "@canvas-drop/shared";
import type { McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import { liveManifest, manifestFile } from "../canvas/manifest.js";
import { listPins } from "../canvas/pins.js";
import { searchMatches } from "../canvas/search.js";
import { blobKey, screenshotKey } from "../canvas/storage-keys.js";
import { canvasUrl } from "../canvas/url.js";
import type { SharedCanvasScope } from "../db/repositories/canvases.js";
import { previewVisible, resolvePreviewIds } from "../screenshots/preview-ids.js";
import { CHAT_MIME, CHAT_URI, type chooserOutput } from "./chat-schema.js";
import { sample } from "./compare.js";
import { html } from "./generated-app.js";
import type { McpToolDeps, RequireRole } from "./server.js";
import { tool } from "./tool-descriptors.js";
import { fail, ok, resolveReference } from "./tool-kit.js";

const page = 8;
export function registerChat(
  server: McpServer,
  deps: McpToolDeps,
  scope: SharedCanvasScope,
  requireRole: RequireRole,
) {
  // The cacheable template is identical for every account. No network permissions.
  const meta = {
    ui: { csp: { connectDomains: [], resourceDomains: [], frameDomains: [] }, prefersBorder: true },
  };
  // Already connected hosts may still hold the previous tool catalog.
  for (const uri of [
    CHAT_URI,
    "ui://canvas-drop/workspace-v7.html",
    "ui://canvas-drop/workspace-v6.html",
    "ui://canvas-drop/workspace-v5.html",
    "ui://canvas-drop/workspace-v4.html",
    "ui://canvas-drop/workspace-v3.html",
  ]) {
    server.registerResource(
      uri === CHAT_URI ? "Canvas Drop" : "Canvas Drop (compatibility)",
      uri,
      { mimeType: CHAT_MIME, _meta: meta },
      async () => ({
        contents: [{ uri, mimeType: CHAT_MIME, text: html, _meta: meta }],
      }),
    );
  }
  server.registerTool(
    ...tool("choose_canvas"),
    async ({ id, ref, q, pinned, offset, files, path, filter, intent }) => {
      if (path && offset) return fail("An exact path cannot be paginated.");
      const single = id || ref;
      const fileMode = !!(files || path);
      if ((id && ref) || (single && (q || pinned)) || (fileMode && !single) || (pinned && q))
        return fail("Use one of id, ref, q or pinned. File selection needs id or ref.");
      const target = ref ? await resolveReference(deps.config, deps.canvases, ref) : id;
      if (single && !target) return fail("canvas not found");
      const pins = pinned ? (await listPins(deps, scope)).canvases.map((c) => c.id) : null;
      const ids = target ? [target] : pins?.slice(offset, offset + page);
      const { items, total } = await searchMatches(deps, scope, {
        ids,
        q,
        limit: page,
        activeOnly: true,
        workspace: intent === "workspace" && !ids,
        offset: ids ? 0 : offset,
      });
      if (target && !items.length) return fail("canvas not found");
      if (pins) items.sort((a, b) => pins.indexOf(a.card.id) - pins.indexOf(b.card.id));
      const pinnedIds = new Set(
        pins ?? (await deps.canvases.listPins(scope.viewerId)).map((r) => r.canvasId),
      );
      const done = await resolvePreviewIds(
        deps,
        items.filter((i) => i.card.manage).map((i) => i.card.id),
      );
      const covers: Record<string, string> = {};
      const samples: Record<string, string> = {};
      const canvases = await Promise.all(
        items.map(async ({ card, canvas: c }) => {
          const org =
            c.orgId && scope.viewerOrgIds.has(c.orgId) ? await deps.orgs.findById(c.orgId) : null;
          // Only managers receive image bytes. Never put a bearer URL in the app.
          if (card.manage && c.status === "active" && previewVisible(c, done)) {
            const thumb = await deps.storage.get(screenshotKey(c.id, "thumb")).catch(() => null);
            if (thumb && thumb.length <= 65536)
              covers[c.id] = `data:image/webp;base64,${Buffer.from(thumb).toString("base64")}`;
          }
          const dashboard = new URL(`/canvases/${encodeURIComponent(c.id)}`, deps.config.baseUrl)
            .href;
          const progress =
            card.manage && intent === "workspace" ? await deps.drafts.progress(c) : undefined;
          if (progress) {
            const latest = await requireRole("get_draft", c.id);
            if (
              "error" in latest ||
              latest.canvas.publicationToken !== c.publicationToken ||
              latest.canvas.status !== "active"
            )
              return null;
          }
          return {
            id: c.id,
            title: card.title,
            slug: c.slug,
            url: c.currentVersionId ? card.url : null,
            manage: card.manage,
            pinned: pinnedIds.has(c.id),
            workspace:
              org?.name ??
              (scope.tenancyActive ? (c.orgId ? "Shared workspace" : "Personal") : "Canvas Drop"),
            updatedAt: c.updatedAt,
            role: card.manage ? card.relationship : "viewer",
            versionId: c.currentVersionId,
            ...(card.manage
              ? {
                  access: accessModeOf(c.access),
                  dashboard,
                  ...(intent === "workspace" ? { progress } : {}),
                  orgId: c.orgId,
                  fallback:
                    dashboard +
                    {
                      share: "/share",
                      update: "/editor",
                      review: "/editor",
                      assets: "/editor",
                      preview: "/editor",
                      versions: "/versions",
                      workspace: "/editor",
                      usage: "/usage",
                      inspect: "",
                    }[intent] +
                    (path && intent !== "inspect" ? `?file=${encodeURIComponent(path)}` : ""),
                  editor: new URL(
                    `/canvases/${encodeURIComponent(c.id)}/editor`,
                    deps.config.baseUrl,
                  ).href,
                }
              : {}),
          };
        }),
      );
      if (canvases.some((c) => !c))
        return fail("Access or publication changed. Refresh your workspace.");
      const data: z.infer<typeof chooserOutput> = {
        view: "choose",
        exact: !!(target && (!files || path)),
        canvases: canvases.filter((c) => c !== null),
        intent,
        offset,
        total: pins?.length ?? total,
        query: q || pinned ? { q, pinned } : undefined,
      };
      if (target && fileMode) {
        const gate = await requireRole("get_canvas_file", target);
        if ("error" in gate) return gate.error;
        const c = gate.canvas;
        if (c.currentVersionId !== canvases[0]?.versionId)
          return fail("Publication changed. Choose the file again.");
        const live = await liveManifest(deps.versions, c.currentVersionId);
        const manifest = live?.manifest ?? {};
        if (path && !Object.hasOwn(manifest, path)) return fail("file not found");
        const paths = path
          ? [path]
          : Object.keys(manifest)
              .filter((p) => !filter || p.toLowerCase().includes(filter.toLowerCase()))
              .sort();
        data.filter = filter;
        data.fileTotal = paths.length;
        data.version = live?.number;
        data.files = paths.slice(offset, offset + page).map((p) => {
          const { url, mime } = manifestFile(manifest, canvasUrl(deps.config, c.slug), p);
          const entry = manifest[p];
          if (!entry) throw Error("Missing file in manifest");
          return { path: p, mime, url, size: entry.size, hash: entry.hash };
        });
        if (intent === "assets") {
          let budget = 1800000,
            readBudget = 24 * 1024 * 1024;
          for (const f of data.files) {
            const entry = manifest[f.path];
            if (
              !entry ||
              entry.size > readBudget ||
              (!path && !f.mime.startsWith("image/")) ||
              !/^(image|video|audio)\//.test(f.mime)
            )
              continue;
            readBudget -= entry.size;
            const item = await sample(
              deps.storage,
              f.path,
              { entry, key: blobKey(c.id, entry.hash) },
              !path,
            ).catch(() => null);
            if (!item) continue;
            if (item.width && item.height) {
              f.width = item.width;
              f.height = item.height;
            }
            const src = item.image || item.media;
            if (src && src.length <= budget) {
              samples[f.hash] = src;
              budget -= src.length;
            }
          }
          const check = await requireRole("get_canvas_file", target);
          if ("error" in check) return check.error;
          if (check.canvas.currentVersionId !== c.currentVersionId)
            return fail("Publication changed. Reopen Assets.");
        }
      }
      return {
        ...ok(data),
        structuredContent: data,
        _meta: { covers, samples, exact: !!(target && (!files || path)), query: { q, pinned } },
      };
    },
  );
}
