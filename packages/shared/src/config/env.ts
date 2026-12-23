import { z } from "zod";
import { DEFAULT_SKIN, SKIN_NAMES } from "../brand/skins.js";

/**
 * Configuration surface for canvas-drop (BUILD_BRIEF.md §8.1).
 *
 * This module is the ONLY place that reads `process.env`. Every other module
 * takes a typed {@link Config}. The schema validates at boot and fails loud
 * with a precise, multi-field message on any invalid combination (§8.1,
 * §12.5).
 */

// --- small transforms -------------------------------------------------------

/** Comma-separated list → trimmed non-empty string array (default when unset). */
const csv = (def: string[] = []) =>
  z
    .string()
    .optional()
    .transform((s) =>
      s
        ? s
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean)
        : def,
    );

const TRUTHY = ["1", "true", "on", "yes"];
const FALSY = ["0", "false", "off", "no"];

/**
 * The auth modes the instance can run in (§8.1) — the single source of truth for
 * this value. {@link AuthMode} (the inferred union) is the wire contract `/api/me`
 * exposes to the SPA so it can decide whether to offer in-app sign-out. Both the
 * server route and the dashboard client import {@link AuthMode} rather than
 * re-declaring the union.
 */
export const AUTH_MODES = z.enum(["proxy", "oidc", "dev"]);

/** Auth mode the instance runs in (`proxy` | `oidc` | `dev`). */
export type AuthMode = z.infer<typeof AUTH_MODES>;

/**
 * Strict boolean: only the recognized truthy/falsy tokens are accepted. An
 * unrecognized value fails loud rather than silently coercing to a default —
 * honoring the §8.1 fail-loud contract for operator-flippable flags.
 */
const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((s, ctx) => {
      if (s === undefined || s === "") return def;
      const v = s.toLowerCase();
      if (TRUTHY.includes(v)) return true;
      if (FALSY.includes(v)) return false;
      ctx.addIssue({
        code: "custom",
        message: `must be one of ${[...TRUTHY, ...FALSY].join(", ")} (got "${s}")`,
      });
      return z.NEVER;
    });

/** Numeric env var with a default, validated finite. */
const num = (def: number) =>
  z
    .string()
    .optional()
    .transform((s) => (s === undefined || s === "" ? def : Number(s)))
    .refine((n) => Number.isFinite(n), { message: "must be a number" });

/** Positive integer (>= 1). Used for hot-path enforcement limits (rate limits) so
 *  a `0`/negative typo fails LOUD at boot instead of silently 429-ing every request
 *  in that class (§8.1 fail-loud; code review). Use the `enabled` flag to disable. */
const posInt = (def: number) =>
  z
    .string()
    .optional()
    .transform((s) => (s === undefined || s === "" ? def : Number(s)))
    .refine((n) => Number.isInteger(n) && n >= 1, { message: "must be an integer >= 1" });
const nonNegInt = (def: number) =>
  z
    .string()
    .optional()
    .transform((s) => (s === undefined || s === "" ? def : Number(s)))
    .refine((n) => Number.isInteger(n) && n >= 0, { message: "must be an integer >= 0" });

const domainOf = (email: string): string => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

const isLocalhost = (host: string): boolean =>
  host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");

/**
 * Validate a trusted-proxy entry as a sane IPv4 address or CIDR. The trusted-IP
 * gate is the §12.5 anti-impersonation control, so this rejects:
 *   - `0.0.0.0/0` and any `/0` (would trust every source IP — turns the gate off)
 *   - malformed addresses / prefix lengths
 *   - IPv6 (not yet supported by the matcher — fail loud at boot rather than
 *     silently never-matching at runtime; use the JWT trust path for IPv6)
 * Returns an error string, or null when valid.
 */
function validateTrustedProxyEntry(entry: string): string | null {
  if (entry.includes(":")) {
    return `IPv6 trusted-proxy entries are not supported yet ("${entry}"); use the JWT trust path (CANVAS_DROP_AUTH_PROXY_JWT_JWKS_URL) for IPv6 proxies`;
  }
  const [addr, prefix] = entry.split("/");
  const octets = (addr ?? "").split(".");
  if (octets.length !== 4 || octets.some((o) => !/^\d{1,3}$/.test(o) || Number(o) > 255)) {
    return `invalid IPv4 address in trusted-proxy entry "${entry}"`;
  }
  if (prefix !== undefined) {
    const bits = Number(prefix);
    if (!Number.isInteger(bits) || bits < 1 || bits > 32) {
      return `trusted-proxy CIDR "${entry}" must use a prefix length between /1 and /32 (/0 would trust every source IP)`;
    }
  }
  return null;
}

// --- raw schema (keys are the real env var names, so error paths name the
//     exact variable to fix) -------------------------------------------------

// These URLs are copied to dashboards, generated links and agent clients.
// Check only the public origins, never internal service/database URLs.
const publicEndpoint = z.url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password;
}, "public URLs must not contain credentials");

const rawSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).optional().default("development"),

    // Core
    CANVAS_DROP_URL_MODE: z.enum(["path", "subdomain"]).optional().default("path"),
    CANVAS_DROP_BASE_URL: publicEndpoint.optional().default("http://localhost:3000"),
    // Where the programmatic Deploy API (`/v1/canvases/*`) is reachable by agents.
    // Defaults to BASE_URL — set it only when the API is fronted on a different
    // host than the dashboard/canvases (e.g. subdomain mode where canvases live at
    // `{slug}.example.com` but the API is routed at `api.example.com`). The MCP tools
    // advertise endpoints built from this so agents never have to guess the host.
    CANVAS_DROP_API_BASE_URL: publicEndpoint.optional(),
    // Listen address. Loopback by default so the app is reachable only through the
    // reverse proxy on the same host; set `0.0.0.0` (or `::`) when the proxy lives
    // elsewhere, e.g. in another container (the Docker image presets `0.0.0.0`).
    CANVAS_DROP_HOST: z.string().trim().min(1).optional().default("127.0.0.1"),
    CANVAS_DROP_PORT: num(3000),
    CANVAS_DROP_SESSION_SECRET: z.string().optional(),
    CANVAS_DROP_ADMIN_EMAILS: csv(),
    CANVAS_DROP_REALTIME: z.enum(["on", "off"]).optional().default("on"),
    // Instance-wide design skin (the expression layer — accent, display type, radii).
    // An explicit environment setting or admin override wins over the fallback.
    CANVAS_DROP_DESIGN_SKIN: z.enum(SKIN_NAMES).optional().default(DEFAULT_SKIN),
    // Remote MCP server + its OAuth authorization endpoints (the connect-once agent
    // control plane). Default on; an operator disables it to drop the surface entirely
    // (the routes are not mounted, not merely 403'd).
    CANVAS_DROP_MCP: z.enum(["on", "off"]).optional().default("on"),
    // Canvas screenshot pipeline (plan 004). OFF by default — turning it on makes the
    // server launch a headless Chromium worker (a real runtime dependency + memory
    // cost on the single VPS), so it is opt-in. Tuning values bound the worker's
    // memory/retry behavior; see docs/plans/2026-06-16-004-feat-canvas-screenshots-plan.md.
    CANVAS_DROP_SCREENSHOTS: z.enum(["on", "off"]).optional().default("off"),
    CANVAS_DROP_SCREENSHOTS_SANDBOX: z.enum(["on", "off"]).default("off"),
    CANVAS_DROP_SCREENSHOTS_CONCURRENCY: posInt(1),
    CANVAS_DROP_SCREENSHOTS_TIMEOUT_MS: posInt(20_000),
    CANVAS_DROP_SCREENSHOTS_RECYCLE_EVERY: posInt(50),
    CANVAS_DROP_SCREENSHOTS_LEASE_MS: posInt(120_000),
    CANVAS_DROP_SCREENSHOTS_MAX_ATTEMPTS: posInt(3),
    CANVAS_DROP_SCREENSHOTS_FAILED_TTL_MS: posInt(86_400_000),
    CANVAS_DROP_SCREENSHOTS_TOKEN_TTL_MS: posInt(60_000),
    CANVAS_DROP_ALLOW_MULTI_USER_PATH_MODE: bool(false),
    // Where the built dashboard SPA lives. Defaults (in serveSpa) to a path
    // resolved from the server module; override for non-standard layouts.
    CANVAS_DROP_DASHBOARD_DIST: z.string().optional(),

    // Rate limiting (§12.3, M7). Per-class req/min enforcement constants on the
    // hot path; read at boot from env only (not yet runtime-editable via the admin
    // UI — a deliberate follow-up; the admin config marks these fields read-only).
    CANVAS_DROP_RATELIMIT_ENABLED: bool(true),
    CANVAS_DROP_RATELIMIT_CANVAS_API_PER_MIN: posInt(120),
    CANVAS_DROP_RATELIMIT_AI_PER_MIN: posInt(10),
    CANVAS_DROP_RATELIMIT_DEPLOY_PER_MIN: posInt(10),
    CANVAS_DROP_RATELIMIT_MANAGEMENT_PER_MIN: posInt(120),
    CANVAS_DROP_RATELIMIT_PREVIEW_PER_MIN: posInt(1200),
    CANVAS_DROP_RATELIMIT_LOGIN_PER_MIN: posInt(10),
    CANVAS_DROP_RATELIMIT_PASSWORD_GATE_PER_MIN: posInt(5),

    // Deploy size limits (§6.1.18). Every deploy path (ZIP/folder/paste upload, the
    // staged upload channel, the draft editor, MCP) enforces the same three numbers,
    // and the dashboard reads them from /api/me. Whole-archive bodies are buffered in
    // memory, so size the canvas cap to the host's RAM.
    CANVAS_DROP_MAX_CANVAS_BYTES: posInt(100 * 1024 * 1024),
    CANVAS_DROP_MAX_FILE_BYTES: posInt(25 * 1024 * 1024),
    CANVAS_DROP_MAX_RESUMABLE_FILE_BYTES: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.coerce.number().int().positive().optional(),
    ),
    CANVAS_DROP_MAX_FILES: posInt(2000),

    // Serving / CDN. How long (seconds) a SHARED cache (a CDN/proxy in front) may hold
    // a *publicly* reachable canvas's HTML — the `public_link`, no-password rung, the
    // only rung an anonymous request can reach. Emitted as `s-maxage`; the browser
    // still revalidates every load (instant access changes for the viewer). This same
    // window is exactly how long a canvas can stay visible at the edge after its owner
    // restricts access, so it doubles as the staleness figure in the downgrade warning.
    // 0 disables shared caching (HTML stays `no-cache`); auth-gated rungs are NEVER
    // shared-cacheable regardless of this value.
    CANVAS_DROP_PUBLIC_EDGE_CACHE_TTL: nonNegInt(300),

    // Database
    CANVAS_DROP_DB: z.enum(["sqlite", "postgres"]).optional().default("sqlite"),
    CANVAS_DROP_SQLITE_PATH: z.string().optional().default("./data/canvasdrop.db"),
    CANVAS_DROP_DATABASE_URL: z.string().optional(),

    // Storage
    CANVAS_DROP_STORAGE: z.enum(["local", "s3"]).optional().default("local"),
    CANVAS_DROP_STORAGE_PATH: z.string().optional().default("./data/storage"),
    CANVAS_DROP_S3_ENDPOINT: z.string().optional(),
    CANVAS_DROP_S3_BUCKET: z.string().optional(),
    CANVAS_DROP_S3_REGION: z.string().optional(),
    CANVAS_DROP_S3_ACCESS_KEY: z.string().optional(),
    CANVAS_DROP_S3_SECRET_KEY: z.string().optional(),
    CANVAS_DROP_S3_FORCE_PATH_STYLE: bool(true),

    // Auth
    // Tooling-only siblings that are NOT config (each read by exactly one script, never by
    // the server): CANVAS_DROP_DEV_SEED=0 skips the sample canvases on `pnpm dev`
    // (scripts/dev.mjs); CANVAS_DROP_DASHBOARD_PORT is the Vite dev-server port
    // (apps/dashboard/vite.config.ts); CANVAS_DROP_DASHBOARD_URL is the base the
    // Playwright capture scripts shoot (scripts/screenshots.mjs, scripts/skins-shot.mjs);
    // the CANVAS_DROP_TEST_* family drives the test runner (run isolation, the real
    // Postgres / S3 smoke tests, the opt-in capture test). Named here so the docs
    // integrity test recognises them; add a new one here when you document it.
    CANVAS_DROP_AUTH_MODE: AUTH_MODES.optional().default("dev"),
    CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: csv(),
    // Tenancy (plan 002 U2). Naming an org turns on the member boundary: `whole_org`
    // canvases become visible only to members (verified email domain ∈ ORG_DOMAINS).
    // Unset = tenancy inert (whole_org stays "any signed-in user", legacy behavior).
    // Domains default to the allowed-email domains (the common single-org case).
    CANVAS_DROP_ORG_NAME: z.string().optional(),
    CANVAS_DROP_ORG_DOMAINS: csv(),
    CANVAS_DROP_AUTH_PROXY_EMAIL_HEADER: z.string().optional().default("X-Auth-Request-Email"),
    CANVAS_DROP_AUTH_PROXY_NAME_HEADER: z
      .string()
      .optional()
      .default("X-Auth-Request-Preferred-Username"),
    CANVAS_DROP_AUTH_PROXY_JWT_HEADER: z.string().optional().default("Cf-Access-Jwt-Assertion"),
    CANVAS_DROP_AUTH_PROXY_JWT_JWKS_URL: z.url().optional(),
    CANVAS_DROP_AUTH_PROXY_JWT_ISSUER: z.string().optional(),
    CANVAS_DROP_AUTH_PROXY_JWT_AUDIENCE: z.string().optional(),
    CANVAS_DROP_TRUSTED_PROXY_IPS: csv(),
    // The header carrying the real end-client IP when a CDN/load balancer sits in
    // front (e.g. `True-Client-IP`, `CF-Connecting-IP`, `Fly-Client-IP`). Read ONLY
    // when the socket peer is a configured trusted proxy (§12.5); otherwise ignored.
    // Org-agnostic: name your CDN's header here rather than hardcoding a vendor. When
    // unset, the real client falls back to the rightmost-untrusted X-Forwarded-For hop.
    CANVAS_DROP_CLIENT_IP_HEADER: z.string().optional(),
    CANVAS_DROP_OIDC_ISSUER: z.url().optional(),
    CANVAS_DROP_OIDC_CLIENT_ID: z.string().optional(),
    CANVAS_DROP_OIDC_CLIENT_SECRET: z.string().optional(),
    CANVAS_DROP_DEV_USER_EMAIL: z.email().optional().default("dev@example.com"),
    CANVAS_DROP_DEV_USER_NAME: z.string().optional().default("Dev User"),

    // AI (primitive ships in M9, plan 009; the config surface predated it).
    CANVAS_DROP_AI_PROVIDER: z.string().optional().default("anthropic"),
    CANVAS_DROP_AI_API_KEY: z.string().optional(),
    CANVAS_DROP_AI_BASE_URL: z.url().optional(),
    CANVAS_DROP_AI_MODELS: csv(["claude-haiku-4-5", "claude-sonnet-4-6", "claude-opus-4-8"]),
    CANVAS_DROP_AI_USER_DAILY_USD: num(5),
    CANVAS_DROP_AI_CANVAS_MONTHLY_USD: num(50),

    // Admin-granted outbound Connections primitive. The encryption key is optional
    // at boot so existing static-only installations keep working; creating or using
    // protected headers validates it as a base64-encoded 32-byte key in SecretCipher.
    CANVAS_DROP_CONNECTIONS_ENCRYPTION_KEY: z.string().optional(),
    CANVAS_DROP_CONNECTIONS_MAX_URL_BYTES: posInt(8 * 1024),
    CANVAS_DROP_CONNECTIONS_MAX_BODY_BYTES: posInt(256 * 1024),
    CANVAS_DROP_CONNECTIONS_MAX_RESPONSE_BYTES: posInt(2 * 1024 * 1024),
    CANVAS_DROP_CONNECTIONS_TIMEOUT_MS: posInt(10_000),
    CANVAS_DROP_CONNECTIONS_MAX_REDIRECTS: nonNegInt(3),
    CANVAS_DROP_CONNECTIONS_CANVAS_CONCURRENCY: posInt(5),
    CANVAS_DROP_CONNECTIONS_INSTANCE_CONCURRENCY: posInt(50),
    CANVAS_DROP_CONNECTIONS_ACTOR_PER_MIN: posInt(60),
    CANVAS_DROP_CONNECTIONS_PROFILE_PER_MIN: posInt(600),
    CANVAS_DROP_CONNECTIONS_MAX_CALLER_HEADERS: posInt(32),
    CANVAS_DROP_CONNECTIONS_MAX_CALLER_HEADER_BYTES: posInt(16 * 1024),

    // Authoring capability (plan 2026-07-04): a signed-in viewer creates a new canvas
    // from a backend-enabled canvas's page, as themselves. Instance-wide opt-in
    // (default OFF — higher-privilege than the other primitives), plus per-viewer
    // quota (daily + all-time total) and a share policy (which access rungs may be
    // requested, and whether/how long an expiry is required). All DB-overridable via
    // the admin settings service, resolved per request.
    CANVAS_DROP_AUTHORING: z.enum(["on", "off"]).optional().default("off"),
    CANVAS_DROP_AUTHORING_USER_DAILY_MAX: num(20),
    CANVAS_DROP_AUTHORING_USER_TOTAL_MAX: num(200),
    // Allowed access rungs a `publish` may request (DB AccessRung values). The SDK's
    // `access: "password"` maps to the `public_link` rung + a password, so allowing
    // `public_link` covers both. Operators widen/narrow this set.
    CANVAS_DROP_AUTHORING_ALLOWED_RUNGS: csv([
      "private",
      "specific_people",
      "whole_org",
      "public_link",
    ]),
    // Max share-expiry in days (0 = no cap); and whether an expiry is required.
    CANVAS_DROP_AUTHORING_MAX_EXPIRY_DAYS: num(0),
    CANVAS_DROP_AUTHORING_REQUIRE_EXPIRY: bool(false),

    // Email (auth-delegated access invites). Driver-behind-interface like DB/storage,
    // so new providers are a config change. `log` (default) writes the message +
    // sign-in invitation to the logger — zero-setup for dev; `smtp` sends via any SMTP server;
    // `mailgun` sends via the Mailgun HTTP API; `noop` discards. Provider secrets
    // are env-only (never DB-overridable) since invite emails are auth credentials.
    CANVAS_DROP_EMAIL_DRIVER: z.enum(["log", "smtp", "mailgun", "noop"]).optional().default("log"),
    CANVAS_DROP_EMAIL_FROM: z.string().optional(),
    // SMTP (driver=smtp).
    CANVAS_DROP_SMTP_HOST: z.string().optional(),
    CANVAS_DROP_SMTP_PORT: num(587),
    CANVAS_DROP_SMTP_USER: z.string().optional(),
    CANVAS_DROP_SMTP_PASS: z.string().optional(),
    // true = implicit TLS (port 465); false = STARTTLS (port 587, the default).
    CANVAS_DROP_SMTP_SECURE: bool(false),
    // Mailgun (driver=mailgun).
    CANVAS_DROP_MAILGUN_API_KEY: z.string().optional(),
    CANVAS_DROP_MAILGUN_DOMAIN: z.string().optional(),
    CANVAS_DROP_MAILGUN_BASE_URL: z.url().optional().default("https://api.mailgun.net"),

    // Logging
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace"])
      .optional()
      .default("info"),
    LOG_FORMAT: z.enum(["json", "pretty"]).optional(),

    // Error tracking (optional, off unless configured)
    CANVAS_DROP_SENTRY_DSN: z.string().optional(),
  })
  .superRefine((r, ctx) => {
    const devMode = r.CANVAS_DROP_AUTH_MODE === "dev";
    const isProd = r.NODE_ENV === "production";

    // dev auth auto-logs-in a fake admin with zero credentials — it must never
    // run in production, where it would authenticate every anonymous request as
    // the bootstrap admin. `dev` is the schema default, so this guard is the
    // backstop against a prod deploy that forgot to set CANVAS_DROP_AUTH_MODE.
    if (devMode && isProd) {
      ctx.addIssue({
        code: "custom",
        path: ["CANVAS_DROP_AUTH_MODE"],
        message:
          "dev auth mode auto-logs-in a fake admin and must not run in production; set CANVAS_DROP_AUTH_MODE=proxy or oidc",
      });
    }

    // subdomain mode requires a real (non-localhost) base URL
    if (r.CANVAS_DROP_URL_MODE === "subdomain") {
      const host = new URL(r.CANVAS_DROP_BASE_URL).hostname;
      if (isLocalhost(host)) {
        ctx.addIssue({
          code: "custom",
          path: ["CANVAS_DROP_BASE_URL"],
          message:
            "subdomain mode requires a non-localhost base URL (e.g. https://canvases.example.com)",
        });
      }
    }

    // session secret strength: required outside dev, and always in production
    if (!devMode || isProd) {
      const secret = r.CANVAS_DROP_SESSION_SECRET;
      if (!secret || secret.length < 32) {
        ctx.addIssue({
          code: "custom",
          path: ["CANVAS_DROP_SESSION_SECRET"],
          message:
            "a session secret of at least 32 characters is required outside dev mode (and always in production)",
        });
      }
    }

    // database
    if (r.CANVAS_DROP_DB === "postgres" && !r.CANVAS_DROP_DATABASE_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["CANVAS_DROP_DATABASE_URL"],
        message: "CANVAS_DROP_DATABASE_URL is required when CANVAS_DROP_DB=postgres",
      });
    }

    // storage
    if (r.CANVAS_DROP_STORAGE === "s3") {
      for (const key of [
        "CANVAS_DROP_S3_BUCKET",
        "CANVAS_DROP_S3_REGION",
        "CANVAS_DROP_S3_ACCESS_KEY",
        "CANVAS_DROP_S3_SECRET_KEY",
      ] as const) {
        if (!r[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required when CANVAS_DROP_STORAGE=s3`,
          });
        }
      }
    }

    // Trusted-proxy IPs gate header-asserted identity (§12.5). Validate every
    // entry in any mode they're set: reject /0, malformed v4, and unsupported
    // v6 — a bad entry here silently disables the anti-impersonation control.
    for (const entry of r.CANVAS_DROP_TRUSTED_PROXY_IPS) {
      const err = validateTrustedProxyEntry(entry);
      if (err) {
        ctx.addIssue({ code: "custom", path: ["CANVAS_DROP_TRUSTED_PROXY_IPS"], message: err });
      }
    }

    // auth: proxy mode (§12.5 — invariant #1 lives or dies here)
    if (r.CANVAS_DROP_AUTH_MODE === "proxy") {
      const hasJwks = !!r.CANVAS_DROP_AUTH_PROXY_JWT_JWKS_URL;
      const hasTrustedIps = r.CANVAS_DROP_TRUSTED_PROXY_IPS.length > 0;
      if (!hasJwks && !hasTrustedIps) {
        ctx.addIssue({
          code: "custom",
          path: ["CANVAS_DROP_AUTH_PROXY_JWT_JWKS_URL"],
          message:
            "proxy auth requires either CANVAS_DROP_AUTH_PROXY_JWT_JWKS_URL (verify the proxy's signed identity JWT) or CANVAS_DROP_TRUSTED_PROXY_IPS (trust identity headers only from these hops) — see BUILD_BRIEF.md §12.5",
        });
      }
      if (hasJwks && !r.CANVAS_DROP_AUTH_PROXY_JWT_AUDIENCE) {
        ctx.addIssue({
          code: "custom",
          path: ["CANVAS_DROP_AUTH_PROXY_JWT_AUDIENCE"],
          message:
            "CANVAS_DROP_AUTH_PROXY_JWT_AUDIENCE is required when verifying a signed identity JWT",
        });
      }
      if (hasJwks && !r.CANVAS_DROP_AUTH_PROXY_JWT_ISSUER) {
        ctx.addIssue({
          code: "custom",
          path: ["CANVAS_DROP_AUTH_PROXY_JWT_ISSUER"],
          message:
            "CANVAS_DROP_AUTH_PROXY_JWT_ISSUER is required when verifying a signed identity JWT",
        });
      }
    }

    // auth: oidc mode
    if (r.CANVAS_DROP_AUTH_MODE === "oidc") {
      for (const key of [
        "CANVAS_DROP_OIDC_ISSUER",
        "CANVAS_DROP_OIDC_CLIENT_ID",
        "CANVAS_DROP_OIDC_CLIENT_SECRET",
      ] as const) {
        if (!r[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required when CANVAS_DROP_AUTH_MODE=oidc`,
          });
        }
      }
    }

    // A single file can never be larger than the whole canvas it belongs to.
    const resumable = r.CANVAS_DROP_MAX_RESUMABLE_FILE_BYTES;
    if (
      resumable !== undefined &&
      (resumable < r.CANVAS_DROP_MAX_FILE_BYTES || resumable > r.CANVAS_DROP_MAX_CANVAS_BYTES)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["CANVAS_DROP_MAX_RESUMABLE_FILE_BYTES"],
        message: "must be between the single-request file limit and the total canvas limit",
      });
    }
    // Draft promotion and cloning use single-object S3 CopyObject.
    if (r.CANVAS_DROP_STORAGE === "s3" && resumable !== undefined && resumable > 5 * 1024 ** 3)
      ctx.addIssue({
        code: "custom",
        path: ["CANVAS_DROP_MAX_RESUMABLE_FILE_BYTES"],
        message: "must not exceed 5 GiB with S3 storage",
      });
    if (r.CANVAS_DROP_MAX_FILE_BYTES > r.CANVAS_DROP_MAX_CANVAS_BYTES) {
      ctx.addIssue({
        code: "custom",
        path: ["CANVAS_DROP_MAX_FILE_BYTES"],
        message: "must not exceed CANVAS_DROP_MAX_CANVAS_BYTES",
      });
    }

    // allowed email domains are mandatory once real auth is in play
    if (!devMode && r.CANVAS_DROP_ALLOWED_EMAIL_DOMAINS.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["CANVAS_DROP_ALLOWED_EMAIL_DOMAINS"],
        message:
          "at least one allowed email domain is required in proxy/oidc mode (the app enforces it on every request)",
      });
    }

    // multi-user path mode: real auth + path mode means several real users share
    // one origin — reduced isolation must be opted into explicitly (§12.2).
    if (
      r.CANVAS_DROP_URL_MODE === "path" &&
      !devMode &&
      !r.CANVAS_DROP_ALLOW_MULTI_USER_PATH_MODE
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["CANVAS_DROP_ALLOW_MULTI_USER_PATH_MODE"],
        message:
          "path mode with proxy/oidc auth is multi-user and has reduced browser isolation; set CANVAS_DROP_ALLOW_MULTI_USER_PATH_MODE=true to accept the risk, or use subdomain mode (BUILD_BRIEF.md §12.2)",
      });
    }
  })
  .transform((r) => {
    const devMode = r.CANVAS_DROP_AUTH_MODE === "dev";

    const allowedEmailDomains =
      r.CANVAS_DROP_ALLOWED_EMAIL_DOMAINS.length > 0
        ? r.CANVAS_DROP_ALLOWED_EMAIL_DOMAINS.map((d) => d.toLowerCase())
        : devMode
          ? [domainOf(r.CANVAS_DROP_DEV_USER_EMAIL)]
          : [];

    const adminEmails =
      r.CANVAS_DROP_ADMIN_EMAILS.length > 0
        ? r.CANVAS_DROP_ADMIN_EMAILS.map((e) => e.toLowerCase())
        : devMode
          ? [r.CANVAS_DROP_DEV_USER_EMAIL.toLowerCase()]
          : [];

    const logFormat = r.LOG_FORMAT ?? (r.NODE_ENV === "production" ? "json" : "pretty");

    return {
      nodeEnv: r.NODE_ENV,
      isProduction: r.NODE_ENV === "production",
      urlMode: r.CANVAS_DROP_URL_MODE,
      baseUrl: r.CANVAS_DROP_BASE_URL,
      // Instance-wide design skin (expression layer). Admin-overridable at runtime.
      designSkin: r.CANVAS_DROP_DESIGN_SKIN,
      // Falls back to baseUrl when no dedicated API host is configured.
      apiBaseUrl: r.CANVAS_DROP_API_BASE_URL ?? r.CANVAS_DROP_BASE_URL,
      host: r.CANVAS_DROP_HOST,
      port: r.CANVAS_DROP_PORT,
      sessionSecret: r.CANVAS_DROP_SESSION_SECRET ?? "dev-insecure-session-secret",
      adminEmails,
      // Tenancy (plan 002 U2/KTD4). The single org materialized at boot; `name`
      // undefined = inert. Domains are normalized + the boot guards run in the orgs
      // repository / boot step (fail-loud there), not here — config just carries the
      // raw selection (default = the allowed-email domains, lowercased).
      org: {
        name: r.CANVAS_DROP_ORG_NAME?.trim() || undefined,
        domains:
          r.CANVAS_DROP_ORG_DOMAINS.length > 0
            ? r.CANVAS_DROP_ORG_DOMAINS.map((d) => d.toLowerCase())
            : allowedEmailDomains,
      },
      realtimeEnabled: r.CANVAS_DROP_REALTIME === "on",
      mcp: { enabled: r.CANVAS_DROP_MCP === "on" },
      screenshots: {
        // ENV layer = AVAILABILITY only (Chromium present / master enable). Whether the
        // feature actually runs is `available AND adminEnabled` — see
        // adminSettingsService.effectiveScreenshotsEnabled (plan 004 / U12). Default off.
        available: r.CANVAS_DROP_SCREENSHOTS === "on",
        chromiumSandbox: r.CANVAS_DROP_SCREENSHOTS_SANDBOX === "on",
        concurrency: r.CANVAS_DROP_SCREENSHOTS_CONCURRENCY,
        timeoutMs: r.CANVAS_DROP_SCREENSHOTS_TIMEOUT_MS,
        recycleEvery: r.CANVAS_DROP_SCREENSHOTS_RECYCLE_EVERY,
        leaseMs: r.CANVAS_DROP_SCREENSHOTS_LEASE_MS,
        maxAttempts: r.CANVAS_DROP_SCREENSHOTS_MAX_ATTEMPTS,
        failedTtlMs: r.CANVAS_DROP_SCREENSHOTS_FAILED_TTL_MS,
        tokenTtlMs: r.CANVAS_DROP_SCREENSHOTS_TOKEN_TTL_MS,
      },
      allowMultiUserPathMode: r.CANVAS_DROP_ALLOW_MULTI_USER_PATH_MODE,
      dashboardDist: r.CANVAS_DROP_DASHBOARD_DIST,

      rateLimit: {
        enabled: r.CANVAS_DROP_RATELIMIT_ENABLED,
        canvasApiPerMin: r.CANVAS_DROP_RATELIMIT_CANVAS_API_PER_MIN,
        aiPerMin: r.CANVAS_DROP_RATELIMIT_AI_PER_MIN,
        deployPerMin: r.CANVAS_DROP_RATELIMIT_DEPLOY_PER_MIN,
        managementPerMin: r.CANVAS_DROP_RATELIMIT_MANAGEMENT_PER_MIN,
        previewPerMin: r.CANVAS_DROP_RATELIMIT_PREVIEW_PER_MIN,
        loginPerMin: r.CANVAS_DROP_RATELIMIT_LOGIN_PER_MIN,
        passwordGatePerMin: r.CANVAS_DROP_RATELIMIT_PASSWORD_GATE_PER_MIN,
      },

      deployLimits: {
        maxCanvasBytes: r.CANVAS_DROP_MAX_CANVAS_BYTES,
        maxFileBytes: r.CANVAS_DROP_MAX_FILE_BYTES,
        ...(r.CANVAS_DROP_MAX_RESUMABLE_FILE_BYTES !== undefined
          ? { maxResumableFileBytes: r.CANVAS_DROP_MAX_RESUMABLE_FILE_BYTES }
          : {}),
        maxFiles: r.CANVAS_DROP_MAX_FILES,
      },

      serving: {
        // Seconds a shared/CDN cache may hold a public canvas's HTML; 0 = off.
        publicEdgeCacheTtlSec: r.CANVAS_DROP_PUBLIC_EDGE_CACHE_TTL,
      },

      db:
        r.CANVAS_DROP_DB === "postgres"
          ? ({ driver: "postgres", url: r.CANVAS_DROP_DATABASE_URL as string } as const)
          : ({ driver: "sqlite", path: r.CANVAS_DROP_SQLITE_PATH } as const),

      storage:
        r.CANVAS_DROP_STORAGE === "s3"
          ? ({
              driver: "s3",
              endpoint: r.CANVAS_DROP_S3_ENDPOINT,
              bucket: r.CANVAS_DROP_S3_BUCKET as string,
              region: r.CANVAS_DROP_S3_REGION as string,
              accessKey: r.CANVAS_DROP_S3_ACCESS_KEY as string,
              secretKey: r.CANVAS_DROP_S3_SECRET_KEY as string,
              forcePathStyle: r.CANVAS_DROP_S3_FORCE_PATH_STYLE,
            } as const)
          : ({ driver: "local", path: r.CANVAS_DROP_STORAGE_PATH } as const),

      auth: {
        mode: r.CANVAS_DROP_AUTH_MODE,
        allowedEmailDomains,
        proxy: {
          emailHeader: r.CANVAS_DROP_AUTH_PROXY_EMAIL_HEADER,
          nameHeader: r.CANVAS_DROP_AUTH_PROXY_NAME_HEADER,
          jwtHeader: r.CANVAS_DROP_AUTH_PROXY_JWT_HEADER,
          jwksUrl: r.CANVAS_DROP_AUTH_PROXY_JWT_JWKS_URL,
          jwtIssuer: r.CANVAS_DROP_AUTH_PROXY_JWT_ISSUER,
          jwtAudience: r.CANVAS_DROP_AUTH_PROXY_JWT_AUDIENCE,
          trustedProxyIps: r.CANVAS_DROP_TRUSTED_PROXY_IPS,
          // Normalize to a lowercase header name (HTTP headers are case-insensitive)
          // or undefined when unset/blank, so the resolver can do a plain lookup.
          clientIpHeader: r.CANVAS_DROP_CLIENT_IP_HEADER?.trim()
            ? r.CANVAS_DROP_CLIENT_IP_HEADER.trim().toLowerCase()
            : undefined,
        },
        oidc: {
          issuer: r.CANVAS_DROP_OIDC_ISSUER,
          clientId: r.CANVAS_DROP_OIDC_CLIENT_ID,
          clientSecret: r.CANVAS_DROP_OIDC_CLIENT_SECRET,
        },
        dev: {
          email: r.CANVAS_DROP_DEV_USER_EMAIL,
          name: r.CANVAS_DROP_DEV_USER_NAME,
        },
      },

      ai: {
        provider: r.CANVAS_DROP_AI_PROVIDER,
        // Coerce an empty/whitespace key to undefined so AI is treated as
        // unconfigured (CANVAS_DROP_AI_API_KEY= must NOT enable the capability —
        // otherwise every call 401s upstream). `aiEnabled` keys off undefined.
        apiKey: r.CANVAS_DROP_AI_API_KEY?.trim() ? r.CANVAS_DROP_AI_API_KEY.trim() : undefined,
        baseUrl: r.CANVAS_DROP_AI_BASE_URL,
        models: r.CANVAS_DROP_AI_MODELS,
        userDailyUsd: r.CANVAS_DROP_AI_USER_DAILY_USD,
        canvasMonthlyUsd: r.CANVAS_DROP_AI_CANVAS_MONTHLY_USD,
      },

      connections: {
        encryptionKey: r.CANVAS_DROP_CONNECTIONS_ENCRYPTION_KEY?.trim() || undefined,
        maxUrlBytes: r.CANVAS_DROP_CONNECTIONS_MAX_URL_BYTES,
        maxBodyBytes: r.CANVAS_DROP_CONNECTIONS_MAX_BODY_BYTES,
        maxResponseBytes: r.CANVAS_DROP_CONNECTIONS_MAX_RESPONSE_BYTES,
        timeoutMs: r.CANVAS_DROP_CONNECTIONS_TIMEOUT_MS,
        maxRedirects: r.CANVAS_DROP_CONNECTIONS_MAX_REDIRECTS,
        canvasConcurrency: r.CANVAS_DROP_CONNECTIONS_CANVAS_CONCURRENCY,
        instanceConcurrency: r.CANVAS_DROP_CONNECTIONS_INSTANCE_CONCURRENCY,
        actorPerMin: r.CANVAS_DROP_CONNECTIONS_ACTOR_PER_MIN,
        profilePerMin: r.CANVAS_DROP_CONNECTIONS_PROFILE_PER_MIN,
        maxCallerHeaders: r.CANVAS_DROP_CONNECTIONS_MAX_CALLER_HEADERS,
        maxCallerHeaderBytes: r.CANVAS_DROP_CONNECTIONS_MAX_CALLER_HEADER_BYTES,
      },

      authoring: {
        enabled: r.CANVAS_DROP_AUTHORING === "on",
        userDailyMax: r.CANVAS_DROP_AUTHORING_USER_DAILY_MAX,
        userTotalMax: r.CANVAS_DROP_AUTHORING_USER_TOTAL_MAX,
        allowedRungs: r.CANVAS_DROP_AUTHORING_ALLOWED_RUNGS,
        maxExpiryDays: r.CANVAS_DROP_AUTHORING_MAX_EXPIRY_DAYS,
        requireExpiry: r.CANVAS_DROP_AUTHORING_REQUIRE_EXPIRY,
      },

      email: {
        driver: r.CANVAS_DROP_EMAIL_DRIVER,
        // Sender; defaults to a no-reply at the Mailgun domain when one is set, else
        // a generic local address (the `log`/`noop` drivers don't send anyway).
        from:
          r.CANVAS_DROP_EMAIL_FROM ??
          (r.CANVAS_DROP_MAILGUN_DOMAIN
            ? `no-reply@${r.CANVAS_DROP_MAILGUN_DOMAIN}`
            : "no-reply@localhost"),
        smtp: {
          host: r.CANVAS_DROP_SMTP_HOST?.trim() || undefined,
          port: r.CANVAS_DROP_SMTP_PORT,
          user: r.CANVAS_DROP_SMTP_USER?.trim() || undefined,
          pass: r.CANVAS_DROP_SMTP_PASS || undefined,
          secure: r.CANVAS_DROP_SMTP_SECURE,
        },
        mailgun: {
          apiKey: r.CANVAS_DROP_MAILGUN_API_KEY?.trim() || undefined,
          domain: r.CANVAS_DROP_MAILGUN_DOMAIN?.trim() || undefined,
          baseUrl: r.CANVAS_DROP_MAILGUN_BASE_URL,
        },
      },

      log: {
        level: r.LOG_LEVEL,
        format: logFormat,
      },

      sentryDsn: r.CANVAS_DROP_SENTRY_DSN,
    };
  });

