import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Fragment } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountGuard } from "../components/AccountGuard.js";
import { WorkspacePane } from "../components/Surface.js";
import { ToastProvider } from "../components/Toast.js";
import { api, setAuthExpiredHandler } from "../lib/api.js";
import { keys } from "../lib/queries.js";
import { ThemeProvider } from "../lib/theme.js";
import { routeTree } from "../router.js";

// Keep CodeMirror out of jsdom: a textarea stand-in that preserves the
// path/value/onChange contract the route depends on.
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch(handlers: Record<string, (init?: RequestInit) => Response | Promise<Response>>) {
  const calls: {
    method: string;
    url: string;
    body?: string;
    headers?: Record<string, string>;
  }[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const u = new URL(url, "http://localhost");
    const key = `${method} ${u.pathname}`;
    calls.push({
      method,
      url: u.pathname + u.search,
      body: init?.body as string | undefined,
      headers: init?.headers as Record<string, string> | undefined,
    });
    const handler = handlers[key];
    if (handler) return handler(init);
    return json({ error: "not_mocked" }, 500);
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

function renderEditor(protectedSession = false) {
  const Boundary = protectedSession ? AccountGuard : Fragment;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/canvases/c1/editor"] }),
  });
  return {
    qc,
    router,
    ...render(
      <ThemeProvider>
        <QueryClientProvider client={qc}>
          <Boundary>
            <ToastProvider>
              {/* biome-ignore lint/suspicious/noExplicitAny: test router instance */}
              <RouterProvider router={router as any} />
            </ToastProvider>
          </Boundary>
        </QueryClientProvider>
      </ThemeProvider>,
    ),
  };
}

const draftView = (over: Partial<Record<string, unknown>> = {}) => ({
  files: [
    {
      path: "index.html",
      size: 10,
      mime: "text/html",
      hash: "h1",
      updatedBy: null,
      updatedByName: null,
      updatedAt: null,
    },
  ],
  stale: false,
  baseVersionId: "v1",
  updatedAt: 0,
  dirty: false,
  ...over,
});

afterEach(() => vi.unstubAllGlobals());

