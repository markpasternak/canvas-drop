import type { Job, Reply } from "./prepare-file.js";
import { processFile } from "./prepare-file-task.js";

function send(message: Reply) {
  self.postMessage(message);
}
self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    send(await processFile(data, (bytes) => send({ kind: "progress", bytes })));
  } catch (error) {
    send({
      kind: "error",
      message: error instanceof Error ? error.message : "Could not read the selected file.",
    });
  }
};
