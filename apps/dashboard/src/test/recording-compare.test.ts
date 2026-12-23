import { afterEach, expect, it, vi } from "vitest";
import { alignment, clockTime, LinkedMedia } from "../lib/linked-media.js";
import { audioPeaks, canReadWave } from "../lib/waveform.js";

afterEach(() => vi.unstubAllGlobals());
function harness() {
  const mock = () => ({
    currentTime: 0,
    paused: true,
    seeking: false,
    ended: false,
    playbackRate: 1,
    pause: vi.fn(function (this: { paused: boolean }) {
      this.paused = true;
    }),
    play: vi.fn(function (this: { paused: boolean }) {
      this.paused = false;
      return Promise.resolve();
    }),
  });
  const a = mock(),
    b = mock(),
    update = vi.fn();
  let tick = () => {};
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => {
    tick = fn;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  return {
    a,
    b,
    update,
    control: new LinkedMedia(
      a as unknown as HTMLMediaElement,
      b as unknown as HTMLMediaElement,
      update,
    ),
    tick: () => tick(),
  };
}
it("aligns either side and holds the last frame through the longer tail", async () => {
  const { a, b, update, control, tick } = harness();
  const t = alignment(6, 5, -2);
  expect(t).toEqual({ startA: 2, startB: 0, endA: 4, endB: 5, duration: 5 });
  expect(alignment(2, 8, 1).duration).toBe(7);
  expect(clockTime(59.9998)).toBe("1:00.000");
  control.seek(2, t);
  expect([a.currentTime, b.currentTime]).toEqual([4, 2]);
  control.play(4.5, t, 0.5);
  expect(a.play).not.toHaveBeenCalled();
  expect(b.play).toHaveBeenCalledOnce();
  expect(b.playbackRate).toBe(0.5);
  await Promise.resolve();
  await Promise.resolve();
  b.ended = true;
  tick();
  expect([a.currentTime, b.currentTime]).toEqual([6, 5]);
  expect(update).toHaveBeenLastCalledWith(5, false);
  control.play(5, t, 1);
  expect([a.currentTime, b.currentTime]).toEqual([2, 0]);
});
it("realigns on drift and stops a stale loop when the selection is replaced", async () => {
  const { a, b, control, tick, update } = harness();
  control.play(0, alignment(4, 3, 0.2), 1);
  await Promise.resolve();
  await Promise.resolve();
  a.currentTime = 1;
  b.currentTime = 1.04;
  tick();
  expect(b.currentTime).toBeCloseTo(1.2);
  control.stop();
  expect(a.paused && b.paused).toBe(true);
  update.mockClear();
  tick();
  expect(update).not.toHaveBeenCalled();
});
it("stops and rewinds both at an unresolved or rejected play attempt", async () => {
  const { a, b, control, tick, update } = harness();
  b.play.mockImplementationOnce(() => new Promise<void>(() => {}));
  const t = alignment(4, 3, 0);
  control.play(1, t, 1);
  a.currentTime = 1.5;
  tick();
  expect(a.paused && b.paused).toBe(true);
  expect([a.currentTime, b.currentTime]).toEqual([1, 1]);
  expect(update).toHaveBeenLastCalledWith(1, false, expect.any(String));
  b.play.mockRejectedValueOnce(Error("Blocked"));
  control.play(2, t, 1);
  await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(2, false, expect.any(String)));
  expect(a.paused && b.paused).toBe(true);
});
it("compares absolute peak levels across channels and caps waveform inputs", () => {
  const data = {
    numberOfChannels: 2,
    getChannelData: (n: number) => new Float32Array(n ? [0, -0.75, 0, 0] : [0.5, 0, 0, 0.25]),
  };
  expect(audioPeaks(data as AudioBuffer, 2)).toEqual([0.75, 0.25]);
  expect(canReadWave(12 * 1024 * 1024, 600)).toBe(true);
  expect(canReadWave(12 * 1024 * 1024 + 1, 60)).toBe(false);
  expect(canReadWave(100, 601)).toBe(false);
  expect(canReadWave(100, Infinity)).toBe(false);
});
