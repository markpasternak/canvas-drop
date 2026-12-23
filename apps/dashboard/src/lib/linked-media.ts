export function alignment(a: number, b: number, offset: number) {
  // A positive offset skips the start of B. The remaining tails stay available.
  const startA = Math.min(a, Math.max(0, -offset)),
    startB = Math.min(b, Math.max(0, offset));
  const endA = a - startA,
    endB = b - startB;
  return { startA, startB, endA, endB, duration: Math.max(endA, endB) };
}
export type Timeline = ReturnType<typeof alignment>;

export const clockTime = (seconds: number) => {
  const ms = Math.round(seconds * 1000);
  return (
    Math.floor(ms / 60000) +
    ":" +
    String(Math.floor(ms / 1000) % 60).padStart(2, "0") +
    "." +
    String(ms % 1000).padStart(3, "0")
  );
};

/** Run both players from a user gesture. Follow the longer remaining track
 * so the shorter track can finish without interrupting the comparison. */
export class LinkedMedia {
  private generation = 0;
  private frame = 0;
  constructor(
    private a: HTMLMediaElement,
    private b: HTMLMediaElement,
    private update: (time: number, running: boolean, error?: string) => void,
  ) {}
  stop() {
    this.generation++;
    cancelAnimationFrame(this.frame);
    this.a.pause();
    this.b.pause();
  }
  seek(time: number, t: Timeline) {
    this.stop();
    const pos = Math.max(0, Math.min(time, t.duration));
    this.a.currentTime = t.startA + Math.min(pos, t.endA);
    this.b.currentTime = t.startB + Math.min(pos, t.endB);
    this.update(pos, false);
  }
  play(time: number, t: Timeline, rate: number) {
    const start = time >= t.duration ? 0 : time;
    this.seek(start, t);
    const id = this.generation;
    const [master, follower, head, tail, end] =
      t.endA >= t.endB
        ? ([this.a, this.b, t.startA, t.startB, t.endB] as const)
        : ([this.b, this.a, t.startB, t.startA, t.endA] as const);
    let lastAligned = start,
      previous = start,
      lastProgress = performance.now(),
      corrections = 0,
      settled = false;
    const fail = () => {
      if (id !== this.generation) return;
      this.seek(lastAligned, t);
      this.update(lastAligned, false, "Playback stopped. Try both again or play separately.");
    };
    const tick = () => {
      if (id !== this.generation) return;
      const pos = Math.min(t.duration, Math.max(0, master.currentTime - head));
      const now = performance.now();
      if (pos !== previous) {
        lastProgress = now;
        previous = pos;
      }
      if (now - lastProgress > 8000) {
        fail();
        return;
      }
      const drift = Math.abs(follower.currentTime - tail - Math.min(end, pos));
      if (!settled) {
        if (drift > 0.25) {
          fail();
          return;
        }
        this.frame = requestAnimationFrame(tick);
        return;
      }
      if (master.ended || pos >= t.duration) {
        this.seek(t.duration, t);
        return;
      }
      if (master.paused) {
        this.seek(pos, t);
        return;
      }
      if (pos >= end) {
        if (!follower.paused) {
          follower.pause();
          follower.currentTime = tail + end;
        }
      } else if (drift > 0.35) {
        fail();
        return;
      } else if (!follower.seeking && drift > 0.08) {
        if (++corrections > 3) {
          fail();
          return;
        }
        follower.currentTime = tail + pos;
        if (follower.paused) void follower.play().catch(fail);
      } else if (drift <= 0.04) {
        corrections = 0;
        lastAligned = pos;
      }
      this.update(pos, true);
      this.frame = requestAnimationFrame(tick);
    };
    this.update(start, true);
    try {
      this.a.playbackRate = rate;
      this.b.playbackRate = rate;
      const plays = [master.play()];
      if (start < end) plays.push(follower.play());
      void Promise.all(plays)
        .then(() => {
          settled = true;
        })
        .catch(fail);
      this.frame = requestAnimationFrame(tick);
    } catch {
      fail();
    }
  }
}
