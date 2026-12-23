import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/Toast.js";
import { changedLines, compareHistory } from "../lib/history-diff.js";
import { keys } from "../lib/queries.js";
import { ThemeProvider } from "../lib/theme.js";
import { routeTree } from "../router.js";

// Keep CodeMirror out of jsdom: the Editor route is navigated to after a restore,
// so a textarea stand-in keeps the editor mountable without the real CodeMirror.
vi.mock("../components/CodeEditor.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/CodeEditor.js")>()),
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

function mockFetch(
  handlers: Record<string, (init: RequestInit | undefined, url: string) => Response>,
) {
  const calls: { method: string; url: string; body?: string }[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const u = new URL(url, "http://localhost");
    const key = `${method} ${u.pathname}`;
    calls.push({ method, url: u.pathname + u.search, body: init?.body as string | undefined });
    const handler = handlers[key];
    if (handler) return handler(init, url);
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

/** Open a version's menu. Items render in a layer outside the row. */
const openMenu = async (number: number) =>
  userEvent.click(
    await screen.findByRole("button", { name: `More actions for version ${number}` }),
  );
const chooseAction = async (number: number, name: string) => {
  await openMenu(number);
  await userEvent.click(await screen.findByRole("menuitem", { name }));
};
/** Answers the three reads behind one inspect address. */
const inspected = (
  versionId: string,
  files: Array<{ path: string; preview: string; hash?: string; size?: number; text?: string }>,
) => {
  return (url: string) => {
    const query = new URL(url, "http://localhost").searchParams;
    const path = query.get("path");
    if (query.get("preview"))
      return path
        ? json({ versionId, kind: "media", path, src: `/pinned/${path}` })
        : json({
            versionId,
            kind: "site",
            path: "index.html",
            src: `/api/canvases/c1/versions/${versionId.slice(1)}/preview/${versionId}/site/`,
          });
    if (!path)
      return json({
        versionId,
        entry: VERSION.entry,
        files: files.map(({ text: _, ...f }) => ({
          hash: versionId,
          size: 12,
          mime:
            { html: "text/html", png: "image/png" }[f.path.split(".").pop() ?? ""] ?? "text/plain",
          ...f,
        })),
      });
    return json({
      versionId,
      path,
      preview: "text",
      text: files.find((f) => f.path === path)?.text,
    });
  };
};
const pick = async (name: string) =>
  userEvent.click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));

afterEach(() => vi.unstubAllGlobals());

describe("Version playback", () => {
  const file = "first cut.mp4";
  const version = { ...VERSION, entry: { path: file, reason: "media" } };
  it("loads a private player on demand and returns to the trigger without writes", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [version] }),
      "GET /api/canvases/c1/versions/1/inspect": (_, url) =>
        inspected("v1", [{ path: file, preview: "binary" }])(url),
    });
    renderVersions();
    const button = await screen.findByRole("button", { name: "Preview" });
    expect(calls.some((c) => c.url.includes("/inspect"))).toBe(false);
    await userEvent.click(button);
    const player = await screen.findByLabelText("Preview first cut.mp4");
    expect(player).toHaveAttribute("src", `/pinned/${file}`);
    expect(player).toHaveAttribute("preload", "metadata");
    expect(player).not.toHaveAttribute("autoplay");
    expect(calls.some((c) => c.url.includes("preview=1") && c.url.includes("path="))).toBe(true);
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
    const v1 = { ...VERSION, number: 1, versionId: "v1", current: true };
    const v2 = { ...VERSION, number: 2, versionId: "v2", current: false };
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

    // Only the current version is boxed. The others are hairline-divided rows.
    expect(await screen.findByText("v1")).toBeInTheDocument();
    expect(container.querySelectorAll("li.rounded-xl")).toHaveLength(1);

    await chooseAction(1, "Restore all files to draft");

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
    await chooseAction(1, "Restore all files to draft");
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

    await chooseAction(1, "Restore all files to draft");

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
    const current = { ...VERSION, number: 2, versionId: "v2", current: true };
    const historical = { ...VERSION, number: 1, versionId: "v1", current: false };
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
    expect(within(currentRow).queryByRole("button", { name: "Make current" })).toBeNull();
    expect(within(historicalRow).getByRole("button", { name: "Make current" })).toBeVisible();
    await openMenu(2);
    expect(await screen.findByRole("menuitem", { name: "Download ZIP" })).toHaveAttribute(
      "href",
      "/api/canvases/c1/versions/2/download",
    );
    expect(screen.getByRole("menuitem", { name: "Restore all files to draft" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Delete version" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await chooseAction(1, "Delete version");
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
    expect(within(row).queryByRole("button", { name: "Make current" })).toBeNull();
    await openMenu(1);
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
      "Restore all files to draft",
      "Download ZIP",
      "Delete version",
    ]);
  });

  it("makes disabled history read-only except for downloads", async () => {
    const current = { ...VERSION, number: 2, versionId: "v2", current: true };
    const historical = { ...VERSION, number: 1, versionId: "v1", current: false };
    mockFetch({
      "GET /api/canvases/c1": () =>
        json({ ...CANVAS, status: "disabled", disabledReason: "policy" }),
      "GET /api/canvases/c1/versions": () => json({ versions: [current, historical] }),
      "GET /api/canvases/c1/draft": () => json(draftView()),
    });
    renderVersions();

    const row = (await screen.findByText("v1")).closest("li") as HTMLElement;
    expect(within(row).queryByRole("button", { name: "Make current" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getAllByText(/Read-only while disabled/)).toHaveLength(1);
    await openMenu(1);
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
      "Download ZIP",
    ]);
  });
});

