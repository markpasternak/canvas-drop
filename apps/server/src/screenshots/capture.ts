import sharp from "sharp";
import type { ScreenshotRendition } from "../canvas/storage-keys.js";
import { CAPTURE_TOKEN_HEADER } from "./capture-token.js";
import { captureDeadline } from "./deadline.js";

/**
 * Capture engine (plan 004 / U4). Renders one canvas (at a pinned version) in a
 * provided, already-open browser context and produces the WebP preview renditions.
 *
 * The worker (U5) owns the single persistent browser and its lifecycle (KTD-4); this
 * function takes a fresh `BrowserContext` per job, drives one page, and returns the
 * encoded bytes — it never launches or closes the browser. Structurally-typed against
 * a minimal {@link CaptureContext} so it is unit-testable with a fake page (no real
 * Chromium); the worker passes a real Playwright context cast to this shape.
 *
 * Safety (KTD-5 / R7): primitives + outbound network are **neutered** — only
 * same-origin GETs (the canvas's own static assets) are allowed; everything else
 * (cross-origin fetch, same-origin POSTs = AI/KV writes, WebSocket upgrades) is
 * aborted. So a capture makes no AI spend and cannot reach the internal network.
 * Dialogs are auto-dismissed; a hard wall-clock timeout bounds a slow/looping canvas.
 */

/** A compact 3:2 desktop view makes small tools legible in a cover. The worker's
 *  existing 2x density keeps the master larger than the card rendition. Fixed-width
 *  layouts (or an unreadable layout) fall back to the original desktop viewport. */
export const CAPTURE_VIEWPORT = { width: 900, height: 600 } as const;
export const CAPTURE_FALLBACK_VIEWPORT = { width: 1440, height: 960 } as const;

/** Target pixel size per rendition (sharp `cover` crop from the master). `card`/`thumb`
 *  are 3:2 to match the dashboard/gallery cover regions (no off-aspect cropping); `og`
 *  stays the 1200x630 link-unfurl standard. */
export const RENDITION_SIZES: Record<ScreenshotRendition, { width: number; height: number }> = {
  og: { width: 1200, height: 630 },
  card: { width: 1200, height: 800 },
  thumb: { width: 600, height: 400 },
};

const WEBP_QUALITY = 80;

/** Node-side ceiling on the in-page settle (its own ~3 s budget plus headroom). */
export const SETTLE_DEADLINE_MS = 5_000;
/** The page can replace its own timers or hang, so layout probing is bounded in Node. */
export const LAYOUT_PROBE_DEADLINE_MS = 1_000;
/** A renderer that did not answer the probe may also fail to acknowledge a resize. */
export const FALLBACK_RESIZE_DEADLINE_MS = 4_000;

/** Return `p`'s value, or undefined on failure/deadline. */
async function withDeadline<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p.catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// ── Minimal structural types (real Playwright Page/Context satisfy these) ──────
export interface CaptureRoute {
  request(): { url(): string; method(): string };
  continue(): Promise<void>;
  abort(): Promise<void>;
}
export interface CapturePage {
  setExtraHTTPHeaders(headers: Record<string, string>): Promise<void>;
  route(pattern: string, handler: (route: CaptureRoute) => unknown): Promise<void>;
  on(event: "dialog", handler: (d: { dismiss(): Promise<void> }) => unknown): void;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  goto(
    url: string,
    opts: { waitUntil: "domcontentloaded"; timeout: number },
  ): Promise<{ ok(): boolean; headers(): Record<string, string> } | null>;
  waitForLoadState(state: "networkidle", opts: { timeout: number }): Promise<void>;
  evaluate<T>(fn: () => T | Promise<T>): Promise<T>;
  waitForTimeout(ms: number): Promise<void>;
  // `animations: "disabled"` fast-forwards finite animations to their END state, so a
  // page with entrance/stagger/fade-in effects renders fully (not caught mid-fade).
  screenshot(opts?: {
    type?: "png";
    timeout?: number;
    animations?: "disabled" | "allow";
  }): Promise<Uint8Array>;
  close(): Promise<void>;
}
export interface CaptureContext {
  newPage(): Promise<CapturePage>;
}

