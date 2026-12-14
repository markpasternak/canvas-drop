import { createHash } from "node:crypto";
import { accessModeOf, type Config } from "@canvas-drop/shared";
import type { Canvas, CanvasStatus } from "@canvas-drop/shared/db";
import { publicationState } from "@canvas-drop/shared/db";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import type { AuditLog } from "../audit/audit-log.js";
import { bearerToken, hashApiKey } from "../canvas/api-key.js";
import { assetResponse, ifNoneMatchHits } from "../canvas/asset-response.js";
import { liveManifest } from "../canvas/manifest.js";
import { mimeFor } from "../canvas/mime.js";
import { canvasUrl } from "../canvas/url.js";
import type { CanvasesRepository } from "../db/repositories/canvases.js";
import type { VersionsRepository } from "../db/repositories/versions.js";
import type { DeployEngine } from "../deploy/engine.js";
import { DeployError } from "../deploy/errors.js";

import { currentVersionView } from "../deploy/publication.js";
import { type RateLimitStore, takeToken } from "../http/rate-limit.js";
import { baseSecurityHeaders } from "../http/security-headers.js";
import type { AppEnv } from "../http/types.js";
import type { RealtimeHub } from "../realtime/hub.js";
import type { StorageDriver } from "../storage/driver.js";
import type { UploadService } from "../upload/service.js";
import {
  blobBodyLimit,
  coordinationBodyLimit,
  coordinationFrom,
  deployErrorResponse,
  deployResponse,
  partBodyLimit,
  UploadRefused,
  zipDeploy,
} from "./deploy-common.js";

export interface DeployApiDeps {
  config: Config;
  canvases: CanvasesRepository;
  versions: VersionsRepository;
  engine: DeployEngine;
  audit: AuditLog;
  /** Blob store — read-only here, backs the `GET …/files` deploy read-back. */
  storage: StorageDriver;
  /** Shared rate-limit store (M7). The broad post-gateway middleware never sees
   *  this pre-gateway mount, so the deploy class (§12.3 10/min/canvas) is applied
   *  here, keyed by canvasId resolved after the Bearer key is verified. */
  rateLimitStore?: RateLimitStore;
  /** Realtime hub for drop-sockets on unpublish (D-RT-6). Optional — omitted in
   *  unit tests and when realtime is disabled. */
  hub?: RealtimeHub;
  /** Two-channel staging upload service (plan 003). Optional — when absent the
   *  `/uploads` routes are not registered. */
  upload?: UploadService;
}

/**
 * Programmatic deploy API (§11.4), mounted at `/v1/canvases/:id`. Authenticated
 * by the canvas secret key (`Authorization: Bearer cd_...`), NOT a session — a
 * key operates ONLY on its own canvas. No CORS, no cookies.
 */
