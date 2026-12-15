import { type Config, loadConfig } from "@canvas-drop/shared";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../auth/session.js";
import type { LinkPreviewDefault } from "../canvas/link-preview.js";
import type { CanvasesRepository } from "../db/repositories/canvases.js";
import {
  automaticCoverRevision,
  htmlDeclaresSocialTags,
  signedOutCard,
  socialPreview,
} from "./social-preview.js";
import type { AppEnv, Principal } from "./types.js";

const oidc: Config = loadConfig({
  CANVAS_DROP_AUTH_MODE: "oidc",
  CANVAS_DROP_URL_MODE: "subdomain",
  CANVAS_DROP_BASE_URL: "https://canvas-drop.com",
  CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
  CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
  CANVAS_DROP_OIDC_ISSUER: "https://accounts.google.com",
  CANVAS_DROP_OIDC_CLIENT_ID: "cid",
  CANVAS_DROP_OIDC_CLIENT_SECRET: "secret",
});
it("restricts the manager preview to the actual signed-out card", async () => {
  const deps = {
    config: oidc,
    versions: {
      findById: async () => ({
        status: "ready",
        manifest: { "index.html": { mime: "text/html" } },
      }),
    },
    canvases: { isOwnerPublishEnabled: async () => true },
    linkPreviewDefault: async () => "cover",
    screenshotsEnabled: async () => true,
    screenshots: { doneCanvasIds: async () => ["c1"] },
  } as unknown as Parameters<typeof signedOutCard>[1];
  const canvas = {
    status: "active",
    slug: "slug",
    title: "Secret",
    id: "c1",
    access: "private",
    previewMode: "auto",
    linkPreviewMode: null,
    passwordHash: null,
    currentVersionId: "v1",
    sharedExpiresAt: null,
  } as Parameters<typeof signedOutCard>[0];
  expect(await signedOutCard(canvas, deps)).toMatchObject({
    source: "generic",
    image: "brand",
    title: "slug",
  });
  const auto = { ...canvas, access: "whole_org", linkPreviewMode: "automatic" };
  const autoDeps = {
    ...deps,
    storage: { exists: async () => true },
    screenshots: {
      findByCanvas: async () => ({ versionId: "v1", updatedAt: 123, status: "done" }),
    },
  } as unknown as typeof deps;
  expect(await signedOutCard(auto, autoDeps)).toMatchObject({
    source: "gated",
    image: "cover",
    imageRevision: expect.stringMatching(/^a-/),
  });
  expect(
    await signedOutCard(auto, { ...autoDeps, screenshotsEnabled: async () => false }),
  ).toMatchObject({ image: "brand" });
  for (const protectedCanvas of [
    { ...canvas, access: "whole_org" as const },
    { ...canvas, linkPreviewMode: "on" as const },
    {
      ...canvas,
      access: "public_link" as const,
      passwordHash: "secret",
      linkPreviewMode: "on" as const,
    },
  ]) {
    expect(await signedOutCard(protectedCanvas, deps)).toMatchObject({
      source: "gated",
      image: "brand",
      title: "Secret",
    });
    expect(await signedOutCard({ ...protectedCanvas, previewMode: "custom" }, deps)).toMatchObject({
      source: "gated",
      image: "custom",
    });
  }
  expect(
    await signedOutCard({ ...canvas, sharedExpiresAt: 1, linkPreviewMode: "on" }, deps),
  ).toMatchObject({ source: "generic", image: "brand" });
  expect(
    await signedOutCard({ ...canvas, access: "public_link", passwordHash: "secret" }, deps),
  ).toMatchObject({ source: "password", image: "none" });
});
const dev: Config = loadConfig({ CANVAS_DROP_AUTH_MODE: "dev" });

/** Mount the middleware ahead of a sentinel that marks "the gateway would run". */
function app(config: Config) {
  const a = new Hono<AppEnv>();
  a.use("*", socialPreview(config));
  a.all("*", (c) => c.text("PASSED_THROUGH", 418));
  return a;
}

