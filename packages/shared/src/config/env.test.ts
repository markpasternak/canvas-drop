import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./env.js";

/** Build a minimal env that boots in dev (the zero-config localhost default). */
const devEnv = (overrides: Record<string, string | undefined> = {}) => ({
  CANVAS_DROP_AUTH_MODE: "dev",
  ...overrides,
});

describe("loadConfig", () => {
  it("defaults an empty env to path + sqlite + local + dev", () => {
    const config = loadConfig({});
    expect(config.urlMode).toBe("path");
    expect(config.db.driver).toBe("sqlite");
    expect(config.storage.driver).toBe("local");
    expect(config.auth.mode).toBe("dev");
    expect(config.log.format).toBe("pretty"); // non-production default
    expect(config.authoring.allowedRungs).toEqual([
      "private",
      "specific_people",
      "whole_org",
      "public_link",
    ]);
  });

  it("requires an explicit, valid Chromium sandbox setting independent of capture availability", () => {
    expect(loadConfig(devEnv()).screenshots.chromiumSandbox).toBe(false);
    expect(loadConfig(devEnv({ CANVAS_DROP_SCREENSHOTS_SANDBOX: "on" })).screenshots).toMatchObject(
      { available: false, chromiumSandbox: true },
    );
    expect(() => loadConfig(devEnv({ CANVAS_DROP_SCREENSHOTS_SANDBOX: "enabled" }))).toThrow(
      ConfigError,
    );
  });

  it("tenancy: org is inert by default (no name) and domains default to allowed-email domains", () => {
    // No CANVAS_DROP_ORG_NAME → tenancy inert.
    expect(loadConfig({}).org.name).toBeUndefined();

    // Naming an org turns it on; domains default to the allowed-email domains, lowercased.
    const def = loadConfig(
      devEnv({
        CANVAS_DROP_ORG_NAME: "Acme",
        CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "Acme.com, Eng.Acme.com",
      }),
    );
    expect(def.org.name).toBe("Acme");
    expect(def.org.domains).toEqual(["acme.com", "eng.acme.com"]);
  });

  it("tenancy: CANVAS_DROP_ORG_DOMAINS overrides the allowed-email default", () => {
    const cfg = loadConfig(
      devEnv({
        CANVAS_DROP_ORG_NAME: "Acme",
        CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "acme.com",
        CANVAS_DROP_ORG_DOMAINS: "Acme.com, partner.example",
      }),
    );
    expect(cfg.org.domains).toEqual(["acme.com", "partner.example"]);
  });

  it("binds loopback by default and honors CANVAS_DROP_HOST", () => {
    expect(loadConfig({}).host).toBe("127.0.0.1");
    expect(loadConfig(devEnv({ CANVAS_DROP_HOST: "0.0.0.0" })).host).toBe("0.0.0.0");
    expect(loadConfig(devEnv({ CANVAS_DROP_HOST: " :: " })).host).toBe("::");
    expect(() => loadConfig(devEnv({ CANVAS_DROP_HOST: "  " }))).toThrow(ConfigError);
  });

  it("defaults the design skin to canvas and validates the enum", () => {
    expect(loadConfig({}).designSkin).toBe("canvas");
    for (const skin of ["index", "editorial"])
      expect(loadConfig(devEnv({ CANVAS_DROP_DESIGN_SKIN: skin })).designSkin).toBe(skin);
    expect(loadConfig(devEnv({ CANVAS_DROP_DESIGN_SKIN: "workshop" })).designSkin).toBe("workshop");
    expect(() => loadConfig(devEnv({ CANVAS_DROP_DESIGN_SKIN: "neon" }))).toThrow(ConfigError);
  });

  it.each(["CANVAS_DROP_BASE_URL", "CANVAS_DROP_API_BASE_URL"])(
    "keeps credentials out of %s and its validation error",
    (key) => {
      const read = () =>
        loadConfig(devEnv({ [key]: "https://member:example-pass@host.example.com" }));
      expect(read).toThrowError(new RegExp(`${key}.*credentials`));
      expect(read).not.toThrowError(/example-pass/);
    },
  );
  it("apiBaseUrl defaults to baseUrl, and is overridable for a dedicated API host", () => {
    const def = loadConfig(devEnv({ CANVAS_DROP_BASE_URL: "https://canvas.example.com" }));
    expect(def.apiBaseUrl).toBe("https://canvas.example.com");

    const split = loadConfig(
      devEnv({
        CANVAS_DROP_BASE_URL: "https://canvas.example.com",
        CANVAS_DROP_API_BASE_URL: "https://api.example.com",
      }),
    );
    expect(split.apiBaseUrl).toBe("https://api.example.com");
  });

  it("defaults the rate-limit config to the §12.3 values, enabled", () => {
    const config = loadConfig({});
    expect(config.rateLimit.enabled).toBe(true);
    expect(config.rateLimit.canvasApiPerMin).toBe(120);
    expect(config.rateLimit.aiPerMin).toBe(10);
    expect(config.rateLimit.deployPerMin).toBe(10);
    expect(config.rateLimit.managementPerMin).toBe(120);
    expect(config.rateLimit.previewPerMin).toBe(1200);
    expect(config.rateLimit.loginPerMin).toBe(10);
    expect(config.rateLimit.passwordGatePerMin).toBe(5);
  });

  it("rejects S3 multipart limits above the single-copy ceiling", () => {
    const s3 = (n: number) =>
      loadConfig(
        devEnv({
          CANVAS_DROP_STORAGE: "s3",
          CANVAS_DROP_S3_BUCKET: "bucket",
          CANVAS_DROP_S3_REGION: "us-east-1",
          CANVAS_DROP_S3_ACCESS_KEY: "ak",
          CANVAS_DROP_S3_SECRET_KEY: "sk",
          CANVAS_DROP_MAX_CANVAS_BYTES: String(6 * 1024 ** 3),
          CANVAS_DROP_MAX_RESUMABLE_FILE_BYTES: String(n),
        }),
      );
    expect(s3(5 * 1024 ** 3).deployLimits.maxResumableFileBytes).toBe(5 * 1024 ** 3);
    expect(() => s3(5 * 1024 ** 3 + 1)).toThrow(/MAX_RESUMABLE_FILE_BYTES/);
  });
  it("bounds multipart files independently of raw requests", () => {
    const env = { CANVAS_DROP_MAX_FILE_BYTES: "5", CANVAS_DROP_MAX_CANVAS_BYTES: "12" };
    const withParts = (value: string) =>
      loadConfig(devEnv({ ...env, CANVAS_DROP_MAX_RESUMABLE_FILE_BYTES: value }));
    expect(withParts("12").deployLimits).toMatchObject({
      maxFileBytes: 5,
      maxResumableFileBytes: 12,
    });
    for (const invalid of ["4", "13", "0", "1.5"])
      expect(() => withParts(invalid)).toThrow(/MAX_RESUMABLE_FILE_BYTES/);
  });

  it("defaults the deploy limits to 100 MB / 25 MB / 2,000 files and lets env raise them", () => {
    expect(loadConfig({}).deployLimits).toEqual({
      maxCanvasBytes: 100 * 1024 * 1024,
      maxFileBytes: 25 * 1024 * 1024,
      maxFiles: 2000,
    });
    const raised = loadConfig(
      devEnv({
        CANVAS_DROP_MAX_CANVAS_BYTES: String(500 * 1024 * 1024),
        CANVAS_DROP_MAX_FILE_BYTES: String(100 * 1024 * 1024),
        CANVAS_DROP_MAX_FILES: "5000",
      }),
    );
    expect(raised.deployLimits).toEqual({
      maxCanvasBytes: 500 * 1024 * 1024,
      maxFileBytes: 100 * 1024 * 1024,
      maxFiles: 5000,
    });
  });

  it("rejects invalid deploy limits, including a file cap above the canvas cap", () => {
    expect(() => loadConfig(devEnv({ CANVAS_DROP_MAX_FILES: "0" }))).toThrow(ConfigError);
    expect(() => loadConfig(devEnv({ CANVAS_DROP_MAX_CANVAS_BYTES: "100MB" }))).toThrow(
      ConfigError,
    );
    expect(() =>
      loadConfig(
        devEnv({
          CANVAS_DROP_MAX_CANVAS_BYTES: String(10 * 1024 * 1024),
          CANVAS_DROP_MAX_FILE_BYTES: String(20 * 1024 * 1024),
        }),
      ),
    ).toThrow(/CANVAS_DROP_MAX_FILE_BYTES/);
  });

  it("defaults the MCP agent control plane to enabled", () => {
    expect(loadConfig({}).mcp.enabled).toBe(true);
  });

  it("boots connections disabled-by-authority with bounded defaults and no encryption key", () => {
    const config = loadConfig({});
    expect(config.connections).toEqual({
      encryptionKey: undefined,
      maxUrlBytes: 8 * 1024,
      maxBodyBytes: 256 * 1024,
      maxResponseBytes: 2 * 1024 * 1024,
      timeoutMs: 10_000,
      maxRedirects: 3,
      canvasConcurrency: 5,
      instanceConcurrency: 50,
      actorPerMin: 60,
      profilePerMin: 600,
      maxCallerHeaders: 32,
      maxCallerHeaderBytes: 16 * 1024,
    });
  });

  it("carries an optional connection encryption key without exposing it elsewhere", () => {
    const config = loadConfig({ CANVAS_DROP_CONNECTIONS_ENCRYPTION_KEY: "  configured-key  " });
    expect(config.connections.encryptionKey).toBe("configured-key");
  });

  it("rejects unsafe zero connection limits at boot", () => {
    expect(() => loadConfig({ CANVAS_DROP_CONNECTIONS_TIMEOUT_MS: "0" })).toThrow(ConfigError);
    expect(() => loadConfig({ CANVAS_DROP_CONNECTIONS_INSTANCE_CONCURRENCY: "0" })).toThrow(
      ConfigError,
    );
  });

  it("disables the MCP surface when CANVAS_DROP_MCP=off", () => {
    expect(loadConfig({ CANVAS_DROP_MCP: "off" }).mcp.enabled).toBe(false);
  });

  it("rejects an invalid CANVAS_DROP_MCP value instead of coercing", () => {
    expect(() => loadConfig({ CANVAS_DROP_MCP: "yes" })).toThrow();
  });

  it("honors rate-limit overrides and the master disable flag", () => {
    const config = loadConfig({
      CANVAS_DROP_RATELIMIT_ENABLED: "false",
      CANVAS_DROP_RATELIMIT_CANVAS_API_PER_MIN: "200",
    });
    expect(config.rateLimit.enabled).toBe(false);
    expect(config.rateLimit.canvasApiPerMin).toBe(200);
  });

  it("rejects a zero/negative rate-limit value at boot (fail loud, not a bricked class)", () => {
    expect(() => loadConfig({ CANVAS_DROP_RATELIMIT_CANVAS_API_PER_MIN: "0" })).toThrowError(
      ConfigError,
    );
    expect(() => loadConfig({ CANVAS_DROP_RATELIMIT_MANAGEMENT_PER_MIN: "-5" })).toThrowError(
      ConfigError,
    );
  });

  it("derives dev allowed-domain and admin from the dev user email", () => {
    const config = loadConfig(devEnv({ CANVAS_DROP_DEV_USER_EMAIL: "mark@example.org" }));
    expect(config.auth.allowedEmailDomains).toEqual(["example.org"]);
    expect(config.adminEmails).toEqual(["mark@example.org"]);
    expect(config.auth.dev.email).toBe("mark@example.org");
  });

  it("rejects subdomain mode with a localhost base URL", () => {
    expect(() =>
      loadConfig({
        CANVAS_DROP_AUTH_MODE: "dev",
        CANVAS_DROP_URL_MODE: "subdomain",
        CANVAS_DROP_BASE_URL: "http://localhost:3000",
      }),
    ).toThrowError(/CANVAS_DROP_BASE_URL/);
  });

  it("rejects proxy mode with neither JWKS URL nor trusted proxy IPs (§12.5)", () => {
    try {
      loadConfig({
        CANVAS_DROP_AUTH_MODE: "proxy",
        CANVAS_DROP_URL_MODE: "subdomain",
        CANVAS_DROP_BASE_URL: "https://canvases.example.com",
        CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
        CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).problems.join("\n")).toMatch(/§12\.5|JWKS_URL/);
    }
  });

  it("rejects proxy JWT verification without an audience", () => {
    expect(() =>
      loadConfig({
        CANVAS_DROP_AUTH_MODE: "proxy",
        CANVAS_DROP_URL_MODE: "subdomain",
        CANVAS_DROP_BASE_URL: "https://canvases.example.com",
        CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
        CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
        CANVAS_DROP_AUTH_PROXY_JWT_JWKS_URL: "https://idp.example.com/jwks",
        CANVAS_DROP_AUTH_PROXY_JWT_ISSUER: "https://idp.example.com",
      }),
    ).toThrowError(/CANVAS_DROP_AUTH_PROXY_JWT_AUDIENCE/);
  });

  it("accepts proxy mode with trusted proxy IPs and a header (no JWKS)", () => {
    const config = loadConfig({
      CANVAS_DROP_AUTH_MODE: "proxy",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://canvases.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
      CANVAS_DROP_TRUSTED_PROXY_IPS: "10.0.0.0/8",
    });
    expect(config.auth.mode).toBe("proxy");
    expect(config.auth.proxy.trustedProxyIps).toEqual(["10.0.0.0/8"]);
  });

  it("rejects multi-user path mode without the explicit opt-in", () => {
    expect(() =>
      loadConfig({
        CANVAS_DROP_AUTH_MODE: "oidc",
        CANVAS_DROP_URL_MODE: "path",
        CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
        CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
        CANVAS_DROP_OIDC_ISSUER: "https://idp.example.com",
        CANVAS_DROP_OIDC_CLIENT_ID: "client",
        CANVAS_DROP_OIDC_CLIENT_SECRET: "secret",
      }),
    ).toThrowError(/CANVAS_DROP_ALLOW_MULTI_USER_PATH_MODE/);
  });

  it("parses a full Postgres + S3 + proxy(JWKS) production config", () => {
    const config = loadConfig({
      NODE_ENV: "production",
      CANVAS_DROP_AUTH_MODE: "proxy",
      CANVAS_DROP_URL_MODE: "subdomain",
      CANVAS_DROP_BASE_URL: "https://canvases.example.com",
      CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com,example.org",
      CANVAS_DROP_AUTH_PROXY_JWT_JWKS_URL: "https://idp.example.com/jwks",
      CANVAS_DROP_AUTH_PROXY_JWT_ISSUER: "https://idp.example.com",
      CANVAS_DROP_AUTH_PROXY_JWT_AUDIENCE: "canvas-drop",
      CANVAS_DROP_DB: "postgres",
      CANVAS_DROP_DATABASE_URL: "postgres://u:p@db:5432/canvasdrop",
      CANVAS_DROP_STORAGE: "s3",
      CANVAS_DROP_S3_BUCKET: "canvases",
      CANVAS_DROP_S3_REGION: "us-east-1",
      CANVAS_DROP_S3_ACCESS_KEY: "ak",
      CANVAS_DROP_S3_SECRET_KEY: "sk",
    });
    expect(config.db.driver).toBe("postgres");
    if (config.db.driver === "postgres") expect(config.db.url).toContain("postgres://");
    expect(config.storage.driver).toBe("s3");
    expect(config.auth.allowedEmailDomains).toEqual(["example.com", "example.org"]);
    expect(config.log.format).toBe("json"); // production default
  });

  it("refuses dev auth mode in production (no anonymous-admin in prod)", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        CANVAS_DROP_AUTH_MODE: "dev",
        CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
      }),
    ).toThrowError(/CANVAS_DROP_AUTH_MODE/);
  });

  it("rejects a /0 trusted-proxy CIDR (would trust every source IP)", () => {
    expect(() =>
      loadConfig({
        CANVAS_DROP_AUTH_MODE: "proxy",
        CANVAS_DROP_URL_MODE: "subdomain",
        CANVAS_DROP_BASE_URL: "https://canvases.example.com",
        CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
        CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
        CANVAS_DROP_TRUSTED_PROXY_IPS: "0.0.0.0/0",
      }),
    ).toThrowError(/CANVAS_DROP_TRUSTED_PROXY_IPS/);
  });

  it("rejects an IPv6 trusted-proxy entry with a clear message (fail loud, not silent)", () => {
    expect(() =>
      loadConfig({
        CANVAS_DROP_AUTH_MODE: "proxy",
        CANVAS_DROP_URL_MODE: "subdomain",
        CANVAS_DROP_BASE_URL: "https://canvases.example.com",
        CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
        CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
        CANVAS_DROP_TRUSTED_PROXY_IPS: "::1",
      }),
    ).toThrowError(/IPv6/);
  });

  it("rejects a typo'd boolean env value instead of silently coercing to false", () => {
    expect(() => loadConfig(devEnv({ CANVAS_DROP_S3_FORCE_PATH_STYLE: "tru" }))).toThrowError(
      /CANVAS_DROP_S3_FORCE_PATH_STYLE/,
    );
  });

  it("reports every failing field at once, not just the first", () => {
    try {
      loadConfig({
        CANVAS_DROP_AUTH_MODE: "oidc",
        CANVAS_DROP_URL_MODE: "subdomain",
        CANVAS_DROP_BASE_URL: "http://localhost:3000", // invalid for subdomain
        // missing: session secret, allowed domains, oidc issuer/client/secret
      });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const problems = (err as ConfigError).problems;
      expect(problems.length).toBeGreaterThanOrEqual(4);
      const joined = problems.join("\n");
      expect(joined).toMatch(/CANVAS_DROP_BASE_URL/);
      expect(joined).toMatch(/CANVAS_DROP_SESSION_SECRET/);
      expect(joined).toMatch(/CANVAS_DROP_OIDC_ISSUER/);
    }
  });
});