export interface CaptureInput {
  context: CaptureContext;
  /** Fully-resolved internal URL to render (the worker resolves URL mode). */
  url: string;
  /** Server-minted capture token (U3); presented as the internal capture header. */
  token: string;
  /** Hard wall-clock timeout (ms) for load + screenshot. */
  timeoutMs: number;
}

export type CaptureResult = Record<ScreenshotRendition, Uint8Array>;

/** Minimal browser globals `settleForCapture` touches — typed locally so this file
 *  compiles under the server tsconfig (no DOM lib); the real values exist at runtime. */
type CaptureImg = {
  complete: boolean;
  getBoundingClientRect: () => { top: number; bottom: number };
  addEventListener: (type: string, cb: () => void, opts: { once: boolean }) => void;
};
type CaptureWindow = {
  innerWidth?: number;
  innerHeight?: number;
  scrollTo?: (opts: { top: number; left: number; behavior: "instant" }) => void;
  document?: {
    documentElement?: { scrollWidth?: number };
    body?: { scrollHeight?: number; scrollWidth?: number };
    fonts?: { ready?: Promise<unknown> };
    images?: ArrayLike<CaptureImg>;
  };
};

/** Runs in the page. Only a verified fit keeps the compact viewport; >=2px of
 *  horizontal overflow, missing metrics, or invalid values use the wider fallback.
 *  This deliberately does not guess which DOM content is safe to crop. */
function compactLayoutFits(): boolean {
  const w = globalThis as unknown as CaptureWindow;
  const width = w.innerWidth;
  const rootWidth = w.document?.documentElement?.scrollWidth;
  const bodyWidth = w.document?.body?.scrollWidth;
  if (
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof rootWidth !== "number" ||
    !Number.isFinite(rootWidth) ||
    rootWidth <= 0 ||
    typeof bodyWidth !== "number" ||
    !Number.isFinite(bodyWidth) ||
    bodyWidth <= 0
  )
    return false;
  return Math.max(rootWidth, bodyWidth) < width + 2;
}

/**
 * Runs IN THE BROWSER (serialized by page.evaluate): scroll the page in viewport-sized
 * steps to trigger lazy media + scroll-revealed content, return to the top for the shot,
 * then wait (within a ~3s budget) for web fonts and above-the-fold images to load. Pure
 * and dependency-free so it serializes cleanly; reads globals via a typed `globalThis`.
 *
 * Every scroll is `behavior: "instant"`. A page that sets `scroll-behavior: smooth` would
 * otherwise animate each jump, so the return to the top was still in flight when the
 * screenshot fired and the cover showed a stretch of empty page further down.
 */
async function settleForCapture(): Promise<void> {
  const w = globalThis as unknown as CaptureWindow;
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const budget = 3000;
  const start = Date.now();
  const vh = w.innerHeight ?? 900;
  const max = w.document?.body?.scrollHeight ?? vh;
  if (typeof w.scrollTo === "function") {
    for (let y = vh; y < max && Date.now() - start < budget; y += vh) {
      w.scrollTo({ top: y, left: 0, behavior: "instant" });
      await sleep(100);
    }
    w.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }
  const fonts = w.document?.fonts?.ready ?? Promise.resolve();
  const images = w.document?.images;
  const imgWait = images
    ? Promise.all(
        Array.from(images)
          .filter((i) => {
            const b = i.getBoundingClientRect();
            return b.top < vh && b.bottom > 0;
          })
          .map((i) =>
            i.complete
              ? undefined
              : new Promise<void>((res) => {
                  i.addEventListener("load", () => res(), { once: true });
                  i.addEventListener("error", () => res(), { once: true });
                }),
          ),
      )
    : Promise.resolve([]);
  await Promise.race([
    Promise.all([fonts, imgWait]),
    sleep(Math.max(0, budget - (Date.now() - start))),
  ]);
}

/** While requests are outstanding a blank app root can still be waiting for
 *  data. Allow it to paint before settling fonts and layout. The outer Node
 *  deadline also covers pages that replace their own timers. */