describe("Editor route", () => {
  it("quick open never seeds a new revision with cached older bytes", async () => {
    const newer = { ...draftView().files[0], hash: "new", path: "index.html" };
    const style = { ...newer, path: "file.css", hash: "style", mime: "text/css" };
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ files: [style, newer] })),
      "GET /api/canvases/c1/draft/file": (init) =>
        new Response(
          new Headers(init?.headers).get("If-Draft-File-Hash") === "new"
            ? "collaborator text"
            : "body {}",
        ),
    });
    const { qc } = renderEditor();
    qc.setQueryDefaults(keys.draftFiles("c1"), { staleTime: 60000 });
    qc.setQueryData(keys.draftRevision("c1", "index.html", "old"), "old source");
    qc.setQueryData(keys.draftFile("c1", "index.html"), "old source");
    await screen.findByTestId("code-editor");
    fireEvent.keyDown(document, { ctrlKey: true, key: "p" });
    const input = await screen.findByRole("searchbox", { name: "Search draft" });
    fireEvent.change(input, { target: { value: "INDEX" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    await waitFor(() => expect(screen.getByTestId("code-editor")).toHaveValue("collaborator text"));
    expect(calls.some((c) => c.headers?.["If-Draft-File-Hash"] === "new")).toBe(true);
  });
  it("refreshes the file list when search sees another revision and blocks stale line jumps", async () => {
    let revision = 1;
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ updatedAt: revision })),
      "GET /api/canvases/c1/draft/file": () => new Response("sample"),
      "POST /api/canvases/c1/draft/search": () =>
        revision === 1
          ? json({ changed: true, revision: ++revision })
          : json({
              changed: false,
              revision,
              hits: [{ path: "index.html", line: 1, excerpt: "sample" }],
              nextOffset: null,
              failed: 0,
              limited: false,
              total: 1,
            }),
    });
    const { qc } = renderEditor();
    await screen.findByTestId("code-editor");
    fireEvent.keyDown(document, { ctrlKey: true, shiftKey: true, key: "F" });
    const search = await screen.findByRole("searchbox", { name: "Search draft" });
    fireEvent.change(search, { target: { value: "sample" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText(/Draft changed/);
    expect(JSON.parse(calls.find((c) => c.method === "POST")?.body ?? "{}")).toMatchObject({
      revision: 1,
      query: "sample",
    });
    await waitFor(() => expect(qc.getQueryData(keys.draft("c1"))).toMatchObject({ updatedAt: 2 }));
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const hit = await screen.findByRole("button", { name: /index.html · Line 1/ });
    act(() => {
      qc.setQueryData(keys.draft("c1"), draftView({ updatedAt: 3 }));
    });
    await waitFor(() => expect(screen.getByText(/Draft changed/)).toBeInTheDocument());
    expect(hit).not.toBeInTheDocument();
  });
  it("quick opens files and searches the current text and saved paths, skipping binary assets", async () => {
    const files = [
      ...draftView().files,
      { path: "print.css", size: 9, mime: "text/css", hash: "h2" },
      { path: "logo.png", size: 3, mime: "image/png", hash: "h3" },
    ];
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "POST /api/canvases/c1/draft/search": () =>
        json({
          changed: false,
          hits: files.slice(0, 2).map((f) => ({ path: f.path, line: 2, excerpt: "line keyword" })),
          nextOffset: null,
          failed: 0,
          limited: false,
          revision: 0,
          total: 2,
        }),
      "GET /api/canvases/c1/draft": () => json(draftView({ files })),
      "GET /api/canvases/c1/draft/file": () => new Response("header\nline keyword"),
    });
    renderEditor();
    await screen.findByTestId("code-editor");
    fireEvent.keyDown(document, { ctrlKey: true, key: "p" });
    const input = await screen.findByRole("searchbox", { name: "Search draft" });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "PRINT" } });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.change(screen.getByTestId("code-editor"), { target: { value: "unsaved keyword" } });
    fireEvent.keyDown(document, { metaKey: true, shiftKey: true, key: "F" });
    const search = await screen.findByRole("searchbox", { name: "Search draft" });
    fireEvent.change(search, { target: { value: "keyword" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByRole("button", { name: /print.css · Line 2/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /index.html · Line 1.*unsaved keyword/ }),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.url.includes("logo.png"))).toBe(false);
    expect(JSON.parse(calls.find((c) => c.method === "POST")?.body ?? "{}")).toMatchObject({
      excludePath: "index.html",
    });
    fireEvent.click(screen.getByRole("button", { name: /print.css · Line 2/ }));
    expect(
      await screen.findByText("Save or recover your changes before switching files."),
    ).toBeInTheDocument();
    expect(screen.getByTestId("code-editor")).toHaveValue("unsaved keyword");
  });
  it("waits for a verified identity before loading the workspace", async () => {
    const calls = mockFetch({ "GET /api/me": () => json({}, 503) });
    renderEditor(true);
    await screen.findByRole("button", { name: "Try again" });
    expect(calls.every((c) => c.url === "/api/me")).toBe(true);
  });
  it.each(["switch", "blocked", "expired"])(
    "pauses old callbacks on %s and protects unsaved text until the original editor returns",
    async (kind) => {
      const redirect = vi.fn();
      setAuthExpiredHandler(redirect);
      let current = "a";
      const calls = mockFetch({
        "GET /api/me": () =>
          current === "expired"
            ? json({ error: "unauthorized" }, 401)
            : current === "blocked"
              ? json({ error: "forbidden" }, 403)
              : json({ id: current, email: `${current}@example.com` }),
        "GET /api/canvases/c1": () => json(CANVAS),
        "GET /api/canvases/c1/draft": () => json(draftView()),
        "GET /api/canvases/c1/draft/file": () => new Response("x"),
      });
      const { qc } = renderEditor(true);
      const editor = await screen.findByTestId("code-editor");
      await waitFor(() => expect(editor).toHaveValue("x"));
      await waitFor(() => expect(qc.getQueryData(keys.me)).toMatchObject({ id: "a" }));
      fireEvent.change(editor, { target: { value: "local secret" } });
      current = kind === "switch" ? "b" : kind;
      await act(async () => {
        await qc.invalidateQueries({ queryKey: keys.me });
      });
      const copy = await screen.findByRole("button", {
        name: "Check access and copy unsaved text",
      });
      // Emulate an old mutation's delayed success after /me changed.
      act(() => {
        qc.setQueryData(keys.canvas("c1"), { ...CANVAS, title: "Delayed response" });
      });
      expect(screen.queryByTestId("code-editor")).toBeNull();
      expect(document.body).not.toHaveTextContent("Delayed response");
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
      fireEvent.click(copy);
      await screen.findByText(/Couldn.t copy/);
      expect(writeText).not.toHaveBeenCalled();
      expect(redirect).not.toHaveBeenCalled();
      await expect(
        api.uploadDraftFile("c1", "next.csv", new Blob(["local"])),
      ).rejects.toMatchObject({ code: "account_changed" });
      current = "a";
      fireEvent.click(copy);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith("local secret"));
      expect(calls.some((c) => c.method === "PUT")).toBe(false);
    },
  );
  it("does not upload clipboard files pasted into the file rail", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>Keep this draft</h1>"),
    });
    renderEditor();
    await screen.findByTestId("code-editor");
    const rail = screen
      .getByRole("button", { name: "Upload files" })
      .closest('[role="presentation"]');
    if (!rail) throw new Error("expected the file rail dropzone");
    const file = new File(["image"], "clipboard.png", { type: "image/png" });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files"],
        files: [file],
        items: [{ kind: "file", type: file.type, getAsFile: () => file }],
      },
    });
    await act(async () => {
      fireEvent(rail, event);
    });
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
    expect(screen.getByTestId("code-editor")).toHaveValue("<h1>Keep this draft</h1>");
  });

  it("shows and opens the selected file's published URL, including nested encoded paths", async () => {
    const path = "pages/quarterly report.html";
    const url = "http://x/c/quiet-otter/pages/quarterly%20report.html";
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(draftView({ files: [{ path, size: 10, mime: "text/html", hash: "draft-hash" }] })),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
      "GET /api/canvases/c1/published-files": () =>
        json({
          version: 1,
          files: [{ path, url, hash: "live-hash", size: 10, mime: "text/html" }],
        }),
    });
    renderEditor();
    const user = userEvent.setup();
    const trigger = await screen.findByRole("button", { name: "File link" });
    expect(screen.queryByText(url)).not.toBeInTheDocument();
    await user.click(trigger);
    const link = await screen.findByRole("menuitem", { name: "Open published file" });
    expect(link).toHaveAttribute("href", url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByText(url)).toBeInTheDocument();
    expect(screen.getByText("Draft differs from published file")).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Copy URL" }));
    expect(await navigator.clipboard.readText()).toBe(url);
  });

  it("labels a new draft file without offering to open a nonexistent published file", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
      "GET /api/canvases/c1/published-files": () => json({ version: 1, files: [] }),
    });
    renderEditor();
    await userEvent.setup().click(await screen.findByRole("button", { name: "File link" }));
    expect(await screen.findByText("Not published yet")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Open published file" })).not.toBeInTheDocument();
  });
  it("keeps local edits and save controls when folding the editor header", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<p>124</p>"),
    });
    renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("<p>124</p>"));
    fireEvent.change(editor, { target: { value: "<p>140</p>" } });
    const details = screen.getByRole("button", { name: "Details" });
    expect(details).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(details);
    expect(details).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(details);
    expect(editor).toHaveValue("<p>140</p>");
    expect(screen.getByRole("link", { name: "Exit editor" })).toHaveAttribute(
      "href",
      "/canvases/c1",
    );
    expect(
      within(screen.getByRole("group", { name: "Editor panes" })).getByRole("button", {
        name: "Code",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Review and publish" })).toBeEnabled();
  });

  it("lists draft files and loads the selected file's content", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      // Raw file content is plain text (HTML), not JSON.
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>hi</h1>", { status: 200 }),
    });
    renderEditor();
    expect(
      await screen.findByText("index.html", { selector: "[aria-label='Draft files'] span" }),
    ).toBeInTheDocument();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect((editor as HTMLTextAreaElement).value).toContain("hi"));
    // Working context gives the draft publish action priority over direct upload.
    expect(screen.getByRole("button", { name: "Review and publish" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upload new version" })).toBeNull();
  });

  it("shows the stale notice when a newer version was published under the draft", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ stale: true, dirty: true })),
      "GET /api/canvases/c1/draft/file": () => new Response("x", { status: 200 }),
    });
    renderEditor();
    expect(await screen.findByText(/newer version was published/i)).toBeInTheDocument();
    expect(screen.getByText(/Saved to draft · Unpublished changes/i)).toBeVisible();
  });

  it("shows a published state and disables Publish when the draft is clean", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: false })),
      "GET /api/canvases/c1/draft/file": () => new Response("x", { status: 200 }),
    });
    renderEditor();
    expect(await screen.findByText(/all changes published/i)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Review and publish" })).toBeDisabled();
  });

  it("typing shows Unsaved changes immediately (local buffer truth beats the server dirty flag)", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: false })),
      "GET /api/canvases/c1/draft/file": () => new Response("x", { status: 200 }),
      // The local change precedes the debounced server acknowledgement.
      "PUT /api/canvases/c1/draft/file": () => json(draftView({ dirty: true })),
    });
    renderEditor();
    expect(await screen.findByText(/all changes published/i)).toBeInTheDocument();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect((editor as HTMLTextAreaElement).value).toBe("x"));

    fireEvent.change(editor, { target: { value: "edited" } });
    // Before any autosave lands, the bar must already say unsaved — and Publish
    // must be enabled (publishing flushes the buffer first).
    expect(await screen.findByText(/unsaved changes/i)).toBeInTheDocument();
    expect(screen.queryByText(/Saved to draft/)).toBeNull();
    expect(screen.getByRole("button", { name: "Review and publish" })).toBeEnabled();
  });

  it("a failed autosave surfaces 'Save failed' in the status bar instead of claiming published", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: false })),
      "GET /api/canvases/c1/draft/file": () => new Response("x", { status: 200 }),
      "PUT /api/canvases/c1/draft/file": () => json({ error: "boom" }, 500),
    });
    renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect((editor as HTMLTextAreaElement).value).toBe("x"));

    fireEvent.change(editor, { target: { value: "edited" } });
    // The 700ms debounce fires, the PUT 500s, and the bar reports the failure.
    expect(
      await screen.findByText(/save failed/i, undefined, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/all changes published/i)).not.toBeInTheDocument();
  });

  it("enables Page text and shows the live inline preview for a static single-HTML draft", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>hi</h1>", { status: 200 }),
    });
    renderEditor();
    expect(await screen.findByRole("button", { name: "Page text" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Show preview" }));
    // Static canvas keeps the sandboxed inline preview frame.
    expect(document.querySelector('iframe[title="Draft preview"]')).not.toBeNull();
    expect(screen.queryByTestId("preview-scripts-notice")).toBeNull();
  });

  it("disables Page text and swaps the preview for the JS notice when the draft ships JS", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(
          draftView({
            files: [
              { path: "index.html", size: 10, mime: "text/html" },
              { path: "app.js", size: 10, mime: "text/javascript" },
            ],
          }),
        ),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>hi</h1>", { status: 200 }),
    });
    renderEditor();
    // Page-text editing is meaningless for JS-rendered content — gated off with the hint.
    expect(await screen.findByRole("button", { name: "Page text" })).toBeDisabled();
    // Preview swaps to the notice + full-preview CTA; no sandboxed frame.
    await userEvent.click(await screen.findByRole("button", { name: "Show preview" }));
    expect(await screen.findByTestId("preview-scripts-notice")).toBeInTheDocument();
    expect(document.querySelector('iframe[title="Draft preview"]')).toBeNull();
  });

  it("offers to add index.html when the draft has no HTML page", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(draftView({ files: [{ path: "styles.css", size: 10, mime: "text/css" }] })),
      "GET /api/canvases/c1/draft/file": () => new Response("body {}", { status: 200 }),
      "PUT /api/canvases/c1/draft/file": () => json(draftView()),
    });
    renderEditor();

    expect(await screen.findByText("No HTML page in this draft")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show preview" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Add index.html" }));

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "PUT" &&
            c.url === "/api/canvases/c1/draft/file?path=index.html&mode=create",
        ),
      ).toBe(true),
    );
  });

  it("offers to rename a single inferred HTML page to index.html", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(draftView({ files: [{ path: "page.html", size: 10, mime: "text/html" }] })),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>hi</h1>", { status: 200 }),
      "POST /api/canvases/c1/draft/rename": () => json(draftView()),
    });
    renderEditor();

    expect(await screen.findByText("Home page is inferred")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Rename to index.html" }));

    await waitFor(() => {
      const rename = calls.find(
        (c) => c.method === "POST" && c.url === "/api/canvases/c1/draft/rename",
      );
      expect(rename?.body).toContain('"from":"page.html"');
      expect(rename?.body).toContain('"to":"index.html"');
    });
  });

  it("publishes the draft via the publish endpoint", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: true })),
      "GET /api/canvases/c1/draft/file": () => new Response("x", { status: 200 }),
      "POST /api/canvases/c1/publish": () =>
        json({ version: 2, versionId: "v2", fileCount: 1, totalBytes: 1 }),
    });
    renderEditor();
    const publishBtn = await screen.findByRole("button", { name: "Review and publish" });
    await userEvent.click(publishBtn);
    const dialog = await screen.findByRole("dialog", { name: "Review before publishing" });
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/publish"))).toBe(false);
    await userEvent.click(await within(dialog).findByRole("button", { name: "Publish update" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url === "/api/canvases/c1/publish")).toBe(
        true,
      ),
    );
  });

  it("⌘↵ opens review before publishing when the draft is dirty and publishable", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: true })),
      "GET /api/canvases/c1/draft/file": () => new Response("x", { status: 200 }),
      "POST /api/canvases/c1/publish": () =>
        json({ version: 2, versionId: "v2", fileCount: 1, totalBytes: 1 }),
    });
    renderEditor();
    // Wait for the editor to be live (Publish enabled) before firing the shortcut.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Review and publish" })).toBeEnabled(),
    );
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    const dialog = await screen.findByRole("dialog", { name: "Review before publishing" });
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/publish"))).toBe(false);
    await userEvent.click(await within(dialog).findByRole("button", { name: "Publish update" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url === "/api/canvases/c1/publish")).toBe(
        true,
      ),
    );
  });

  it("Ctrl+↵ also opens review", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: true })),
      "GET /api/canvases/c1/draft/file": () => new Response("x", { status: 200 }),
      "POST /api/canvases/c1/publish": () =>
        json({ version: 2, versionId: "v2", fileCount: 1, totalBytes: 1 }),
    });
    renderEditor();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Review and publish" })).toBeEnabled(),
    );
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Review before publishing" });
    await userEvent.click(await within(dialog).findByRole("button", { name: "Publish update" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url === "/api/canvases/c1/publish")).toBe(
        true,
      ),
    );
  });

  it("reviews added/changed/removed paths and the audience without publishing on open", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () =>
        json({
          ...CANVAS,
          access: "private",
          orgId: null,
          currentVersionId: null,
          publicationState: "draft",
        }),
      "GET /api/canvases/c1/draft": () =>
        json(
          draftView({
            dirty: true,
            stale: true,
            changes: [
              { path: "new.css", kind: "added" },
              { path: "index.html", kind: "modified" },
              { path: "old.js", kind: "deleted" },
            ],
            entry: { path: "index.html", reason: "index" },
          }),
        ),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
    });
    renderEditor();
    await userEvent.click(await screen.findByRole("button", { name: "Review and publish" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("new.css")).toBeInTheDocument();
    expect(within(dialog).getByText("Removed")).toBeInTheDocument();
    expect(within(dialog).getByText(/publishing replaces that version/i)).toBeInTheDocument();
    expect(
      within(dialog).getByText("Restricted to people and teams with access"),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/publish this draft before sharing/i)).toBeNull();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(within(dialog).getByRole("button", { name: "Back to draft" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("refreshes review and requires another confirmation after a concurrent draft change", async () => {
    let saved = draftView({ dirty: true });
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(saved),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
      "POST /api/canvases/c1/publish": () => json({ version: 2 }),
    });
    renderEditor();
    await userEvent.click(await screen.findByRole("button", { name: "Review and publish" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("button", { name: "Publish update" });
    saved = draftView({
      dirty: true,
      updatedAt: 2,
      files: [{ ...saved.files[0], hash: "changed" }],
      changes: [{ path: "index.html", kind: "modified" }],
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "Publish update" }));
    expect(await within(dialog).findByText(/the draft or its access changed/i)).toBeInTheDocument();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(within(dialog).getByRole("button", { name: "Publish update" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(1));
  });

  it("asks again if another deletion appears against the live baseline", async () => {
    let saved = draftView({
      dirty: true,
      stale: true,
      changes: [{ path: "a.js", kind: "deleted" }],
    });
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(saved),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
    });
    renderEditor();
    await userEvent.click(await screen.findByRole("button", { name: "Review and publish" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("a.js");
    saved = draftView({ ...saved, changes: [{ path: "b.js", kind: "deleted" }] });
    await userEvent.click(within(dialog).getByRole("button", { name: "Publish update" }));
    expect(await within(dialog).findByText("b.js")).toBeVisible();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
  it("publishes after a metadata-only save without asking to review identical content again", async () => {
    let saved = draftView({ dirty: true });
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json({ ...CANVAS, publicationToken: "observed" }),
      "GET /api/canvases/c1/draft": () => json(saved),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
      "POST /api/canvases/c1/publish": () => json({ version: 2 }),
    });
    renderEditor();
    await userEvent.click(await screen.findByRole("button", { name: "Review and publish" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("button", { name: "Publish update" });
    saved = draftView({
      dirty: true,
      updatedAt: 99,
      files: [
        { ...saved.files[0], updatedAt: 99, updatedBy: "other", updatedByName: "Other editor" },
      ],
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "Publish update" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(1));
    const guards = new Headers(calls.find((c) => c.method === "POST")?.headers);
    expect(guards.get("If-Draft-Revision")).toBe("99");
    expect(guards.get("If-Publication-Token")).toBe("observed");
    expect(screen.queryByText(/the draft or its access changed/i)).toBeNull();
  });

  it("requires review again when only the audience changes", async () => {
    let access = "private";
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json({ ...CANVAS, access, publicLinkEnabled: true }),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: true })),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
      "POST /api/canvases/c1/publish": () => json({ version: 2 }),
    });
    renderEditor();
    await userEvent.click(await screen.findByRole("button", { name: "Review and publish" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Restricted to people and teams with access");
    access = "public_link";
    await userEvent.click(within(dialog).getByRole("button", { name: "Publish update" }));
    expect(await within(dialog).findByText("Anyone with the link")).toBeInTheDocument();
    expect(within(dialog).getByText(/the draft or its access changed/i)).toBeInTheDocument();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(within(dialog).getByRole("button", { name: "Publish update" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(1));
  });

  it("submits a pending publish once even on repeated activation", async () => {
    let finish!: () => void;
    const pending = new Promise<Response>((resolve) => {
      finish = () => resolve(json({ version: 2 }));
    });
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: true })),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
      "POST /api/canvases/c1/publish": () => pending,
    });
    renderEditor();
    await userEvent.click(await screen.findByRole("button", { name: "Review and publish" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.dblClick(await within(dialog).findByRole("button", { name: "Publish update" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(1));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(dialog).toBeInTheDocument();
    finish();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("refuses to publish from cached review details when the confirmation refresh fails", async () => {
    let fail = false;
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        fail ? json({ error: "unavailable" }, 503) : json(draftView({ dirty: true })),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
    });
    renderEditor();
    await userEvent.click(await screen.findByRole("button", { name: "Review and publish" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("button", { name: "Publish update" });
    fail = true;
    await userEvent.click(within(dialog).getByRole("button", { name: "Publish update" }));
    expect(await within(dialog).findByText(/couldn't load the latest draft/i)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Publish update" })).toBeDisabled();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fail = false;
    await userEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByRole("button", { name: "Publish update" })).toBeEnabled();
  });

  it("blocks an empty draft found during review", async () => {
    let reads = 0;
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(draftView({ dirty: true, ...(++reads > 1 ? { files: [] } : {}) })),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
    });
    renderEditor();
    await userEvent.click(await screen.findByRole("button", { name: "Review and publish" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/this draft is empty/i)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Publish update" })).toBeDisabled();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("keeps a failed publish review open with a route to verify version history", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: true })),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
      "POST /api/canvases/c1/publish": () => json({ error: "unavailable" }, 503),
    });
    renderEditor();
    await userEvent.click(await screen.findByRole("button", { name: "Review and publish" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("button", { name: "Publish update" }));
    expect(await within(dialog).findByText(/publishing wasn't confirmed/i)).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: /check versions/i })).toHaveAttribute(
      "href",
      "/canvases/c1/versions",
    );
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("flushes local edits before review and keeps a failed save out of publishing", async () => {
    let fail = true;
    let saved = draftView();
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(saved),
      "GET /api/canvases/c1/draft/file": () => new Response("x"),
      "PUT /api/canvases/c1/draft/file": () => {
        if (fail) return json({ error: "unavailable" }, 503);
        saved = draftView({
          dirty: true,
          updatedAt: 10,
          changes: [{ path: "index.html", kind: "modified" }],
        });
        return json(saved);
      },
    });
    renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("x"));
    fireEvent.change(editor, { target: { value: "my unsaved edit" } });
    await userEvent.click(screen.getByRole("button", { name: "Review and publish" }));
    expect(await screen.findByText(/save failed — changes not saved/i)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Review and publish" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Changed")).toBeInTheDocument();
    expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toBe("my unsaved edit");
  });

  it("⌘↵ is a no-op when the draft isn't publishable (clean)", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ dirty: false })),
      "GET /api/canvases/c1/draft/file": () => new Response("x", { status: 200 }),
      "POST /api/canvases/c1/publish": () =>
        json({ version: 2, versionId: "v2", fileCount: 1, totalBytes: 1 }),
    });
    renderEditor();
    // Publish is disabled for a clean draft; the shortcut must respect the same gate.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Review and publish" })).toBeDisabled(),
    );
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    // Give any (incorrect) publish a chance to fire, then assert none did.
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/canvases/c1/publish")).toBe(
      false,
    );
  });

  it("pauses editing for a non-active canvas", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json({ ...CANVAS, status: "archived" }),
      "GET /api/canvases/c1/draft": () => json(draftView()),
    });
    renderEditor();
    expect(await screen.findByText(/editing is paused/i)).toBeInTheDocument();
  });

  it("autosaves an edit to the draft file endpoint (debounced)", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>orig</h1>", { status: 200 }),
      "PUT /api/canvases/c1/draft/file": () => json(draftView({ dirty: true })),
    });
    renderEditor();
    const editor = (await screen.findByTestId("code-editor")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toContain("orig"));
    fireEvent.change(editor, { target: { value: "<h1>edited</h1>" } });
    await waitFor(
      () =>
        expect(
          calls.some((c) => c.method === "PUT" && c.url.startsWith("/api/canvases/c1/draft/file")),
        ).toBe(true),
      { timeout: 2500 },
    );
  });

  it("waits for an acknowledged exit-save before navigating", async () => {
    let complete!: (value: Response) => void;
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>orig</h1>"),
      "PUT /api/canvases/c1/draft/file": () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
      "GET /api/canvases/c1/versions": () => json({ versions: [] }),
    });
    const { router } = renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("<h1>orig</h1>"));
    fireEvent.change(editor, { target: { value: "<h1>edited</h1>" } });
    void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
    await waitFor(() => expect(complete).toBeTypeOf("function"));
    expect(router.state.location.pathname).toBe("/canvases/c1/editor");
    expect(calls.find((call) => call.method === "PUT")?.headers?.["If-Draft-File-Hash"]).toBe("h1");
    await act(async () => {
      complete(json(draftView({ dirty: true })));
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/canvases/c1/versions"));
  });

  it("keeps a failed exit-save mounted, exportable and retryable", async () => {
    let fails = true;
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("original"),
      "PUT /api/canvases/c1/draft/file": () =>
        fails ? json({ error: "offline" }, 503) : json(draftView({ dirty: true })),
      "GET /api/canvases/c1/versions": () => json({ versions: [] }),
    });
    const { router } = renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("original"));
    fireEvent.change(editor, { target: { value: "only local copy" } });
    void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
    const dialog = await screen.findByRole("dialog", { name: "Your edits haven’t been saved" });
    expect(router.state.location.pathname).toBe("/canvases/c1/editor");
    expect(editor).toHaveValue("only local copy");
    expect(within(dialog).getByRole("link", { name: "Download my edits" })).toHaveAttribute(
      "href",
      expect.stringContaining("only%20local%20copy"),
    );
    fails = false;
    await userEvent.click(within(dialog).getByRole("button", { name: "Retry save and leave" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/canvases/c1/versions"));
  });

  it.each(["Keep editing", "Retry save and leave"])(
    "closes fullscreen for visible failed-save recovery and supports %s",
    async (action) => {
      let fails = true;
      mockFetch({
        "GET /api/canvases/c1": () => json(CANVAS),
        "GET /api/canvases/c1/draft": () => json(draftView()),
        "GET /api/canvases/c1/draft/file": () => new Response("original"),
        "PUT /api/canvases/c1/draft/file": () =>
          fails ? json({ error: "offline" }, 503) : json(draftView({ dirty: true })),
        "GET /api/canvases/c1/versions": () => json({ versions: [] }),
      });
      const { router } = renderEditor();
      const editor = await screen.findByTestId("code-editor");
      await waitFor(() => expect(editor).toHaveValue("original"));
      fireEvent.change(editor, { target: { value: "only local copy" } });
      fireEvent.click(screen.getByRole("button", { name: "Show preview" }));
      fireEvent.click(screen.getByRole("button", { name: "Full screen preview" }));
      expect(screen.getByRole("dialog", { name: "Draft preview (full screen)" })).toBeVisible();

      void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
      const dialog = await screen.findByRole("dialog", { name: "Your edits haven’t been saved" });
      expect(dialog).toBeVisible();
      expect(dialog).toHaveFocus();
      // Visibility alone cannot detect sibling overlays in jsdom: the preview
      // must be removed so it cannot paint over recovery at the same z-index.
      expect(screen.queryByRole("dialog", { name: "Draft preview (full screen)" })).toBeNull();
      expect(router.state.location.pathname).toBe("/canvases/c1/editor");
      expect(within(dialog).getByRole("link", { name: "Download my edits" })).toHaveAttribute(
        "href",
        expect.stringContaining("only%20local%20copy"),
      );
      fails = false;
      await userEvent.click(within(dialog).getByRole("button", { name: action }));
      if (action === "Keep editing") {
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(router.state.location.pathname).toBe("/canvases/c1/editor");
        expect(editor).toHaveValue("only local copy");
      } else {
        await waitFor(() => expect(router.state.location.pathname).toBe("/canvases/c1/versions"));
      }
    },
  );

  it.each([
    ["Trailer #1.MP4", "video/mp4", "video"],
    ["music/song.m4a", "audio/mp4", "audio"],
  ])(
    "plays %s in one hash-pinned player with download, retry and replacement",
    async (path, mime, tag) => {
      const file = { path, size: 22 * 1024 * 1024, mime, hash: "saved" };
      const calls = mockFetch({
        "GET /api/canvases/c1": () => json(CANVAS),
        "GET /api/canvases/c1/draft": () =>
          json(draftView({ files: [file], entry: { reason: "media", path } })),
      });
      renderEditor();
      const player = await screen.findByLabelText(`Preview ${path}`);
      expect(player.tagName.toLowerCase()).toBe(tag);
      expect(player).toHaveAttribute("controls");
      expect(player).toHaveAttribute("preload", "metadata");
      expect(player).not.toHaveAttribute("autoplay");
      if (tag === "video") expect(player).toHaveAttribute("playsinline");
      const src = player.getAttribute("src");
      expect(src).toContain(`path=${encodeURIComponent(path)}&r=0&hash=saved`);
      expect(screen.queryByText(/No HTML page|Too large|Can’t edit/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Page text" })).toBeNull();
      expect(calls.some((c) => c.url.includes("/draft/file"))).toBe(false);
      fireEvent.error(player);
      expect(screen.getByText(/couldn’t play/)).toBeVisible();
      expect(screen.getByRole("button", { name: "Retry preview" })).toBeEnabled();
      expect(screen.getByRole("link", { name: "Download file" })).toHaveAttribute("href", src);
      expect(screen.getByRole("button", { name: "Replace file" })).toBeEnabled();
      await userEvent.click(screen.getByRole("button", { name: "Preview" }));
      expect(document.querySelectorAll("video,audio,iframe")).toHaveLength(1);
    },
  );

  it("keeps a new text edit pending when a media replacement completes without reading it as text", async () => {
    const file = { path: "film.mp4", size: 5, mime: "video/mp4", hash: "old" };
    const text = { path: "notes.txt", size: 2, mime: "text/plain", hash: "text" };
    const updated = draftView({ files: [{ ...file, hash: "new" }, text], dirty: true });
    let complete!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView({ files: [file, text] })),
      "GET /api/canvases/c1/draft/file": () => new Response("hi"),
      "PUT /api/canvases/c1/draft/file": (init) =>
        init?.body === "new text" ? json(updated) : pending,
    });
    renderEditor();
    await screen.findByLabelText("Preview film.mp4");
    const picker = document.querySelector<HTMLInputElement>("input[type=file]:not([multiple])");
    if (!picker) throw new Error("Missing replacement input");
    fireEvent.change(picker, { target: { files: [new File(["new clip"], "film.mp4")] } });
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PUT" && c.url.includes("film.mp4"))).toBe(true),
    );
    await userEvent.click(screen.getByRole("button", { name: /notes\.txt/ }));
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("hi"));
    fireEvent.change(editor, { target: { value: "new text" } });
    await act(async () => complete(json(updated)));
    await screen.findByText("File replaced");
    expect(editor).toHaveValue("new text");
    await waitFor(
      () =>
        expect(
          calls.some(
            (c) => c.method === "PUT" && c.url.includes("notes.txt") && c.body === "new text",
          ),
        ).toBe(true),
      { timeout: 3000 },
    );
    expect(calls.some((c) => c.method === "GET" && c.url.includes("film.mp4"))).toBe(false);
  });

  it("waits for the Files upload before reviewing a replacement recording", async () => {
    const path = "clip.mp4";
    let hash = "old";
    const view = () =>
      draftView({
        files: [{ path, size: 12, mime: "video/mp4", hash }],
        dirty: true,
        entry: { path, reason: "media" },
      });
    let complete!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(view()),
      "PUT /api/canvases/c1/draft/file": () => pending,
    });
    renderEditor();
    await screen.findByLabelText("Preview clip.mp4");
    const button = screen.getByRole("button", { name: "Review and publish" });
    expect(button).toBeEnabled();
    const picker = document.querySelector<HTMLInputElement>("input[type=file][multiple]");
    if (!picker) throw new Error("Missing file upload");
    fireEvent.change(picker, { target: { files: [new File(["new clip"], path)] } });
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    await waitFor(() => expect(button).toBeDisabled());
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(screen.queryByRole("dialog")).toBeNull();
    hash = "new";
    await act(async () => complete(json(view())));
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.getByLabelText("Preview clip.mp4")).toHaveAttribute(
      "src",
      expect.stringContaining("hash=new"),
    );
  });

  it("blocks publication after a standalone image changes during review", async () => {
    let hash = "old";
    const path = "landscape.png";
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(
          draftView({
            files: [{ path, size: 12, mime: "image/png", hash }],
            dirty: true,
            entry: { path, reason: "file" },
          }),
        ),
    });
    renderEditor();
    await screen.findByAltText(path);
    hash = "new";
    await userEvent.click(screen.getByRole("button", { name: "Review and publish" }));
    expect(await screen.findByText(/file changed after your preview/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Publish update" })).toBeDisabled();
  });

  it("blocks review of changed media until the displayed file is refreshed", async () => {
    let hash = "old";
    const path = "clip.mp4";
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(
          draftView({
            files: [{ path, size: 12, mime: "video/mp4", hash }],
            dirty: true,
            entry: { path, reason: "media" },
          }),
        ),
    });
    renderEditor();
    const previous = await screen.findByLabelText("Preview clip.mp4");
    hash = "new";
    await userEvent.click(screen.getByRole("button", { name: "Review and publish" }));
    expect(await screen.findByText(/media file changed after your preview/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Publish update" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Back to draft" }));
    fireEvent.error(previous);
    await userEvent.click(screen.getByRole("button", { name: "Retry preview" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Preview clip.mp4")).toHaveAttribute(
        "src",
        expect.stringContaining("hash=new"),
      ),
    );
    expect(screen.getByRole("link", { name: "Download file" })).toHaveAttribute(
      "href",
      expect.stringContaining("hash=new"),
    );
    await userEvent.click(screen.getByRole("button", { name: "Review and publish" }));
    expect(await screen.findByRole("button", { name: "Publish update" })).toBeEnabled();
  });

  it("renders an image preview (with Download) instead of the text editor", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(draftView({ files: [{ path: "logo.png", size: 120, mime: "image/png" }] })),
    });
    renderEditor();
    expect(
      await screen.findByText("logo.png", { selector: "[aria-label='Draft files'] span" }),
    ).toBeInTheDocument();
    expect((await screen.findAllByRole("link", { name: "Download file" })).length).toBeGreaterThan(
      0,
    );
    // The text editor is never mounted for a binary file.
    expect(screen.queryByTestId("code-editor")).not.toBeInTheDocument();
  });

  it("never opens a spreadsheet in the text editor — shows the can't-edit card (xlsx-crash class)", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      // The server downgrades unknown extensions to text/plain; the allowlist must
      // still keep .xlsx out of CodeMirror (otherwise the bytes hang the tab).
      "GET /api/canvases/c1/draft": () =>
        json(draftView({ files: [{ path: "report.xlsx", size: 800_000, mime: "text/plain" }] })),
    });
    renderEditor();
    expect(await screen.findByText(/can.t edit this file type/i)).toBeInTheDocument();
    expect(screen.queryByTestId("code-editor")).not.toBeInTheDocument();
    // It also never fetches the bytes for the text editor.
    // (No GET to /draft/file is mocked; a request would 500 and surface — but none fires.)
  });

  it("offers Page text editing for a single-HTML draft", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()), // one index.html
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>x</h1>", { status: 200 }),
    });
    renderEditor();
    const onPage = (await screen.findByRole("button", { name: "Page text" })) as HTMLButtonElement;
    expect(onPage.disabled).toBe(false);
  });

  it("disables Page text editing when the draft has several HTML files (explicit)", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(
          draftView({
            files: [
              { path: "a.html", size: 10, mime: "text/html" },
              { path: "b.html", size: 10, mime: "text/html" },
            ],
          }),
        ),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>x</h1>", { status: 200 }),
    });
    renderEditor();
    const onPage = (await screen.findByRole("button", { name: "Page text" })) as HTMLButtonElement;
    expect(onPage.disabled).toBe(true);
    expect(onPage.title).toMatch(/single HTML page \(this draft has 2\)/i);
  });

  it.each(["Add file", "Rename"])(
    "%s rejects reserved names before sending a write",
    async (action) => {
      const calls = mockFetch({
        "GET /api/canvases/c1": () => json(CANVAS),
        "GET /api/canvases/c1/draft": () => json(draftView()),
        "GET /api/canvases/c1/draft/file": () => new Response("<h1>x</h1>"),
      });
      renderEditor();
      await screen.findByText("index.html", { selector: "[aria-label='Draft files'] span" });
      if (action === "Rename") {
        fireEvent.click(await screen.findByRole("button", { name: "File actions" }));
        fireEvent.click(screen.getByRole("menuitem", { name: "Rename file" }));
      } else {
        fireEvent.click(await screen.findByRole("button", { name: "Add file" }));
      }
      const dialog = within(await screen.findByRole("dialog"));
      const field = dialog.getByRole("textbox");
      fireEvent.change(field, { target: { value: "./__proto__" } });
      expect(dialog.getByText(/valid relative file path/i)).toBeInTheDocument();
      const submit = dialog.getByRole("button", { name: action });
      expect(submit).toBeDisabled();
      fireEvent.submit(submit);
      await act(async () => {});
      expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    },
  );

  it("Add a file refuses an existing path inline and never issues a write", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>x</h1>", { status: 200 }),
    });
    renderEditor();
    await screen.findByText("index.html", { selector: "[aria-label='Draft files'] span" });
    fireEvent.click(await screen.findByRole("button", { name: "Add file" }));
    const field = await screen.findByPlaceholderText("e.g. styles/main.css");
    fireEvent.change(field, { target: { value: "index.html" } });
    expect(await screen.findByText(/already exists at that path/i)).toBeInTheDocument();
    const submit = screen
      .getAllByRole("button", { name: "Add file" })
      .find((b) => (b as HTMLButtonElement).type === "submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("Add a file creates a fresh path via the create-only endpoint (mode=create)", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>x</h1>", { status: 200 }),
      "PUT /api/canvases/c1/draft/file": () =>
        json(
          draftView({
            files: [
              { path: "index.html", size: 10, mime: "text/html" },
              { path: "styles/main.css", size: 0, mime: "text/css" },
            ],
          }),
        ),
    });
    renderEditor();
    await screen.findByText("index.html", { selector: "[aria-label='Draft files'] span" });
    fireEvent.click(await screen.findByRole("button", { name: "Add file" }));
    const field = await screen.findByPlaceholderText("e.g. styles/main.css");
    fireEvent.change(field, { target: { value: "styles/main.css" } });
    const submit = screen
      .getAllByRole("button", { name: "Add file" })
      .find((b) => (b as HTMLButtonElement).type === "submit") as HTMLButtonElement;
    fireEvent.click(submit);
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "PUT" &&
            c.url.includes("/api/canvases/c1/draft/file") &&
            c.url.includes("mode=create") &&
            c.url.includes("styles%2Fmain.css"),
        ),
      ).toBe(true),
    );
  });

  it("Rename refuses renaming onto an existing path inline", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(
          draftView({
            files: [
              { path: "a.html", size: 10, mime: "text/html" },
              { path: "b.html", size: 10, mime: "text/html" },
            ],
          }),
        ),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>x</h1>", { status: 200 }),
    });
    renderEditor();
    await screen.findByText("a.html", { selector: "[aria-label='Draft files'] span" });
    fireEvent.click(await screen.findByRole("button", { name: "File actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename file" }));
    const field = await screen.findByDisplayValue("a.html");
    fireEvent.change(field, { target: { value: "b.html" } });
    expect(await screen.findByText(/already exists at that path/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rename" })).toBeDisabled();
  });

  it("shows an error state when a file's content can't be loaded", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => json({ error: "not_found" }, 404),
    });
    renderEditor();
    expect(await screen.findByText(/couldn.t load this file/i)).toBeInTheDocument();
  });
});

