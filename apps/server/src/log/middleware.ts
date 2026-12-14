import { monitorEventLoopDelay } from "node:perf_hooks";
import type { HttpBindings } from "@hono/node-server";
import { createMiddleware } from "hono/factory";
import { v7 as uuidv7 } from "uuid";
import type { AppEnv } from "../http/types.js";
import type { Logger } from "./logger.js";

const EXCLUDED_PATHS = new Set(["/healthz", "/metrics"]);

// Keep filename, slug, upload handle and ID out of request logs. In particular
// never log query strings from callbacks or signed resource paths.
function surface(path: string) {
  if (/^\/v1\/canvases\/[^/]+\/?$/.test(path)) return "deploy-status";
  if (/^\/v1\/canvases\/[^/]+\/files\/?$/.test(path)) return "deploy-files";
  if (path.startsWith("/v1/canvases/")) return "deploy";
  if (path.startsWith("/v1/c/")) return "runtime";
  if (path.startsWith("/api/"))
    return /\/(uploads|imports?|deploy)(\/|$)/.test(path) ? "upload" : "management";
  if (path === "/mcp") return "mcp";
  if (path.startsWith("/auth/")) return "auth";
  if (path === "/welcome" || path.startsWith("/docs/")) return "site";
  return "other";
}

function sizeClass(n: number | undefined) {
  if (n === undefined) return "unknown";
  return n === 0
    ? "empty"
    : n < 65536
      ? "small"
      : n < 2097152
        ? "medium"
        : n < 33554432
          ? "large"
          : "xl";
}

export function requestLogger(root: Logger) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const incoming = c.req.header("x-correlation-id") ?? c.req.header("x-request-id");
    const correlationId = incoming && /^[a-zA-Z0-9._-]{1,80}$/.test(incoming) ? incoming : uuidv7();
    const log = root.child({ correlationId });
    c.set("log", log);
    c.set("correlationId", correlationId);
    c.header("X-Correlation-ID", correlationId);

    const { method, path } = c.req;
    if (EXCLUDED_PATHS.has(path)) return next();
    const start = performance.now();
    const timings: Record<string, number> = {};
    let last = start;
    c.set("timing", (stage) => {
      const now = performance.now();
      timings[stage] = Math.round((now - last) * 100) / 100;
      last = now;
    });
    let group: string = c.get("route")?.role === "canvas" ? "asset" : surface(path);
    if (group === "deploy-files" && c.req.query("path") !== undefined) group = "deploy-blob";
    const requested = Number(c.req.header("content-length"));
    const inputSize = sizeClass(
      Number.isSafeInteger(requested) && requested >= 0 ? requested : undefined,
    );
    log.info({ method, group, inputSize }, "request:start");

    // Observe the Node response, never tee or buffer a stream. close fires on
    // both normal and interrupted transfers. A length is trustworthy only on
    // completion. Caddy compression and the browser's network hop are downstream.
    const response = (c.env as HttpBindings | undefined)?.outgoing;
    let bytes: number | undefined;
    let ready: number | undefined;
    response?.once("close", () => {
      const complete = response.writableFinished;
      const end = performance.now();
      const elapsedMs = Math.round(end - start);
      log.info(
        {
          method,
          group,
          inputSize,
          status: response.headersSent ? response.statusCode : undefined,
          complete,
          elapsedMs,
          transferMs: ready === undefined ? undefined : Math.round(end - ready),
          bytes: complete ? bytes : undefined,
          size: sizeClass(bytes),
        },
        "request:transfer",
      );
    });

    await next();

    ready = performance.now();
    const status = c.res.status;
    const length = Number(c.res.headers.get("content-length") ?? undefined);
    bytes =
      method === "HEAD" || status === 304 || status === 204
        ? 0
        : Number.isSafeInteger(length) && length >= 0
          ? length
          : undefined;
    if (c.get("role") === "canvas") group = "asset";
    log.info(
      { method, group, inputSize, status, ...timings, durationMs: Math.round(ready - start) },
      "request:end",
    );
  });
}

export function observeEventLoop(log: Logger) {
  const lag = monitorEventLoopDelay({ resolution: 20 });
  lag.enable();
  const timer = setInterval(() => {
    log.info(
      {
        p95Ms: lag.percentile(95) / 1e6,
        maxMs: lag.max / 1e6,
        rssBytes: process.memoryUsage.rss(),
      },
      "runtime:minute",
    );
    lag.reset();
  }, 60000);
  timer.unref();
  return () => {
    clearInterval(timer);
    lag.disable();
  };
}