async function waitForContent(): Promise<boolean> {
  const { document } = globalThis as unknown as {
    document: {
      body?: { innerText: string };
      querySelectorAll(selector: string): ArrayLike<{
        checkVisibility(options: {
          visibilityProperty: boolean;
          opacityProperty: boolean;
        }): boolean;
        getBoundingClientRect(): { width: number; height: number };
      }>;
    };
  };
  for (let i = 0; i < 45; i++) {
    if (
      // biome-ignore lint/performance/useDomNodeTextContent: Only rendered text counts. Skip inline scripts and hidden app templates.
      document.body?.innerText.trim() ||
      Array.from(document.querySelectorAll("canvas,svg,video,audio,img,iframe,object,embed")).some(
        (element) => {
          const { width, height } = element.getBoundingClientRect();
          return (
            width > 0 &&
            height > 0 &&
            element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
          );
        },
      )
    )
      return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/** Only for Chromium's own media document. An authored HTML player's controls,
 *  playback and positioning belong to the page. Wait for data at the playhead
 *  before pausing and filling the cover with the source aspect ratio intact. */
async function prepareMedia(): Promise<boolean> {
  const { document } = globalThis as unknown as {
    document: {
      querySelector(selector: string): {
        error: unknown;
        readyState: number;
        videoWidth?: number;
        controls: boolean;
        style: { width: string; height: string; objectFit: string };
        pause(): void;
        addEventListener(event: string, handler: () => void, opts: { once: boolean }): void;
      } | null;
    };
  };
  const media = document.querySelector("video, audio");
  if (!media || media.error) return false;
  if (media.readyState < 2) {
    await new Promise<void>((resolve) => {
      media.addEventListener("loadeddata", () => resolve(), { once: true });
      media.addEventListener("error", () => resolve(), { once: true });
    });
  }
  if (media.error || media.readyState < 2) return false;
  media.pause();
  // A WebM or MP4 can contain only audio even when served with a video MIME type.
  if (media.videoWidth) {
    media.controls = false;
    media.style.width = "100%";
    media.style.height = "100%";
    media.style.objectFit = "contain";
  }
  return true;
}

/** Render `url` and return the encoded WebP renditions. Throws on timeout/failure;
 *  always closes the page it opened (the browser/context belong to the caller). */
export async function captureCanvas(input: CaptureInput): Promise<CaptureResult> {
  const deadline = captureDeadline(input.timeoutMs);
  const page = await deadline.open(input.context.newPage());
  try {
    return await deadline.wait(renderPage(input, page));
  } finally {
    await deadline.close(page);
  }
}

async function renderPage(input: CaptureInput, page: CapturePage): Promise<CaptureResult> {
  const origin = new URL(input.url).origin;
  // Dialogs would otherwise block the page (and the worker) indefinitely.
  page.on("dialog", (d) => {
    void d.dismiss();
  });
  await page.setExtraHTTPHeaders({ [CAPTURE_TOKEN_HEADER]: input.token });
  // Neuter (R7): allow only the canvas's own static GETs. Abort cross-origin and
  // non-GET (AI/KV writes), AND same-origin GETs to the runtime/primitive API
  // (`/v1/...`) so a captured canvas's JS can't read KV/files/me() as the
  // owner-equivalent capture principal during render — the "primitives are neutered"
  // invariant covers reads too, not just writes (review #4/#5). Static assets and the
  // SDK (`/sdk/...`) stay allowed.
  await page.route("**/*", (route) => {
    const req = route.request();
    // Compare PARSED origins, not a string prefix: `startsWith(origin)` would let a
    // sibling host like `<slug>.<base>.attacker.com` pass the gate (it has `origin`
    // as a prefix), and since the host-resolver wildcard only maps `*.<base>` that
    // request would resolve via real DNS and leave the box — carrying the capture
    // token to an attacker host. Origin equality closes that egress hole.
    let sameOrigin = false;
    let pathname = "";
    try {
      const u = new URL(req.url());
      sameOrigin = u.origin === origin;
      pathname = u.pathname;
    } catch {}
    const allowed = req.method() === "GET" && sameOrigin && !pathname.startsWith("/v1/");
    void (allowed ? route.continue() : route.abort());
  });
  await page.setViewportSize({ ...CAPTURE_VIEWPORT });
  const response = await page.goto(input.url, {
    waitUntil: "domcontentloaded",
    timeout: input.timeoutMs,
  });
  if (!response?.ok()) throw new Error("Capture navigation failed");
  if (/^(video|audio)\//i.test(response.headers()["content-type"] ?? "")) {
    if ((await withDeadline(page.evaluate(prepareMedia), SETTLE_DEADLINE_MS)) !== true) {
      throw new Error("Capture media failed to decode or timed out");
    }
  } else {
    // A stream or a background fetch can stay open well after the page paints.
    // Let ordinary pages finish their requests, without requiring network idle.
    try {
      await page.waitForLoadState("networkidle", { timeout: 1500 });
    } catch (error) {
      if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
      // Hidden media templates are not a frame. Conversely, CSS-only artwork
      // need not have text or media if the outstanding requests finish.
      const ready = Promise.any([
        page.evaluate(waitForContent),
        page.waitForLoadState("networkidle", { timeout: SETTLE_DEADLINE_MS }).then(() => true),
      ]);
      if ((await withDeadline(ready, SETTLE_DEADLINE_MS)) !== true) {
        throw new Error("Capture still waiting for page content");
      }
    }
  }
  // Smart settle (runs in the browser, ~3s self-budget, best-effort): scroll the page
  // top→bottom to trigger lazy-loaded media and scroll-revealed/IntersectionObserver
  // content, scroll back to the TOP for the capture, then wait for web fonts and the
  // above-the-fold images to finish — so the hero isn't shot with a fallback font or
  // blank/half-loaded media. Any failure (no DOM in a unit test, a hung asset) is
  // swallowed by the outer .catch; the Promise.race caps the total wait.
  // That in-page budget runs on the page's own timers, which canvas code can replace,
  // so a Node-side deadline bounds it too: past it we capture as-is (page.close in the
  // finally block ends the still-pending evaluate).
  await withDeadline(page.evaluate(settleForCapture), SETTLE_DEADLINE_MS);
  const compactFits = await withDeadline(
    Promise.resolve().then(() => page.evaluate(compactLayoutFits)),
    LAYOUT_PROBE_DEADLINE_MS,
  );
  if (compactFits !== true) {
    const resized = await withDeadline(
      Promise.resolve()
        .then(() => page.setViewportSize({ ...CAPTURE_FALLBACK_VIEWPORT }))
        .then(() => true),
      FALLBACK_RESIZE_DEADLINE_MS,
    );
    if (resized !== true) throw new Error("Capture fallback resize failed or timed out");
    // Resizing can change responsive layout and reveal different lazy content.
    // Repeat the same bounded settle and return to the top before the shot.
    await withDeadline(page.evaluate(settleForCapture), SETTLE_DEADLINE_MS);
  }
  // A short paint settle after returning to the top.
  await page.waitForTimeout(150).catch(() => {});
  // `animations: "disabled"` fast-forwards finite animations to completion, so
  // entrance/stagger effects render in their final state instead of mid-fade. The
  // timeout bounds a canvas that wedges the renderer after navigation.
  const master = await page.screenshot({
    type: "png",
    timeout: input.timeoutMs,
    animations: "disabled",
  });
  return encodeRenditions(master);
}

/** Max input pixels sharp will decode (~40 MP). Our 2x capture masters are <=5.6 MP, so
 *  this only bites the custom-preview upload path, where the bytes are owner-supplied:
 *  it caps decode-time memory (a decompression-bomb image throws instead of allocating
 *  hundreds of MB of raw bitmap on a small VPS). The caller turns the throw into a 400. */
const MAX_INPUT_PIXELS = 40_000_000;

/** Max bytes of an owner-uploaded custom preview image (HTTP PUT /:id/preview and MCP
 *  set_canvas_preview). Fixed on purpose: it bounds the sharp decode input, so it does
 *  not follow the configurable deploy per-file limit. */
export const PREVIEW_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

/** sharp: PNG master → one WebP per rendition (`cover` crop to each target size). */
export async function encodeRenditions(masterPng: Uint8Array): Promise<CaptureResult> {
  const out = {} as CaptureResult;
  for (const rendition of Object.keys(RENDITION_SIZES) as ScreenshotRendition[]) {
    const { width, height } = RENDITION_SIZES[rendition];
    const buf = await sharp(masterPng, { limitInputPixels: MAX_INPUT_PIXELS })
      .resize(width, height, { fit: "cover" })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
    out[rendition] = new Uint8Array(buf);
  }
  return out;
}
