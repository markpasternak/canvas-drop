import { parseView, VIEW_MAX_BYTES, VIEW_PATH } from "@canvas-drop/shared";
import type { McpServer } from "@modelcontextprotocol/server";
import { decideAccessFor, memberPrincipal } from "../canvas/authorization.js";
import { liveManifest, rootEntry } from "../canvas/manifest.js";
import { searchMatches } from "../canvas/search.js";
import { blobKey } from "../canvas/storage-keys.js";
import { canvasUrl } from "../canvas/url.js";
import type { SharedCanvasScope } from "../db/repositories/canvases.js";
import { matchesView, project, thumbnails } from "./data-views.js";
import type { McpCaller, McpToolDeps } from "./server.js";
import { tool } from "./tool-descriptors.js";
import { fail, ok } from "./tool-kit.js";

export function registerViews(
  server: McpServer,
  deps: McpToolDeps,
  caller: McpCaller,
  scope: SharedCanvasScope,
) {
  // Discovery cannot confer access. Resolve the same live content grant before reading
  // a blob and again before returning the projection. No password grants in MCP.
  const permitted = async (id: string) => {
    const canvas = await deps.canvases.findById(id);
    if (!canvas?.currentVersionId || canvas.status !== "active") return null;
    const grant = await decideAccessFor(
      {
        canvases: deps.canvases,
        teams: deps.teams,
        tenancyActive: caller.tenancyActive,
        publicLinksEnabled: deps.publicLinksEnabled,
      },
      canvas,
      memberPrincipal({ id: caller.userId, isAdmin: caller.isAdmin }, caller.orgIds),
    );
    return grant.action === "allow" && !grant.needsPasswordGate ? canvas : null;
  };
  async function load(id: string, images = false) {
    const c = await permitted(id);
    if (!c?.currentVersionId) return null;
    const live = await liveManifest(deps.versions, c.currentVersionId);
    const file = live?.manifest[VIEW_PATH];
    if (!live || !file || file.size > VIEW_MAX_BYTES) return null;
    const bytes = await deps.storage.get(blobKey(id, file.hash));
    if (!bytes || bytes.length !== file.size) return null;
    let definition: ReturnType<typeof parseView>;
    try {
      definition = parseView(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      return null;
    }
    if (!definition.enabled) return null;
    const assets =
      images && definition.kind === "gallery"
        ? await thumbnails(deps.storage, id, live.manifest, definition)
        : undefined;
    const fresh = await permitted(id);
    if (
      !fresh ||
      fresh.currentVersionId !== c.currentVersionId ||
      fresh.publicationToken !== c.publicationToken
    )
      return null;
    const info = {
      id,
      slug: fresh.slug,
      url: rootEntry(live.manifest).path ? canvasUrl(deps.config, fresh.slug) : null,
      title: definition.title,
      kind: definition.kind,
      version: live.number,
      versionId: c.currentVersionId,
    };
    return { definition, info, assets };
  }
  server.registerTool(...tool("list_canvas_views"), async ({ q, offset }) => {
    const limit = 16;
    const matches = await searchMatches(deps, scope, {
      q,
      limit,
      offset,
      activeOnly: true,
      withView: true,
    });
    const views = [];
    for (let i = 0; i < matches.items.length; i += 4) {
      const group = await Promise.all(
        matches.items.slice(i, i + 4).map(({ canvas }) => load(canvas.id)),
      );
      for (const loaded of group) if (loaded) views.push(loaded.info);
    }
    const nextOffset = offset + limit < matches.total ? offset + limit : undefined;
    return ok({
      views,
      nextOffset,
      next:
        nextOffset !== undefined
          ? "Continue from nextOffset even if this page was empty. Filter by project title or slug."
          : undefined,
    });
  });
  server.registerTool(...tool("open_canvas_view"), async (input) => {
    const { id, versionId, month, seats, plan } = input;
    const current = await load(id, true);
    if (!current) return fail("View unavailable. Check the link, publication and your access.");
    const { definition: d, info } = current;
    if (versionId && info.versionId !== versionId)
      return fail("The published version changed. Reopen this view before continuing.");
    if (!matchesView(d.kind, input)) return fail("Choose controls that belong to this view.");
    let data: Record<string, unknown>;
    if (d.kind === "calculator") {
      const selected =
        d.plans.find((p) => p.name === plan) ?? (plan === undefined ? d.plans[0] : undefined);
      if (!selected || month !== undefined)
        return fail("Choose an available plan and a whole number of seats.");
      const count = seats ?? d.defaultSeats;
      const monthlyCents = selected.monthlyCents * count;
      data = {
        ...info,
        view: "calculator",
        plans: d.plans.map((p) => p.name),
        selection: { plan: selected.name, seats: count },
        result: {
          currency: d.currency,
          perSeatCents: selected.monthlyCents,
          monthlyCents,
          annualCents: monthlyCents * 12,
        },
      };
    } else if (d.kind === "report") {
      const selected = month === undefined ? d.months[0] : d.months.find((m) => m.month === month);
      if (!selected || seats !== undefined || plan !== undefined)
        return fail("Choose a month in this report.");
      data = {
        ...info,
        view: "report",
        months: d.months.map((m) => m.month),
        selection: { month: selected.month },
        result: { metrics: selected.metrics },
      };
    } else {
      const projected = project(d, input);
      if (!projected) return fail("Choose a valid selection for this view.");
      data = { ...info, view: d.kind, ...projected };
    }
    return {
      ...ok(data),
      structuredContent: data,
      ...(current.assets ? { _meta: { images: current.assets } } : {}),
    };
  });
}
