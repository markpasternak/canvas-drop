import type { Config } from "@canvas-drop/shared";
import { z } from "zod";
import type { AuditLog } from "../audit/audit-log.js";
import type { CanvasesRepository, SharedCanvasScope } from "../db/repositories/canvases.js";
import { searchCanvases } from "./search.js";

export const pinChange = z.object({
  id: z.string().min(1),
  action: z.enum(["pin", "unpin", "up", "down"]),
});
type Dependencies = {
  publicLinksEnabled?: () => Promise<boolean>;
  canvases: CanvasesRepository;
  config: Config;
  audit: AuditLog;
};

/** Retrieve references only for this account, then project only currently authorized
 * titles. The visible order skips expired, archived, deleted and revoked entries. */
async function visiblePins(deps: Dependencies, scope: SharedCanvasScope) {
  const refs = await deps.canvases.listPins(scope.viewerId);
  const shown = new Map<string, Awaited<ReturnType<typeof searchCanvases>>["canvases"][number]>();
  for (let i = 0; i < refs.length; i += 100) {
    const ids = refs.slice(i, i + 100).map((row) => row.canvasId);
    const hits = await searchCanvases(deps, scope, { limit: ids.length, offset: 0, ids });
    for (const canvas of hits.canvases) shown.set(canvas.id, canvas);
  }
  return refs.flatMap((ref) => {
    const canvas = shown.get(ref.canvasId);
    return canvas ? [{ ...ref, canvas }] : [];
  });
}
export async function listPins(deps: Dependencies, scope: SharedCanvasScope) {
  return { canvases: (await visiblePins(deps, scope)).map((row) => row.canvas) };
}
export async function changePin(
  deps: Dependencies,
  scope: SharedCanvasScope,
  input: z.infer<typeof pinChange>,
) {
  const { id, action } = input;
  if (action === "unpin") {
    // Unconditional, idempotent and blind. Clearing a stale reference must never require a grant.
    await deps.canvases.removePin(scope.viewerId, id);
  } else if (action === "pin") {
    const hit = await searchCanvases(deps, scope, { ids: [id], limit: 1, offset: 0 });
    if (!hit.canvases.length) return null;
    await deps.canvases.addPin(scope.viewerId, id);
  } else {
    const rows = await visiblePins(deps, scope);
    const i = rows.findIndex((row) => row.canvasId === id);
    const current = rows[i];
    if (!current) return null;
    const other = rows[i + (action === "up" ? -1 : 1)];
    if (!other || !(await deps.canvases.swapPins(scope.viewerId, current, other)))
      return "changed" as const;
  }
  // Attribute preference changes without recording the private target in an activity feed.
  deps.audit.recordAudit({
    action: "account_pins",
    actorId: scope.viewerId,
    targetType: "user",
    targetId: scope.viewerId,
    meta: { action },
  });
  return listPins(deps, scope);
}
