import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api.js";
import { prepareFile } from "../lib/prepare-file.js";
import { partConcurrency, uploadParts } from "../lib/upload-parts.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("adaptive part uploads", () => {
  it("grows to three and backs off after a busy server without repeating confirmed parts", async () => {
    vi.stubGlobal("navigator", { deviceMemory: 8 });
    const seen: number[] = [],
      confirmed: number[] = [],
      widths: number[] = [];
    let active = 0,
      busy = true;
    const upload = async (index: number) => {
      widths.push(++active);
      seen.push(index);
      await Promise.resolve();
      active--;
      if (index === 4 && busy) {
        busy = false;
        throw new ApiError("RATE_LIMITED", "wait", undefined, 429);
      }
      return { acceptedIndex: index };
    };
    await uploadParts([0, 1, 2, 3, 4, 5, 6, 7, 8], new AbortController().signal, upload, (i) =>
      confirmed.push(i),
    );
    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 4, 6, 7, 8]);
    expect(widths).toEqual([1, 1, 2, 1, 2, 3, 1, 1, 1, 2]);
    expect(confirmed.sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it("uses a smaller wave when aggregate throughput drops", async () => {
    vi.stubGlobal("navigator", { deviceMemory: 8 });
    vi.useFakeTimers();
    const starts: number[] = [];
    const send = async (index: number) => {
      starts.push(performance.now());
      await new Promise((resolve) => setTimeout(resolve, index === 0 ? 10 : 50));
      return { acceptedIndex: index };
    };
    const task = uploadParts([0, 1, 2, 3, 4, 5], new AbortController().signal, send, vi.fn());
    await vi.runAllTimersAsync();
    await task;
    expect(starts).toEqual([0, 10, 10, 60, 110, 110]);
  });
  it("lets a revoked role stop sibling retries before their cooldown", async () => {
    const busy = new ApiError("RATE_LIMITED", "wait", undefined, 429);
    busy.retryAfterSeconds = 60;
    const denied = new ApiError("denied", "denied", undefined, 403);
    const send = vi.fn(async (index: number) => {
      if (index === 1) throw busy;
      if (index === 2) throw denied;
      return { acceptedIndex: index };
    });
    const waiting = vi.fn();
    await expect(
      uploadParts([0, 1, 2], new AbortController().signal, send, vi.fn(), {
        size: () => 1,
        waiting,
      }),
    ).rejects.toBe(denied);
    expect(waiting).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(3);
  });
  it("notifies the user of a single shared delay then retries only the pending indices", async () => {
    vi.useFakeTimers();
    const waiting = vi.fn();
    const busy = new ApiError("slow", "slow", undefined, 429);
    busy.retryAfterSeconds = 4;
    const seen: number[] = [];
    const send = async (index: number) => {
      seen.push(index);
      if (index === 1 && seen.length === 2) throw busy;
      return { acceptedIndex: index };
    };
    const now = Date.now();
    const task = uploadParts([0, 1, 2], new AbortController().signal, send, vi.fn(), {
      size: () => 1,
      waiting,
    });
    await vi.advanceTimersByTimeAsync(3999);
    expect(waiting).toHaveBeenCalledWith(now + 4000);
    expect(seen).toEqual([0, 1, 2]);
    await vi.advanceTimersByTimeAsync(1);
    await task;
    expect(seen).toEqual([0, 1, 2, 1]);
    expect(waiting).toHaveBeenLastCalledWith();
  });
  it("respects reduced data hints and pauses during a requested retry delay", async () => {
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    expect(partConcurrency()).toBe(1);
    const stop = new AbortController();
    const err = new ApiError("RATE_LIMITED", "wait", undefined, 429);
    err.retryAfterSeconds = 30;
    const send = vi.fn().mockRejectedValue(err);
    const pending = uploadParts([0, 1], stop.signal, send, vi.fn());
    await Promise.resolve();
    stop.abort();
    await expect(pending).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("does not confirm a mismatched reply or retry a permanent denial", async () => {
    for (const send of [
      vi.fn().mockResolvedValue({ acceptedIndex: 1 }),
      vi.fn().mockRejectedValue(new ApiError("denied", "denied", undefined, 403)),
    ]) {
      const done = vi.fn();
      await expect(uploadParts([0, 1], new AbortController().signal, send, done)).rejects.toThrow();
      expect(send).toHaveBeenCalledTimes(1);
      expect(done).not.toHaveBeenCalled();
    }
  });
  it("terminates worker computation on pause", async () => {
    const terminate = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        postMessage() {}
        terminate = terminate;
      },
    );
    const pause = new AbortController();
    const work = prepareFile({ kind: "hash", file: new Blob(["x"]) }, pause.signal, vi.fn());
    pause.abort();
    await expect(work).rejects.toThrow();
    expect(terminate).toHaveBeenCalledTimes(1);
  });
});
