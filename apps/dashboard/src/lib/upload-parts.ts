import { ApiError } from "./api.js";
export function partConcurrency() {
  const hints = globalThis.navigator as
    | (Navigator & {
        deviceMemory?: number;
        connection?: { saveData?: boolean; effectiveType?: string };
      })
    | undefined;
  const connection = hints?.connection;
  if (
    connection?.saveData ||
    /^(slow-2g|2g|3g)$/.test(connection?.effectiveType ?? "") ||
    (hints?.deviceMemory ?? 8) <= 2
  )
    return 1;
  return (hints?.deviceMemory ?? 8) <= 4 ? 2 : 3;
}
function waitRetry(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
}

// Grow after a confirmed wave. A throttle, network error or busy server
// drains the current wave and reduces the next one to a single part.
// Assembly and publication are always sequential, never retried here.
export async function uploadParts(
  indices: number[],
  signal: AbortSignal,
  send: (index: number) => Promise<{ acceptedIndex: number }>,
  confirm: (index: number) => void,
  options?: { size: (index: number) => number; waiting: (until?: number) => void },
) {
  const max = partConcurrency();
  let width = 1;
  let previousRate = 0;
  let offset = 0;
  while (offset < indices.length) {
    signal.throwIfAborted();
    const wave = indices.slice(offset, offset + width);
    const start = performance.now();
    const transmit = async (index: number) => {
      signal.throwIfAborted();
      const answer = await send(index);
      if (answer.acceptedIndex !== index)
        throw new Error("Missing part confirmation. Retry to recheck the file.");
      confirm(index);
    };
    const results = await Promise.allSettled(wave.map(transmit));
    const retry: number[] = [];
    let delay = 0;
    for (const [j, result] of results.entries()) {
      if (result.status === "fulfilled") continue;
      const wait = retryDelay(result.reason, signal);
      const index = wave[j];
      if (index === undefined) throw result.reason;
      retry.push(index);
      delay = Math.max(delay, wait);
    }
    offset += wave.length;
    if (retry.length) {
      width = 1;
      previousRate = 0;
      const wait = async (ms: number) => {
        options?.waiting(Date.now() + ms);
        try {
          await waitRetry(ms, signal);
        } finally {
          options?.waiting();
        }
      };
      // All siblings have settled. A permanent refusal wins over any busy
      // reply before a single retry is issued. Keep confirmed siblings.
      await wait(delay);
      for (const index of retry) {
        try {
          await transmit(index);
        } catch (error) {
          await wait(retryDelay(error, signal, 600));
          await transmit(index);
        }
      }
      continue;
    }
    const rate =
      wave.reduce((n, i) => n + (options?.size(i) ?? 1), 0) /
      Math.max(1, performance.now() - start);
    // Compare aggregate throughput, not per-request latency. Back down on
    // material regression, then probe again after a successful smaller wave.
    if (width > 1 && rate < previousRate * 0.75) {
      width--;
      previousRate = 0;
    } else {
      width = Math.min(max, width + 1);
      previousRate = rate;
    }
  }
}
function retryDelay(error: unknown, signal: AbortSignal, minimum = 300) {
  signal.throwIfAborted();
  if (
    !(error instanceof ApiError) ||
    !(error.code === "network_error" || error.status === 429 || (error.status ?? 0) >= 500)
  )
    throw error;
  return Math.max(minimum, (error.retryAfterSeconds ?? 0) * 1000);
}
