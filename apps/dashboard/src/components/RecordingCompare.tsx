import { useEffect, useRef, useState } from "react";
import { mediaKind } from "../lib/file-kind.js";
import { alignment, clockTime, LinkedMedia } from "../lib/linked-media.js";
import { canReadWave, readWave } from "../lib/waveform.js";
import { Button } from "./Button.js";
import type { CompareProps } from "./CompareWorkspace.js";
import { MediaPreview } from "./MediaPreview.js";
import { NativeSelect } from "./NativeSelect.js";
import { SegmentedControl } from "./SegmentedControl.js";
import { usePinnedPreview, VisualPair } from "./VisualPair.js";

type Track = { src: string; label: string; size: number };
export default function RecordingCompare({
  id,
  left,
  right,
  selected: { before, after },
}: CompareProps) {
  const [separate, setSeparate] = useState(false);
  const x = usePinnedPreview(id, left, before?.path),
    y = usePinnedPreview(id, right, after?.path);
  if (!before || !after) return null;
  const single = separate || x.isError || y.isError;
  const independent = (src: string | undefined, label: string, path: string) => (
    <section className="min-w-0 space-y-3">
      <h4 className="text-sm font-medium">{label}</h4>
      {src ? (
        <MediaPreview path={path} src={src} />
      ) : (
        <p role="alert">
          Couldn’t open this recording. Check your access and the selected revision.
        </p>
      )}
    </section>
  );
  if (x.isPending || y.isPending) return <p role="status">Opening recordings…</p>;
  return (
    <div className="space-y-3">
      {single || !x.data || !y.data ? (
        <div className="grid gap-3 lg:grid-cols-2">
          {independent(x.data, left.label, before.path)}
          {independent(y.data, right.label, after.path)}
        </div>
      ) : (
        <Players
          video={mediaKind(before.path) === "video"}
          a={{ src: x.data, label: left.label, size: before.size }}
          b={{ src: y.data, label: right.label, size: after.size }}
        />
      )}
      {x.data && y.data && (
        <Button variant="ghost" size="sm" onClick={() => setSeparate(!separate)}>
          {separate ? "Link recordings" : "Play separately"}
        </Button>
      )}
    </div>
  );
}

