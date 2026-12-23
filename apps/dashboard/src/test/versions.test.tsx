import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/Toast.js";
import { changedLines } from "../lib/history-diff.js";
import { keys } from "../lib/queries.js";
import { ThemeProvider } from "../lib/theme.js";
import { routeTree } from "../router.js";

// Keep CodeMirror out of jsdom: the Editor route is navigated to after a restore,
// so a textarea stand-in keeps the editor mountable without the real CodeMirror.
vi.mock("../components/CodeEditor.js", () => ({
  CodeEditor: ({
    value,
    onChange,
  }: {
    path: string;
    value: string;
    onChange: (n: string) => void;
  }) => (
    <textarea data-testid="code-editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const CANVAS = {
  id: "c1",
  slug: "quiet-otter",
  url: "http://x/c/quiet-otter",
  title: "My Canvas",
  description: null,
  shared: false,
  sharedExpiresAt: null,
  hasPassword: false,
  spaFallback: false,
  previewMode: "auto",
  galleryListed: false,
  tags: null,
  status: "active",
  publicationState: "published",
  disabledReason: null,
  currentVersionId: "v1",
  createdAt: 0,
  updatedAt: 0,
};

const VERSION = {
  versionId: "v1",
  number: 1,
  source: "deploy",
  status: "ready",
  createdBy: "u1",
  createdAt: 0,
  fileCount: 1,
  totalBytes: 10,
  current: true,
  entry: { path: "index.html", reason: "index" },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch(handlers: Record<string, (init?: RequestInit) => Response>) {
  const calls: { method: string; url: string; body?: string }[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const u = new URL(url, "http://localhost");
    const key = `${method} ${u.pathname}`;
    calls.push({ method, url: u.pathname + u.search, body: init?.body as string | undefined });
    const handler = handlers[key];
    if (handler) return handler(init);
    return json({ error: "not_mocked" }, 500);
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

const draftView = (over: Partial<Record<string, unknown>> = {}) => ({
  files: [{ path: "index.html", size: 10, mime: "text/html" }],
  stale: false,
  baseVersionId: "v1",
  updatedAt: 0,
  dirty: false,
  ...over,
});

function renderVersions(start = "/canvases/c1/versions") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  const utils = render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <ToastProvider>
          {/* biome-ignore lint/suspicious/noExplicitAny: test router instance */}
          <RouterProvider router={router as any} />
        </ToastProvider>
      </QueryClientProvider>
    </ThemeProvider>,
  );
  return { qc, router, ...utils };
}

afterEach(() => vi.unstubAllGlobals());

describe("Version playback", () => {
  const file = "first cut.mp4";
  const version = { ...VERSION, entry: { path: file, reason: "media" } };
  it("loads a private player on demand and returns to the trigger without writes", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [version] }),
      "GET /api/canvases/c1/versions/1/inspect": () =>
        json({ kind: "media", path: file, src: "/pinned", versionId: "v1" }),
    });
    renderVersions();
    const button = await screen.findByRole("button", { name: "Preview" });
    expect(calls.some((c) => c.url.includes("/inspect"))).toBe(false);
    await userEvent.click(button);
    const player = await screen.findByLabelText("Preview first cut.mp4");
    expect(player).toHaveAttribute("src", "/pinned");
    expect(player).toHaveAttribute("preload", "metadata");
    expect(player).not.toHaveAttribute("autoplay");
    expect(calls.some((c) => c.url.endsWith("inspect?versionId=v1&preview=1"))).toBe(true);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(player).not.toBeInTheDocument());
    expect(button).toHaveFocus();
    expect(
      calls
        .filter((c) => c.url.startsWith("/api/canvases/c1/"))
        .every((c) => c.method === "GET" && !c.url.includes("/draft")),
    ).toBe(true);
  });
  it("opens a pinned site in a confined frame, with scripts off again on reopen", async () => {
    const root = "/api/canvases/c1/versions/1/preview/v1/site/";
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/versions/1/inspect": () =>
        json({ versionId: "v1", kind: "site", path: "index.html", src: root }),
    });
    const { router } = renderVersions();
    const back = vi.spyOn(router.history, "back");
    const open = await screen.findByRole("button", { name: "Preview" });
    const frame = () => screen.getByTitle("Version site").getAttribute("srcdoc") ?? "";
    await userEvent.click(open);
    await screen.findByTitle("Version site");
    expect(frame()).toContain("frame-src");
    expect(frame()).toContain(root);
    expect(frame()).not.toContain("allow-scripts");
    await userEvent.click(screen.getByRole("button", { name: "Run scripts" }));
    expect(frame()).toContain("/preview/v1/run/");
    expect(frame()).toContain("allow-scripts");
    expect(frame()).not.toMatch(/allow-same-origin|allow-forms/);
    await userEvent.click(screen.getByRole("button", { name: "Close preview" }));
    await waitFor(() => expect(screen.queryByTitle("Version site")).toBeNull());
    // Links followed inside the frame own the latest Back entries.
    expect(back).not.toHaveBeenCalled();
    expect(router.state.location.href).toBe("/canvases/c1/versions");
    expect(open).toHaveFocus();
    await userEvent.click(open);
    await screen.findByTitle("Version site");
    expect(frame()).not.toContain("allow-scripts");
    expect(calls.some((c) => c.url.includes("/draft") || c.url.includes("/download"))).toBe(false);
  });
  it("refuses a stale direct link even when the version number exists", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [version] }),
    });
    const { router } = renderVersions("/canvases/c1/versions?preview=1&versionId=removed");
    expect(await screen.findByText(/This preview is unavailable/)).toBeVisible();
    expect(calls.some((c) => c.url.includes("/inspect"))).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Close preview" }));
    await waitFor(() => expect(router.state.location.href).toBe("/canvases/c1/versions"));
  });
});

