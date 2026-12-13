import { Buffer } from "node:buffer";
import type { Draft } from "@canvas-drop/shared/db";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { liveManifest } from "../canvas/manifest.js";
import { isTextContentType, mimeFor } from "../canvas/mime.js";
import type { VersionsRepository } from "../db/repositories/versions.js";
import { DraftConflictError } from "../deploy/errors.js";
import type { DraftService } from "../draft/service.js";
import type { UploadService } from "../upload/service.js";
import { inlineDraft } from "./inline-upload.js";
import type { McpCaller, McpToolDeps, RequireMutable, RequireRole } from "./server.js";
import { tool } from "./tool-descriptors.js";
import { fail, failDeploy, ok } from "./tool-kit.js";

interface DraftToolDeps {
  config: McpToolDeps["config"];
  versions: VersionsRepository;
  drafts: DraftService;
  upload: UploadService;
}

/**
 * The browser-editor parity tools — get/read/write/delete/rename a canvas's mutable
 * DRAFT, publish it as a version, or restore a published version into it. Split out of
 * `server.ts` to keep the tool registry under the file-size bar; each tool still wraps
 * the same DraftService the `/api/canvases/:id/draft*` routes use, gated by the shared
 * role check (owner or editor; no existence leak for a no-role caller, §12.0). Draft
 * READS (get/read) use `requireRole`; draft EDITS (write/delete/rename/publish/restore)
 * use `requireMutable`, so a disabled (admin-taken-down) canvas is read-only here too —
 * exactly as on the HTTP draft routes (the shared DISABLED contract).
 */
