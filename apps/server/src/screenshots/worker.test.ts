import { type Config, loadConfig } from "@canvas-drop/shared";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";
import type { DbClient } from "../db/factory.js";
import { canvasesRepository } from "../db/repositories/canvases.js";
import { screenshotsRepository } from "../db/repositories/screenshots.js";
import { usersRepository } from "../db/repositories/users.js";
import { makeTestDb } from "../db/testing.js";
import { memStorage } from "../storage/mem.js";
import type { CaptureResult } from "./capture.js";
import { clearCustomCover, readGatedCover, uploadCover } from "./custom-preview.js";
import { type CaptureBrowser, type ScreenshotWorkerDeps, screenshotWorker } from "./worker.js";

const silent = pino({ level: "silent" });
const VERSION = "0190b000-0000-7000-8000-0000000000a1";

const cfg = (extra: Record<string, string> = {}): Config =>
  loadConfig({ CANVAS_DROP_AUTH_MODE: "dev", CANVAS_DROP_SCREENSHOTS: "on", ...extra });

const fakeRenditions = (): CaptureResult => ({
  og: new Uint8Array([1]),
  card: new Uint8Array([2]),
  thumb: new Uint8Array([3]),
});

/** A fake persistent browser that counts launches, contexts, and closes. */
function fakeBrowser() {
  const state = { launches: 0, contexts: 0, closed: 0, contextClosed: 0 };
  const launch = async (): Promise<CaptureBrowser> => {
    state.launches += 1;
    return {
      async newContext() {
        state.contexts += 1;
        return {
          newPage: async () => {
            throw new Error("capture is stubbed in this test");
          },
          async close() {
            state.contextClosed += 1;
          },
        };
      },
      async close() {
        state.closed += 1;
      },
    };
  };
  return { state, launch };
}

