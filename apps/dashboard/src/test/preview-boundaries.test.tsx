import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MediaTools } from "../components/MediaTools.js";
import { bindWorkspaceSession } from "../lib/api.js";
import { previewBytes } from "../lib/asset-preview.js";

const upload = vi.fn();
vi.mock("../lib/mutations.js", () => ({ useUploadPreview: () => ({ mutateAsync: upload }) }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  upload.mockReset();
});
it("binds preview bytes to the workspace and pauses after an account switch", async () => {
  const pause = vi.fn(() => true);
  const unbind = bindWorkspaceSession({ accountId: "a", locked: () => false, pause });
  const send = vi.fn(() =>
    Promise.resolve(
      new Response(JSON.stringify({ error: "account_changed" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
  vi.stubGlobal("fetch", send);
  const path = "/api/canvases/c/draft/file?path=app.pdf&hash=current";
  const signal = new AbortController().signal;
  try {
    await expect(previewBytes(path, 200, signal)).rejects.toThrow();
    expect(send).toHaveBeenCalledWith(
      path,
      expect.objectContaining({ headers: { "X-Expected-Account": "a" } }),
    );
    expect(pause).toHaveBeenCalledWith(true);
    await expect(previewBytes("https://example.com/image", 200, signal)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    unbind();
  }
});
it("cancels a frame selection without uploading and locks a confirmed cover through encoding", async () => {
  const el = document.createElement("video");
  Object.defineProperties(el, {
    videoWidth: { value: 1920 },
    videoHeight: { value: 1080 },
    readyState: { value: 3 },
    duration: { value: 100 },
    pause: { value: vi.fn() },
  });
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  let done: BlobCallback | undefined;
  const encode = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
    done = cb;
  });
  render(<MediaTools player={{ current: el }} canvasId="c" src="clip" video size={10} />);
  const choose = await screen.findByRole("button", { name: "Use frame as cover" });
  fireEvent.click(choose);
  expect(screen.getByText(/anyone with the link can see this frame/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(encode).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  fireEvent.click(choose);
  const set = screen.getByRole("button", { name: "Set cover" });
  fireEvent.click(set);
  fireEvent.click(set);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(encode).toHaveBeenCalledOnce();
  expect(drawImage).toHaveBeenCalledWith(el, 0, 0, 1600, 900);
  await act(async () => {
    done?.({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(16)) } as Blob);
  });
  expect(upload).toHaveBeenCalledOnce();
  expect(await screen.findByText("Canvas cover updated.")).toBeVisible();
});
