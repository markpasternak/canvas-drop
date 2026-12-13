import { createHash } from "node:crypto";
import { accessModeOf } from "@canvas-drop/shared";
import type { Canvas, Manifest } from "@canvas-drop/shared/db";
import type { McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import { resolvePublicLinkEnabled } from "../canvas/authorization.js";
import { liveManifest, manifestFile, rootEntry } from "../canvas/manifest.js";
import { blobKey } from "../canvas/storage-keys.js";
import { canvasUrl } from "../canvas/url.js";
import { DeployError, DraftConflictError } from "../deploy/errors.js";
import { devices, inspectSite, renderSite } from "../screenshots/workspace.js";
import { compareFiles } from "./compare.js";
import type { confirmInput, reviewInput } from "./review-schema.js";
import type { McpCaller, McpToolDeps, RequireRole } from "./server.js";
import { tool } from "./tool-descriptors.js";
import { fail, failDeploy, ok } from "./tool-kit.js";

const ttl = 600_000;
type Review = z.infer<typeof reviewInput>;
type Confirm = z.infer<typeof confirmInput>;
function result(data: Record<string, unknown>, meta: Record<string, unknown> = {}) {
  return { ...ok(data), structuredContent: data, _meta: meta };
}
function conflict() {
  return fail(
    "PUBLICATION_CHANGED: Access, draft or live version changed. Check the current version and file hash before reviewing again.",
  );
}
function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function registerReview(
  server: McpServer,
  deps: McpToolDeps,
  caller: McpCaller,
  requireRole: RequireRole,
  requireMutable: RequireRole,
) {
  async function snapshot(c: Canvas, input: Review, expiresAt: number) {
    const { id, path, uploadId } = input;
    if (uploadId && !path) throw new DeployError("INVALID_PATH", "Select the staged path.");
    const draft = await deps.drafts.getOrCreate(c);
    const live = await liveManifest(deps.versions, c.currentVersionId);
    if (c.currentVersionId && !live)
      throw new DeployError("VERSION_UNAVAILABLE", "Cannot load live version.");
    const staged =
      path && uploadId
        ? await deps.upload.reviewImport(id, caller.userId, uploadId, path)
        : undefined;
    const pending = draft.manifest as Manifest;
    const saved = path && Object.hasOwn(pending, path) ? pending[path] : undefined;
    const before =
      path && live && Object.hasOwn(live.manifest, path) ? live.manifest[path] : undefined;
    const after = staged?.entry ?? saved;
    if (path && !before && !after)
      throw new DeployError("INVALID_PATH", "File does not exist in this project.");
    const view = await deps.drafts.describe(draft, live?.manifest ?? null, c);
    const guard = view.review;
    if (!guard) throw new DeployError("DRAFT_BUSY", "Refresh the draft.");
    const [people, teams, publicLink] = await Promise.all([
      deps.canvases.listAllowlist(id),
      deps.teams.listCanvasTeamGrants(id),
      resolvePublicLinkEnabled(deps.canvases, c, deps.publicLinksEnabled),
    ]);
    const grants = {
      people: people.map((p) => `${p.id}:${p.role}`).sort(),
      teams: teams.map((t) => `${t.teamId}:${t.role}`).sort(),
    };
    const audience = {
      access: accessModeOf(c.access),
      password: !!c.passwordHash,
      expiresAt: c.sharedExpiresAt,
      people: people.length,
      teams: teams.length,
      publicLink,
    };
    const fileConflict = !!staged && saved?.hash !== before?.hash && saved?.hash !== after?.hash;
    const choice = (scope: Confirm["scope"]): Confirm => {
      const stamp = digest([
        caller.userId,
        id,
        path,
        uploadId,
        scope,
        expiresAt,
        guard,
        audience,
        c.slug,
        grants,
        before?.hash,
        saved?.hash,
        after?.hash,
      ]);
      return { id, path, uploadId, scope, expiresAt, stamp };
    };
    const actions = {
      save: staged && !fileConflict && after?.hash !== saved?.hash ? choice("save") : undefined,
      file:
        path && live && after && !fileConflict && after.hash !== before?.hash
          ? choice("file")
          : undefined,
      draft: !path && view.dirty && view.files.length ? choice("draft") : undefined,
    };
    return {
      pending,
      grants,
      view,
      live,
      after,
      before,
      staged,
      saved,
      guard,
      audience,
      fileConflict,
      actions,
    };
  }
  server.registerTool(...tool("review_canvas"), async (input) => {
    const { id, path, uploadId } = input;
    const gate = await requireRole("review_canvas", id);
    if ("error" in gate) return gate.error;
    const c = gate.canvas;
    if (c.status !== "active") return fail("NOT_ACTIVE: Open an active project.");
    try {
      const s = await snapshot(c, input, Date.now() + ttl);
      if (input.verifyPreview) {
        if (path || uploadId || input.preview)
          return fail("Verify a preview using only its project and revision.");
        const revision = digest([s.view.review, c.publicationToken]);
        if (revision !== input.verifyPreview) return conflict();
        return result({ view: "verified", revision, versionId: c.currentVersionId, id });
      }
      if (input.preview) {
        if (path || uploadId)
          return fail("Preview a whole draft or live site without a file selection.");
        const options = input.preview;
        const manifest = options.source === "draft" ? s.pending : s.live?.manifest;
        if (!manifest) return fail("Publish a version before checking live.");
        const revision = digest([s.view.review, c.publicationToken]);
        const checks = await inspectSite(
          deps.storage,
          id,
          manifest,
          deps.config.urlMode === "path",
        );
        const allowed = c.previewMode === "auto" && (await deps.screenshotsEnabled?.());
        const frame =
          allowed && checks.site
            ? await renderSite(deps.storage, id, manifest, options, {
                sandbox: deps.config.screenshots.chromiumSandbox,
                timeoutMs: deps.config.screenshots.timeoutMs,
              })
            : {
                image: undefined,
                reason: checks.site
                  ? "Automatic capture is unavailable or turned off."
                  : "Choose a file in Assets.",
              };
        const current = await requireRole("review_canvas", id);
        if ("error" in current) return current.error;
        if (
          current.canvas.status !== "active" ||
          current.canvas.updatedAt !== c.updatedAt ||
          current.canvas.previewMode !== c.previewMode ||
          current.canvas.publicationToken !== c.publicationToken ||
          (allowed && !(await deps.screenshotsEnabled?.()))
        )
          return conflict();
        const latest = await snapshot(current.canvas, input, Date.now() + ttl);
        if (digest([latest.view.review, current.canvas.publicationToken]) !== revision)
          return conflict();
        const { image, ...diagnostics } = frame;
        return result(
          {
            view: "viewport",
            id,
            title: c.title,
            version: s.live?.number ?? null,
            versionId: c.currentVersionId,
            options,
            checks,
            revision,
            audience: latest.audience,
            ...devices[options.device],
            ...diagnostics,
            editor: new URL(`/canvases/${encodeURIComponent(id)}/editor`, deps.config.baseUrl).href,
            url: s.live && rootEntry(s.live.manifest).path ? canvasUrl(deps.config, c.slug) : null,
          },
          { image },
        );
      }
      const comparison = path
        ? await compareFiles(
            deps.storage,
            path,
            s.before && { entry: s.before, key: blobKey(id, s.before.hash) },
            s.staged ?? (s.after && { entry: s.after, key: blobKey(id, s.after.hash) }),
          )
        : null;
      const base = canvasUrl(deps.config, c.slug);
      const proposed = path && s.after ? { ...s.live?.manifest, [path]: s.after } : s.pending;
      const root = rootEntry(proposed);
      return result(
        {
          view: "review",
          revision: digest([s.view.review, c.publicationToken]),
          id,
          title: c.title,
          slug: c.slug,
          destination: path ? manifestFile({}, base, path).url : root.path ? base : null,
          rootless: !root.path,
          role: gate.role,
          version: s.live?.number ?? null,
          audience: s.audience,
          path,
          uploadId,
          comparison: comparison?.summary,
          conflict: s.fileConflict,
          writer: s.view.files.find((f) => f.path === path)?.updatedByName,
          editor: new URL(`/canvases/${encodeURIComponent(id)}/editor`, deps.config.baseUrl).href,
          url:
            path && s.live && s.before
              ? manifestFile(s.live.manifest, base, path).url
              : s.live && rootEntry(s.live.manifest).path
                ? base
                : null,
          stale: s.view.stale || s.view.baseVersionId !== c.currentVersionId,
          changes: s.view.changes,
          actions: s.actions,
          next: s.fileConflict
            ? "The draft already changes this path. Resolve it in the editor before replacing it."
            : path && !s.staged
              ? "This file is already in the draft. Review other changes separately."
              : "Only confirm the requested scope.",
        },
        { previews: comparison?.previews },
      );
    } catch (e) {
      return failDeploy(e);
    }
  });
  server.registerTool(...tool("confirm_publication"), async (input) => {
    const { id, path, scope, uploadId, expiresAt, stamp } = input;
    const gate = await requireMutable("confirm_publication", id);
    if ("error" in gate) return gate.error;
    const c = gate.canvas;
    if (c.status !== "active") return fail("NOT_ACTIVE: Open an active project.");
    if (expiresAt <= Date.now() || expiresAt > Date.now() + ttl)
      return fail("REVIEW_EXPIRED: Open a fresh review.");
    try {
      const s = await snapshot(c, input, expiresAt);
      if (stamp !== s.actions[scope]?.stamp) return conflict();
      const apply = async () => {
        if (s.staged && path && uploadId) {
          await deps.upload.reviewImport(id, caller.userId, uploadId, path, true);
        }
        const fresh = await requireMutable("confirm_publication", id);
        if ("error" in fresh) return fresh.error;
        if (
          expiresAt <= Date.now() ||
          fresh.canvas.updatedAt !== c.updatedAt ||
          fresh.canvas.publicationToken !== c.publicationToken
        )
          return conflict();
        if (
          uploadId &&
          stamp !== (await snapshot(fresh.canvas, input, expiresAt)).actions[scope]?.stamp
        )
          return conflict();
        if (scope === "save" && uploadId && path && s.staged) {
          await deps.drafts.attachImport(
            c,
            caller.userId,
            { [path]: s.staged.entry },
            s.guard.expectedDraftUpdatedAt,
            new Map([[path, s.saved?.hash ?? "none"]]),
            c.publicationToken,
          );
          return result({ view: "saved", id, path, hash: s.staged.entry.hash });
        }
        const selected = scope === "file" && path && s.after ? { path, entry: s.after } : undefined;
        if (scope !== "draft" && !selected) return conflict();
        const published = await deps.drafts.publish(
          c,
          caller.userId,
          s.guard,
          caller.orgIds,
          selected,
          {
            ...s.grants,
            publicLink: s.audience.publicLink,
            validate: async () =>
              expiresAt > Date.now() &&
              (await resolvePublicLinkEnabled(deps.canvases, c, deps.publicLinksEnabled)) ===
                s.audience.publicLink,
          },
        );
        const ready = await deps.versions.findById(published.versionId);
        const now = await deps.canvases.findById(id);
        if (!ready?.manifest || now?.currentVersionId !== published.versionId) return conflict();
        const manifest = ready.manifest as Manifest;
        const base = canvasUrl(deps.config, now.slug);
        const root = rootEntry(manifest);
        const url = selected
          ? manifestFile(manifest, base, selected.path).url
          : root.path
            ? base
            : null;
        const links = url
          ? undefined
          : Object.keys(manifest)
              .sort()
              .slice(0, 8)
              .map((p) => manifestFile(manifest, base, p).url);
        if (selected && manifest[selected.path]?.hash !== selected.entry.hash) return conflict();
        return result({
          view: "published",
          id,
          ...published,
          scope,
          path,
          url,
          hash: selected?.entry.hash,
          links,
          audience: s.audience,
          remaining: selected
            ? (
                await deps.drafts.describe(await deps.drafts.getOrCreate(now), manifest, now)
              ).changes.map((ch) => ch.path)
            : [],
        });
      };
      return await (uploadId
        ? deps.upload.withImportLease(id, caller.userId, uploadId, apply)
        : apply());
    } catch (e) {
      if (e instanceof DraftConflictError) return conflict();
      return failDeploy(e);
    }
  });
}