describe("WorkspacePane chrome (flat)", () => {
  it("renders a flat bordered pane with no rounded-card / shadow chrome", () => {
    const { container } = render(
      <WorkspacePane data-testid="pane">
        <div>contents</div>
      </WorkspacePane>,
    );
    const pane = container.querySelector("section");
    expect(pane).not.toBeNull();
    // KTD4: the editor's panes are flat bordered seams, not rounded shadow cards.
    expect(pane?.className).not.toMatch(/\brounded-xl\b/);
    expect(pane?.className).not.toMatch(/shadow-\[var\(--shadow-panel\)\]/);
    // Still a bordered pane (the hairline seams between panes).
    expect(pane?.className).toMatch(/\bborder\b/);
  });
});

describe("editor — stale-save conflicts (editor-roles plan U10)", () => {
  it("keeps local edits without loading a large replacement on a stale save", async () => {
    let replaced = false;
    let reads = 0;
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(
          replaced
            ? draftView({
                files: [
                  { path: "index.html", size: 500 * 1024 * 1024, mime: "text/html", hash: "h2" },
                ],
              })
            : draftView(),
        ),
      "GET /api/canvases/c1/draft/file": () => {
        reads++;
        return new Response("original");
      },
      "PUT /api/canvases/c1/draft/file": () => {
        replaced = true;
        return json({ code: "DRAFT_CONFLICT", currentHash: "h2" }, 409);
      },
    });
    renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("original"));
    fireEvent.change(editor, { target: { value: "local edit" } });
    await screen.findByText(/can’t be compared as text/, undefined, { timeout: 4000 });
    expect(reads).toBe(1);
    expect(editor).toHaveValue("local edit");
    expect(screen.getByRole("button", { name: "Copy my version" })).toBeVisible();
  });
  it("autosave sends the file's hash; a 409 keeps the buffer, shows the other editor's version, and 'Use their version' adopts it", async () => {
    let puts = 0;
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(
          puts
            ? draftView({
                files: [{ path: "index.html", size: 12, mime: "text/html", hash: "h2" }],
              })
            : draftView(),
        ),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>theirs</h1>", { status: 200 }),
      "PUT /api/canvases/c1/draft/file": () => {
        puts += 1;
        return json(
          {
            code: "DRAFT_CONFLICT",
            message: "index.html was changed by Ada",
            path: "index.html",
            currentHash: "h2",
            updatedBy: "u2",
            updatedByName: "Ada",
            updatedAt: Date.now() - 60_000,
          },
          409,
        );
      },
    });
    renderEditor();
    const editor = (await screen.findByTestId("code-editor")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toContain("theirs"));
    fireEvent.change(editor, { target: { value: "<h1>mine</h1>" } });

    const panel = await screen.findByTestId("draft-conflict", undefined, { timeout: 4000 });
    expect(panel).toHaveTextContent(/Ada saved changes/);
    // The precondition rode along; the buffer is untouched; no silent retry.
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.headers?.["If-Draft-File-Hash"]).toBe("h1");
    expect(put?.body).toContain("mine");
    expect(screen.getByText(/save conflict/i)).toBeInTheDocument();
    const putsBefore = puts;
    await new Promise((r) => setTimeout(r, 900));
    expect(puts).toBe(putsBefore);

    fireEvent.click(screen.getByRole("button", { name: /use their version/i }));
    await waitFor(() => expect(screen.getByTestId("code-editor")).toHaveValue("<h1>theirs</h1>"));
    expect(screen.queryByTestId("draft-conflict")).not.toBeInTheDocument();
  });
});