describe("Version cleanup selection", () => {
  it("drops a selected version that goes live, and marks what is newer than it", async () => {
    const [v3, v2, v1] = [3, 2, 1].map((number) => ({
      ...VERSION,
      number,
      versionId: `v${number}`,
      current: number === 3,
    }));
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [v3, v2, v1] }),
    });
    const { qc } = renderVersions();
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "Select all other versions" }),
    );
    expect(screen.getByText("2 selected")).toBeVisible();
    expect(screen.queryByText("Newer")).toBeNull();
    qc.setQueryData(keys.versions("c1"), [{ ...v3, current: false }, { ...v2, current: true }, v1]);
    expect(await screen.findByText("1 selected")).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: "Select version 2" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Select version 3" })).not.toBeChecked();
    const newer = screen.getByText("Newer").closest("li") as HTMLElement;
    expect(within(newer).getByText("v3")).toBeVisible();
    // The version that went live is forgotten, not selected again when it is replaced.
    qc.setQueryData(keys.versions("c1"), [v3, v2, v1]);
    await waitFor(() => expect(screen.queryByText("Newer")).toBeNull());
    expect(screen.getByRole("checkbox", { name: "Select version 2" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Select version 1" })).toBeChecked();
    // A later version can take over a deleted number.
    qc.setQueryData(keys.versions("c1"), [v3, v2, { ...v1, versionId: "reused" }]);
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Select version 1" })).not.toBeChecked(),
    );
    expect(screen.queryByRole("button", { name: "Delete selected" })).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select version 1" }));
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("button", { name: "Delete selected" })).toBeNull();
  });
  it("returns focus to the menu when a dialog opened from it closes", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
    });
    renderVersions();
    await chooseAction(1, "Restore all files to draft");
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "More actions for version 1" })).toHaveFocus();
  });
  it("confirms the previewed IDs, excludes current history and reports a skipped version", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () =>
        json({
          versions: [
            { ...VERSION, number: 3, versionId: "v3" },
            { ...VERSION, number: 2, versionId: "v2", current: false },
            { ...VERSION, number: 1, versionId: "v1", current: false },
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
    expect(screen.queryByRole("button", { name: "Delete selected" })).toBeNull();
    const every = screen.getByRole("checkbox", { name: "Select all other versions" });
    await userEvent.click(screen.getByRole("checkbox", { name: "Select version 1" }));
    expect(every).toBePartiallyChecked();
    await userEvent.click(every);
    expect(screen.getByText("2 selected")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Delete selected" }));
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
    await chooseAction(1, "Delete version");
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

describe("browsing the files of a version", () => {
  const page = (text: string) => ({ path: "index.html", preview: "text", text });
  it("picks files beside the site without writing, and returns to the site", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/versions/1/inspect": (_, url) =>
        inspected("v1", [
          page("<h1>Saved</h1>"),
          { path: "more/tides #1?.html", preview: "text", text: "<h1>Tides</h1>" },
          { path: "img/quay.png", preview: "binary" },
          { path: "data.bin", preview: "binary" },
          { path: "large.txt", preview: "oversize" },
        ])(url),
    });
    const { router } = renderVersions();
    const back = vi.spyOn(router.history, "back");
    const open = await screen.findByRole("button", { name: "Preview" });
    await userEvent.click(open);
    const frame = await screen.findByTitle("Version site");
    expect(screen.getByRole("button", { name: "Whole site" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await pick("index.html");
    expect(await screen.findByTestId("code-editor")).toHaveValue("<h1>Saved</h1>");
    expect(frame).not.toBeInTheDocument();
    expect(router.state.location.search).toMatchObject({ path: "index.html" });
    await userEvent.click(screen.getByRole("button", { name: "Page" }));
    expect((await screen.findByTitle("Version site")).getAttribute("srcdoc")).toContain(
      "/preview/v1/site/index.html",
    );
    expect(router.state.location.search).toMatchObject({ path: "index.html", as: "page" });
    // The short list opens with its folders open.
    await pick("tides");
    expect(await screen.findByTestId("code-editor")).toHaveValue("<h1>Tides</h1>");
    await userEvent.click(screen.getByRole("button", { name: "Page" }));
    expect((await screen.findByTitle("Version site")).getAttribute("srcdoc")).toContain(
      "/preview/v1/site/more/tides%20%231%3F.html",
    );
    await pick("quay.png");
    expect(await screen.findByRole("img", { name: "img/quay.png" })).toHaveAttribute(
      "src",
      "/pinned/img/quay.png",
    );
    await pick("data.bin");
    expect(await screen.findByText(/This file type has no preview here/)).toBeVisible();
    await pick("large.txt");
    expect(await screen.findByText(/larger than 128 KiB/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Whole site" }));
    expect(await screen.findByTitle("Version site")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Close preview" }));
    await waitFor(() => expect(router.state.location.href).toBe("/canvases/c1/versions"));
    expect(back).not.toHaveBeenCalled();
    expect(open).toHaveFocus();
    expect(
      calls
        .filter((c) => c.url.startsWith("/api/canvases/c1/"))
        .every((c) => c.method === "GET" && !/draft|download/.test(c.url)),
    ).toBe(true);
  });
  it("closes only the top dialog, and keeps whole-version actions inside", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () =>
        json({ versions: [VERSION, { ...VERSION, number: 2, versionId: "v2", current: false }] }),
      "GET /api/canvases/c1/versions/2/inspect": (_, url) => inspected("v2", [page("two")])(url),
    });
    renderVersions();
    const row = (await screen.findByText("v2")).closest("li") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: "Preview" }));
    const view = await screen.findByRole("dialog", { name: "Version 2" });
    const menu = within(view).getByRole("button", { name: "More actions for version 2" });
    await userEvent.click(menu);
    expect(await screen.findByRole("menuitem", { name: "Download ZIP" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Delete version" })).toBeNull();
    // Phones have no room for this button, so it moves into the menu.
    await userEvent.click(screen.getByRole("menuitem", { name: "Make current" }));
    expect(await screen.findByRole("dialog", { name: "Make version 2 current?" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getAllByRole("dialog")).toEqual([view]));
    expect(menu).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  it("opens a version without a home page on its file list", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () =>
        json({ versions: [{ ...VERSION, entry: { path: null, reason: "none" } }] }),
      "GET /api/canvases/c1/versions/1/inspect": (_, url) =>
        inspected("v1", [{ path: "notes.txt", preview: "text", text: "Saved note" }])(url),
    });
    renderVersions();
    await userEvent.click(await screen.findByRole("button", { name: "Preview" }));
    expect(await screen.findByText(/This version has no home page/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Whole site" })).toBeNull();
    // On a phone the list is what shows first.
    const panes = screen.getByRole("group", { name: "Version view" });
    expect(within(panes).getByRole("button", { name: /^Files/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await pick("notes.txt");
    expect(await screen.findByTestId("code-editor")).toHaveValue("Saved note");
  });
  it("moves to the file on a phone, where one pane shows at a time", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/versions/1/inspect": (_, url) => inspected("v1", [page("one")])(url),
    });
    renderVersions();
    await userEvent.click(await screen.findByRole("button", { name: "Preview" }));
    const panes = await screen.findByRole("group", { name: "Version view" });
    await userEvent.click(await within(panes).findByRole("button", { name: /^Files/ }));
    // Focus must not arrive before the name of the chosen file does.
    const announced: Array<string | null> = [];
    const heard = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      if (target.tagName === "SECTION") announced.push(target.getAttribute("aria-label"));
    };
    document.addEventListener("focusin", heard);
    await pick("index.html");
    expect(await screen.findByRole("region", { name: "index.html" })).toHaveFocus();
    document.removeEventListener("focusin", heard);
    expect(announced).toEqual(["index.html"]);
    expect(within(panes).getByRole("button", { name: "File" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
  it("keeps an open recording and restore review when another version goes live", async () => {
    const v2 = { ...VERSION, number: 2, versionId: "v2", current: false };
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [v2, VERSION] }),
      "GET /api/canvases/c1/versions/2/inspect": (_, url) =>
        inspected("v2", [page("two"), { path: "film.mp4", preview: "binary" }])(url),
      "GET /api/canvases/c1/draft": () => json(draftView()),
    });
    const { qc } = renderVersions();
    const row = (await screen.findByText("v2")).closest("li") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: "Preview" }));
    await pick("film.mp4");
    const player = await screen.findByLabelText("Preview film.mp4");
    await userEvent.click(screen.getByRole("button", { name: "Restore this file to draft" }));
    const review = await screen.findByRole("dialog", { name: "Review file restore" });
    qc.setQueryData(keys.versions("c1"), [
      { ...VERSION, number: 3, versionId: "v3" },
      v2,
      { ...VERSION, current: false },
    ]);
    expect(await screen.findByText("Compare with current v3")).toBeInTheDocument();
    expect(review).toBeInTheDocument();
    expect(player).toBeInTheDocument();
  });
  it("stops showing files once access to them is refused", async () => {
    let refused = false;
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/versions/1/inspect": (_, url) =>
        refused ? json({ error: "NOT_FOUND" }, 404) : inspected("v1", [page("Private")])(url),
    });
    const { qc } = renderVersions();
    await userEvent.click(await screen.findByRole("button", { name: "Preview" }));
    await pick("index.html");
    expect(await screen.findByTestId("code-editor")).toHaveValue("Private");
    refused = true;
    void qc.refetchQueries({ queryKey: ["version-inspection"] });
    expect(await screen.findByText("Couldn't load this version's files")).toBeVisible();
    expect(screen.queryByTestId("code-editor")).toBeNull();
    expect(screen.queryByRole("button", { name: /^index\.html/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Restore this file to draft" })).toBeNull();
  });
  it("pins the selected pair across a rollback and drops a pruned snapshot even after number reuse", async () => {
    const old = { ...VERSION, number: 2, versionId: "v2", current: false };
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [old, VERSION] }),
      "GET /api/canvases/c1/versions/2/inspect": (_, url) => inspected("v2", [])(url),
      "GET /api/canvases/c1/versions/1/inspect": (_, url) => inspected("v1", [])(url),
    });
    const { qc } = renderVersions();
    const row = (await screen.findByText("v2")).closest("li") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: "Preview" }));
    await userEvent.click(await screen.findByText("Compare with current v1"));
    expect(await screen.findByText(/0 changed/)).toBeVisible();
    qc.setQueryData(keys.versions("c1"), [
      { ...old, current: true },
      { ...VERSION, current: false },
    ]);
    expect(screen.getByText(/0 changed/)).toBeVisible();
    qc.setQueryData(keys.versions("c1"), [VERSION, { ...old, versionId: "new" }]);
    expect(await screen.findByText(/This comparison is unavailable/)).toBeVisible();
    expect(screen.queryByTitle("Version site")).toBeNull();
    expect(screen.queryByRole("button", { name: "Whole site" })).toBeNull();
  });
  it("compares version files without restoring or changing either pointer", async () => {
    const files = (text: string, hash: string) => [
      { ...page(text), hash },
      { path: "media.bin", preview: "binary", hash: "same", size: 5000000 },
    ];
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () =>
        json({ versions: [{ ...VERSION, versionId: "v2", number: 2, current: false }, VERSION] }),
      "GET /api/canvases/c1/versions/2/inspect": (_, url) =>
        inspected("v2", files("<h1>Previous</h1>", "v2"))(url),
      "GET /api/canvases/c1/versions/1/inspect": (_, url) =>
        inspected("v1", [
          ...files("<h1>Current</h1>", "v1"),
          { path: "new.txt", preview: "text", text: "Later" },
        ])(url),
    });
    renderVersions();
    const row = (await screen.findByText("v2")).closest("li") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: "Preview" }));
    expect(await screen.findByText(/Looking changes nothing/)).toBeVisible();
    await pick("media.bin");
    expect(calls.some((c) => c.url.includes("path="))).toBe(false);
    await pick("index.html");
    await waitFor(() => expect(screen.getByTestId("code-editor")).toHaveValue("<h1>Previous</h1>"));
    await userEvent.click(screen.getByRole("button", { name: "Compare with current v1" }));
    expect(await screen.findByText(/1 added, 1\s*changed, 0 removed, 1 unchanged/)).toBeVisible();
    expect(await screen.findByText("Changed lines")).toBeVisible();
    await userEvent.click(screen.getByText("Plain text changes"));
    expect(screen.getByText(/Removed line 1/)).toHaveTextContent("Previous");
    await userEvent.click(screen.getByRole("button", { name: "Split" }));
    expect(document.querySelectorAll(".cm-editor")).toHaveLength(2);
    expect(screen.queryByText("media.bin")).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Show unchanged files" }));
    expect(screen.getByText("media.bin")).toBeVisible();
    // A file this version never had can be read, and has nothing to restore.
    await pick("new.txt");
    expect(await screen.findByTestId("code-editor")).toHaveValue("Later");
    expect(screen.getByText("Not in this version")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Restore this file to draft" })).toBeNull();
    expect(calls.some((c) => /download|media\.bin/.test(c.url))).toBe(false);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(calls.some((call) => /\/draft|\/restore|\/rollback/.test(call.url))).toBe(false);
  });

  it("pins a saved draft, swaps direction and refuses a stale draft", async () => {
    let stale = false;
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/versions/1/inspect": (_, url) => inspected("v1", [])(url),
      "GET /api/canvases/c1/versions/draft/inspect": (_, url) =>
        stale ? json({}, 404) : inspected("draft-123", [page("Draft")])(url),
    });
    const { router, qc } = renderVersions("/canvases/c1/versions?from=v1&to=draft");
    await waitFor(() => expect(router.state.location.href).toContain("to=draft-123"));
    await screen.findByText(/1 added/);
    await userEvent.click(screen.getByLabelText("Swap versions"));
    expect(await screen.findByText(/1 removed/)).toBeVisible();
    stale = true;
    await qc.refetchQueries({ queryKey: ["compare-draft"] });
    expect(await screen.findByText(/saved draft is unavailable/)).toBeVisible();
    expect(screen.queryByText("index.html")).toBeNull();
    expect(calls.every((c) => c.method === "GET" && !c.url.includes("/c1/draft"))).toBe(true);
  });
  it("makes a one-file restore conditional, with a way to recheck a later edit", async () => {
    const hash = "a".repeat(64);
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/versions": () => json({ versions: [VERSION] }),
      "GET /api/canvases/c1/versions/1/inspect": (_, url) =>
        inspected("v1", [{ ...page("124"), hash: "old", size: 3 }])(url),
      "GET /api/canvases/c1/draft": () =>
        json(draftView({ files: [{ path: "index.html", hash, size: 3 }] })),
      "POST /api/canvases/c1/restore-file": () =>
        json({ code: "DRAFT_CONFLICT", message: "later edit" }, 409),
    });
    renderVersions();
    await userEvent.click(await screen.findByRole("button", { name: "Preview" }));
    await pick("index.html");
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
      "GET /api/canvases/c1/versions/1/inspect": (_, url) =>
        inspected("v1", [{ ...page("124"), hash: incoming, size: 3 }])(url),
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
    await userEvent.click(await screen.findByRole("button", { name: "Preview" }));
    await pick("index.html");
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
    await userEvent.click(await screen.findByRole("button", { name: "Preview" }));
    const failed = (await screen.findByText("Couldn't load this version's files")).closest(
      "[role=alert]",
    ) as HTMLElement;
    expect(await screen.findByText("This preview is unavailable")).toBeVisible();
    expect(screen.queryByTestId("code-editor")).not.toBeInTheDocument();
    const reads = () =>
      calls.filter((c) => c.url.includes("/inspect?") && !c.url.includes("preview=1"));
    expect(reads()).toHaveLength(1);
    await userEvent.click(within(failed).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(reads()).toHaveLength(2));
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });
});

it("pairs unique identical moves, keeps ambiguous copies separate and computes signed byte changes", () => {
  const file = (path: string, hash = "h", size = 5) => ({ path, hash, size });
  expect(compareHistory([file("a")], [file("b")])).toMatchObject([
    { path: "b", kind: "renamed", before: { path: "a" }, delta: 0 },
  ]);
  expect(compareHistory([file("a"), file("b")], [file("c")]).map((f) => f.kind)).toEqual([
    "removed",
    "removed",
    "added",
  ]);
  expect(compareHistory([file("a")], [file("a", "new", 3)])).toMatchObject([
    { kind: "changed", delta: -2 },
  ]);
});