/** Fully validated, typed configuration. */
export type Config = z.infer<typeof rawSchema>;

/** Thrown when the environment fails validation. Message lists every problem. */
export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(
      `Invalid canvas-drop configuration:\n${problems.map((p) => `  - ${p}`).join("\n")}\n\nFix the variables above (see .env.example) and restart.`,
    );
    this.name = "ConfigError";
  }
}

/**
 * Parse and validate configuration from the environment.
 *
 * @throws {ConfigError} with a precise, multi-field message on any invalid
 *   combination — the boot entrypoint catches this and exits non-zero.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = rawSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const where = issue.path.length > 0 ? issue.path.join(".") : "(config)";
      return `${where}: ${issue.message}`;
    });
    throw new ConfigError(problems);
  }
  return result.data;
}

/**
 * The set of config env vars that were explicitly provided (non-empty) in the
 * environment. The admin Configuration view uses this to attribute each
 * setting's source — *Environment* (present here) vs *Default* (not). This is the
 * ONLY other reader of `process.env`, and it lives in the config module by design
 * (§8.1 — config is the single env reader); callers pass the result in as data.
 */
export function presentEnvVars(env: Record<string, string | undefined> = process.env): Set<string> {
  const present = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    if (value == null || value.trim() === "") continue;
    if (
      key.startsWith("CANVAS_DROP_") ||
      key === "NODE_ENV" ||
      key === "LOG_LEVEL" ||
      key === "LOG_FORMAT"
    ) {
      present.add(key);
    }
  }
  return present;
}