describe("editor — access lost mid-session (editor-roles plan U12)", () => {
  it("a 404 on autosave (demoted editor) keeps the buffer, shows the blocking notice with copy/download, and offers the way back", async () => {
    let puts = 0;
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>before</h1>", { status: 200 }),
      "PUT /api/canvases/c1/draft/file": () => {
        puts += 1;
        return json({ code: "NOT_FOUND", message: "canvas not found" }, 404);
      },
    });
    renderEditor();
    const editor = (await screen.findByTestId("code-editor")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toContain("before"));
    fireEvent.change(editor, { target: { value: "<h1>mine</h1>" } });

    const panel = await screen.findByTestId("editor-locked-out", undefined, { timeout: 4000 });
    expect(panel).toHaveTextContent(/no longer have edit access/i);
    // The refused save carried the buffer; the notice hands it back verbatim.
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.body).toContain("mine");
    const download = screen.getByRole("link", { name: /download my edits/i }) as HTMLAnchorElement;
    expect(decodeURIComponent(download.href)).toContain("<h1>mine</h1>");
    expect(download.getAttribute("download")).toBe("index.html");
    expect(screen.getByRole("button", { name: /copy my edits/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /back to your canvases/i })).toHaveAttribute(
      "href",
      "/",
    );
    // The status bar is truthful (never "published"), and autosave has stopped.
    expect(screen.getByText(/save failed/i)).toBeInTheDocument();
    expect(screen.queryByText(/all changes published/i)).not.toBeInTheDocument();
    const putsBefore = puts;
    fireEvent.change(editor, { target: { value: "<h1>more</h1>" } });
    await new Promise((r) => setTimeout(r, 900));
    expect(puts).toBe(putsBefore);
  });

  it("an OWNER_ONLY refusal shows the owner-only variant and keeps the buffer", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>before</h1>", { status: 200 }),
      "PUT /api/canvases/c1/draft/file": () =>
        json({ code: "OWNER_ONLY", message: "Only the canvas owner can do that." }, 403),
    });
    renderEditor();
    const editor = (await screen.findByTestId("code-editor")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toContain("before"));
    fireEvent.change(editor, { target: { value: "<h1>owner act</h1>" } });
    const panel = await screen.findByTestId("editor-locked-out", undefined, { timeout: 4000 });
    expect(panel).toHaveTextContent(/only the owner can do that/i);
    const download = screen.getByRole("link", { name: /download my edits/i }) as HTMLAnchorElement;
    expect(decodeURIComponent(download.href)).toContain("<h1>owner act</h1>");
  });
});

