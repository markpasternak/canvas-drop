/** A single monotonic deadline for the browser work in one capture. Never race
 *  storage writes against it. A late write could overwrite a later publication. */
export function captureDeadline(timeoutMs: number) {
  const end = performance.now() + timeoutMs;
  const remaining = () => Math.max(0, Math.ceil(end - performance.now()));
  async function wait<T>(operation: Promise<T>, limit = timeoutMs): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Capture timed out")),
            Math.min(limit, remaining()),
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  type Resource = { close(): Promise<void> };
  async function open<T extends Resource>(opening: Promise<T>): Promise<T> {
    try {
      return await wait(opening);
    } catch (error) {
      // The timeout can win before Chromium returns a handle. Never reuse that handle.
      void opening.then((resource) => resource.close()).catch(() => {});
      throw error;
    }
  }

  async function close(resource: Resource): Promise<boolean> {
    const closing = resource.close();
    if (!remaining()) {
      void closing.catch(() => {});
      return false;
    }
    return wait(closing, 1000).then(
      () => true,
      () => false,
    );
  }

  return { remaining, wait, open, close };
}