const HTML = { accept: "text/html,application/xhtml+xml" };

describe("socialPreview", () => {
  it("serves a generic OG card to a signed-out HTML navigation in oidc mode", async () => {
    const res = await app(oidc).request("/", {
      headers: { host: "showcase.canvas-drop.com", ...HTML },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    // The branded image is served on the instance origin only; on the canvas subdomain
    // `/og.png` is the canvas's own gated path and would come back as this card.
    expect(body).toContain('property="og:image" content="https://canvas-drop.com/og.png"');
    expect(body).toContain('property="og:url" content="https://showcase.canvas-drop.com/"');
    expect(body).toContain('name="twitter:card" content="summary_large_image"');
    // Humans are redirected on to login (parity with the gateway), carrying a
    // returnTo so they land back on this shared canvas, not the apex welcome page.
    const returnTo = encodeURIComponent("https://showcase.canvas-drop.com/");
    expect(body).toContain(`url=/auth/login?returnTo=${returnTo}`);
    expect(body).toContain(`location.replace("/auth/login?returnTo=${returnTo}"`);
    // Never indexed.
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    // Named after the slug in the link itself, never the canvas's real title.
    expect(body).toContain('property="og:title" content="showcase"');
    expect(body).toContain("A private canvas on canvas-drop.");
  });

  it("titles the generic card from the URL alone (path mode, unknown canvas, apex)", async () => {
    // The stub repo would return a canvas for any slug — the card must not consult it.
    const repo = canvasRepo("Secret Plans", { access: "whole_org", currentVersionId: "v1" });
    const a = new Hono<AppEnv>();
    a.use("*", socialPreview(oidc, repo));
    a.all("*", (c) => c.text("PASSED_THROUGH", 418));
    const pathMode = await a.request("/c/roadmap/", {
      headers: { host: "canvas-drop.com", ...HTML },
    });
    const pathBody = await pathMode.text();
    expect(pathBody).not.toContain("Secret Plans");
    const apex = await app(oidc).request("/", { headers: { host: "canvas-drop.com", ...HTML } });
    expect(await apex.text()).toContain('property="og:title" content="canvas-drop"');
    const unknown = await app(oidc).request("/", {
      headers: { host: "does-not-exist.canvas-drop.com", ...HTML },
    });
    expect(await unknown.text()).toContain('property="og:title" content="does-not-exist"');
  });

  it("carries the visitor's #fragment into the returnTo (canvases often route on it)", async () => {
    const res = await app(oidc).request("/", {
      headers: { host: "showcase.canvas-drop.com", ...HTML },
    });
    // The redirect script, cut out of the page this server just rendered.
    const html = await res.text();
    const start = html.indexOf("location.replace(");
    const script = html.slice(start, html.indexOf(";", start) + 1);
    expect(script).toContain("location.hash");
    const run = (hash: string) => {
      let target = "";
      new Function("location", script)({ hash, replace: (u: string) => (target = u) });
      return new URL(target, "https://canvas-drop.com").searchParams.get("returnTo");
    };
    expect(run("#/board/42?tab=2")).toBe("https://showcase.canvas-drop.com/#/board/42?tab=2");
    expect(run("")).toBe("https://showcase.canvas-drop.com/");
  });

  it("catches a crawler that sends Accept: */* but a recognizable UA", async () => {
    const res = await app(oidc).request("/c/app/", {
      headers: { host: "canvas-drop.com", accept: "*/*", "user-agent": "facebookexternalhit/1.1" },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("og:image");
  });

  it("passes through when a session cookie is present (let the gateway decide)", async () => {
    const res = await app(oidc).request("/", {
      headers: { host: "showcase.canvas-drop.com", ...HTML, cookie: `${SESSION_COOKIE}=tok` },
    });
    expect(res.status).toBe(418);
  });

  it("passes through non-document requests (API/asset fetches)", async () => {
    const res = await app(oidc).request("/api/me", {
      headers: { host: "canvas-drop.com", accept: "application/json" },
    });
    expect(res.status).toBe(418);
  });

  it("passes through non-GET requests", async () => {
    const res = await app(oidc).request("/", {
      method: "POST",
      headers: { host: "x.canvas-drop.com", ...HTML },
    });
    expect(res.status).toBe(418);
  });

  it("is a no-op outside oidc mode (dev/proxy don't bounce to an external login)", async () => {
    const res = await app(dev).request("/", { headers: { host: "localhost", ...HTML } });
    expect(res.status).toBe(418);
  });
});

/** Stub repo returning a canvas with the given title (or null = not found).
 *  Defaults to an UNGATED public_link so the per-canvas card renders; pass overrides
 *  (e.g. a passwordHash or sharedExpiresAt) to exercise the gated path, which the card
 *  guard (isAnonymouslyPublic) must suppress. */
function canvasRepo(
  title: string | null,
  overrides: Record<string, unknown> = {},
): CanvasesRepository {
  return {
    findBySlug: async () =>
      title === null
        ? null
        : { title, access: "public_link", passwordHash: null, sharedExpiresAt: null, ...overrides },
  } as unknown as CanvasesRepository;
}

/** Mount socialPreview behind a middleware that pre-sets a non-org principal. */
function appAs(config: Config, principal: Principal, repo: CanvasesRepository) {
  const a = new Hono<AppEnv>();
  a.use("*", async (c, next) => {
    c.set("principal", principal);
    await next();
  });
  a.use("*", socialPreview(config, repo));
  a.all("*", (c) => c.text("PASSED_THROUGH", 418));
  return a;
}

const ANON: Principal = { kind: "anonymous" };

describe("socialPreview — public_link per-canvas card", () => {
  it("serves a per-canvas OG card (with the canvas title) to a crawler", async () => {
    const res = await appAs(oidc, ANON, canvasRepo("Quarterly Planner")).request("/", {
      headers: { host: "planner.canvas-drop.com", accept: "*/*", "user-agent": "Slackbot 1.0" },
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('property="og:title" content="Quarterly Planner"');
    expect(body).toContain('property="og:image" content="https://canvas-drop.com/og.png"');
    // Crawler-only card → no human redirect injected.
    expect(body).not.toContain("location.replace");
  });

  it("falls through to the real canvas for a human visitor (no crawler UA)", async () => {
    const res = await appAs(oidc, ANON, canvasRepo("Quarterly Planner")).request("/", {
      headers: {
        host: "planner.canvas-drop.com",
        ...HTML,
        "user-agent": "Mozilla/5.0 (Macintosh)",
      },
    });
    expect(res.status).toBe(418);
  });

  it("falls through for LinkedIn's iOS in-app browser", async () => {
    const res = await appAs(oidc, ANON, canvasRepo("Quarterly Planner")).request("/", {
      headers: {
        host: "planner.canvas-drop.com",
        ...HTML,
        "user-agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 LinkedInApp/9.1.0",
      },
    });
    expect(res.status).toBe(418);
  });

  it("escapes a hostile canvas title in the card (user-controlled content)", async () => {
    const res = await appAs(oidc, ANON, canvasRepo("<img src=x onerror=alert(1)>")).request("/", {
      headers: { host: "x.canvas-drop.com", accept: "*/*", "user-agent": "Twitterbot/1.0" },
    });
    const body = await res.text();
    expect(body).not.toContain("<img src=x");
    expect(body).toContain("&lt;img");
  });

  it("does NOT serve a per-canvas card for a PASSWORD-PROTECTED public_link (gated → no title/og leak, R5)", async () => {
    const res = await appAs(
      oidc,
      ANON,
      canvasRepo("Secret Planner", { passwordHash: "hash" }),
    ).request("/", {
      headers: { host: "planner.canvas-drop.com", accept: "*/*", "user-agent": "Slackbot 1.0" },
    });
    // Reachable-anonymous (it reaches its password gate downstream), but the crawler
    // card is suppressed — it falls through rather than emitting the title/image.
    expect(res.status).toBe(418);
  });

  it("does NOT serve a per-canvas card for an EXPIRED public_link share", async () => {
    const res = await appAs(
      oidc,
      ANON,
      canvasRepo("Expired Planner", { sharedExpiresAt: 1 }),
    ).request("/", {
      headers: { host: "planner.canvas-drop.com", accept: "*/*", "user-agent": "Slackbot 1.0" },
    });
    expect(res.status).toBe(418);
  });

  it("does NOT serve a per-canvas card for a guest principal (semi-private)", async () => {
    const guest: Principal = {
      kind: "guest",
      id: "guest:1",
      inviteId: "1",
      canvasId: "c1",
      email: "g@example.com",
    };
    const res = await appAs(oidc, guest, canvasRepo("Secret Canvas")).request("/", {
      headers: {
        host: "secret.canvas-drop.com",
        accept: "*/*",
        "user-agent": "facebookexternalhit/1.1",
      },
    });
    expect(res.status).toBe(418);
  });
});

describe("socialPreview — per-canvas preview OG image (plan 004 / U9)", () => {
  const crawler = { host: "planner.canvas-drop.com", accept: "*/*", "user-agent": "Slackbot 1.0" };

  function appWithPreview(previewUrl: string | null) {
    const a = new Hono<AppEnv>();
    a.use("*", async (c, next) => {
      c.set("principal", ANON);
      await next();
    });
    a.use(
      "*",
      socialPreview(oidc, canvasRepo("Planner"), async () => previewUrl),
    );
    a.all("*", (c) => c.text("PASSED_THROUGH", 418));
    return a;
  }

  it("uses the per-canvas preview as og:image when the resolver provides one", async () => {
    const url = "https://planner.canvas-drop.com/c/p/__canvasdrop_preview?rendition=og&v=1";
    const body = await (await appWithPreview(url).request("/", { headers: crawler })).text();
    // og:image is the per-canvas preview (& escaped to &amp; in the attribute).
    expect(body).toContain(
      'property="og:image" content="https://planner.canvas-drop.com/c/p/__canvasdrop_preview?rendition=og&amp;v=1"',
    );
    expect(body).not.toContain("/og.png");
  });

  it("falls back to /og.png when the resolver returns null (disabled or not yet captured)", async () => {
    const body = await (await appWithPreview(null).request("/", { headers: crawler })).text();
    expect(body).toContain('property="og:image" content="https://canvas-drop.com/og.png"');
  });

  it("serves the og:image bytes, not another card, when the crawler fetches the preview", async () => {
    const app = appWithPreview("https://planner.canvas-drop.com/__canvasdrop_preview");
    for (const path of [
      "/__canvasdrop_preview",
      "/c/planner/__canvasdrop_preview",
      "/brand/og-card.png",
      "/photos/team.JPG",
    ]) {
      const res = await app.request(`${path}?rendition=og&v=1`, { headers: crawler });
      expect(res.status, path).toBe(418);
    }
    // A non-image asset (a shared video) still unfurls as the per-canvas card.
    const video = await app.request("/clip.mp4", { headers: crawler });
    expect(await video.text()).toContain('property="og:title" content="Planner"');
  });

  it("falls back to /og.png (never 500s) when the preview resolver throws (review #6)", async () => {
    const a = new Hono<AppEnv>();
    a.use("*", async (c, next) => {
      c.set("principal", ANON);
      await next();
    });
    a.use(
      "*",
      socialPreview(oidc, canvasRepo("Planner"), async () => {
        throw new Error("settings/job lookup DB blip");
      }),
    );
    a.all("*", (c) => c.text("PASSED_THROUGH", 418));
    const res = await a.request("/", { headers: crawler });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(
      'property="og:image" content="https://canvas-drop.com/og.png"',
    );
  });
});

describe("htmlDeclaresSocialTags", () => {
  it("detects an Open Graph property meta", () => {
    expect(htmlDeclaresSocialTags('<meta property="og:title" content="x">')).toBe(true);
  });

  it("detects a Twitter-card name meta", () => {
    expect(htmlDeclaresSocialTags('<meta name="twitter:card" content="summary_large_image">')).toBe(
      true,
    );
  });

  it("ignores a plain document with only a description/title (no og:/twitter:)", () => {
    expect(
      htmlDeclaresSocialTags('<head><meta name="description" content="x"><title>t</title></head>'),
    ).toBe(false);
  });

  it("keeps the old pattern's edge cases: <metadata> is not <meta>, attributes stop at '>', any case", () => {
    expect(htmlDeclaresSocialTags('<metadata property="og:title">')).toBe(false);
    expect(htmlDeclaresSocialTags('<metadata x><META Property="OG:title" content="x">')).toBe(true);
    expect(htmlDeclaresSocialTags('<meta charset="utf-8"> property="og:title"')).toBe(false);
    expect(htmlDeclaresSocialTags('<meta <meta name="twitter:card">')).toBe(true);
    expect(htmlDeclaresSocialTags('<meta property="og:title"')).toBe(false); // never closed
  });

  it("stays fast on adversarial input (many unclosed <meta openers at the 64 KiB cap)", () => {
    const html = "<meta ".repeat(Math.floor((64 * 1024) / 6));
    const t0 = performance.now();
    expect(htmlDeclaresSocialTags(html)).toBe(false);
    expect(htmlDeclaresSocialTags(`${html}>`)).toBe(false);
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

describe("socialPreview — defers to a canvas's own social tags", () => {
  const crawler = {
    host: "planner.canvas-drop.com",
    accept: "*/*",
    "user-agent": "LinkedInBot/1.0",
  };

  /** Mount socialPreview with an anonymous principal + a stub home-HTML reader. */
  function appWithHome(html: string | null) {
    const a = new Hono<AppEnv>();
    a.use("*", async (c, next) => {
      c.set("principal", ANON);
      await next();
    });
    a.use(
      "*",
      socialPreview(
        oidc,
        canvasRepo("Planner"),
        async () => null,
        async () => html,
      ),
    );
    a.all("*", (c) => c.text("PASSED_THROUGH", 418));
    return a;
  }

  it("falls through to the real file when the home doc declares its own OG tags", async () => {
    const res = await appWithHome(
      '<html><head><meta property="og:title" content="Real Title"></head></html>',
    ).request("/", { headers: crawler });
    // Pass-through (418) → the crawler scrapes the author's own tags, not our card.
    expect(res.status).toBe(418);
  });

  it("renders the generated card when the home doc has no social tags", async () => {
    const res = await appWithHome("<html><head><title>Plain</title></head></html>").request("/", {
      headers: crawler,
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('property="og:title" content="Planner"');
  });

  it("renders the generated card (never 500s) when the home read throws", async () => {
    const a = new Hono<AppEnv>();
    a.use("*", async (c, next) => {
      c.set("principal", ANON);
      await next();
    });
    a.use(
      "*",
      socialPreview(
        oidc,
        canvasRepo("Planner"),
        async () => null,
        async () => {
          throw new Error("storage blip");
        },
      ),
    );
    a.all("*", (c) => c.text("PASSED_THROUGH", 418));
    const res = await a.request("/", { headers: crawler });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('property="og:title" content="Planner"');
  });
});

describe("socialPreview — per-canvas card description", () => {
  const crawler = {
    host: "planner.canvas-drop.com",
    accept: "*/*",
    "user-agent": "LinkedInBot/1.0",
  };

  it("uses the owner's description when the canvas has one", async () => {
    const res = await appAs(
      oidc,
      ANON,
      canvasRepo("Planner", { description: "Plan your quarter, fast." }),
    ).request("/", { headers: crawler });
    const body = await res.text();
    expect(body).toContain('property="og:description" content="Plan your quarter, fast."');
    // The generic boilerplate must NOT appear once the owner set their own copy.
    expect(body).not.toContain("a canvas shared on canvas-drop.");
  });

  it("falls back to the generic line when the canvas has no description", async () => {
    const res = await appAs(oidc, ANON, canvasRepo("Planner")).request("/", { headers: crawler });
    expect(await res.text()).toContain("a canvas shared on canvas-drop.");
  });
});

describe("socialPreview — link preview opt-in for a gated canvas", () => {
  const OPTED_IN = {
    id: "c1",
    slug: "planner",
    access: "whole_org",
    status: "active",
    currentVersionId: "v1",
    linkPreviewMode: "on",
    previewMode: "custom",
    updatedAt: 1700,
    description: "Plans for the quarter",
  };
  const COVER = new Uint8Array([0x52, 0x49, 0x46, 0x46]);
  const SLACK = { host: "planner.canvas-drop.com", accept: "*/*", "user-agent": "Slackbot 1.0" };

  /** No principal (signed-out unfurler) in oidc mode, or a pre-set one. */
  function gated(
    overrides: Record<string, unknown>,
    principal?: Principal,
    instanceDefault?: () => Promise<LinkPreviewDefault>,
  ) {
    const a = new Hono<AppEnv>();
    if (principal) {
      a.use("*", async (c, next) => {
        c.set("principal", principal);
        await next();
      });
    }
    a.use(
      "*",
      socialPreview(
        oidc,
        canvasRepo("Quarterly Planner", { ...OPTED_IN, ...overrides }),
        undefined,
        undefined,
        async () => COVER,
        instanceDefault,
      ),
    );
    a.all("*", (c) => c.text("PASSED_THROUGH", 418));
    return a;
  }

  it("unfurls with the canvas title, description and custom cover", async () => {
    const res = await gated({}).request("/", { headers: SLACK });
    const body = await res.text();
    expect(body).toContain('property="og:title" content="Quarterly Planner"');
    expect(body).toContain('property="og:description" content="Plans for the quarter"');
    expect(body).toContain(
      'property="og:image" content="https://planner.canvas-drop.com/__canvasdrop_preview?rendition=og&amp;v=1700"',
    );
    // Crawler-only card: no login redirect, nothing cached.
    expect(body).not.toContain("location.replace");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("serves the custom cover bytes to the signed-out unfurler", async () => {
    const res = await gated({}).request("/__canvasdrop_preview?rendition=og&v=1700", {
      headers: SLACK,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(COVER);
  });

  it("never exposes an automatic screenshot: no custom cover → branded image, no bytes", async () => {
    const app = gated({ previewMode: "auto" });
    const body = await (await app.request("/", { headers: SLACK })).text();
    expect(body).toContain('property="og:title" content="Quarterly Planner"');
    expect(body).toContain('property="og:image" content="https://canvas-drop.com/og.png"');
    const cover = await app.request("/__canvasdrop_preview?rendition=og", { headers: SLACK });
    expect(cover.headers.get("content-type")).not.toBe("image/webp");
  });

  it("keeps the generic card when the canvas is not opted in", async () => {
    const app = gated({ linkPreviewMode: null });
    const body = await (await app.request("/", { headers: SLACK })).text();
    expect(body).toContain('property="og:title" content="planner"');
    expect(body).not.toContain("Quarterly Planner");
    const cover = await app.request("/__canvasdrop_preview?rendition=og", { headers: SLACK });
    expect(cover.headers.get("content-type")).not.toBe("image/webp");
  });

  it("keeps the generic card for a canvas that is not live", async () => {
    for (const overrides of [
      { currentVersionId: null },
      { status: "disabled" },
      { status: "archived" },
      { sharedExpiresAt: 1 },
    ]) {
      const body = await (await gated(overrides).request("/", { headers: SLACK })).text();
      expect(body, JSON.stringify(overrides)).not.toContain("Quarterly Planner");
    }
  });

  it("still sends a human visitor to sign-in", async () => {
    const res = await gated({}).request("/", {
      headers: { host: "planner.canvas-drop.com", ...HTML, "user-agent": "Mozilla/5.0" },
    });
    const body = await res.text();
    expect(body).toContain("location.replace");
    expect(body).not.toContain("Quarterly Planner");
  });

  it("does not turn the canvas's other images into a card", async () => {
    const res = await gated({}).request("/brand/logo.png", { headers: SLACK });
    expect(await res.text()).not.toContain("Quarterly Planner");
  });

  it("lets a password-protected public link opt in too", async () => {
    const protectedLink = { access: "public_link", passwordHash: "h" };
    const body = await (await gated(protectedLink, ANON).request("/", { headers: SLACK })).text();
    expect(body).toContain('property="og:title" content="Quarterly Planner"');
    const cover = await gated(protectedLink, ANON).request("/__canvasdrop_preview", {
      headers: SLACK,
    });
    expect(cover.headers.get("content-type")).toBe("image/webp");
    // Without the opt-in the gate keeps everything (falls through to the password gate).
    const closed = await gated({ ...protectedLink, linkPreviewMode: null }, ANON).request("/", {
      headers: SLACK,
    });
    expect(closed.status).toBe(418);
  });
});

describe("socialPreview — admin link-preview default", () => {
  const WHOLE_ORG = {
    id: "c1",
    slug: "planner",
    access: "whole_org",
    status: "active",
    currentVersionId: "v1",
    sharedExpiresAt: null,
    linkPreviewMode: null,
    previewMode: "custom",
    updatedAt: 1700,
    description: "Plans for the quarter",
  };
  const COVER = new Uint8Array([0x52, 0x49, 0x46, 0x46]);
  const SLACK = { host: "planner.canvas-drop.com", accept: "*/*", "user-agent": "Slackbot 1.0" };

  function withDefault(
    overrides: Record<string, unknown>,
    instanceDefault: () => Promise<LinkPreviewDefault>,
  ) {
    const a = new Hono<AppEnv>();
    a.use(
      "*",
      socialPreview(
        oidc,
        canvasRepo("Quarterly Planner", { ...WHOLE_ORG, ...overrides }),
        undefined,
        undefined,
        async () => COVER,
        instanceDefault,
      ),
    );
    a.all("*", (c) => c.text("PASSED_THROUGH", 418));
    return a;
  }
  const card = async (a: Hono<AppEnv>) => (await a.request("/", { headers: SLACK })).text();
  const cover = (a: Hono<AppEnv>) =>
    a.request("/__canvasdrop_preview?rendition=og", { headers: SLACK });

  it("only releases the current automatic OG image and rechecks every request", async () => {
    const app = new Hono<AppEnv>();
    const canvas = {
      ...WHOLE_ORG,
      previewMode: "auto",
      passwordHash: null as string | null,
      linkPreviewMode: null as string | null,
    };
    let status = "done",
      versionId = "v1",
      enabled = true,
      exists = true,
      revision = 100;
    let policy: LinkPreviewDefault = "automatic";
    const deps = {
      screenshotsEnabled: async () => enabled,
      screenshots: { findByCanvas: async () => ({ status, versionId, updatedAt: revision }) },
      storage: { exists: async () => exists },
    } as unknown as Parameters<typeof automaticCoverRevision>[1];
    app.use(
      "*",
      socialPreview(
        oidc,
        canvasRepo("Planner", canvas),
        undefined,
        undefined,
        async (cv, check) => ((await check(cv)) ? COVER : null),
        async () => policy,
        (cv) => automaticCoverRevision(cv, deps),
      ),
    );
    app.all("*", (c) => c.text("gate", 418));
    const url = new URL(
      (await card(app))
        .match(/property="og:image" content="([^"]+)"/)?.[1]
        ?.replaceAll("&amp;", "&") ?? "",
    );
    const path = url.pathname + url.search;
    expect(path).toMatch(/^\/__canvasdrop_preview\?rendition=og&v=a-[0-9a-f]{24}$/);
    const image = (target = path) => app.request(target, { headers: { host: SLACK.host } });
    const success = await image();
    expect(success.headers.get("content-type")).toBe("image/webp");
    expect(success.headers.get("cache-control")).toContain("no-store");
    expect(new Uint8Array(await success.arrayBuffer())).toEqual(COVER);
    expect((await image(url.pathname)).status).toBe(418);
    expect((await image(path.replace("=og", "=thumb"))).status).toBe(418);
    expect(
      await (await app.request("/", { headers: { host: SLACK.host, accept: "text/html" } })).text(),
    ).not.toContain("__canvasdrop_preview");
    async function denied() {
      expect((await image()).headers.get("content-type")).not.toBe("image/webp");
      expect(await card(app)).not.toContain("__canvasdrop_preview");
    }
    for (status of ["pending", "running", "failed"]) await denied();
    status = "done";
    versionId = "old";
    await denied();
    versionId = "v1";
    enabled = false;
    await denied();
    enabled = true;
    exists = false;
    await denied();
    exists = true;
    policy = "cover";
    await denied();
    policy = "automatic";
    for (canvas.linkPreviewMode of ["off", "title", "on"]) await denied();
    canvas.linkPreviewMode = "automatic";
    policy = "off";
    expect((await image()).status).toBe(200);
    canvas.passwordHash = "protected";
    await denied();
    canvas.passwordHash = null;
    canvas.access = "private";
    await denied();
    canvas.access = "whole_org";
    canvas.previewMode = "off";
    await denied();
    canvas.previewMode = "auto";
    canvas.status = "archived";
    await denied();
    canvas.status = "active";
    canvas.currentVersionId = "v2";
    await denied();
    canvas.currentVersionId = "v1";
    revision++;
    expect((await image()).status).toBe(418);
    expect(await card(app)).toContain("v=a-");
  });

  it("title: a whole-org canvas unfurls with its title and the brand image, never the cover", async () => {
    const a = withDefault({}, async () => "title");
    const body = await card(a);
    expect(body).toContain('property="og:title" content="Quarterly Planner"');
    expect(body).toContain('property="og:image" content="https://canvas-drop.com/og.png"');
    expect((await cover(a)).headers.get("content-type")).not.toBe("image/webp");
  });

  it("cover: also shows the custom cover, but never an automatic screenshot", async () => {
    const a = withDefault({}, async () => "cover");
    expect(await card(a)).toContain("__canvasdrop_preview?rendition=og");
    expect((await cover(a)).headers.get("content-type")).toBe("image/webp");
    const auto = withDefault({ previewMode: "auto" }, async () => "cover");
    expect(await card(auto)).toContain('content="https://canvas-drop.com/og.png"');
    expect((await cover(auto)).headers.get("content-type")).not.toBe("image/webp");
  });

  it("off (the default) keeps the generic card", async () => {
    const body = await card(withDefault({}, async () => "off"));
    expect(body).not.toContain("Quarterly Planner");
  });

  it("applies to whole-org canvases only", async () => {
    for (const access of ["private", "specific_people", "team"]) {
      const body = await card(withDefault({ access }, async () => "cover"));
      expect(body, access).not.toContain("Quarterly Planner");
    }
    // A password-protected public link reaches its gate untouched.
    const protectedLink = withDefault(
      { access: "public_link", passwordHash: "h" },
      async () => "cover",
    );
    const a = new Hono<AppEnv>();
    a.use("*", async (c, next) => {
      c.set("principal", ANON);
      await next();
    });
    a.route("/", protectedLink);
    expect((await a.request("/", { headers: SLACK })).status).toBe(418);
  });

  it("an owner's explicit off wins over the default", async () => {
    const body = await card(withDefault({ linkPreviewMode: "off" }, async () => "cover"));
    expect(body).not.toContain("Quarterly Planner");
  });

  it("a canvas that is not live stays generic", async () => {
    const body = await card(withDefault({ currentVersionId: null }, async () => "cover"));
    expect(body).not.toContain("Quarterly Planner");
  });

  it("a settings read failure reveals nothing", async () => {
    const body = await card(
      withDefault({}, async () => {
        throw new Error("db down");
      }),
    );
    expect(body).not.toContain("Quarterly Planner");
  });
});