describe("editor — hash bookkeeping after the review (#6/#12/#13)", () => {
  it("a rename right after an autosave carries the POST-save hash, not the one loaded before the save", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>x</h1>", { status: 200 }),
      // The save's response reports the new content hash for index.html.
      "PUT /api/canvases/c1/draft/file": () =>
        json(
          draftView({
            dirty: true,
            files: [{ path: "index.html", size: 12, mime: "text/html", hash: "h2" }],
          }),
        ),
      "POST /api/canvases/c1/draft/rename": () =>
        json(
          draftView({
            dirty: true,
            files: [{ path: "home.html", size: 12, mime: "text/html", hash: "h2" }],
          }),
        ),
    });
    renderEditor();
    const editor = (await screen.findByTestId("code-editor")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toContain("<h1>x</h1>"));
    fireEvent.change(editor, { target: { value: "<h1>edited</h1>" } });
    // Rename while the autosave is still in its debounce window: flush() runs first and
    // the rename must then pin h2 (the hash the server just reported), not h1.
    fireEvent.click(await screen.findByRole("button", { name: "File actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename file" }));
    const field = await screen.findByDisplayValue("index.html");
    fireEvent.change(field, { target: { value: "home.html" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === "PUT");
      const rename = calls.find(
        (c) => c.method === "POST" && c.url === "/api/canvases/c1/draft/rename",
      );
      expect(put?.headers?.["If-Draft-File-Hash"]).toBe("h1");
      expect(rename?.headers?.["If-Draft-File-Hash"]).toBe("h2");
    });
  });

  it("the exit flush is skipped while the session is locked out (no doomed PUT on unmount)", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>before</h1>", { status: 200 }),
      "PUT /api/canvases/c1/draft/file": () =>
        json({ code: "NOT_FOUND", message: "canvas not found" }, 404),
    });
    const { unmount } = renderEditor();
    const editor = (await screen.findByTestId("code-editor")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toContain("before"));
    fireEvent.change(editor, { target: { value: "<h1>mine</h1>" } });
    await screen.findByTestId("editor-locked-out", undefined, { timeout: 4000 });
    const putsBefore = calls.filter((c) => c.method === "PUT").length;
    // A further edit stays in the buffer; leaving must not fire another PUT.
    fireEvent.change(editor, { target: { value: "<h1>more</h1>" } });
    unmount();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.method === "PUT").length).toBe(putsBefore);
  });
});