describe("Versions route — redesigned rows + make current", () => {
  it("marks the current version, offers selection for older versions and confirms a switch", async () => {
    const v1 = { ...VERSION, number: 1, current: true };
    const v2 = { ...VERSION, number: 2, current: false };
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      // Newest first: v2 (current candidate) then v1 (current now).
      "GET /api/canvases/c1/versions": () => json({ versions: [v2, v1] }),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: false })),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>hi</h1>", { status: 200 }),
      "POST /api/canvases/c1/rollback": () => json({ ok: true }),
    });
    renderVersions();

    const v1Label = await screen.findByText("v1");
    const row = v1Label.closest("li") as HTMLElement;
    expect(within(row).queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Select version 2" })).toBeEnabled();
    expect(within(row).getByText("Current")).toBeInTheDocument();

    // Make-current on the non-current version still drives the rollback flow:
    // the row button opens the confirm dialog, whose action issues the rollback.
    await userEvent.click(screen.getByRole("button", { name: "Make current" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Make current" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/rollback"))).toBe(true),
    );
  });
});

describe("Versions route — restore to draft", () => {
  it("confirms replacing even a clean draft before restoring", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: false })),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>hi</h1>", { status: 200 }),
      "POST /api/canvases/c1/restore": () => json(draftView()),
    });
    const { container } = renderVersions();

    // Wait for the version rows, then assert the flat redesign (U3): version rows live
    // in a hairline-divided list, not boxed Panel cards.
    expect(await screen.findByText("v1")).toBeInTheDocument();
    expect(container.querySelector(".rounded-xl")).toBeNull();

    await userEvent.click(await screen.findByRole("button", { name: "Restore to draft" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/including any unpublished changes/i)).toBeInTheDocument();
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/restore"))).toBe(false);
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace draft" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/restore"))).toBe(true),
    );
  });

  it("requires confirmation without draft data and keeps a failed restore open for retry", async () => {
    let fail = true;
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/draft": () => json({ error: "unavailable" }, 503),
      "POST /api/canvases/c1/restore": () =>
        fail ? json({ error: "unavailable" }, 503) : json(draftView()),
    });
    const { router } = renderVersions();
    await userEvent.click(await screen.findByRole("button", { name: "Restore to draft" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/including any unpublished changes/i)).toBeInTheDocument();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace draft" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Replace draft" })).toBeEnabled(),
    );
    expect(router.state.location.pathname).toBe("/canvases/c1/versions");
    fail = false;
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace draft" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/canvases/c1/editor"));
  });

  it("shows the destructive confirm when the draft is dirty, and restores + navigates on confirm", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: true })),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>hi</h1>", { status: 200 }),
      "POST /api/canvases/c1/restore": () => json(draftView()),
    });
    const { router } = renderVersions();

    await userEvent.click(await screen.findByRole("button", { name: "Restore to draft" }));

    // Dirty draft → destructive confirm dialog, no restore call yet.
    const confirm = await screen.findByRole("button", { name: /replace draft/i });
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/restore"))).toBe(false);

    await userEvent.click(confirm);

    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/restore"))).toBe(true),
    );
    // Confirming navigates to the editor.
    await waitFor(() => expect(router.state.location.pathname).toBe("/canvases/c1/editor"));
  });
});