export function registerDraftTools(
  server: McpServer,
  deps: DraftToolDeps,
  caller: McpCaller,
  requireRole: RequireRole,
  requireMutable: RequireMutable,
): void {
  /** The draft as the editor sees it — the SAME projection the HTTP draft view returns
   *  (per-file `hash` + last writer, so `expectedHash` on the next write is one call). */
  async function draftViewFor(
    cv: { currentVersionId: string | null; updatedAt: number; publicationToken: string },
    draft: Draft,
  ) {
    const live = await liveManifest(deps.versions, cv.currentVersionId);
    return deps.drafts.describe(draft, live?.manifest ?? null, cv);
  }

  /** The conflict message: the `DRAFT_CONFLICT:` prefix carrying the same fields as HTTP. */
  function failConflictOrDeploy(e: unknown) {
    if (e instanceof DraftConflictError) {
      const c = e.conflict;
      return fail(
        `DRAFT_CONFLICT: ${e.message} (path=${c.path} currentHash=${c.currentHash} ` +
          `updatedBy=${c.updatedBy ?? "-"} updatedByName=${c.updatedByName ?? "-"} ` +
          `updatedAt=${c.updatedAt ?? "-"}). Re-read with get_draft / read_draft_file and ` +
          "review the new content before retrying with its matching hash.",
      );
    }
    return failDeploy(e);
  }

  server.registerTool(...tool("import_draft"), async ({ id, operation }) => {
    const gate = await requireMutable("import_draft", id);
    if ("error" in gate) return gate.error;
    try {
      if (operation.action === "inline")
        return ok(
          await inlineDraft(deps, gate.canvas, caller.userId, operation.files, operation.stageOnly),
        );
      return ok(await deps.upload.importDraft(gate.canvas, caller.userId, operation, deps.drafts));
    } catch (e) {
      if (e instanceof DraftConflictError)
        return fail(
          `DRAFT_CONFLICT: ${e.message}. Inspect get_draft and omit this path or use write_draft_file with its current hash.`,
        );
      return failConflictOrDeploy(e);
    }
  });

  server.registerTool(...tool("get_draft"), async ({ id, search }) => {
    const gate = await requireRole("get_draft", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    if (search) return ok(await deps.drafts.search(cv, search));
    return ok(await draftViewFor(cv, await deps.drafts.getOrCreate(cv)));
  });

  server.registerTool(...tool("read_draft_file"), async ({ id, path, offset, expectedHash }) => {
    const gate = await requireRole("read_draft_file", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    const snapshot = await deps.drafts.readFileWindow(cv, path, offset, expectedHash);
    if (!snapshot) return fail(`no draft file at "${path}"`);
    const { draft, bytes } = snapshot;
    const text = offset === undefined && isTextContentType(mimeFor(path).contentType);
    // The entry's hash + last writer ride along so a following write can carry the
    // precondition (editor-roles plan, KTD8).
    const view = await draftViewFor(cv, draft);
    const entry = view.files.find((f) => f.path === path);
    if (!entry) return fail(`no draft file at "${path}"`);
    return ok({
      path,
      size: entry.size,
      ...(bytes
        ? {
            encoding: text ? "utf8" : "base64",
            content: Buffer.from(bytes).toString(text ? "utf8" : "base64"),
          }
        : { truncated: true, note: "Pass offset 0 and expectedHash to read in chunks." }),
      ...(offset !== undefined || !bytes ? { nextOffset: snapshot.nextOffset } : {}),
      hash: entry.hash,
      updatedBy: entry.updatedBy,
      updatedByName: entry.updatedByName,
      updatedAt: entry.updatedAt,
    });
  });

  server.registerTool(
    ...tool("write_draft_file"),
    async ({ id, path, content, encoding, create, expectedHash }) => {
      const gate = await requireMutable("write_draft_file", id);
      if ("error" in gate) return gate.error;
      const cv = gate.canvas;
      const bytes = new Uint8Array(Buffer.from(content, encoding === "base64" ? "base64" : "utf8"));
      try {
        const draft = await deps.drafts.writeFile(cv, path, bytes, {
          mustNotExist: create === true,
          actor: caller.userId,
          expectedHash,
        });
        return ok(await draftViewFor(cv, draft));
      } catch (e) {
        return failConflictOrDeploy(e);
      }
    },
  );

  server.registerTool(...tool("delete_draft_file"), async ({ id, path, expectedHash }) => {
    const gate = await requireMutable("delete_draft_file", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    try {
      return ok(
        await draftViewFor(
          cv,
          await deps.drafts.deleteFile(cv, path, { actor: caller.userId, expectedHash }),
        ),
      );
    } catch (e) {
      return failConflictOrDeploy(e);
    }
  });

  server.registerTool(...tool("rename_draft_file"), async ({ id, from, to, expectedHash }) => {
    const gate = await requireMutable("rename_draft_file", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    try {
      return ok(
        await draftViewFor(
          cv,
          await deps.drafts.renameFile(cv, from, to, { actor: caller.userId, expectedHash }),
        ),
      );
    } catch (e) {
      return failConflictOrDeploy(e);
    }
  });

  server.registerTool(...tool("publish_draft"), async ({ id, review }) => {
    // A disabled canvas rejects with the shared DISABLED contract; an archived one keeps
    // the NOT_ACTIVE "unarchive first" message (requireMutable only catches disabled).
    const gate = await requireMutable("publish_draft", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    if (cv.status !== "active") return fail("NOT_ACTIVE: unarchive this canvas before publishing");
    try {
      return ok(await deps.drafts.publish(cv, caller.userId, review, caller.orgIds));
    } catch (e) {
      return failDeploy(e);
    }
  });

  server.registerTool(...tool("restore_draft_file"), async ({ id, ...input }) => {
    const gate = await requireMutable("restore_draft_file", id);
    if ("error" in gate) return gate.error;
    try {
      return ok(
        await draftViewFor(
          gate.canvas,
          await deps.drafts.restoreFile(gate.canvas, caller.userId, caller.orgIds, input),
        ),
      );
    } catch (e) {
      return failConflictOrDeploy(e);
    }
  });
  server.registerTool(...tool("restore_draft"), async ({ id, version }) => {
    const gate = await requireMutable("restore_draft", id);
    if ("error" in gate) return gate.error;
    const cv = gate.canvas;
    try {
      return ok(await draftViewFor(cv, await deps.drafts.restore(cv, version, caller.userId)));
    } catch (e) {
      return failDeploy(e);
    }
  });
}
