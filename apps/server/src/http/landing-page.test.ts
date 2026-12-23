import { type Config, loadConfig } from "@canvas-drop/shared";
import { strFromU8, unzipSync } from "fflate";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../auth/session.js";
import { normalizeEntryPath } from "../deploy/validate.js";
import { landingGate, landingResponse, renderLandingPage } from "./landing-page.js";
import type { AppEnv } from "./types.js";
import { workshopDownload, workshopFiles } from "./workshop.js";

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
const dev: Config = loadConfig({ CANVAS_DROP_AUTH_MODE: "dev" });
const proxy: Config = loadConfig({
  CANVAS_DROP_AUTH_MODE: "proxy",
  CANVAS_DROP_URL_MODE: "subdomain",
  CANVAS_DROP_BASE_URL: "https://canvas-drop.com",
  CANVAS_DROP_SESSION_SECRET: "x".repeat(40),
  CANVAS_DROP_ALLOWED_EMAIL_DOMAINS: "example.com",
  CANVAS_DROP_TRUSTED_PROXY_IPS: "10.0.0.1",
});

it("provides an isolated workshop download with an explicit authenticated import path", async () => {
  const html = renderLandingPage("https://x.com", "oidc", false);
  expect(html).toContain('href="/new?method=workshop"');
  expect(html).toContain('href="/examples/workshop-planner.zip"');
  const res = workshopDownload();
  expect(res.headers.get("content-disposition")).toContain("attachment");
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  expect(Object.keys(files).sort()).toEqual(["index.html", "planner.js", "workshop.css"]);
  for (const [path, data] of Object.entries(files)) {
    expect(normalizeEntryPath(path)).toBe(path);
    const text = strFromU8(data);
    expect(text).toBe(workshopFiles[path as keyof typeof workshopFiles]);
    expect(text).not.toMatch(/https?:|fetch\(|localStorage|document\.cookie|cd_secret/i);
  }
});
describe("landing page design skin", () => {
  it("stamps the canvas skin explicitly", () => {
    const html = renderLandingPage("https://x.com", "oidc", false);
    expect(html).toContain('<html lang="en" data-skin="canvas">');
    expect(html).toContain("Preview five styles in Admin");
    expect(html).toContain("shown in the Canvas skin");
    expect(html).toContain('href="/docs/self-hosting/configuration#design-skins"');
  });

  it("stamps the chosen skin on <html> and ships the skin override CSS", () => {
    const html = renderLandingPage("https://x.com", "oidc", false, "canvas");
    expect(html).toContain('data-skin="canvas"');
    // The override block for the chosen skin is present (selected by the attribute).
    expect(html).toContain(':root[data-skin="canvas"]');
    expect(html).toContain(':root[data-skin="workshop"]');
  });

  it("uses the active skin's display face and accent on the hero and sample", () => {
    const html = renderLandingPage("https://x.com", "oidc", false, "workshop");
    expect(html).toContain("font-family: var(--font-display)");
    expect(html).toContain("h1 .accent { font-style: italic; color: var(--accent); }");
    expect(html).toContain(".btn-primary { background: var(--action); color: var(--action-fg);");
  });

  it("landingResponse stamps the instance's configured skin", async () => {
    const cfg = loadConfig({ CANVAS_DROP_AUTH_MODE: "dev", CANVAS_DROP_DESIGN_SKIN: "studio" });
    const html = await landingResponse(cfg, { signedIn: false }).text();
    expect(html).toContain('data-skin="studio"');
  });
});

/** Mount landingGate ahead of a sentinel that stands in for the gateway + SPA. */
function app(config: Config) {
  const a = new Hono<AppEnv>();
  a.use("*", landingGate({ config }));
  a.all("*", (c) => c.text("FELL_THROUGH", 418));
  return a;
}

const HTML = { accept: "text/html,application/xhtml+xml" };
/** Headers for a request that carries a session cookie (a signed-in human). */
const SIGNED_IN = { ...HTML, cookie: `${SESSION_COOKIE}=tok` };

describe("landing page — rendered content", () => {
  it("carries full Open Graph + Twitter + canonical + indexable SEO tags", () => {
    const html = renderLandingPage("https://canvas-drop.com");
    expect(html).toContain('property="og:image" content="https://canvas-drop.com/og.png"');
    expect(html).toContain('property="og:url" content="https://canvas-drop.com/"');
    expect(html).toContain('property="og:type" content="website"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    const cardAlt =
      "Canvas Drop. Share the tools you build with AI. Choose who can use or edit your app. Keep the same link with every update. Open source, self-hostable, MIT.";
    expect(html).toContain(`property="og:image:alt" content="${cardAlt}"`);
    expect(html).toContain(`name="twitter:image:alt" content="${cardAlt}"`);
    expect(html).toContain('<link rel="canonical" href="https://canvas-drop.com/">');
    // The marketing page — unlike the gated surfaces — is meant to be indexed.
    expect(html).toContain('name="robots" content="index,follow"');
    expect(html).toContain("application/ld+json");
    // Favicon links so the signed-out page shows an icon (served pre-gateway).
    expect(html).toContain('rel="icon" href="/favicon.svg"');
    expect(html).toContain('rel="manifest" href="/site.webmanifest"');
  });

  it("targets the auth-mode-appropriate sign-in destination", () => {
    // oidc owns a login page; dev/proxy don't, so the CTA opens the app at `/`.
    expect(renderLandingPage("https://x", "oidc")).toContain('href="/auth/login"');
    const devHtml = renderLandingPage("https://x", "dev");
    expect(devHtml).not.toContain("/auth/login");
    expect(devHtml).toContain("Open canvas-drop");
  });

  it("drives sign-in and links docs, terms, privacy, and the OSS repo", () => {
    const html = renderLandingPage();
    expect(html).toContain('href="/auth/login"');
    expect(html).toContain('href="/docs"');
    expect(html).toContain('href="/terms"');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain("github.com/markpasternak/canvas-drop");
  });

  it("shows the six primitives and authoring", () => {
    const html = renderLandingPage();
    for (const tag of ["kv", "files", "ai", "identity", "realtime", "connections", "authoring"]) {
      expect(html).toContain(`class="prim p-${tag}"`);
    }
    expect(html).toContain("Six built-in capabilities");
    expect(html).toContain("Bring your tool into the conversation.");
    expect(html).toContain("Point to the change you mean.");
    expect(html).toContain("chat-feedback630.webp");
    expect(html).toContain('href="/docs/agents/mcp#work-inside-a-conversation"');
    expect(html).toContain('href="/docs/agents/views"');
    expect(html).toMatch(/chat-calculator\.webp\?v=[a-f0-9]{8}/);
    expect(html).toContain("approved third-party APIs");
    expect(html).toContain("Admin-granted Connections");
    expect(html).not.toContain("Five primitives + authoring");
  });

  it("keeps the editorial display voice and capability detail", () => {
    const html = renderLandingPage();
    expect(html).toContain("--font-serif:");
    expect(html).toContain('<span class="accent">you build with AI.</span>');
    for (const primitive of ["kv", "realtime", "connections", "authoring"]) {
      expect(html).toContain(`class="prim p-${primitive}"`);
    }
    expect(html).toContain("signed-in viewers create and manage canvases as themselves");
  });

  it("self-hosts the Newsreader serif — no external/CDN font request (no phone-home)", () => {
    const html = renderLandingPage();
    // @font-face points at the same-origin, self-served woff2 (brandAssetRoutes).
    expect(html).toContain("@font-face");
    expect(html).toContain("/fonts/newsreader-latin-wght-normal.woff2");
    expect(html).toContain("/fonts/newsreader-latin-standard-italic.woff2");
    expect(html).toContain('font-family: "Newsreader Variable"');
    // --font-serif resolves to the self-hosted family for the editorial hero.
    expect(html).toContain("--font-serif:");
    // Absolutely no external font sources.
    expect(html).not.toContain("fonts.googleapis.com");
    expect(html).not.toContain("fonts.gstatic.com");
  });

  it("names walkthrough topics and points self-hosting at installation", () => {
    const html = renderLandingPage();
    expect(html).toContain('aria-label="Choose walkthrough topic"');
    expect(html).toContain('<option value="0">Your workspace</option>');
    expect(html).toContain('<option value="1">Edit &amp; publish</option>');
    expect(html).toContain('<option value="2">Compare versions</option>');
    expect(html).toContain('<option value="3">Images &amp; files</option>');
    expect(html).toContain('<option value="4">Video &amp; audio</option>');
    expect(html).toContain("Preview an MP4 or audio file");
    expect(html).toContain('href="/docs/self-hosting/install">Self-host guide');
  });

  it("keeps all tour content usable without JavaScript and promotes only the first image", () => {
    const html = renderLandingPage();
    const tour = html.slice(
      html.indexOf('<div class="carousel"'),
      html.indexOf('id="how-it-works"'),
    );
    expect(tour.match(/aria-roledescription="slide"/g)).toHaveLength(14);
    expect(tour.match(/View full-size screenshot/g)).toHaveLength(14);
    const images = Array.from(
      tour.matchAll(/<img src="(\/docs\/assets\/[\w-]+\.webp\?v=[a-f0-9]{8})"/g),
      (match) => match[1],
    );
    expect(new Set(images).size).toBe(14);
    expect(
      tour.match(
        /srcset="[^"]+-880\.webp\?v=[a-f0-9]{8} 880w, [^"]+-1440\.webp\?v=[a-f0-9]{8} 1440w, [^"]+ 2560w"/g,
      ),
    ).toHaveLength(14);
    expect(tour.match(/sizes="\(max-width: 760px\) 90vw/g)).toHaveLength(14);
    for (const src of images) expect(tour).toContain(`href="${src}"`);
    expect(tour).toContain("data-embla-controls hidden");
    expect(tour).not.toContain('aria-hidden="true" role="group"');
    expect(tour).not.toContain(" inert");
    expect(tour.match(/loading="eager"/g)).toHaveLength(1);
    expect(tour.match(/loading="lazy"/g)).toHaveLength(13);
    expect(tour).toContain('fetchpriority="high"');
    expect(tour).toContain('tabindex="0" role="region" aria-label="Product screens"');
    expect(tour).toContain('aria-describedby="tour-instructions"');
    expect(tour.indexOf("data-embla-controls")).toBeLessThan(tour.indexOf("data-embla-viewport"));
  });

  it("retains the multi-view walkthrough and gallery without gated marketing links", () => {
    const html = renderLandingPage();
    expect(html).toContain('aria-label="Product walkthrough"');
    expect(html).toContain("data-embla");
    expect(html).toMatch(/src="\/docs\/assets\/landing-carousel\.js\?v=[a-f0-9]{8}"/);
    for (const view of [
      "landing-gallery",
      "landing-dashboard",
      "tour-editor",
      "tour-compare",
      "tour-images",
      "tour-media",
      "tour-sharing",
      "tour-people",
    ])
      expect(html).toContain(`/docs/assets/${view}.webp`);
    expect(html).not.toContain('href="/gallery"');
    expect(html).not.toMatch(
      /data-workshop|data-advance|data-live|data-draft|Interactive demo|Review change|Alex sees/,
    );
    expect(html).toContain('href="/docs/authoring/create-and-publish#upload-a-recording"');
    expect(html).toContain('href="/docs/agents/mcp"');
    expect(html).toContain('href="/docs/authoring/editor#versions"');
    expect(html).toContain('href="/docs/authoring/editor#compare-versions"');
    expect(html).toContain('href="/docs/sdk/overview"');
    expect(html).toContain("Restricted by default");
  });

  it("leads with a static team tool, then covers formats, sharing, updates and hosting", () => {
    const html = renderLandingPage();
    const hero = html.slice(
      html.indexOf('<section class="hero"'),
      html.indexOf('<section class="tour'),
    );
    expect(hero).toContain("Share the tools");
    expect(hero).toContain(
      "Publish a web app for your team. Choose who can use or edit it. Keep the same link with every update.",
    );
    expect(hero).toContain(
      'role="img" aria-label="Example canvas at /c/roadmap, shared with the Product team.',
    );
    expect(hero).toContain("Roadmap · H2");
    expect(hero).toContain("Search &amp; AI");
    expect(hero.match(/class="roadmap-stream"/g)).toHaveLength(5);
    expect(hero).not.toMatch(/<button|<iframe|<video|<script|href="[^"]*roadmap|recording/i);
    expect(html).not.toMatch(
      /start-paths|landing-sundown|Sundown\.mp4|Evaluate Canvas Drop|Share it as a canvas/,
    );
    const headings = Array.from(html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g), (match) => match[1]);
    expect(headings).toEqual([
      "What can you publish?",
      "Choose who can use or edit your tool.",
      "Bring your tool into the conversation.",
      "Point to the change you mean.",
      "Update the tool. Keep the link.",
      "Run Canvas Drop on your infrastructure.",
      "Publish your first tool.",
    ]);
    expect(html).toContain("<title>canvas-drop · Share the tools you build with AI.</title>");
    expect(html).toContain(
      'property="og:title" content="canvas-drop · Share the tools you build with AI."',
    );
  });

  it("shows the sharing-ladder section with every rung and the auth-delegated-invite story (plan 003)", () => {
    const html = renderLandingPage();
    // The ladder heading + each rung in product order.
    expect(html).toContain("Each canvas starts Restricted.");
    expect(html).toContain("Editors can also change files, manage access and publish updates.");
    expect(html).not.toContain("Edit files together");
    for (const rung of ["People &amp; teams", "Restricted", "Whole org", "Public link"]) {
      expect(html).toContain(`class="r-name">${rung}`);
    }
    // The old rungs are gone from the marketing copy (restricted access model).
    for (const gone of [
      'class="r-name">Private',
      'class="r-name">Specific people',
      'class="r-name">Team<',
    ]) {
      expect(html).not.toContain(gone);
    }
    // The people-and-teams entry is the accented (feature) one.
    expect(html).toContain('class="rung feature"');
    // The headline differentiator: auth-delegated invites (no app-owned credentials).
    expect(html).toContain("no separate password to manage");
    // The list always applies; General access only widens.
    expect(html).toContain("The people and teams you add keep their access");
    // The organization controls retain team invites.
    expect(html).toContain("Teams &amp; invites");
  });
});

describe("landingResponse — headers", () => {
  it("returns frame-locked, non-shared-cacheable HTML with a CSP", () => {
    const res = landingResponse(oidc);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    // CTA varies by session → must not be shared-cached across auth states.
    expect(res.headers.get("cache-control")).toContain("private");
    expect(res.headers.get("vary")).toBe("Cookie");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("swaps the CTA to 'Open dashboard' → / for a signed-in viewer", () => {
    const signedIn = renderLandingPage("https://x", "oidc", true);
    expect(signedIn).toContain("Open dashboard");
    expect(signedIn).not.toContain("/auth/login");
    const signedOut = renderLandingPage("https://x", "oidc", false);
    expect(signedOut).toContain('href="/auth/login"');
    expect(signedOut).not.toContain("Open dashboard");
  });
});

describe("landingGate — front-door routing", () => {
  it("renders the landing for a signed-out GET / in oidc mode", async () => {
    const res = await app(oidc).request("/", { headers: HTML });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("Share the tools");
  });

  it("renders the landing for the BASE host root (apex front door)", async () => {
    const res = await app(oidc).request("/", { headers: { ...HTML, host: "canvas-drop.com" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Share the tools");
  });

  it("falls through on a canvas SUBDOMAIN root so the gateway can redirect to login with a returnTo", async () => {
    // A gated canvas root visited signed-out must NOT show the generic welcome page —
    // it should reach the login redirect (which now carries a returnTo to the canvas).
    const res = await app(oidc).request("/", {
      headers: { ...HTML, host: "dusky-thistle-abc.canvas-drop.com" },
    });
    expect(res.status).toBe(418);
    expect(await res.text()).toBe("FELL_THROUGH");
  });

  it("falls through to the dashboard when a session cookie is present", async () => {
    const res = await app(oidc).request("/", { headers: SIGNED_IN });
    expect(res.status).toBe(418);
    expect(await res.text()).toBe("FELL_THROUGH");
  });

  it("falls through when a guest/public principal is already set", async () => {
    const a = new Hono<AppEnv>();
    a.use("*", async (c, next) => {
      c.set("principal", { kind: "guest", canvasId: "c1" } as never);
      await next();
    });
    a.use("*", landingGate({ config: oidc }));
    a.all("*", (c) => c.text("FELL_THROUGH", 418));
    const res = await a.request("/", { headers: HTML });
    expect(res.status).toBe(418);
  });

  it("never intercepts non-root paths", async () => {
    const res = await app(oidc).request("/gallery", { headers: HTML });
    expect(res.status).toBe(418);
  });

  it("never intercepts non-GET methods", async () => {
    const res = await app(oidc).request("/", { method: "POST", headers: HTML });
    expect(res.status).toBe(418);
  });

  it("is inert in proxy mode (IAP fronts the app)", async () => {
    const res = await app(proxy).request("/", { headers: HTML });
    expect(res.status).toBe(418);
  });

  it("is inert in dev mode (always signed in → dashboard)", async () => {
    const res = await app(dev).request("/", { headers: HTML });
    expect(res.status).toBe(418);
  });
});
