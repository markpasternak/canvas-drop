import { type RefObject, useEffect, useRef, useState } from "react";
import { previewBytes } from "../lib/asset-preview.js";
import { Button } from "./Button.js";

// One decoded frame at a time. Native image drawing can only freeze the first frame.
type Decoder = {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  decode(options: { frameIndex: number }): Promise<{ image: VideoFrame }>;
  close: () => void;
};
type DecoderCtor = new (options: { data: ArrayBuffer; type: string }) => Decoder;
export function GifFrames({
  image,
  canvas,
  src,
  bytes,
  canvasVisible,
  setCanvasVisible,
}: {
  image: RefObject<HTMLImageElement | null>;
  canvas: RefObject<HTMLCanvasElement | null>;
  src: string;
  bytes: number;
  canvasVisible: boolean;
  setCanvasVisible: (b: boolean) => void;
}) {
  const [total, setTotal] = useState(0);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [mode, setMode] = useState<"opening" | "native" | "frames">("opening");
  const [busy, setBusy] = useState(false);
  const play = useRef(true);
  const manual = useRef<((direction: number) => void) | null>(null);
  useEffect(() => {
    const c = canvas.current,
      el = image.current;
    if (!c || !el?.naturalWidth) return;
    const scale = Math.min(
      1,
      4096 / Math.max(el.naturalWidth, el.naturalHeight),
      Math.sqrt(8_000_000 / (el.naturalWidth * el.naturalHeight)),
    );
    c.width = Math.max(1, Math.round(el.naturalWidth * scale));
    c.height = Math.max(1, Math.round(el.naturalHeight * scale));
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const Constructor = (window as unknown as { ImageDecoder?: DecoderCtor }).ImageDecoder;
    if (!Constructor || bytes > 12 * 1024 * 1024 || scale < 1) {
      setMode("native");
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let decoder: Decoder | undefined,
      current = 0,
      count = 0,
      request = 0,
      timer: number | undefined;
    const fallback = () => {
      if (signal.aborted) return;
      decoder?.close();
      decoder = undefined;
      manual.current = null;
      setCanvasVisible(false);
      setMode("native");
      setBusy(false);
    };
    const show = async (index: number, automatic = false) => {
      if (!decoder || signal.aborted) return;
      const seq = ++request;
      if (!automatic) setBusy(true);
      try {
        const { image: bitmap } = await decoder.decode({ frameIndex: index });
        try {
          if (signal.aborted || request !== seq || (automatic && !play.current)) return;
          ctx.clearRect(0, 0, c.width, c.height);
          ctx.drawImage(bitmap, 0, 0, c.width, c.height);
          current = index;
          setFrame(index);
          setCanvasVisible(true);
          setMode("frames");
          if (play.current)
            timer = window.setTimeout(
              () => void show((current + 1) % count, true),
              Math.max(20, (bitmap.duration ?? 100000) / 1000),
            );
        } finally {
          bitmap.close();
        }
      } catch {
        if (seq === request) fallback();
      } finally {
        if (!signal.aborted && seq === request && !automatic) setBusy(false);
      }
    };
    const init = async () => {
      const bytes = await previewBytes(src, 12 * 1024 * 1024, signal);
      if (signal.aborted) return;
      decoder = new Constructor({ data: bytes, type: "image/gif" });
      await decoder.tracks.ready;
      if (signal.aborted) return;
      count = decoder.tracks.selectedTrack?.frameCount ?? 0;
      if (count <= 1) {
        setTotal(count);
        fallback();
        return;
      }
      setTotal(count);
      manual.current = (direction) => {
        window.clearTimeout(timer);
        request++;
        if (direction) void show((current + direction + count) % count);
      };
      await show(0);
    };
    void init().catch(fallback);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      manual.current = null;
      decoder?.close();
    };
  }, [image, canvas, src, bytes, setCanvasVisible]);
  if (mode === "opening" || total === 1) return null;
  if (mode === "native")
    return (
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          const c = canvas.current,
            el = image.current;
          if (!canvasVisible && c && el) c.getContext("2d")?.drawImage(el, 0, 0, c.width, c.height);
          setCanvasVisible(!canvasVisible);
        }}
      >
        {canvasVisible ? "Play GIF" : "Show first frame"}
      </Button>
    );
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={() => {
          play.current = !playing;
          setPlaying(!playing);
          manual.current?.(playing ? 0 : 1);
        }}
      >
        {playing ? "Pause GIF" : "Play GIF"}
      </Button>
      {!playing && (
        <>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => manual.current?.(-1)}>
            Previous frame
          </Button>
          <span className="text-xs tabular-nums">
            {frame + 1} / {total}
          </span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => manual.current?.(1)}>
            Next frame
          </Button>
        </>
      )}
    </>
  );
}
