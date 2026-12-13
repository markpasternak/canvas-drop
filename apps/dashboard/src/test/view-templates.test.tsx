import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { sampleViews, VIEW_PATH } from "../../../../packages/shared/src/canvas/chat-view.js";
import { ViewSettings } from "../components/ViewSettings.js";

const { save, load, read } = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), read: vi.fn() }));
vi.mock("../lib/api.js", () => ({
  api: { getDraft: load, putDraftFile: save, getDraftFile: read },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: string }) => <span>{children}</span>,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each(Object.keys(sampleViews) as Array<keyof typeof sampleViews>)(
  "saves the %s example to the draft and turns it off with the observed file hash",
  async (kind) => {
    const sample = sampleViews[kind];
    const data = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    const hash = "a".repeat(64);
    const draft = { files: [{ path: VIEW_PATH, size: 415, hash }] };
    load.mockResolvedValue({ files: [] });
    save.mockResolvedValue(draft);
    read.mockResolvedValue(JSON.stringify(sample));
    render(
      <QueryClientProvider client={data}>
        <ViewSettings id="test" />
      </QueryClientProvider>,
    );
    expect(load).not.toHaveBeenCalled();
    await user.click(screen.getByText("Set up a chat view"));
    const label =
      kind === "calculator" ? "pricing calculator" : kind === "report" ? "monthly report" : kind;
    await user.click(await screen.findByText(`Add ${label}`));
    await screen.findByText(/Enabled in draft/);
    expect(save.mock.calls[0]?.[0]).toBe("test");
    expect(save.mock.calls[0]?.[1]).toBe(VIEW_PATH);
    expect(JSON.parse(save.mock.calls[0]?.[2])).toEqual(sample);
    expect(save.mock.calls[0]?.[3]).toEqual({ expectedHash: "none" });
    await user.click(screen.getByText("Turn off in draft"));
    await screen.findByText(/Withdrawal saved/);
    expect(JSON.parse(save.mock.calls[1]?.[2])).toEqual({ ...sample, enabled: false });
    expect(save.mock.calls[1]?.[3]).toEqual({ expectedHash: hash });
    data.clear();
  },
);