describe("Versions route — direct download and safe delete", () => {
  it("shows direct actions and deletes only a non-current version after confirmation", async () => {
    const current = { ...VERSION, number: 2, current: true };
    const historical = { ...VERSION, number: 1, current: false };
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json({ ...CANVAS, currentVersionId: "v2" }),
      "GET /api/canvases/c1/versions": () => json({ versions: [current, historical] }),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "POST /api/canvases/c1/versions/prune-preview": () =>
        json({
          versions: [1],
          expectedVersionIds: { "1": "v1" },
          skipped: [],
          estimatedReclaimableBytes: 10,
        }),
      "POST /api/canvases/c1/versions/prune": () => json({ deleted: [1], skipped: [] }),
    });
    renderVersions();

    const currentRow = (await screen.findByText("v2")).closest("li") as HTMLElement;
    const historicalRow = screen.getByText("v1").closest("li") as HTMLElement;
    expect(within(currentRow).getByRole("link", { name: "Download ZIP" })).toHaveAttribute(
      "href",
      "/api/canvases/c1/versions/2/download",
    );
    expect(
      within(currentRow).getByRole("button", { name: "Restore to draft" }),
    ).toBeInTheDocument();
    expect(within(currentRow).queryByRole("button", { name: "Delete" })).toBeNull();
    expect(within(currentRow).getByText(/current version can't be deleted/i)).toBeInTheDocument();

    await userEvent.click(within(historicalRow).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/permanently removes the selected versions/i),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Delete version" })).toBeEnabled(),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete version" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.method === "POST" && call.url === "/api/canvases/c1/versions/prune",
        ),
      ).toBe(true),
    );
  });

  it("keeps archived history editable but removes live-pointer actions", async () => {
    const historical = { ...VERSION, current: false };
    mockFetch({
      "GET /api/canvases/c1": () => json({ ...CANVAS, status: "archived" }),
      "GET /api/canvases/c1/versions": () => json({ versions: [historical] }),
      "GET /api/canvases/c1/draft": () => json(draftView()),
    });
    renderVersions();

    const row = (await screen.findByText("v1")).closest("li") as HTMLElement;
    expect(within(row).getByRole("link", { name: "Download ZIP" })).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Restore to draft" })).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Make current" })).toBeNull();
  });

  it("makes disabled history read-only except for downloads", async () => {
    const current = { ...VERSION, number: 2, current: true };
    const historical = { ...VERSION, number: 1, current: false };
    mockFetch({
      "GET /api/canvases/c1": () =>
        json({ ...CANVAS, status: "disabled", disabledReason: "policy" }),
      "GET /api/canvases/c1/versions": () => json({ versions: [current, historical] }),
      "GET /api/canvases/c1/draft": () => json(draftView()),
    });
    renderVersions();

    const row = (await screen.findByText("v1")).closest("li") as HTMLElement;
    expect(within(row).getByRole("link", { name: "Download ZIP" })).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Restore to draft" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "Delete" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "Make current" })).toBeNull();
    expect(within(row).getByText("Read-only while disabled")).toBeInTheDocument();
  });
});

describe("Version cleanup selection", () => {
  it("confirms the previewed IDs, excludes current history and reports a skipped version", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () =>
        json({
          versions: [
            { ...VERSION, number: 3 },
            { ...VERSION, number: 2, current: false },
            { ...VERSION, number: 1, current: false },
          ],
        }),
      "POST /api/canvases/c1/versions/prune-preview": () =>
        json({
          versions: [2, 1],
          expectedVersionIds: { "2": "two", "1": "one" },
          skipped: [],
          estimatedReclaimableBytes: 1024,
        }),
      "POST /api/canvases/c1/versions/prune": () =>
        json({ deleted: [1], skipped: [{ version: 2, reason: "current" }] }),
    });
    renderVersions();
    await screen.findByText("v3");
    expect(screen.queryByRole("checkbox", { name: "Select version 3" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Delete all previous versions" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Delete versions" })).toBeEnabled(),
    );
    expect(within(dialog).getByText(/estimated recoverable space/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete versions" }));
    await waitFor(() =>
      expect(calls.find((c) => c.url.endsWith("/prune"))?.body).toBe(
        JSON.stringify({ versions: [2, 1], expectedVersionIds: { "2": "two", "1": "one" } }),
      ),
    );
    expect(await screen.findByText(/Kept v2 \(current\)/)).toBeInTheDocument();
  });

  it("keeps deletion disabled when its preview fails", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [{ ...VERSION, current: false }] }),
      "POST /api/canvases/c1/versions/prune-preview": () => json({ error: "unavailable" }, 503),
    });
    renderVersions();
    await userEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("alert");
    expect(within(dialog).getByRole("button", { name: "Delete version" })).toBeDisabled();
    expect(calls.some((c) => c.url.endsWith("/prune"))).toBe(false);
  });
});

