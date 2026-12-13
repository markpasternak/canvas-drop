import { createHash } from "node:crypto";
import type { Canvas } from "@canvas-drop/shared/db";
import type { McpServer } from "@modelcontextprotocol/server";
import { defaultConnectionTransport } from "../connections/transport.js";
import { DeployError, resumableLimit } from "../deploy/errors.js";
import { directMax, portableFile } from "../upload/transfer.js";
import type { McpCaller, McpToolDeps, RequireMutable } from "./server.js";
import { tool } from "./tool-descriptors.js";
import { fail, failDeploy, ok } from "./tool-kit.js";

export const FILES_EXTENSION = "io.modelcontextprotocol/files";
export async function attachment(link: string, limit: number, signal?: AbortSignal) {
  const url = URL.parse(link);
  if (
    url?.origin !== "https://files.oaiusercontent.com" ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname === "/"
  )
    return null;
  const response = await defaultConnectionTransport.fetch({
    origin: url.origin,
    path: url.pathname + url.search,
    method: "GET",
    allowedMethods: ["GET"],
    callerHeaders: [],
    protectedHeaders: [],
    maxResponseBytes: limit,
    timeoutMs: 15000,
    maxRedirects: 0,
    signal,
  });
  return response.status === 200 && response.body.length <= limit ? response.body : null;
}
async function stage(
  deps: McpToolDeps,
  c: Canvas,
  actor: string,
  reference: string,
  path: string,
  bytes: Uint8Array,
  portable?: string,
) {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const session = await deps.upload.transfer(
    c,
    actor,
    deps.drafts,
    { action: "begin", reference, files: [{ path, size: bytes.length, hash }] },
    portable,
  );
  if (session.state === "uploading") {
    await deps.upload.importDraft(
      c,
      actor,
      {
        action: "batch",
        uploadId: session.uploadId,
        blobs: [{ hash, base64: Buffer.from(bytes).toString("base64") }],
      },
      deps.drafts,
    );
  }
  return deps.upload.transfer(c, actor, deps.drafts, { action: "status", reference }, portable);
}
export async function putPortable(
  deps: McpToolDeps,
  c: Canvas,
  actor: string,
  reference: string,
  bytes: Uint8Array,
) {
  const info = await deps.upload.portableTarget(c.id, actor, reference);
  const file = portableFile.parse(JSON.parse(info.portable));
  if (
    bytes.length !== file.size ||
    (file.digest && createHash("sha256").update(bytes).digest("base64url") !== file.digest.value)
  )
    throw new DeployError("BLOB_HASH_MISMATCH", "The file differs from the declared file.");
  const verified = await stage(deps, c, actor, reference, info.path, bytes, info.portable);
  if (verified.state !== "ready" && verified.state !== "saved")
    throw new DeployError("UPLOAD_HANDLE_INVALID", "Transfer is unavailable.");
}
export function registerTransfer(
  server: McpServer,
  deps: McpToolDeps,
  caller: McpCaller,
  requireMutable: RequireMutable,
) {
  server.registerTool(...tool("transfer_file"), async (input, ctx) => {
    const { id, action, reference, path, mode, file, portable } = input;
    const gate = await requireMutable("transfer_file", id);
    if ("error" in gate) return gate.error;
    const c = gate.canvas;
    const actor = caller.userId;
    if (c.status !== "active") return fail("Choose an active project.");
    const retry = ctx.mcpReq.requestState<string>();
    const limit = Math.min(
      directMax,
      deps.config.deployLimits.maxFileBytes,
      resumableLimit(deps.config.deployLimits),
      deps.config.deployLimits.maxCanvasBytes,
    );
    try {
      if (action !== "begin") {
        if (!reference || file || portable || retry) return fail("Use the transfer reference.");
        const state = await deps.upload.transfer(c, actor, deps.drafts, { reference, action });
        if (state.mode === "site")
          return ok({
            state: state.state,
            mode: "site",
            reference,
            id,
            expiresAt: state.expiresAt,
            count: "files" in state ? state.files.length : 0,
            sample: "files" in state ? state.files.slice(0, 5).map((f) => f.path) : [],
            next:
              state.state === "saved"
                ? "Review the whole draft with review_canvas. Nothing was published."
                : state.state === "cancelled"
                  ? undefined
                  : "Finish the grouped save on the signed-in upload page, then review the draft.",
          });
        return ok({
          ...state,
          uploadId: state.state === "ready" ? state.uploadId : undefined,
          next:
            state.state === "ready"
              ? "Review the staged file with review_canvas before saving."
              : state.state === "saved"
                ? "Verify the saved files with get_draft. Nothing was published."
                : undefined,
        });
      }
      if (
        (mode === "file" && !path) ||
        (mode === "site" && (path || file || portable)) ||
        reference ||
        (file && portable) ||
        (!portable && retry)
      )
        return fail("Provide one destination path or use site mode to add a ZIP of new paths.");
      const target = path ?? "";
      if (portable) {
        const support = server.server.getClientCapabilities()?.extensions?.[FILES_EXTENSION];
        if (!ctx.mcpReq.envelope || !support?.upload || support.revision !== undefined)
          return fail(
            "Client did not negotiate portable uploads. Retry without an attachment for the signed-in route.",
          );
        if (portable.size > limit) return fail("Use a signed-in resumable upload for this file.");
        if (portable.data !== undefined && portable.size !== 0)
          return fail("Inline file data is unsupported.");
        if (
          portable.size === 0 &&
          portable.digest &&
          portable.digest.value !== createHash("sha256").digest("base64url")
        )
          return fail("Empty file digest mismatch.");
        const signature = JSON.stringify(portable);
        if (retry) {
          const verified = await deps.upload.transfer(
            c,
            actor,
            deps.drafts,
            { action: "status", reference: retry },
            signature,
          );
          if (verified.path !== path || !["ready", "saved"].includes(verified.state))
            return fail("Upload incomplete or the destination changed.");
          return ok(verified);
        }
        const session = await deps.upload.createTransfer(c, actor, deps.drafts, {
          path: target,
          mode,
          portable: signature,
        });
        if (portable.size === 0)
          return ok(
            await stage(deps, c, actor, session.reference, target, new Uint8Array(), signature),
          );
        return {
          resultType: "upload_required",
          content: [],
          requestState: session.reference,
          uploads: [
            {
              fileId: portable.id,
              path: `/transfers/${encodeURIComponent(id)}/${session.reference}`,
              method: "PUT",
              credentials: "include",
              expiresAt: new Date(session.expiresAt).toISOString(),
            },
          ],
        };
      }
      const session = await deps.upload.createTransfer(c, actor, deps.drafts, {
        path: target,
        mode,
      });
      if (file) {
        // No third-party response, credential or temporary URL leaves this call.
        const bytes = await attachment(file.download_url, limit, ctx.mcpReq.signal).catch(
          () => null,
        );
        if (bytes) return ok(await stage(deps, c, actor, session.reference, target, bytes));
      }
      const url = new URL("/upload", deps.config.baseUrl);
      url.searchParams.set("canvas", id);
      url.searchParams.set("transfer", session.reference);
      return ok({
        ...session,
        state: "waiting",
        url: url.href,
        next: "Sign in as the connected account and select the file. Check transfer_file with action=status and the same reference. Nothing publishes automatically.",
      });
    } catch (e) {
      return failDeploy(e);
    }
  });
}