function Wave({
  levels,
  start,
  duration,
  total,
  time,
  high,
  seek,
  label,
}: {
  levels: number[];
  start: number;
  duration: number;
  total: number;
  time: number;
  high: number;
  seek: (n: number) => void;
  label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current,
      ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = getComputedStyle(c).color;
    for (let x = 0; x < c.width; x++) {
      const sec = start + (total * x) / c.width;
      if (sec >= duration) break;
      const v = levels[Math.floor((sec * levels.length) / duration)] ?? 0;
      const height = Math.max(2, (c.height * v) / high);
      ctx.fillRect(x, (c.height - height) / 2, 1, height);
    }
  }, [levels, high, start, total, duration]);
  return (
    <div className="relative my-2 overflow-hidden rounded-md bg-surface-sunken">
      <canvas aria-hidden ref={ref} width={1000} height={104} className="h-14 w-full text-accent" />
      <div
        className="absolute inset-y-0 w-0.5 bg-fg"
        style={{ left: (100 * time) / total + "%" }}
      />
      <input
        type="range"
        min={0}
        step={0.001}
        max={total}
        aria-label={"Seek waveform " + label}
        value={time}
        onChange={(e) => seek(e.target.valueAsNumber)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0 focus-visible:opacity-70"
      />
    </div>
  );
}
function frameRate(v: HTMLVideoElement, update: (fps: number) => void) {
  if (!v.requestVideoFrameCallback) return () => {};
  let prev = 0,
    count = 0;
  const samples: number[] = [];
  const next: VideoFrameRequestCallback = (_now, meta) => {
    const step = meta.mediaTime - prev;
    if (count && meta.presentedFrames === count + 1 && step > 0.004 && step < 1)
      samples.push(1 / step);
    count = meta.presentedFrames;
    prev = meta.mediaTime;
    if (samples.length >= 5) {
      const median = samples.sort((a, b) => a - b)[2] ?? 30;
      update(Math.round(median * 1000) / 1000);
    } else id = v.requestVideoFrameCallback(next);
  };
  let id = v.requestVideoFrameCallback(next);
  return () => v.cancelVideoFrameCallback(id);
}
export function Players({ a, b, video }: { a: Track; b: Track; video: boolean }) {
  const one = useRef<HTMLVideoElement>(null),
    two = useRef<HTMLVideoElement>(null);
  const control = useRef<LinkedMedia | null>(null);
  const [first, setFirst] = useState(0),
    [second, setSecond] = useState(0);
  const [listen, setListen] = useState<"a" | "b" | "off">("a");
  const [status, setStatus] = useState<{ time: number; running: boolean; error?: string }>({
    time: 0,
    running: false,
  });
  const { time, running, error } = status;
  const [broken, setBroken] = useState(false);
  const [rate, setRate] = useState(1);
  const [offset, setOffset] = useState(0);
  const [measured, setMeasured] = useState(0);
  const [manual, setManual] = useState(0);
  const fps = manual || measured || 30;
  const t = alignment(first, second, offset);
  const ready = !!first && !!second && !broken;
  const audible =
    listen === "off" || !ready || time >= t.duration
      ? listen
      : time >= t.endA
        ? "b"
        : time >= t.endB
          ? "a"
          : listen;
  function stamp(duration: number, start: number) {
    return duration
      ? clockTime(Math.min(duration, start + time)) +
          " / " +
          clockTime(duration) +
          (start + time >= duration ? " · Ended" : "")
      : broken
        ? "Unavailable"
        : "Loading…";
  }
  const [wave, setWave] = useState<[number[], number[]]>();
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState("");
  const task = useRef<AbortController | null>(null);
  useEffect(() => {
    const l = one.current,
      r = two.current;
    if (!l || !r) return;
    const transport = new LinkedMedia(l, r, (time, running, error) =>
      setStatus({ time, running, error }),
    );
    control.current = transport;
    const cancel = video ? frameRate(l, setMeasured) : () => {};
    return () => {
      task.current?.abort();
      transport.stop();
      cancel();
      control.current = null;
    };
  }, [video]);
  const seek = (n: number) => control.current?.seek(n, t);
  function align(seconds: number) {
    const n = Math.max(-first, Math.min(second, seconds));
    setOffset(n);
    const next = alignment(first, second, n);
    control.current?.seek(time, next);
  }
  function failure() {
    control.current?.stop();
    setBroken(true);
    setStatus({ time: 0, running: false });
  }
  function retry() {
    setBroken(false);
    setFirst(0);
    setSecond(0);
    setOffset(0);
    one.current?.load();
    two.current?.load();
  }
  async function waves() {
    const ctl = new AbortController();
    task.current = ctl;
    setReading(true);
    setMessage("");
    try {
      const left = await readWave(a.src, ctl.signal, 1000);
      ctl.signal.throwIfAborted();
      const right = await readWave(b.src, ctl.signal, 1000);
      if (!ctl.signal.aborted) setWave([left, right]);
    } catch {
      if (!ctl.signal.aborted)
        setMessage("Couldn’t read these waveforms. You can still play both tracks.");
    } finally {
      if (!ctl.signal.aborted) setReading(false);
    }
  }
  const high = wave ? Math.max(0.001, ...wave[0], ...wave[1]) : 1;
  function player(isA: boolean) {
    const track = isA ? a : b;
    const duration = isA ? first : second;
    const start = isA ? t.startA : t.startB;
    const metadata = (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const d = e.currentTarget.duration;
      (isA ? setFirst : setSecond)(Number.isFinite(d) && d > 0 ? d : 0);
    };
    const props = {
      ref: isA ? one : two,
      src: track.src,
      preload: "metadata" as const,
      muted: audible !== (isA ? "a" : "b"),
      "aria-label": "Recording " + track.label,
      onError: failure,
      onLoadedMetadata: metadata,
      onDurationChange: metadata,
    };
    const label = (isA ? "A" : "B") + " · " + track.label;
    return (
      <div className="min-w-0">
        {video ? (
          <video
            {...props}
            playsInline
            className="h-[clamp(10rem,40dvh,34rem)] w-full bg-black object-contain"
          />
        ) : (
          <audio {...props} />
        )}
        {!video && (
          <div className="flex items-center justify-between gap-2 text-sm">
            <strong>{label}</strong>
            <span className="tabular-nums text-xs">
              {stamp(duration, start)}
              {audible === (isA ? "a" : "b") ? " · Listening" : ""}
            </span>
          </div>
        )}
        {!video && wave && ready && (
          <Wave
            levels={wave[isA ? 0 : 1]}
            {...{ start, duration, total: t.duration, time, seek, high, label }}
          />
        )}
      </div>
    );
  }
  const canWave = canReadWave(a.size, first) && canReadWave(b.size, second);
  return (
    <div className="min-w-0 space-y-3">
      {video ? (
        <VisualPair
          lock
          left={"A · " + a.label + " · " + stamp(first, t.startA)}
          right={"B · " + b.label + " · " + stamp(second, t.startB)}
          first={player(true)}
          second={player(false)}
        />
      ) : (
        <div className="space-y-2 rounded-xl border border-border p-3">
          {player(true)}
          {player(false)}
        </div>
      )}
      {broken ? (
        <div role="alert" className="space-y-2 text-sm">
          <p>This browser couldn’t play both files. Check the formats or connection.</p>
          <Button size="sm" onClick={retry}>
            Retry recordings
          </Button>
        </div>
      ) : !ready ? (
        <p role="status">Waiting for both durations. If one is unknown, play separately.</p>
      ) : (
        <>
          <div className="space-y-3 rounded-xl border border-border bg-surface p-3">
            <div className="flex items-center gap-2 text-xs tabular-nums">
              <span>{clockTime(time)}</span>
              <input
                aria-label="Seek both recordings"
                type="range"
                min="0"
                max={t.duration}
                step={0.001}
                value={time}
                onChange={(e) => seek(e.target.valueAsNumber)}
                className="h-7 min-w-0 flex-1 accent-accent"
              />
              <span>{clockTime(t.duration)}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => (running ? seek(time) : control.current?.play(time, t, rate))}
                >
                  {running ? "Pause both" : "Play both"}
                </Button>
                {video && (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!time}
                      onClick={() => seek(time - 1 / fps)}
                    >
                      Previous frame
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={time >= t.duration}
                      onClick={() => seek(time + 1 / fps)}
                    >
                      Next frame
                    </Button>
                  </>
                )}
                <NativeSelect
                  aria-label="Playback speed"
                  value={rate}
                  wrapperClassName="w-auto"
                  controlSize="sm"
                  onChange={(e) => {
                    seek(time);
                    setRate(Number(e.target.value));
                  }}
                >
                  {[0.25, 0.5, 1, 1.5, 2].map((n) => (
                    <option key={n} value={n}>
                      {n}×
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <SegmentedControl
                size="sm"
                aria-label="Listen to"
                value={audible}
                onChange={setListen}
                items={[
                  { value: "a", label: "Listen A", disabled: time >= t.endA && time < t.duration },
                  { value: "b", label: "Listen B", disabled: time >= t.endB && time < t.duration },
                  { value: "off", label: "Mute" },
                ]}
              />
            </div>
            {listen !== audible && (
              <p className="text-xs text-muted">
                Only {audible === "a" ? "A" : "B"} continues here. Seeking back restores your
                listening choice.
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm">
                {error}
              </p>
            )}
            {!video &&
              !wave &&
              (canWave ? (
                <Button
                  size="sm"
                  variant="secondary"
                  loading={reading}
                  onClick={() => void waves()}
                >
                  Show waveforms
                </Button>
              ) : (
                <p className="text-xs text-muted">
                  Waveforms require two audio files up to 12 MiB and 10 minutes each.
                </p>
              ))}
            {message && (
              <p role="status" className="text-sm">
                {message}
              </p>
            )}
            <details className="border-t border-border pt-3 text-xs">
              <summary className="cursor-pointer font-medium">
                {video ? "Timing and frame rate" : "Timing"}
                {offset ? " · B " + Math.round(offset * 1000) + " ms" : ""}
              </summary>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <label>
                  B offset (ms){" "}
                  <input
                    aria-label="B offset (ms)"
                    className="w-24 rounded border border-border bg-surface p-1 text-sm"
                    type="number"
                    step={1}
                    min={-Math.floor(first * 1000)}
                    max={Math.floor(second * 1000)}
                    key={offset}
                    defaultValue={Math.round(offset * 1000)}
                    onBlur={(e) => {
                      if (Number.isFinite(e.target.valueAsNumber))
                        align(e.target.valueAsNumber / 1000);
                      e.target.value = String(Math.round(offset * 1000));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                  />
                </label>
                <Button size="sm" variant="secondary" onClick={() => align(0)}>
                  Reset offset
                </Button>
                {video && (
                  <NativeSelect
                    aria-label="Frame step rate"
                    wrapperClassName="w-auto"
                    controlSize="sm"
                    value={manual}
                    onChange={(e) => setManual(Number(e.target.value))}
                  >
                    <option value="0">
                      {measured ? "Measured A · " + measured : "Default · 30"} fps
                    </option>
                    {[5, 10, 12, 15, 23.976, 24, 25, 29.97, 30, 50, 59.94, 60].map((n) => (
                      <option key={n} value={n}>
                        {n} fps
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </div>
              <p className="mt-2 text-muted">
                Positive offsets skip the start of B. Negative offsets skip the start of A. The
                shorter recording stops at its end.
                {video ? " Frame steps use time and are approximate for variable frame rates." : ""}
              </p>
            </details>
          </div>
        </>
      )}
    </div>
  );
}