describe("editor exit revision and Page text recovery", () => {
  it.each(["newer revision", "original"])(
    "does not leave on an older acknowledgment while %s is unsaved",
    async (latest) => {
      const pending: Array<(value: Response) => void> = [];
      const calls = mockFetch({
        "GET /api/canvases/c1": () => json(CANVAS),
        "GET /api/canvases/c1/draft": () => json(draftView()),
        "GET /api/canvases/c1/draft/file": () => new Response("original"),
        "PUT /api/canvases/c1/draft/file": () =>
          new Promise((resolve) => {
            pending.push(resolve);
          }),
        "GET /api/canvases/c1/versions": () => json({ versions: [] }),
      });
      const { router } = renderEditor();
      const editor = await screen.findByTestId("code-editor");
      await waitFor(() => expect(editor).toHaveValue("original"));
      fireEvent.change(editor, { target: { value: "first revision" } });
      void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
      await waitFor(() => expect(pending).toHaveLength(1));
      fireEvent.change(editor, { target: { value: latest } });
      await act(async () => {
        pending[0]?.(
          json(
            draftView({
              dirty: true,
              files: [{ path: "index.html", size: 10, mime: "text/html", hash: "h2" }],
            }),
          ),
        );
      });
      await waitFor(() => expect(pending).toHaveLength(2));
      expect(router.state.location.pathname).toBe("/canvases/c1/editor");
      expect(editor).toHaveValue(latest);
      expect(calls.filter((call) => call.method === "PUT")[1]).toMatchObject({
        body: latest,
        headers: { "If-Draft-File-Hash": "h2" },
      });
      await act(async () => {
        pending[1]?.(json(draftView({ dirty: true })));
      });
      await waitFor(() => expect(router.state.location.pathname).toBe("/canvases/c1/versions"));
    },
  );
  it.each([409, 404])(
    "retains the local buffer on a %s exit refusal and cancellation",
    async (status) => {
      mockFetch({
        "GET /api/canvases/c1": () => json(CANVAS),
        "GET /api/canvases/c1/draft": () => json(draftView()),
        "GET /api/canvases/c1/draft/file": () => new Response("server original"),
        "PUT /api/canvases/c1/draft/file": () =>
          json(
            {
              code: status === 409 ? "DRAFT_CONFLICT" : "NOT_FOUND",
              message: "refused",
              currentHash: "h2",
            },
            status,
          ),
      });
      const { router } = renderEditor();
      const editor = await screen.findByTestId("code-editor");
      await waitFor(() => expect(editor).toHaveValue("server original"));
      fireEvent.change(editor, { target: { value: "keep my version" } });
      void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
      const dialog = await screen.findByRole("dialog", { name: "Your edits haven’t been saved" });
      expect(within(dialog).getByRole("link", { name: "Download my edits" })).toHaveAttribute(
        "href",
        expect.stringContaining("keep%20my%20version"),
      );
      await userEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
      expect(router.state.location.pathname).toBe("/canvases/c1/editor");
      expect(editor).toHaveValue("keep my version");
    },
  );
  it.each([503, 409, 404])(
    "buffers Page text before a %s save refusal and exports it on exit",
    async (status) => {
      mockFetch({
        "GET /api/canvases/c1": () => json(CANVAS),
        "GET /api/canvases/c1/draft": () => json(draftView()),
        "GET /api/canvases/c1/draft/file": () => new Response("<h1>Original</h1>"),
        "PUT /api/canvases/c1/draft/file": () =>
          json(
            { code: status === 409 ? "DRAFT_CONFLICT" : status === 404 ? "NOT_FOUND" : "offline" },
            status,
          ),
      });
      const { router } = renderEditor();
      await screen.findByTestId("code-editor");
      await userEvent.click(screen.getByRole("button", { name: "Page text" }));
      const iframe = screen.getByTitle("On-page editor") as HTMLIFrameElement;
      const event = new MessageEvent("message", {
        data: { type: "cd-onpage", html: "<h1>My page edit</h1>" },
      });
      Object.defineProperty(event, "source", { value: iframe.contentWindow });
      act(() => window.dispatchEvent(event));
      void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
      const dialog = await screen.findByRole("dialog", { name: "Your edits haven’t been saved" });
      expect(within(dialog).getByRole("link", { name: "Download my edits" })).toHaveAttribute(
        "href",
        expect.stringContaining("My%20page%20edit"),
      );
      await userEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
      expect(screen.getByTitle("On-page editor")).toBe(iframe);
      // A further page edit after refusal remains recoverable; it must not disappear
      // merely because autosave is paused by the role/conflict guard.
      const next = new MessageEvent("message", {
        data: { type: "cd-onpage", html: "<h1>Latest page edit</h1>" },
      });
      Object.defineProperty(next, "source", { value: iframe.contentWindow });
      act(() => window.dispatchEvent(next));
      void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
      const nextDialog = await screen.findByRole("dialog", {
        name: "Your edits haven’t been saved",
      });
      expect(within(nextDialog).getByRole("link", { name: "Download my edits" })).toHaveAttribute(
        "href",
        expect.stringContaining("Latest%20page%20edit"),
      );
    },
  );
  it("keeps local content and its stale hash when a background read sees someone else's save", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(
          draftView({ files: [{ path: "index.html", size: 20, mime: "text/html", hash: "h1" }] }),
        ),
      "GET /api/canvases/c1/draft/file": () => new Response("original"),
      "PUT /api/canvases/c1/draft/file": () =>
        json({ code: "DRAFT_CONFLICT", currentHash: "h2" }, 409),
    });
    const { router, qc } = renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("original"));
    fireEvent.change(editor, { target: { value: "my local edit" } });
    act(() => {
      qc.setQueryData(
        keys.draft("c1"),
        draftView({ files: [{ path: "index.html", size: 20, mime: "text/html", hash: "h2" }] }),
      );
      qc.setQueryData(keys.draftFile("c1", "index.html"), "someone else's edit");
    });
    expect(editor).toHaveValue("my local edit");
    void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
    await screen.findByRole("dialog", { name: "Your edits haven’t been saved" });
    expect(calls.find((call) => call.method === "PUT")).toMatchObject({
      body: "my local edit",
      headers: { "If-Draft-File-Hash": "h1" },
    });
  });
});

