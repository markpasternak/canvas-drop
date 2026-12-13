import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CaptureContext, CapturePage } from "./capture.js";
import { captureCanvas, RENDITION_SIZES } from "./capture.js";
import { captureLaunchArgs } from "./capture-network.js";
import { CAPTURE_TOKEN_HEADER } from "./capture-token.js";
import { launchChromiumWithChromeFallback } from "./playwright-browser.js";

/**
 * Real-Chromium proof for the capture engine (plan 004 / U4). Drives a genuine
 * headless browser against a tiny local HTTP page. Gated on env so it runs only when
 * an operator opts in (and Chromium is installed) — enabled in the Handoff job, skipped by default like
 * `integration/real-infra.test.ts`. Run locally with:
 *   CANVAS_DROP_TEST_SCREENSHOTS=1 pnpm exec vitest run apps/server/src/screenshots/capture.integration.test.ts
 */
const RUN = process.env.CANVAS_DROP_TEST_SCREENSHOTS === "1";

describe.skipIf(!RUN)("captureCanvas — real Chromium (opt-in)", () => {
  it("renders an isolated phone proof with local assets and bounded height", async () => {
    const { renderSite } = await import("./workspace.js");
    const data = Buffer.from('{"height":1320}');
    const html = Buffer.from(
      '<!doctype html><style>body{background:#a00}</style><body><script>fetch("./canvas-view.json").then(r=>r.json()).then(d=>document.body.style.height=d.height+"px");addEventListener("scroll",()=>{if(scrollY>0)document.body.style.height="1800px"})</script><img src="https://outside.invalid/a.png">',
    );
    const frame = await renderSite(
      { get: async (key) => (key.endsWith("data") ? data : html) },
      "isolated",
      {
        "index.html": { size: html.length, hash: "test", mime: "text/html" },
        "canvas-view.json": { size: data.length, hash: "data", mime: "application/json" },
      },
      { source: "draft", theme: "dark", device: "phone", full: true },
      { sandbox: false, timeoutMs: 12000 },
    );
    expect(frame).toMatchObject({
      image: expect.stringMatching(/^data:image\/webp/),
      height: expect.any(Number),
    });
    if (!frame.image) throw Error(frame.reason);
    const meta = await sharp(Buffer.from(frame.image.split(",")[1] ?? "", "base64")).metadata();
    expect(meta.width).toBe(390);
    expect(meta.height).toBeGreaterThanOrEqual(1800);
    expect(meta.height).toBeLessThanOrEqual(4096);
  }, 20000);
  let server: Server;
  let origin: string;
  // biome-ignore lint/suspicious/noExplicitAny: Playwright Browser, loaded dynamically when opted in.
  let browser: any;

  const seenHosts: string[] = [];
  let rangeToken: string | string[] | undefined;

  beforeAll(async () => {
    const clip = readFileSync(new URL("../../../../scripts/fixtures/media.mp4", import.meta.url));
    const tone = readFileSync(new URL("../../../../scripts/fixtures/mono.webm", import.meta.url));
    server = createServer((req, res) => {
      if (req.headers.host) seenHosts.push(req.headers.host);
      if (req.url === "/movie" || req.url === "/tone") {
        const movie = req.url === "/tone" ? tone : clip;
        const range = req.headers.range;
        const start = Number(range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
        const end = Math.min(
          movie.length - 1,
          Number(range?.match(/-(\d+)/)?.[1] ?? movie.length - 1),
        );
        if (range && req.url === "/movie")
          rangeToken = req.headers[CAPTURE_TOKEN_HEADER.toLowerCase()];
        res.writeHead(range ? 206 : 200, {
          "content-type": req.url === "/tone" ? "video/webm" : "video/mp4",
          "content-disposition": "inline",
          "accept-ranges": "bytes",
          "content-length": end - start + 1,
          ...(range ? { "content-range": `bytes ${start}-${end}/${movie.length}` } : {}),
        });
        res.end(movie.subarray(start, end + 1));
        return;
      }
      if (req.url === "/hold") {
        // Only closing the page releases the request.
        res.writeHead(200, { "content-type": "video/mp4" });
        res.flushHeaders();
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url === "/css") {
        res.end('<!doctype html><body style="background:lime"><script>fetch("/data")</script>');
        return;
      }
      if (req.url === "/delayed") {
        res.end(
          '<!doctype html><body><svg style="display:none"></svg><main></main><script>fetch("/data").then(r=>r.json()).then(data=>{document.body.style.background=data.color;document.querySelector("main").textContent="Loaded"})</script>',
        );
        return;
      }
      if (req.url === "/data") {
        setTimeout(() => res.end(JSON.stringify({ color: "lime" })), 2100);
        return;
      }
      if (req.url === "/busy") {
        res.end(
          '<!doctype html><body style="background:lime"><video preload="metadata" src="/hold"></video><script>fetch("/hold")</script>',
        );
        return;
      }
      if (req.url === "/wide") {
        res.end(
          '<!doctype html><body style="margin:0;width:1440px;height:960px;background:red"><div style="margin-left:900px;height:100%;background:lime"></div><script type="application/json">"' +
            "x".repeat(18 * 1024 * 1024) +
            '"</script>',
        );
        return;
      }
      if (req.url === "/smooth") {
        // A long page that animates scrolls: a red hero over a tall white body.
        res.end(
          "<!doctype html><html style='scroll-behavior:smooth'><body style='margin:0;background:#fff'>" +
            "<div style='height:960px;background:#f00'></div><div style='height:12000px'></div></body></html>",
        );
        return;
      }
      res.end("<!doctype html><html><body style='background:#123'><h1>hi</h1></body></html>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { chromium } = await import("playwright");
    browser = await launchChromiumWithChromeFallback(chromium);
  });

  afterAll(async () => {
    await browser?.close();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("captures a real page into valid WebP renditions", async () => {
    const context = (await browser.newContext()) as unknown as CaptureContext;
    const out = await captureCanvas({
      context,
      url: `${origin}/`,
      token: "tok",
      timeoutMs: 15_000,
    });
    const og = await sharp(out.og).metadata();
    expect(og.format).toBe("webp");
    expect(og.width).toBe(RENDITION_SIZES.og.width);
    // biome-ignore lint/suspicious/noExplicitAny: real Playwright context close
    await (context as any).close();
  });

  it("shoots the top of a page that sets scroll-behavior: smooth, not mid-scroll", async () => {
    const context = (await browser.newContext()) as unknown as CaptureContext;
    const out = await captureCanvas({
      context,
      url: `${origin}/smooth`,
      token: "tok",
      timeoutMs: 15_000,
    });
    // The whole frame is the red hero. Caught mid-scroll it would be white page body.
    const { data } = await sharp(out.card).resize(1, 1).raw().toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(200);
    expect(data[1]).toBeLessThan(60);
    // biome-ignore lint/suspicious/noExplicitAny: real Playwright context close
    await (context as any).close();
  });

  it("captures a decoded standalone MP4 frame using the authenticated range request", async () => {
    const context = await browser.newContext();
    try {
      const out = await captureCanvas({
        context,
        url: `${origin}/movie`,
        token: "movie-token",
        timeoutMs: 6000,
      });
      expect(rangeToken).toBe("movie-token");
      // The fixture has bright bands. A blank player, the chrome and error text are gray.
      const pixels = await sharp(out.card).resize(60, 40).removeAlpha().raw().toBuffer();
      let color = 0;
      for (let i = 0; i < pixels.length; i += 3) {
        const rgb = pixels.subarray(i, i + 3);
        if (Math.max(...rgb) - Math.min(...rgb) > 80) color++;
      }
      expect(color).toBeGreaterThan(1000);
    } finally {
      await context.close();
    }
  });

  it("keeps the player visible for audio-only WebM served as video/webm", async () => {
    const context = await browser.newContext();
    try {
      const out = await captureCanvas({
        context,
        url: `${origin}/tone`,
        token: "tok",
        timeoutMs: 6000,
      });
      const stats = await sharp(out.card).stats();
      expect(stats.channels[0]?.max).toBeGreaterThan(180);
      expect(stats.channels[0]?.min).toBeLessThan(80);
    } finally {
      await context.close();
    }
  });

  it.each(["busy", "delayed", "css"])(
    "waits for content without requiring network idle on /%s",
    async (path) => {
      const context = await browser.newContext();
      try {
        const out = await captureCanvas({
          context,
          url: `${origin}/${path}`,
          token: "tok",
          timeoutMs: 6000,
        });
        const pixel = await sharp(out.card).resize(1, 1).raw().toBuffer();
        expect(pixel[1]).toBeGreaterThan(200);
        expect(pixel[0]).toBeLessThan(60);
      } finally {
        await context.close();
      }
    },
  );

  it("keeps the right side of a large fixed-width page with a slow resize", async () => {
    const context = await browser.newContext();
    try {
      const page: CapturePage = await context.newPage();
      // Make renderer contention deterministic, still doing both real Chromium resizes.
      const resize = page.setViewportSize.bind(page);
      page.setViewportSize = async (size) => {
        if (size.width === 1440) await new Promise((resolve) => setTimeout(resolve, 1200));
        await resize(size);
      };
      const out = await captureCanvas({
        context: { newPage: async () => page },
        url: `${origin}/wide`,
        token: "tok",
        timeoutMs: 15000,
      });
      const right = await sharp(out.card)
        .extract({ left: 1100, top: 200, width: 30, height: 30 })
        .resize(1, 1)
        .raw()
        .toBuffer();
      expect(right[1]).toBeGreaterThan(200);
      expect(right[0]).toBeLessThan(60);
    } finally {
      await context.close();
    }
  });

  // R3: subdomain-mode capture hits the canvas's real subdomain URL, which the
  // browser's host-resolver rules map to the loopback server. This proves the
  // mechanism end-to-end: a browser launched with `--host-resolver-rules=MAP <host>
  // 127.0.0.1:<port>` reaches our loopback server AND the request carries the real
  // subdomain Host (so resolveRequest would pick the right canvas).
  it("reaches the loopback server with the right Host via host-resolver-rules", async () => {
    seenHosts.length = 0;
    const port = (server.address() as AddressInfo).port;
    const fakeHost = "quiet-otter.canvases.example.com";
    const { chromium } = await import("playwright");
    const mapped = await launchChromiumWithChromeFallback(chromium, {
      args: [`--host-resolver-rules=MAP ${fakeHost} 127.0.0.1:${port}`],
    });
    try {
      const context = (await mapped.newContext()) as unknown as CaptureContext;
      const out = await captureCanvas({
        context,
        url: `http://${fakeHost}/`, // resolves to the loopback server
        token: "tok",
        timeoutMs: 15_000,
      });
      expect((await sharp(out.og).metadata()).format).toBe("webp");
      expect(seenHosts).toContain(fakeHost); // server saw the real subdomain Host
    } finally {
      await mapped.close();
    }
  });
});

describe.skipIf(!RUN)("capture browser network fence — real Chromium (opt-in, audit #8)", () => {
  let instance: Server;
  let probe: Server;
  let instancePort = 0;
  let probePort = 0;
  const probeHits: string[] = [];

  /** A page that reaches for another local service every way it can. */
  const egressPage = (target: string) =>
    "<!doctype html><html><body><script>" +
    `fetch('http://${target}/fetch',{mode:'no-cors'}).catch(()=>{});` +
    `new Image().src='http://${target}/img';` +
    `try{new WebSocket('ws://${target}/ws')}catch(e){}` +
    `navigator.sendBeacon&&navigator.sendBeacon('http://${target}/beacon','x');` +
    "</script><h1>egress</h1></body></html>";

  beforeAll(async () => {
    probe = createServer((req, res) => {
      probeHits.push(req.url ?? "");
      res.end("hit");
    });
    probe.on("upgrade", (req, socket) => {
      probeHits.push(req.url ?? "");
      socket.destroy();
    });
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
    probePort = (probe.address() as AddressInfo).port;
    instance = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(egressPage(`127.0.0.1:${probePort}`));
    });
    await new Promise<void>((r) => instance.listen(0, "127.0.0.1", r));
    instancePort = (instance.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((r) => instance.close(() => r()));
    await new Promise<void>((r) => probe.close(() => r()));
  });

  async function visit(args: string[], url = `http://127.0.0.1:${instancePort}/`) {
    const { chromium } = await import("playwright");
    const browser = await launchChromiumWithChromeFallback(chromium, { args });
    try {
      const page = await browser.newPage();
      await page.goto(url, { waitUntil: "load" });
      expect(await page.textContent("h1")).toBe("egress");
      await page.waitForTimeout(1500);
    } finally {
      await browser.close();
    }
  }

  it("control: without the fence the page reaches the other local service", async () => {
    probeHits.length = 0;
    await visit([]);
    expect(probeHits.length).toBeGreaterThan(0);
  });

  it("with the launch fence the instance page loads but nothing reaches the other service", async () => {
    probeHits.length = 0;
    await visit(
      captureLaunchArgs({ urlMode: "path", baseUrl: "http://x.test", port: instancePort }),
    );
    expect(probeHits).toEqual([]);
  });

  it("subdomain mode: a canvas host resolves to the instance; other services stay fenced", async () => {
    probeHits.length = 0;
    await visit(
      captureLaunchArgs({
        urlMode: "subdomain",
        baseUrl: "http://canvases.test",
        port: instancePort,
      }),
      "http://demo.canvases.test/",
    );
    expect(probeHits).toEqual([]);
  });
});
