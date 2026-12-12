import { type RefObject, useEffect, useRef, useState } from "react";
import { previewBytes } from "../lib/asset-preview.js";
import { useUploadPreview } from "../lib/mutations.js";
import { Button } from "./Button.js";
import { Dialog } from "./Dialog.js";

const time = (s: number) =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}.${Math.floor((s % 1) * 10)}`;

/** Draft-only controls. Avoid another video element or a second media request
 * until the editor explicitly requests a waveform. */
export function MediaTools({
  player,
  canvasId,
  src,
  size,
  video,
}: {
  player: RefObject<HTMLVideoElement | null>;
  canvasId: string;
  src: string;
  size: number;
  video: boolean;
}) {
  const [capture, setCapture] = useState<HTMLCanvasElement | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const close = () => {
    if (!savingRef.current) {
      setCapture(null);
      setError("");
    }
  };
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const show = !!capture;
  const [error, setError] = useState("");
  const [wave, setWave] = useState<{ level: number; start: number }[]>();
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState("");
  const upload = useUploadPreview(canvasId);
  const task = useRef<AbortController | null>(null);
  useEffect(() => {
    const el = player.current;
    if (!el) return;
    const sync = () => {
      setDuration(Number.isFinite(el.duration) ? el.duration : 0);
      setPosition(el.currentTime);
    };
    sync();
    el.addEventListener("durationchange", sync);
    el.addEventListener("timeupdate", sync);
    return () => {
      task.current?.abort();
      el.removeEventListener("durationchange", sync);
      el.removeEventListener("timeupdate", sync);
    };
  }, [player]);
  async function waveform() {
    const controller = new AbortController();
    task.current = controller;
    setReading(true);
    setError("");
    try {
      const bytes = await previewBytes(src, 12 * 1024 * 1024, controller.signal);
      if (controller.signal.aborted) return;
      const context = new OfflineAudioContext(1, 1, 8000);
      const sound = await context.decodeAudioData(bytes);
      if (controller.signal.aborted) return;
      const samples = sound.getChannelData(0);
      const peaks = Array.from({ length: 160 }, (_, i) => {
        let max = 0;
        for (
          let n = Math.floor((i * samples.length) / 160);
          n < Math.floor(((i + 1) * samples.length) / 160);
          n++
        )
          max = Math.max(max, Math.abs(samples[n] ?? 0));
        return max;
      });
      const high = Math.max(0.001, ...peaks);
      setWave(peaks.map((p, i) => ({ level: p / high, start: i / peaks.length })));
    } catch {
      setError("Couldn’t read this waveform. Playback is still available.");
    } finally {
      setReading(false);
    }
  }
  function poster() {
    const el = player.current;
    if (!el?.videoWidth || el.readyState < 2 || el.seeking) {
      setError("Pause on a loaded frame first.");
      return;
    }
    el.pause();
    const scale = Math.min(1, 1600 / Math.max(el.videoWidth, el.videoHeight));
    const frame = document.createElement("canvas");
    frame.width = Math.max(1, Math.round(el.videoWidth * scale));
    frame.height = Math.max(1, Math.round(el.videoHeight * scale));
    const ctx = frame.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(el, 0, 0, frame.width, frame.height);
    setError("");
    setNotice("");
    setCapture(frame);
  }
  async function save() {
    const frame = capture;
    if (!frame || savingRef.current || !frame.isConnected) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        frame.toBlob(resolve, "image/jpeg", 0.9),
      );
      if (!blob) throw new Error();
      const image = await blob.arrayBuffer();
      if (!mounted.current || !frame.isConnected) return;
      await upload.mutateAsync({ image, contentType: "image/jpeg" });
      setCapture(null);
      setNotice("Canvas cover updated.");
    } catch {
      setError("Couldn’t update the cover. Please try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  if (!duration) return null;
  return (
    <div className="space-y-2">
      {wave && (
        <div className="relative mx-auto h-16 max-w-2xl">
          <div aria-hidden className="flex h-full items-center gap-px">
            {wave.map(({ level, start }) => (
              <span
                className={
                  start <= position / duration ? "flex-1 bg-accent" : "flex-1 bg-border-strong"
                }
                style={{ height: `${Math.max(3, 100 * level)}%` }}
                key={start}
              />
            ))}
          </div>
          <input
            aria-label="Seek waveform"
            type="range"
            min={0}
            step={0.05}
            max={duration}
            value={position}
            onChange={(e) => {
              if (player.current) player.current.currentTime = Number(e.target.value);
            }}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 focus-visible:opacity-70"
          />
        </div>
      )}
      <div className="flex flex-wrap items-center justify-center gap-3 text-xs tabular-nums text-muted">
        {time(position)} / {time(duration)}
        {video ? (
          <Button variant="secondary" size="sm" onClick={poster}>
            Use frame as cover
          </Button>
        ) : !wave && size <= 12 * 1024 * 1024 && duration <= 600 ? (
          <Button size="sm" variant="secondary" loading={reading} onClick={() => void waveform()}>
            Show waveform
          </Button>
        ) : null}
      </div>
      {!show && (error || notice) && (
        <p role="status" className="text-sm">
          {error || notice}
        </p>
      )}
      <Dialog
        open={show}
        onClose={close}
        dismissable={!saving}
        title="Use this frame as the canvas cover?"
      >
        <div
          className="my-3 [&_canvas]:max-h-[36dvh] [&_canvas]:w-full [&_canvas]:object-contain"
          ref={(host) => {
            if (host && capture && host.firstChild !== capture) host.replaceChildren(capture);
          }}
        />
        <p className="text-sm text-muted">
          This replaces the cover immediately, even before you publish the draft. If link previews
          show the cover, anyone with the link can see this frame without signing in.
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button disabled={saving} variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button loading={saving} onClick={() => void save()}>
            Set cover
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
