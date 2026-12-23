import { previewBytes } from "./asset-preview.js";

export const waveLimit = 12 * 1024 * 1024;
export function canReadWave(size: number, duration: number) {
  return size > 0 && size <= waveLimit && duration > 0 && duration <= 600;
}
export function audioPeaks(sound: AudioBuffer, bins: number) {
  const peaks = new Float32Array(bins);
  for (let c = 0; c < sound.numberOfChannels; c++) {
    const data = sound.getChannelData(c);
    for (let i = 0; i < bins; i++) {
      let max = peaks[i] ?? 0;
      const end = Math.floor(((i + 1) * data.length) / bins);
      for (let j = Math.floor((i * data.length) / bins); j < end; j++)
        max = Math.max(max, Math.abs(data[j] ?? 0));
      peaks[i] = max;
    }
  }
  return Array.from(peaks);
}
/** Only on request. The caller checks duration before reading either asset. */
export async function readWave(src: string, signal: AbortSignal, bins = 160) {
  const bytes = await previewBytes(src, waveLimit, signal);
  signal.throwIfAborted();
  const context = new OfflineAudioContext(1, 1, 8000);
  const sound = await context.decodeAudioData(bytes);
  signal.throwIfAborted();
  if (sound.duration > 601) throw Error();
  return audioPeaks(sound, bins);
}