it("bounds work on large changes and keeps exact line numbers for a small edit in a large file", () => {
  const prefix = "Same\n".repeat(8000);
  expect(changedLines(`${prefix}Capacity 124\nNext`, `${prefix}Capacity 140\nNext`)).toEqual([
    { number: 8001, symbol: "-", value: "Capacity 124" },
    { number: 8001, symbol: "+", value: "Capacity 140" },
  ]);
  expect(changedLines("one\n".repeat(600), "two\n".repeat(600))).toBeNull();
  expect(changedLines("unchanged", "unchanged")).toEqual([]);
  expect(changedLines("a\nb", "a\nnew\nb")).toEqual([{ number: 2, symbol: "+", value: "new" }]);
});

describe("read-only historical inspection", () => {
  it("resets comparison when the inspected version goes live and drops a pruned snapshot even after number reuse", async () => {
    const old = { ...VERSION, number: 2, versionId: "v2", current: false };
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [old, VERSION] }),
      "GET /api/canvases/c1/versions/2/inspect": () => json({ versionId: "v2", files: [] }),
      "GET /api/canvases/c1/versions/1/inspect": () => json({ versionId: "v1", files: [] }),
    });
    const { qc } = renderVersions();
    const row = (await screen.findByText("v2")).closest("li") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: "Inspect" }));
    await userEvent.click(await screen.findByText("Compare with current v1"));
    expect(await screen.findByText(/0 changed/)).toBeVisible();
    qc.setQueryData(keys.versions("c1"), [
      { ...old, current: true },
      { ...VERSION, current: false },
    ]);
    await waitFor(() => expect(screen.queryByText(/0 changed/)).toBeNull());
    expect(screen.queryByText("Hide comparison")).toBeNull();
    qc.setQueryData(keys.versions("c1"), [VERSION, { ...old, versionId: "new" }]);
    expect(await screen.findByText(/That version is no longer available/)).toBeVisible();
    expect(screen.queryByRole("region", { name: "Inspect version 2" })).toBeNull();
  });
  it("compares protected version files without restoring or changing either pointer", async () => {
    const read = (id: string, text: string) => {
      let inspectCount = 0;
      return () =>
        inspectCount++ === 0
          ? json({
              versionId: id,
              files: [
                { path: "index.html", preview: "text", hash: id, size: 12 },
                { path: "media.bin", preview: "binary", hash: "large", size: 5000000 },
              ],
            })
          : json({ versionId: id, text, path: "index.html", preview: "text" });
    };
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () =>
        json({ versions: [{ ...VERSION, versionId: "v2", number: 2, current: false }, VERSION] }),
      "GET /api/canvases/c1/versions/2/inspect": read("v2", "<h1>Previous</h1>"),
      "GET /api/canvases/c1/versions/1/inspect": read("v1", "<h1>Current</h1>"),
    });
    renderVersions();
    const row = (await screen.findByText("v2")).closest("li") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: "Inspect" }));
    expect(
      await screen.findByText(/working draft and current version stay unchanged/),
    ).toBeVisible();
    const select = await screen.findByRole("combobox", { name: "Version file" });
    expect(screen.queryByTestId("code-editor")).toBeNull();
    await userEvent.selectOptions(select, "media.bin");
    expect(calls.some((c) => c.url.includes("&path="))).toBe(false);
    await userEvent.selectOptions(select, "index.html");
    await waitFor(() => expect(screen.getByTestId("code-editor")).toHaveValue("<h1>Previous</h1>"));
    await userEvent.click(screen.getByRole("button", { name: "Compare with current v1" }));
    expect(await screen.findByText(/1 changed/)).toBeVisible();
    expect(await screen.findByText("Changed lines")).toBeVisible();
    expect(screen.getAllByTestId("code-editor")).toHaveLength(2);
    expect(calls.some((c) => c.url.includes("/download") || c.url.includes("media.bin"))).toBe(
      false,
    );
    expect(calls.filter((c) => c.url.includes("&path=index.html"))).toHaveLength(2);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(calls.some((call) => /\/draft|\/restore|\/rollback/.test(call.url))).toBe(false);
  });

  it("makes a one-file restore conditional, with a way to recheck a later edit", async () => {
    const hash = "a".repeat(64);
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/versions/1/inspect": () =>
        json({
          versionId: "v1",
          files: [{ path: "index.html", hash: "old", preview: "text", size: 3 }],
          text: "124",
          path: "index.html",
        }),
      "GET /api/canvases/c1/draft": () =>
        json(draftView({ files: [{ path: "index.html", hash, size: 3 }] })),
      "POST /api/canvases/c1/restore-file": () =>
        json({ code: "DRAFT_CONFLICT", message: "later edit" }, 409),
    });
    renderVersions();
    await userEvent.click(await screen.findByRole("button", { name: "Inspect" }));
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "Version file" }),
      "index.html",
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Restore this file to draft" }),
    );
    const review = await screen.findByRole("dialog", { name: "Review file restore" });
    await within(review).findByText(/Replace the saved/);
    await userEvent.click(within(review).getByRole("button", { name: "Restore file" }));
    expect(await within(review).findByText(/Someone changed this file/)).toBeVisible();
    expect(calls.filter((c) => c.method === "POST").map((c) => JSON.parse(c.body ?? "{}"))).toEqual(
      [{ version: 1, versionId: "v1", expectedHash: hash, path: "index.html" }],
    );
    await userEvent.click(within(review).getByRole("button", { name: "Check latest draft" }));
    expect(await within(review).findByRole("button", { name: "Restore file" })).toBeEnabled();
  });
  it("drops pre-restore editor caches even if the successful response was lost", async () => {
    let restored = false;
    const saved = "a".repeat(64),
      incoming = "b".repeat(64);
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/versions/1/inspect": () =>
        json({
          versionId: "v1",
          files: [{ path: "index.html", hash: incoming, preview: "text", size: 3 }],
          text: "124",
          path: "index.html",
        }),
      "GET /api/canvases/c1/draft": () =>
        json(
          draftView({
            files: [
              { path: "index.html", hash: restored ? incoming : saved, size: 3, mime: "text/html" },
            ],
          }),
        ),
      "GET /api/canvases/c1/draft/file": (init) => {
        expect(new Headers(init?.headers).get("If-Draft-File-Hash")).toBe(saved);
        return new Response("140");
      },
      "POST /api/canvases/c1/restore-file": () => {
        restored = true;
        throw new TypeError("connection lost");
      },
    });
    const { qc } = renderVersions();
    qc.setQueryData(keys.draft("c1"), draftView());
    qc.setQueryData(keys.draftFile("c1", "index.html"), "140");
    await userEvent.click(await screen.findByRole("button", { name: "Inspect" }));
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "Version file" }),
      "index.html",
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Restore this file to draft" }),
    );
    const review = await screen.findByRole("dialog", { name: "Review file restore" });
    expect(await within(review).findByText(/Remove line 1.*140/)).toBeVisible();
    await userEvent.click(within(review).getByRole("button", { name: "Restore file" }));
    await userEvent.click(
      await within(review).findByRole("button", { name: "Check latest draft" }),
    );
    expect(await within(review).findByText("The draft already has this file.")).toBeVisible();
    expect(within(review).getByRole("button", { name: "Restore file" })).toBeDisabled();
    expect(qc.getQueryData(keys.draftFile("c1", "index.html"))).toBeUndefined();
    expect(qc.getQueryData(keys.draft("c1"))).toBeUndefined();
  });
  it("does not expose source after a denied export and offers Retry", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/versions/1/inspect": () => json({ error: "NOT_FOUND" }, 404),
    });
    renderVersions();
    await userEvent.click(await screen.findByRole("button", { name: "Inspect" }));
    expect(await screen.findByText("Couldn't inspect this version")).toBeVisible();
    expect(screen.queryByTestId("code-editor")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.url.includes("/inspect?"))).toHaveLength(2),
    );
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });
});
