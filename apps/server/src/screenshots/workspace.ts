import { Buffer } from "node:buffer";
import { checkLocalReferences } from "@canvas-drop/shared";
import type { Manifest } from "@canvas-drop/shared/db";
import sharp from "sharp";
import { decodeAssetPath, resolveAsset } from "../canvas/asset-resolver.js";
import { rootEntry } from "../canvas/manifest.js";
import { mimeFor } from "../canvas/mime.js";
import { blobKey } from "../canvas/storage-keys.js";
import type { StorageDriver } from "../storage/driver.js";
import { captureDeadline } from "./deadline.js";
import { launchChromiumWithChromeFallback } from "./playwright-browser.js";

type Read = Pick<StorageDriver, "get">;
export const devices = {
  desktop: { width: 1280, height: 800 },
  tablet: { width: 820, height: 1080 },
  phone: { width: 390, height: 844 },
};
export interface ViewportRequest {
  device: keyof typeof devices;
  theme: "light" | "dark";
  full: boolean;
  source: "live" | "draft";
}
export async function inspectSite(
  storage: Read,
  id: string,
  manifest: Manifest,
  pathMode: boolean,
) {
  const root = rootEntry(manifest);
  const home = root.path;
  const issues = new Set<string>();
  if (!home) issues.add("Choose a file link. This project has no home page.");
  const paths = new Set(Object.keys(manifest));
  const pages = [...paths]
    .filter((p) => /\.(?:html?|css)$/i.test(p))
    .sort((a, b) => (a === home ? -1 : b === home ? 1 : a.localeCompare(b)));
  let inspected = 0;
  for (const p of pages.slice(0, 12)) {
    const entry = manifest[p];
    if (!entry || entry.size > 262144) continue;
    const body = await storage.get(blobKey(id, entry.hash)).catch(() => null);
    if (!body) continue;
    inspected++;
    for (const issue of checkLocalReferences(
      p,
      Buffer.from(body).toString("utf8"),
      paths,
      pathMode,
      p === home ? "index.html" : p,
    )) {
      if (issues.size < 12) issues.add(issue.slice(0, 240));
    }
  }
  return {
    home,
    site: !!home && root.reason !== "file" && root.reason !== "media",
    inspected,
    total: pages.length,
    issues: [...issues],
  };
}

// A dedicated offline process. No session, tokens, cookies, remote scripts or browser
// state from the cover worker. Every fulfilled request comes from this one manifest.
let occupied = false;
export async function renderSite(
  storage: Read,
  id: string,
  manifest: Manifest,
  options: ViewportRequest,
  settings: { sandbox: boolean; timeoutMs: number },
) {
  if (occupied) return { reason: "Another preview is rendering. Try again shortly." };
  occupied = true;
  const deadline = captureDeadline(Math.min(15000, settings.timeoutMs));
  try {
    const { chromium } = await import("playwright");
    const browser = await deadline.open(
      launchChromiumWithChromeFallback(chromium, {
        chromiumSandbox: settings.sandbox,
        timeout: deadline.remaining(),
        args: [
          "--host-resolver-rules=MAP * ~NOTFOUND",
          "--proxy-server=http://egress-blocked.invalid:9",
          "--proxy-bypass-list=<-loopback>",
          "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
          "--disable-background-networking",
        ],
      }),
    );
    try {
      return await deadline.wait(
        (async () => {
          const viewport = devices[options.device];
          const context = await browser.newContext({
            viewport,
            colorScheme: options.theme,
            deviceScaleFactor: 1,
            serviceWorkers: "block",
            acceptDownloads: false,
            offline: true,
          });
          const origin = "https://canvas.invalid";
          let bytes = 24 * 1024 * 1024,
            requests = 120,
            omitted = 0;
          await context.route("**/*", async (route) => {
            try {
              const req = route.request();
              const url = new URL(req.url());
              const path = decodeAssetPath(url.pathname.slice(1));
              const hit =
                path !== null && url.origin === origin && req.method() === "GET"
                  ? resolveAsset(manifest, path, false)
                  : null;
              const entry = hit && Object.hasOwn(manifest, hit.path) ? manifest[hit.path] : null;
              if (
                !hit ||
                !entry ||
                --requests < 0 ||
                entry.size > bytes ||
                entry.size > 12 * 1024 * 1024
              ) {
                omitted++;
                await route.abort();
                return;
              }
              bytes -= entry.size;
              const data = await storage.get(blobKey(id, entry.hash));
              if (!data || data.byteLength !== entry.size) {
                omitted++;
                await route.abort();
                return;
              }
              await route.fulfill({
                contentType: mimeFor(hit.path).contentType,
                body: Buffer.from(data),
                headers: {
                  "Content-Security-Policy":
                    "default-src 'self' data: blob: 'unsafe-inline'; connect-src https://canvas.invalid; frame-src 'none'; worker-src 'none'; form-action 'none'; object-src 'none'; base-uri 'none'",
                  "X-Content-Type-Options": "nosniff",
                },
              });
            } catch {
              await route.abort().catch(() => {});
            }
          });
          const page = await context.newPage();
          let scriptErrors = 0;
          page.on("pageerror", () => {
            scriptErrors++;
          });
          page.on("popup", (other) => void other.close().catch(() => {}));
          await page.goto(`${origin}/`, { waitUntil: "load", timeout: deadline.remaining() });
          await page.waitForTimeout(300);
          const devtools = await context.newCDPSession(page);
          if (options.full) {
            const first = await devtools.send("Page.getLayoutMetrics");
            for (
              let y = viewport.height;
              y < Math.min(4096, first.cssContentSize.height);
              y += viewport.height
            ) {
              await page.evaluate(`window.scrollTo({top:${y},behavior:'instant'})`);
              await page.waitForTimeout(95);
            }
            await page.evaluate("window.scrollTo({top:0,behavior:'instant'})");
            await page.waitForTimeout(95);
          }
          const { cssContentSize: dimensions } = await devtools.send("Page.getLayoutMetrics");
          const height = options.full
            ? Math.min(4096, Math.max(viewport.height, Number(dimensions.height) || 0))
            : viewport.height;
          const shot = await devtools.send("Page.captureScreenshot", {
            format: "png",
            captureBeyondViewport: true,
            clip: { x: 0, y: 0, width: viewport.width, height, scale: 1 },
          });
          const png = Buffer.from(shot.data, "base64");
          const encoded = await sharp(png, { limitInputPixels: 6_000_000 })
            .webp({ quality: 79 })
            .toBuffer();
          if (encoded.length > 1200000)
            return { reason: "The preview is too detailed. Try a shorter view." };
          return {
            image: `data:image/webp;base64,${encoded.toString("base64")}`,
            height,
            overflow: Number(dimensions.width) > viewport.width + 1,
            truncated: options.full && Number(dimensions.height) > height,
            scriptErrors,
            omitted,
          };
        })(),
      );
    } finally {
      await deadline.close(browser);
    }
  } catch {
    return { reason: "Preview unavailable. Open the editor to check this page." };
  } finally {
    occupied = false;
  }
}