export function deployApiRoutes(deps: DeployApiDeps) {
  const app = new Hono<AppEnv>();

  /** Resolve + verify the Bearer key against the :id canvas, or deny. The repo's
   *  {@link CanvasesRepository.findByApiKeyHash} only matches `status = 'active'`
   *  rows, so an archived/disabled/deleted canvas resolves as 401 here — the
   *  status guard the management surface needs (NOT_ACTIVE 409) is already enforced
   *  upstream for every Bearer-keyed mutation (see deploy-api.test "a key for a
   *  disabled/archived canvas is rejected"). */
  async function authCanvas(c: Context<AppEnv>): Promise<Canvas | { error: 401 | 403 }> {
    const token = bearerToken(c.req.header("authorization"));
    if (!token) return { error: 401 };
    const canvas = await deps.canvases.findByApiKeyHash(hashApiKey(token));
    if (!canvas) return { error: 401 };
    if (canvas.id !== c.req.param("id")) return { error: 403 }; // key for a different canvas
    return canvas;
  }

  /** Deploy-class throttle (§12.3 10/min/canvas), keyed by canvasId AFTER the
   *  Bearer key is verified — there is no user on this pre-gateway path. Returns a
   *  429 Response when over the limit, else null. */
  function deployThrottle(c: Context<AppEnv>, canvasId: string): Response | null {
    if (!deps.rateLimitStore || !deps.config.rateLimit.enabled) return null;
    const r = takeToken(
      deps.rateLimitStore,
      `deploy:${canvasId}`,
      deps.config.rateLimit.deployPerMin,
    );
    if (r.allowed) return null;
    c.header("Retry-After", String(r.retryAfterSec));
    return c.json({ error: "rate_limited" }, 429);
  }

  app.put("/:id/deploy", async (c) => {
    const auth = await authCanvas(c);
    if ("error" in auth) return c.json({ error: "unauthorized" }, auth.error);
    const limited = deployThrottle(c, auth.id);
    if (limited) return limited;
    // Deployment coordination (KTD5): the body is the raw ZIP, so the optional
    // `releaseId` / `expectedPublicationToken` ride on the query string.
    let coordination: ReturnType<typeof coordinationFrom>;
    try {
      coordination = coordinationFrom(c.req.query());
    } catch (err) {
      if (err instanceof DeployError) return deployErrorResponse(c, err);
      throw err;
    }
    // Key-authenticated deploy: attribute to the canvas owner (no user session).
    return zipDeploy(c, deps.config.deployLimits, async (entries, signal) => {
      const checkAccess = async () => {
        const live = await authCanvas(c);
        if ("error" in live || live.ownerId !== auth.ownerId)
          throw new UploadRefused(c.json({ error: "unauthorized" }, 401));
      };
      await checkAccess();
      const result = await deployResponse(
        c,
        deps.engine,
        deps.audit,
        auth,
        "api",
        entries,
        auth.ownerId,
        {
          coordination,
          signal,
          authority: { kind: "key" },
          checkAccess,
        },
      );
      await checkAccess();
      return result;
    });
  });

  // --- Two-channel staging upload (plan 003) -----------------------------------
  // begin → PUT each missing blob directly (bytes never touch an agent's context)
  // → finalize. Same UploadService the MCP tools use; key auth + the deploy
  // throttle gate it. Registered only when the upload service is wired.
  const upload = deps.upload;
  if (upload) {
    // Open a session: body { manifest: [{ path, hash, size }] }. Returns the
    // uploadId + the subset of hashes not already stored for this canvas.
    app.post("/:id/uploads", async (c) => {
      const auth = await authCanvas(c);
      if ("error" in auth) return c.json({ error: "unauthorized" }, auth.error);
      const limited = deployThrottle(c, auth.id);
      if (limited) return limited;
      let body: { manifest?: unknown };
      try {
        body = await c.req.json();
      } catch {
        return c.json({ code: "INVALID_MANIFEST", message: "body must be JSON" }, 400);
      }
      const manifest = (body as { manifest?: unknown }).manifest;
      if (!Array.isArray(manifest)) {
        return c.json({ code: "INVALID_MANIFEST", message: "manifest must be an array" }, 400);
      }
      try {
        // Optional coordination fields are captured on the session and enforced at
        // finalize (R11); a release that is live already needs no session at all (R12).
        const coordination = coordinationFrom(body as Record<string, unknown>);
        const result = await upload.begin(auth, auth.ownerId, manifest, coordination);
        if (result.alreadyCurrent) return c.json(result.alreadyCurrent);
        return c.json({ uploadId: result.uploadId, missingHashes: result.missingHashes });
      } catch (err) {
        if (err instanceof DeployError) return deployErrorResponse(c, err);
        throw err;
      }
    });

    // The part list is actor-specific. Do not cache it or expose a blob before verification.
    const partsPath = "/:id/uploads/:uploadId/blobs/:hash/parts";
    const serveParts = async (c: Context<AppEnv>) => {
      const auth = await authCanvas(c);
      if ("error" in auth) return c.json({ error: "unauthorized" }, auth.error);
      const hash = c.req.param("hash") ?? "";
      const index = c.req.param("index") ?? "";
      c.header("Cache-Control", "no-store");
      try {
        return c.json(
          await upload.stagePart(
            "deploy",
            c.req.param("uploadId") ?? "",
            auth.ownerId,
            auth.id,
            c.req.method === "PUT"
              ? {
                  action: "part",
                  hash,
                  index: /^(0|[1-9]\d*)$/.test(index) ? Number(index) : -1,
                  bytes: new Uint8Array(await c.req.arrayBuffer()),
                }
              : { action: c.req.method === "POST" ? "assemble" : "parts", hash },
          ),
        );
      } catch (err) {
        if (err instanceof DeployError) return deployErrorResponse(c, err);
        throw err;
      }
    };
    app.get(partsPath, serveParts);
    app.put(`${partsPath}/:index`, partBodyLimit, serveParts);
    app.post(partsPath, serveParts);

    // Stage one blob (raw body). The handle is bound to :id — a handle minted for
    // another canvas is rejected as UPLOAD_HANDLE_INVALID (404, no existence leak).
    app.put(
      "/:id/uploads/:uploadId/blobs/:hash",
      blobBodyLimit(deps.config.deployLimits.maxFileBytes),
      async (c) => {
        const auth = await authCanvas(c);
        if ("error" in auth) return c.json({ error: "unauthorized" }, auth.error);
        const bytes = new Uint8Array(await c.req.arrayBuffer());
        try {
          await upload.stageBlob(
            c.req.param("uploadId"),
            auth.ownerId,
            auth.id,
            c.req.param("hash"),
            bytes,
          );
          return c.body(null, 204);
        } catch (err) {
          if (err instanceof DeployError) return deployErrorResponse(c, err);
          throw err;
        }
      },
    );

    // Finalize: publish a new version from the staged manifest.
    app.post("/:id/uploads/:uploadId/finalize", coordinationBodyLimit, async (c) => {
      const auth = await authCanvas(c);
      if ("error" in auth) return c.json({ error: "unauthorized" }, auth.error);
      const limited = deployThrottle(c, auth.id);
      if (limited) return limited;
      try {
        // An optional JSON body may refresh the expected token after a reassess (KTD11)
        // or repeat the release identity; an absent body keeps the values begin captured.
        const raw = await c.req.text();
        let parsed: unknown = {};
        if (raw.trim().length > 0) {
          try {
            parsed = JSON.parse(raw);
          } catch {
            throw new DeployError("INVALID_REQUEST", "finalize body must be JSON when present");
          }
        }
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new DeployError("INVALID_REQUEST", "finalize body must be a JSON object");
        }
        const coordination = coordinationFrom(parsed as Record<string, unknown>);
        const result = await upload.finalize(
          c.req.param("uploadId"),
          auth.ownerId,
          auth.id,
          coordination,
        );
        // An `already_current` result created and activated nothing (R3 / KTD7): no audit event.
        if (result.outcome === "published") {
          deps.audit.recordAudit({
            action: "deploy",
            actorId: auth.ownerId,
            targetId: auth.id,
            meta: { source: "upload", version: result.version, fileCount: result.fileCount },
          });
        }
        return c.json(result);
      } catch (err) {
        if (err instanceof DeployError) return deployErrorResponse(c, err);
        throw err;
      }
    });
  }

  app.get("/:id", async (c) => {
    const auth = await authCanvas(c);
    if ("error" in auth) return c.json({ error: "unauthorized" }, auth.error);
    // Deployment coordination readback (R2 / R6): the current release identity and the
    // publication token a publisher passes back as its precondition.
    const status = {
      id: auth.id,
      slug: auth.slug,
      url: canvasUrl(deps.config, auth.slug),
      title: auth.title,
      status: auth.status,
      publicationState: publicationState(
        auth.status as CanvasStatus,
        auth.currentVersionId !== null,
      ),
      // Who else can open it beyond the people-and-teams list (restricted access model) —
      // the same derived audience the management and MCP views carry.
      accessMode: accessModeOf(auth.access),
      currentVersionId: auth.currentVersionId,
      publicationToken: auth.publicationToken,
      currentVersion: await currentVersionView(deps.versions, auth),
    };
    // Validate the entire view, including mutable metadata. Key verification
    // and current-pointer resolution precede every conditional response.
    const tag = `"${createHash("sha256").update(JSON.stringify(status)).digest("hex")}"`;
    c.header("Cache-Control", "private, no-store");
    c.header("ETag", tag);
    c.header("Vary", "Authorization");
    if (ifNoneMatchHits(c.req.header("If-None-Match"), tag)) return c.body(null, 304);
    return c.json(status);
  });

  // Unpublish (agent-native parity with the dashboard Unpublish). Takes a published
  // canvas back to Draft: clears the current-version pointer + share/gallery, drops
  // live sockets. 409 CANNOT_UNPUBLISH when the canvas isn't currently published.
  app.post("/:id/unpublish", async (c) => {
    const auth = await authCanvas(c);
    if ("error" in auth) return c.json({ error: "unauthorized" }, auth.error);
    if (!(await deps.canvases.unpublish(auth.id))) {
      return c.json({ code: "CANNOT_UNPUBLISH", message: "This canvas isn't published." }, 409);
    }
    deps.audit.recordAudit({
      action: "canvas_unpublish",
      actorId: auth.ownerId,
      targetId: auth.id,
    });
    if (deps.hub) await deps.hub.revalidateCanvas(auth.id).catch(() => {});
    return c.json({
      url: canvasUrl(deps.config, auth.slug),
      publicationState: "draft" as const,
      currentVersionId: null,
    });
  });

  app.get("/:id/versions", async (c) => {
    const auth = await authCanvas(c);
    if ("error" in auth) return c.json({ error: "unauthorized" }, auth.error);
    const versions = await deps.versions.listByCanvas(auth.id);
    return c.json({
      versions: versions.map((v) => ({
        // The immutable id identifies a snapshot even after its number is reused (R2).
        id: v.id,
        number: v.number,
        source: v.source,
        status: v.status,
        createdBy: v.createdBy,
        createdAt: v.createdAt,
        fileCount: v.fileCount,
        totalBytes: v.totalBytes,
        releaseId: v.releaseId ?? null,
        current: v.id === auth.currentVersionId,
      })),
    });
  });

  // Read back what is LIVE — the curl path's deploy-verification surface, mirroring
  // the MCP `get_canvas_file` tool. The served canvas URL is access-controlled (a
  // keyed agent can't fetch it), so this is how a curl agent confirms what shipped.
  //   GET …/files              → JSON listing { version, fileCount, files[] }
  //   GET …/files?path=foo.js  → that file's RAW bytes (curl | sha256sum to verify)
  // No size cap: the caller streams the body and decides what to do with it.
  app.get("/:id/files", async (c) => {
    const auth = await authCanvas(c);
    if ("error" in auth) return c.json({ error: "unauthorized" }, auth.error);
    const live = await liveManifest(deps.versions, auth.currentVersionId);
    if (!live) return c.json({ code: "NOT_PUBLISHED", message: "no live version" }, 404);
    const path = c.req.query("path");
    if (path == null) {
      const paths = Object.keys(live.manifest).sort();
      return c.json({
        version: live.number,
        fileCount: paths.length,
        files: paths.map((p) => {
          const e = live.manifest[p] as (typeof live.manifest)[string];
          return { path: p, size: e.size, mime: mimeFor(p).contentType, hash: e.hash };
        }),
      });
    }
    const entry = Object.hasOwn(live.manifest, path) ? live.manifest[path] : undefined;
    if (!entry) return c.json({ code: "NOT_FOUND", message: `no file at "${path}"` }, 404);
    const headers = new Headers();
    baseSecurityHeaders(headers);
    headers.set("Content-Type", mimeFor(path).contentType);
    headers.set("Cache-Control", "no-store");
    return (
      (await assetResponse(c.req, deps.storage, auth.id, entry, headers)) ??
      c.json({ code: "NOT_FOUND", message: "file blob missing" }, 404)
    );
  });

  app.post("/:id/rollback", async (c) => {
    const auth = await authCanvas(c);
    if ("error" in auth) return c.json({ error: "unauthorized" }, auth.error);
    const limited = deployThrottle(c, auth.id);
    if (limited) return limited;
    const parsed = z
      .object({ version: z.number().int().positive() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid_body" }, 400);
    const version = parsed.data.version;
    const target = await deps.versions.findReadyByNumber(auth.id, version);
    if (!target) {
      return c.json({ code: "INVALID_PATH", message: `no ready version ${version}` }, 404);
    }
    // Atomic guarded swap (see management rollback) — a concurrent prune may have
    // deleted the target between selection and the swap.
    if (!(await deps.canvases.setCurrentVersionIfReady(auth.id, target.id))) {
      return c.json(
        { code: "VERSION_UNAVAILABLE", message: "that version was just removed; retry" },
        409,
      );
    }
    deps.audit.recordAudit({
      action: "rollback",
      actorId: auth.ownerId,
      targetId: auth.id,
      meta: { version },
    });
    return c.json({ url: canvasUrl(deps.config, auth.slug), version });
  });

  return app;
}