describe("oversized Page text recovery", () => {
  it("keeps the iframe mounted and blocks navigation without offering a stale download", async () => {
    let readFails = false;
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        readFails ? json({ code: "OFFLINE" }, 503) : json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("<h1>Original</h1>"),
    });
    const { router, qc } = renderEditor();
    await screen.findByTestId("code-editor");
    await userEvent.click(screen.getByRole("button", { name: "Page text" }));
    const iframe = screen.getByTitle("On-page editor") as HTMLIFrameElement;
    const event = new MessageEvent("message", { data: { type: "cd-onpage-too-large" } });
    Object.defineProperty(event, "source", { value: iframe.contentWindow });
    act(() => window.dispatchEvent(event));
    expect(screen.getByText(/exceeds the 2 MB Page text limit/)).toBeVisible();
    readFails = true;
    void qc.refetchQueries({ queryKey: keys.draft("c1"), exact: true });
    await screen.findByText("Couldn't refresh the draft");
    expect(screen.getByTitle("On-page editor")).toBe(iframe);
    act(() =>
      qc.setQueryData(
        keys.draft("c1"),
        draftView({
          files: [
            { path: "index.html", size: 20, mime: "text/html", hash: "h2" },
            { path: "another.html", size: 20, mime: "text/html", hash: "h3" },
          ],
        }),
      ),
    );
    expect(screen.getByTitle("On-page editor")).toBe(iframe);
    void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
    const dialog = await screen.findByRole("dialog", { name: "Your edits haven’t been saved" });
    expect(
      within(dialog).queryByRole("link", { name: "Download my edits" }),
    ).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(screen.getByTitle("On-page editor")).toBe(iframe);
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });
});