describe("screenshotWorker (plan 004 / U5)", () => {
  let client: DbClient;
  afterEach(async () => {
    await client?.close();
  });

  async function setup(
    config: Config,
    overrides: Partial<Pick<ScreenshotWorkerDeps, "capture" | "storage" | "launchBrowser">> = {},
  ) {
    client = await makeTestDb("sqlite");
    const users = usersRepository(client);
    const canvases = canvasesRepository(client);
    const jobs = screenshotsRepository(client);
    const user = await users.upsert({
      providerSub: "o",
      email: "o@e.com",
      name: "O",
      isAdmin: false,
    });
    const canvas = await canvases.create({ ownerId: user.id, slug: "s", apiKeyHash: "k" });
    await canvases.setCurrentVersion(canvas.id, VERSION);
    const puts: string[] = [];
    const browser = fakeBrowser();
    let enabled = true;
    const worker = screenshotWorker({
      config,
      enabled: async () => enabled,
      jobs,
      canvases,
      storage: { put: async (key) => void puts.push(key) },
      captureUrlFor: () => "http://127.0.0.1:9999/c/s/",
      launchBrowser: browser.launch,
      capture: async () => fakeRenditions(),
      log: silent,
      ...overrides,
    });
    return {
      jobs,
      canvases,
      canvasId: canvas.id,
      puts,
      browser,
      worker,
      setEnabled: (v: boolean) => {
        enabled = v;
      },
    };
  }

  it.each(["launch", "open", "close"])(
    "recovers from a stalled browser %s and processes the next job",
    async (stage) => {
      const fake = fakeBrowser();
      let attempts = 0;
      const stalled = new Promise<never>(() => {});
      const { jobs, canvasId, worker } = await setup(
        cfg({ CANVAS_DROP_SCREENSHOTS_TIMEOUT_MS: "200" }),
        {
          launchBrowser: async () => {
            attempts++;
            const instance = await fake.launch();
            if (attempts !== 1) return instance;
            if (stage === "launch") return stalled;
            const open = instance.newContext.bind(instance);
            instance.newContext = async () => {
              if (stage === "open") return stalled;
              return { ...(await open()), close: async () => stalled };
            };
            return instance;
          },
        },
      );
      await jobs.enqueue(canvasId, VERSION);
      await worker.tick();
      expect((await jobs.findByCanvas(canvasId))?.status).toBe(
        stage === "close" ? "done" : "pending",
      );
      await jobs.enqueue(canvasId, VERSION);
      await worker.tick();
      expect(attempts).toBe(2);
      expect((await jobs.findByCanvas(canvasId))?.status).toBe("done");
    },
  );

  it("drops a frame if the canvas is republished during capture", async () => {
    const { jobs, canvases, canvasId, worker, puts } = await setup(cfg(), {
      capture: async () => {
        await canvases.setCurrentVersion(canvasId, "0190b000-0000-7000-8000-0000000000a2");
        return fakeRenditions();
      },
    });
    await jobs.enqueue(canvasId, VERSION);
    await worker.tick();
    expect(puts).toEqual([]);
    expect(await jobs.doneCanvasIds([canvasId])).toEqual([]);
    expect(await jobs.findByCanvas(canvasId)).toMatchObject({
      status: "pending",
      versionId: "0190b000-0000-7000-8000-0000000000a2",
    });
    await worker.tick();
    expect(await jobs.doneCanvasIds([canvasId])).toEqual([canvasId]);
  });

  it("keeps all custom renditions when an upload races a slow automatic write", async () => {
    const storage = memStorage();
    let notify!: () => void;
    let resume!: () => void;
    const entered = new Promise<void>((resolve) => {
      notify = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const { jobs, canvases, canvasId, worker } = await setup(cfg(), {
      storage: {
        put: async (key, data, options) => {
          notify();
          await paused;
          return storage.put(key, data, options);
        },
      },
    });
    await jobs.enqueue(canvasId, VERSION);
    const tick = worker.tick();
    await entered;
    const chosen = new Uint8Array([9]);
    const upload = uploadCover({ storage, canvases, screenshots: jobs }, canvasId, {
      og: chosen,
      card: chosen,
      thumb: chosen,
    });
    await new Promise((resolve) => setImmediate(resolve));
    resume();
    const [, custom] = await Promise.all([tick, upload]);
    expect(custom.previewMode).toBe("custom");
    expect(await readGatedCover({ storage, canvases }, custom)).toEqual(chosen);
    for (const key of await storage.list("screenshots/"))
      expect(await storage.get(key)).toEqual(chosen);
    await clearCustomCover({ storage, canvases, screenshots: jobs }, custom);
    await jobs.enqueue(canvasId, VERSION);
    await worker.tick();
    expect(await storage.get(`screenshots/${canvasId}/og.webp`)).toEqual(fakeRenditions().og);
    expect(await readGatedCover({ storage, canvases }, custom)).toBeNull();
  });

  it("captures a pending job: stores all renditions, marks done, opens+closes a context", async () => {
    const { jobs, canvasId, puts, browser, worker } = await setup(cfg());
    await jobs.enqueue(canvasId, VERSION);
    await worker.tick();

    expect(puts.sort()).toEqual([
      `screenshots/${canvasId}/card.webp`,
      `screenshots/${canvasId}/og.webp`,
      `screenshots/${canvasId}/thumb.webp`,
    ]);
    expect((await jobs.findByCanvas(canvasId))?.status).toBe("done");
    expect(browser.state.launches).toBe(1);
    expect(browser.state.contexts).toBe(1);
    expect(browser.state.contextClosed).toBe(1);
  });

  it("invalidates completed jobs before a partial custom upload can overwrite the OG key", async () => {
    const storage = memStorage();
    const { jobs, canvases, canvasId, worker } = await setup(cfg(), { storage });
    await jobs.enqueue(canvasId, VERSION);
    await worker.tick();
    expect((await jobs.findByCanvas(canvasId))?.status).toBe("done");
    const put = storage.put;
    storage.put = async (key, bytes, opts) => {
      if (key.endsWith("card.webp")) throw new Error("storage full");
      return put(key, bytes, opts);
    };
    await expect(
      uploadCover({ storage, canvases, screenshots: jobs }, canvasId, {
        ...fakeRenditions(),
        og: new Uint8Array([99]),
      }),
    ).rejects.toThrow("storage full");
    expect((await canvases.findById(canvasId))?.previewMode).toBe("auto");
    expect(await jobs.findByCanvas(canvasId)).toBeNull();
    expect(await storage.get(`screenshots/${canvasId}/og.webp`)).toEqual(new Uint8Array([99]));
  });

  it("checks again when the owner opts out while a request is waiting for policy", async () => {
    const storage = memStorage();
    const { jobs, canvases, canvasId } = await setup(cfg());
    const custom = await uploadCover(
      { storage, canvases, screenshots: jobs },
      canvasId,
      fakeRenditions(),
    );
    expect(
      await readGatedCover({ storage, canvases }, custom, async () => {
        await canvases.updateSettings(canvasId, { linkPreview: false });
        return true;
      }),
    ).toBeNull();
  });

  it("retires without marking done a job whose canvas left auto since enqueue — protects a custom cover", async () => {
    const { jobs, canvases, canvasId, puts, browser, worker } = await setup(cfg());
    await jobs.enqueue(canvasId, VERSION);
    // Owner uploaded a custom cover after the auto-publish enqueued this job.
    await canvases.updateSettings(canvasId, { previewMode: "custom" });
    await worker.tick();

    // No capture ran (no renditions written, no browser launched) so the custom cover
    // bytes are untouched, and the now-obsolete job is retired rather than left to loop.
    expect(puts).toEqual([]);
    expect(browser.state.launches).toBe(0);
    expect(await jobs.findByCanvas(canvasId)).toBeNull();
  });

  it("drops a capture whose canvas left auto WHILE it ran — a kept or uploaded cover wins", async () => {
    client = await makeTestDb("sqlite");
    const users = usersRepository(client);
    const canvases = canvasesRepository(client);
    const jobs = screenshotsRepository(client);
    const user = await users.upsert({
      providerSub: "o",
      email: "o@e.com",
      name: "O",
      isAdmin: false,
    });
    const canvas = await canvases.create({ ownerId: user.id, slug: "s", apiKeyHash: "k" });
    await canvases.setCurrentVersion(canvas.id, VERSION);
    const puts: string[] = [];
    const worker = screenshotWorker({
      config: cfg(),
      enabled: async () => true,
      jobs,
      canvases,
      storage: { put: async (key) => void puts.push(key) },
      captureUrlFor: () => "http://127.0.0.1:9999/c/s/",
      launchBrowser: fakeBrowser().launch,
      // The owner pins a cover mid-capture.
      capture: async () => {
        await canvases.updateSettings(canvas.id, { previewMode: "custom" });
        return fakeRenditions();
      },
      log: silent,
    });
    await jobs.enqueue(canvas.id, VERSION);
    await worker.tick();
    expect(puts).toEqual([]);
    expect(await jobs.findByCanvas(canvas.id)).toBeNull();
  });

  it("when the admin toggle is OFF: runs bookkeeping but launches no browser and claims nothing", async () => {
    const { jobs, canvasId, browser, worker, setEnabled } = await setup(cfg());
    await jobs.enqueue(canvasId, VERSION);
    setEnabled(false);
    await worker.tick();
    expect(browser.state.launches).toBe(0);
    expect((await jobs.findByCanvas(canvasId))?.status).toBe("pending"); // untouched
  });

  it("a capture failure marks the job failed (at the cap) and recycles the browser", async () => {
    client = await makeTestDb("sqlite");
    const users = usersRepository(client);
    const canvases = canvasesRepository(client);
    const jobs = screenshotsRepository(client);
    const user = await users.upsert({
      providerSub: "o",
      email: "o@e.com",
      name: "O",
      isAdmin: false,
    });
    const canvas = await canvases.create({ ownerId: user.id, slug: "s", apiKeyHash: "k" });
    await canvases.setCurrentVersion(canvas.id, VERSION);
    const browser = fakeBrowser();
    const writes: string[] = [];
    const worker = screenshotWorker({
      config: cfg({ CANVAS_DROP_SCREENSHOTS_MAX_ATTEMPTS: "1" }),
      enabled: async () => true,
      jobs,
      canvases,
      storage: { put: async (key) => void writes.push(key) },
      captureUrlFor: () => "http://127.0.0.1:9999/c/s/",
      launchBrowser: browser.launch,
      capture: async () => {
        throw new Error("render boom");
      },
      log: silent,
    });
    await jobs.enqueue(canvas.id, VERSION);
    await worker.tick();
    expect((await jobs.findByCanvas(canvas.id))?.status).toBe("failed");
    expect(writes).toEqual([]); // All three previous renditions survive a failed render.
    expect(browser.state.closed).toBe(1); // recycled after the failure
  });

  it("recycles the browser after recycleEvery jobs", async () => {
    const { jobs, canvasId, browser, worker } = await setup(
      cfg({ CANVAS_DROP_SCREENSHOTS_RECYCLE_EVERY: "1" }),
    );
    await jobs.enqueue(canvasId, VERSION);
    await worker.tick(); // one job → hits recycleEvery=1 → browser closed
    expect(browser.state.launches).toBe(1);
    expect(browser.state.closed).toBe(1);

    // A second job relaunches a fresh browser.
    await jobs.enqueue(canvasId, VERSION);
    await worker.tick();
    expect(browser.state.launches).toBe(2);
  });

  it("recovers after a browser launch failure — it does not poison the worker (review #1)", async () => {
    client = await makeTestDb("sqlite");
    const users = usersRepository(client);
    const canvases = canvasesRepository(client);
    const jobs = screenshotsRepository(client);
    const user = await users.upsert({
      providerSub: "o",
      email: "o@e.com",
      name: "O",
      isAdmin: false,
    });
    const canvas = await canvases.create({ ownerId: user.id, slug: "s", apiKeyHash: "k" });
    await canvases.setCurrentVersion(canvas.id, VERSION);
    let launchAttempts = 0;
    const worker = screenshotWorker({
      config: cfg(),
      enabled: async () => true,
      jobs,
      canvases,
      storage: { put: async () => {} },
      captureUrlFor: () => "http://127.0.0.1:9999/c/s/",
      launchBrowser: async () => {
        launchAttempts += 1;
        if (launchAttempts === 1) throw new Error("no chromium"); // first launch fails
        return {
          newContext: async () => ({
            newPage: async () => {
              throw new Error("unused");
            },
            async close() {},
          }),
          async close() {},
        };
      },
      capture: async () => fakeRenditions(),
      log: silent,
    });
    await jobs.enqueue(canvas.id, VERSION);

    await worker.tick(); // launch rejects → job left for retry, worker NOT poisoned
    expect(launchAttempts).toBe(1);
    expect((await jobs.findByCanvas(canvas.id))?.status).not.toBe("done");

    await worker.tick(); // second tick retries the launch (succeeds) and captures
    expect(launchAttempts).toBe(2);
    expect((await jobs.findByCanvas(canvas.id))?.status).toBe("done");
  });

  it("marks a job failed when its canvas isn't capturable (deleted/missing) — no capture", async () => {
    const { jobs, canvases, canvasId, puts, browser, worker } = await setup(
      cfg({ CANVAS_DROP_SCREENSHOTS_MAX_ATTEMPTS: "1" }),
    );
    await jobs.enqueue(canvasId, VERSION);
    await canvases.setStatus(canvasId, "deleted"); // canvas no longer active
    await worker.tick();
    expect((await jobs.findByCanvas(canvasId))?.status).toBe("failed");
    expect(puts).toEqual([]);
    expect(browser.state.launches).toBe(0); // never launched — bailed before capture
  });
});