describe("reviewed recovery races", () => {
  it("keeps the prior hash when a background manifest deletes the dirty file", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("original"),
      "PUT /api/canvases/c1/draft/file": () =>
        json({ code: "DRAFT_CONFLICT", currentHash: "none" }, 409),
    });
    const { router, qc } = renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("original"));
    fireEvent.change(editor, { target: { value: "local edit" } });
    act(() => qc.setQueryData(keys.draft("c1"), draftView({ files: [] })));
    void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
    const dialog = await screen.findByRole("dialog", { name: "Your edits haven’t been saved" });
    expect(calls.find((call) => call.method === "PUT")).toMatchObject({
      body: "local edit",
      headers: { "If-Draft-File-Hash": "h1" },
    });
    expect(within(dialog).getByRole("link", { name: "Download my edits" })).toHaveAttribute(
      "href",
      expect.stringContaining("local%20edit"),
    );
    expect(router.state.location.pathname).toBe("/canvases/c1/editor");
  });
  it("keeps a reverted buffer dirty after the server committed but its response was lost", async () => {
    let rejectFirst: ((reason: Error) => void) | undefined;
    let server = "original";
    let attempts = 0;
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response(server),
      "PUT /api/canvases/c1/draft/file": (init) => {
        attempts++;
        if (attempts === 1) {
          server = String(init?.body);
          return new Promise((_resolve, reject) => {
            rejectFirst = reject;
          });
        }
        return json({ code: "DRAFT_CONFLICT", currentHash: "h2" }, 409);
      },
    });
    const { router } = renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("original"));
    fireEvent.change(editor, { target: { value: "committed newer text" } });
    void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
    await waitFor(() => expect(rejectFirst).toBeDefined());
    fireEvent.change(editor, { target: { value: "original" } });
    act(() => rejectFirst?.(new Error("Response lost")));
    const dialog = await screen.findByRole("dialog", { name: "Your edits haven’t been saved" });
    expect(editor).toHaveValue("original");
    await userEvent.click(within(dialog).getByRole("button", { name: "Retry save and leave" }));
    await screen.findByTestId("draft-conflict");
    expect(calls.filter((call) => call.method === "PUT")[1]).toMatchObject({
      body: "original",
      headers: { "If-Draft-File-Hash": "h1" },
    });
    expect(router.state.location.pathname).toBe("/canvases/c1/editor");
    expect(server).toBe("committed newer text");
  });
  it("does not create or select index.html when the CSS buffer cannot be saved", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () =>
        json(
          draftView({ files: [{ path: "styles.css", size: 10, mime: "text/css", hash: "h1" }] }),
        ),
      "GET /api/canvases/c1/draft/file": () => new Response("body {}"),
      "PUT /api/canvases/c1/draft/file": () => json({ code: "OFFLINE" }, 503),
    });
    renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("body {}"));
    fireEvent.change(editor, { target: { value: "body { color: red }" } });
    await userEvent.click(screen.getByRole("button", { name: "Add index.html" }));
    await screen.findByRole("button", { name: "Retry save" });
    expect(editor).toHaveValue("body { color: red }");
    expect(calls.some((call) => call.url.includes("mode=create"))).toBe(false);
  });
  it("opens recovery immediately when the optional conflict comparison read hangs", async () => {
    let reads = 0;
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () =>
        ++reads === 1 ? new Response("original") : new Promise(() => {}),
      "PUT /api/canvases/c1/draft/file": () =>
        json({ code: "DRAFT_CONFLICT", currentHash: "h2" }, 409),
    });
    const { router } = renderEditor();
    const editor = await screen.findByTestId("code-editor");
    await waitFor(() => expect(editor).toHaveValue("original"));
    fireEvent.change(editor, { target: { value: "local edit" } });
    void router.navigate({ to: "/canvases/$id/versions", params: { id: "c1" } });
    const dialog = await screen.findByRole("dialog", { name: "Your edits haven’t been saved" });
    expect(within(dialog).getByRole("link", { name: "Download my edits" })).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("button", { name: "Retry comparison" })).toBeVisible();
    expect(editor).toHaveValue("local edit");
  });
});

describe("editor canvas identity", () => {
  it("keeps delayed writes and selected-file state scoped to the old canvas", async () => {
    let completeCreate: ((response: Response) => void) | undefined;
    const bDraft = draftView({
      files: [{ path: "b.html", mime: "text/html", size: 4, hash: "b1" }],
    });
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/draft": () => json(draftView()),
      "GET /api/canvases/c1/draft/file": () => new Response("canvas A"),
      "PUT /api/canvases/c1/draft/file": () =>
        new Promise((resolve) => {
          completeCreate = resolve;
        }),
      "GET /api/canvases/c2": () => json({ ...CANVAS, id: "c2", title: "Canvas B" }),
      "GET /api/canvases/c2/draft": () => json(bDraft),
      "GET /api/canvases/c2/draft/file": () => new Response("canvas B"),
    });
    const { router, qc } = renderEditor();
    await waitFor(() => expect(screen.getByTestId("code-editor")).toHaveValue("canvas A"));
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    fireEvent.change(await screen.findByPlaceholderText("e.g. styles/main.css"), {
      target: { value: "new.css" },
    });
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Add a file" })).getByRole("button", {
        name: "Add file",
      }),
    );
    await waitFor(() => expect(completeCreate).toBeDefined());
    act(() => {
      qc.setQueryData(keys.canvas("c2"), { ...CANVAS, id: "c2", title: "Canvas B" });
      qc.setQueryData(keys.draft("c2"), bDraft);
      qc.setQueryData(keys.draftFile("c2", "b.html"), "canvas B");
    });
    void router.navigate({ to: "/canvases/$id/editor", params: { id: "c2" } });
    await waitFor(() => expect(screen.getByTestId("code-editor")).toHaveValue("canvas B"));
    await act(async () =>
      completeCreate?.(
        json(draftView({ files: [{ path: "new.css", mime: "text/css", size: 0, hash: "a2" }] })),
      ),
    );
    expect(screen.getByTestId("code-editor")).toHaveValue("canvas B");
    expect(qc.getQueryData(keys.draft("c2"))).toEqual(bDraft);
    expect(screen.queryByRole("dialog", { name: "Add a file" })).not.toBeInTheDocument();
  });
});
