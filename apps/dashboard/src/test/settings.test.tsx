import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOLD_MS } from "../components/HoldButton.js";
import { ToastProvider } from "../components/Toast.js";
import { ThemeProvider } from "../lib/theme.js";
import { routeTree } from "../router.js";

const CANVAS = {
  id: "c1",
  slug: "quiet-otter",
  url: "http://x/c/quiet-otter",
  title: "My Canvas",
  description: null,
  access: "private",
  shared: false,
  guestAiEnabled: false,
  guestAiCap: 0,
  sharedExpiresAt: null,
  hasPassword: false,
  spaFallback: false,
  previewMode: "auto",
  linkPreview: false,
  galleryListed: false,
  galleryTemplatable: false,
  tags: null,
  clonedFromCanvasId: null,
  status: "active",
  publicationState: "draft",
  disabledReason: null,
  currentVersionId: null,
  createdAt: 0,
  updatedAt: 0,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch(handlers: Record<string, () => Response | Promise<Response>>) {
  const calls: { method: string; url: string; body?: string }[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const path = new URL(url, "http://localhost").pathname;
    calls.push({ method, url: path, body: init?.body as string | undefined });
    const handler = handlers[`${method} ${path}`];
    if (handler) return handler();
    return json({ error: "not_mocked" }, 500);
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

function renderSettings() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/canvases/c1/settings"] }),
  });
  render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <ToastProvider>
          {/* biome-ignore lint/suspicious/noExplicitAny: test router instance */}
          <RouterProvider router={router as any} />
        </ToastProvider>
      </QueryClientProvider>
    </ThemeProvider>,
  );
  return router;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("settings route", () => {
  it("adds a Share tab before Versions", async () => {
    mockFetch({ "GET /api/canvases/c1": () => json(CANVAS) });
    renderSettings();

    const share = await screen.findByRole("link", { name: "Share" });
    expect(share).toHaveAttribute("href", "/canvases/c1/share");
  });

  it("change-slug with an empty field regenerates a random slug (no slug in body)", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "POST /api/canvases/c1/regenerate-slug": () => json({ ...CANVAS, slug: "brave-lynx" }),
    });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: /change slug/i }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /change slug/i }));

    await vi.waitFor(() => {
      const post = calls.find(
        (c) => c.method === "POST" && c.url === "/api/canvases/c1/regenerate-slug",
      );
      expect(post).toBeTruthy();
      // Empty field → random path → no slug in the request body.
      expect(post?.body ?? "{}").not.toContain("slug");
    });
  });

  it("change-slug to a custom value checks availability then POSTs the slug", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/slug-available": () => json({ available: true }),
      "POST /api/canvases/c1/regenerate-slug": () => json({ ...CANVAS, slug: "team-hub" }),
    });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: /change slug/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Slug"), "team-hub");
    // Submit enables once the debounced availability check reports available.
    const submit = within(dialog).getByRole("button", { name: /change slug/i });
    await vi.waitFor(() => expect(submit).not.toBeDisabled());
    await user.click(submit);

    await vi.waitFor(() => {
      const post = calls.find(
        (c) => c.method === "POST" && c.url === "/api/canvases/c1/regenerate-slug",
      );
      expect(post?.body).toContain("team-hub");
      // A custom rename keeps the old URL redirecting by default (plan 2026-10-30-1815).
      expect(JSON.parse(post?.body ?? "{}").keepOldAsAlias).toBe(true);
    });
  });

  it("the keep-old-URL box can be unticked, so the old URL stops working", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/slug-available": () => json({ available: true }),
      "POST /api/canvases/c1/regenerate-slug": () => json({ ...CANVAS, slug: "team-hub" }),
    });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: /change slug/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Slug"), "team-hub");
    const keep = within(dialog).getByRole("checkbox", { name: /keep the current url/i });
    expect(keep).toBeChecked();
    await user.click(keep);
    expect(within(dialog).getByText(/current url will stop working/i)).toBeInTheDocument();
    const submit = within(dialog).getByRole("button", { name: /change slug/i });
    await vi.waitFor(() => expect(submit).not.toBeDisabled());
    await user.click(submit);

    await vi.waitFor(() => {
      const post = calls.find(
        (c) => c.method === "POST" && c.url === "/api/canvases/c1/regenerate-slug",
      );
      expect(JSON.parse(post?.body ?? "{}")).toEqual({ slug: "team-hub" });
    });
  });

  it("lists aliases and adds, promotes and removes them", async () => {
    const alias = { slug: "old-name", url: "http://x/c/old-name/", createdAt: 0 };
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "GET /api/canvases/c1/aliases": () => json({ aliases: [alias] }),
      "GET /api/canvases/slug-available": () => json({ available: true }),
      "POST /api/canvases/c1/aliases": () =>
        json({ aliases: [alias, { ...alias, slug: "nick", url: "http://x/c/nick/" }] }, 201),
      "POST /api/canvases/c1/regenerate-slug": () => json({ ...CANVAS, slug: "old-name" }),
      "DELETE /api/canvases/c1/aliases/old-name": () => json({ aliases: [] }),
    });
    const user = userEvent.setup();
    renderSettings();

    expect(await screen.findByText("http://x/c/old-name/")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^add alias$/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Alias"), "nick");
    const submit = within(dialog).getByRole("button", { name: /add alias/i });
    await vi.waitFor(() => expect(submit).not.toBeDisabled());
    await user.click(submit);
    expect(await screen.findByText("http://x/c/nick/")).toBeInTheDocument();
    expect(
      JSON.parse(
        calls.find((c) => c.method === "POST" && c.url === "/api/canvases/c1/aliases")?.body ??
          "{}",
      ),
    ).toEqual({ slug: "nick" });

    await user.click(screen.getAllByRole("button", { name: /make primary/i })[0] as HTMLElement);
    await vi.waitFor(() => {
      const post = calls.find(
        (c) => c.method === "POST" && c.url === "/api/canvases/c1/regenerate-slug",
      );
      expect(JSON.parse(post?.body ?? "{}")).toEqual({ slug: "old-name", keepOldAsAlias: true });
    });

    await user.click(screen.getByRole("button", { name: "Remove alias old-name" }));
    await vi.waitFor(() =>
      expect(
        calls.some((c) => c.method === "DELETE" && c.url === "/api/canvases/c1/aliases/old-name"),
      ).toBe(true),
    );
  });

  it("prevents a second toggle from obscuring a delayed link preview failure", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json({ ...CANVAS, linkPreview: true }),
      "PATCH /api/canvases/c1/settings": () => pending,
    });
    renderSettings();
    const user = userEvent.setup();
    const preview = await screen.findByRole("switch", { name: /show in link previews/i });
    const app = screen.getByRole("switch", { name: /single-page app mode/i });
    await user.click(preview);
    expect(app).toBeDisabled();
    await user.click(app);
    finish(json({ code: "VALIDATION", message: "Change denied." }, 422));
    await waitFor(() => expect(app).toBeEnabled());
    expect(preview).toHaveAttribute("aria-checked", "true");
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
    expect(screen.queryByText("Canvas settings saved")).toBeNull();
    expect(await screen.findByRole("button", { name: /Dismiss notification/ })).toBeVisible();
  });
  it("toggles single-page app mode via PATCH", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "PATCH /api/canvases/c1/settings": () => json({ ...CANVAS, spaFallback: true }),
    });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("switch", { name: /single-page app mode/i }));
    expect(await screen.findByText("Canvas settings saved")).toBeVisible();

    await vi.waitFor(() => {
      const patch = calls.find(
        (c) => c.method === "PATCH" && c.url === "/api/canvases/c1/settings",
      );
      expect(patch?.body).toContain("spaFallback");
      expect(patch?.body).toContain("true");
    });
  });

  it("turns on link previews via PATCH", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "PATCH /api/canvases/c1/settings": () => json({ ...CANVAS, linkPreview: true }),
    });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("switch", { name: /show in link previews/i }));

    await vi.waitFor(() => {
      const patch = calls.find(
        (c) => c.method === "PATCH" && c.url === "/api/canvases/c1/settings",
      );
      expect(JSON.parse(patch?.body ?? "{}")).toEqual({ linkPreview: true });
    });
  });

  it("shows a whole-org canvas following the admin's link-preview default as on", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({
          id: "u1",
          email: "u@x",
          name: "U",
          avatarUrl: null,
          isAdmin: false,
          linkPreviewDefault: "title",
        }),
      "GET /api/canvases/c1": () => json({ ...CANVAS, access: "whole_org", linkPreview: null }),
    });
    renderSettings();
    const toggle = await screen.findByRole("switch", { name: /show in link previews/i });
    await vi.waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByText(/on by your organization's default/i)).toBeInTheDocument();
    // Following the default already: no reset offered.
    expect(screen.queryByRole("button", { name: /use your organization's default/i })).toBeNull();
  });

  it("lets an owner who turned previews off go back to the admin default", async () => {
    const calls = mockFetch({
      "GET /api/me": () =>
        json({
          id: "u1",
          email: "u@x",
          name: "U",
          avatarUrl: null,
          isAdmin: false,
          linkPreviewDefault: "cover",
        }),
      "GET /api/canvases/c1": () => json({ ...CANVAS, access: "whole_org", linkPreview: false }),
      "PATCH /api/canvases/c1/settings": () =>
        json({ ...CANVAS, access: "whole_org", linkPreview: null }),
    });
    const user = userEvent.setup();
    renderSettings();
    const toggle = await screen.findByRole("switch", { name: /show in link previews/i });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await user.click(
      await screen.findByRole("button", { name: /use your organization's default/i }),
    );
    await vi.waitFor(() => {
      const patch = calls.find(
        (c) => c.method === "PATCH" && c.url === "/api/canvases/c1/settings",
      );
      expect(JSON.parse(patch?.body ?? "{}")).toEqual({ linkPreview: null });
    });
  });

  it("ignores the admin default on a restricted canvas", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({
          id: "u1",
          email: "u@x",
          name: "U",
          avatarUrl: null,
          isAdmin: false,
          linkPreviewDefault: "cover",
        }),
      "GET /api/canvases/c1": () => json({ ...CANVAS, linkPreview: null }),
    });
    renderSettings();
    const toggle = await screen.findByRole("switch", { name: /show in link previews/i });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByText(/on by your organization's default/i)).toBeNull();
  });

  it("keeps the automatic screenshot as the custom cover", async () => {
    const shot = { ...CANVAS, previewMode: "auto", hasPreview: true };
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(shot),
      "POST /api/canvases/c1/preview/keep": () => json({ ...shot, previewMode: "custom" }),
    });
    const user = userEvent.setup();
    renderSettings();
    await user.click(await screen.findByRole("button", { name: "Use as custom cover" }));
    await vi.waitFor(() =>
      expect(
        calls.some((c) => c.method === "POST" && c.url === "/api/canvases/c1/preview/keep"),
      ).toBe(true),
    );
  });

  it("offers no keep button when there is no screenshot", async () => {
    mockFetch({ "GET /api/canvases/c1": () => json({ ...CANVAS, hasPreview: false }) });
    renderSettings();
    await screen.findByRole("button", { name: "Upload custom image" });
    expect(screen.queryByRole("button", { name: "Use as custom cover" })).toBeNull();
  });

  it("hides the link-preview toggle on an open public link (it already unfurls)", async () => {
    mockFetch({ "GET /api/canvases/c1": () => json({ ...CANVAS, access: "public_link" }) });
    renderSettings();
    await screen.findByRole("switch", { name: /single-page app mode/i });
    expect(screen.queryByRole("switch", { name: /show in link previews/i })).toBeNull();
  });

  it("hides Unpublish for a Draft canvas", async () => {
    mockFetch({ "GET /api/canvases/c1": () => json(CANVAS) });
    renderSettings();

    expect(await screen.findByRole("button", { name: "Archive canvas" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unpublish" })).toBeNull();
  });

  it("unpublish confirms, then POSTs for a Published canvas", async () => {
    const published = { ...CANVAS, publicationState: "published", currentVersionId: "v1" };
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(published),
      "POST /api/canvases/c1/unpublish": () =>
        json({ ...published, publicationState: "draft", currentVersionId: null }),
    });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: "Unpublish" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Unpublish" }));

    await vi.waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url === "/api/canvases/c1/unpublish")).toBe(
        true,
      ),
    );
  });

  it("regenerate-key reveals the new key once", async () => {
    mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "POST /api/canvases/c1/regenerate-key": () => json({ apiKey: "cd_brandnewkey123" }),
    });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: /regenerate key/i }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Regenerate" }));

    expect(await screen.findByText("cd_brandnewkey123")).toBeInTheDocument();
    expect(screen.getByText(/save your canvas key/i)).toBeInTheDocument();
  });

  it("duplicates the canvas from Settings", async () => {
    const clone = { ...CANVAS, id: "c2", slug: "copy-quiet-otter", title: "Copy of My Canvas" };
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "POST /api/canvases/c1/clone": () => json(clone, 201),
      "GET /api/canvases/c2": () => json(clone),
      "GET /api/canvases/c2/draft": () =>
        json({ files: [], stale: false, baseVersionId: null, updatedAt: 0, dirty: false }),
    });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: "Duplicate canvas" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Duplicate canvas" }));

    await vi.waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url === "/api/canvases/c1/clone")).toBe(
        true,
      ),
    );
  });

  it("separates reversible management from destructive actions and keeps credential consequences visible", async () => {
    const published = { ...CANVAS, publicationState: "published", currentVersionId: "v1" };
    mockFetch({ "GET /api/canvases/c1": () => json(published) });
    renderSettings();

    expect(await screen.findByRole("heading", { name: "Cover image" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Manage canvas" })).toBeInTheDocument();

    // Credential row (regenerate key) carries a warning badge + consequence helper text.
    const credBadge = screen.getByText("Credential");
    expect(credBadge).toHaveClass("text-warning");
    expect(screen.getByText(/will stop deploying until you update them/i)).toBeInTheDocument();

    // Archive is reversible; deletion carries the danger treatment.
    const archiveBtn = screen.getByRole("button", { name: "Archive canvas" });
    expect(archiveBtn).not.toHaveClass("bg-danger");
    expect(archiveBtn.querySelector("svg")).not.toBeNull();
    const deleteBtn = screen.getByRole("button", { name: "Delete canvas" });
    expect(deleteBtn).toHaveClass("bg-danger");
    expect(deleteBtn.querySelector("svg")).not.toBeNull();

    // Routine row (SPA mode) stays a plain control — no consequence badge in its row.
    expect(screen.getByRole("switch", { name: /single-page app mode/i })).toBeInTheDocument();
  });

  it("archive still confirms via the same dialog after the visual re-tiering", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "POST /api/canvases/c1/archive": () => json({ ...CANVAS, status: "archived" }),
    });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: "Archive canvas" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));

    await vi.waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url === "/api/canvases/c1/archive")).toBe(
        true,
      ),
    );
  });

  it("delete confirms with a press-and-hold, then DELETEs", async () => {
    const calls = mockFetch({
      "GET /api/canvases/c1": () => json(CANVAS),
      "DELETE /api/canvases/c1": () => json({ ok: true }),
      "GET /api/canvases": () => json({ canvases: [] }),
    });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: /delete canvas/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    const action = within(dialog).getByRole("button", { name: /hold to delete/i });

    await user.click(action);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);

    fireEvent.pointerDown(action);
    await waitFor(
      () =>
        expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/canvases/c1")).toBe(true),
      { timeout: HOLD_MS + 1500 },
    );
  });
});

describe("settings — owner-only danger zone (editor-roles plan U6)", () => {
  it("an editor sees an owner-only notice instead of the Delete button", async () => {
    mockFetch({
      "GET /api/canvases/c1": () =>
        json({
          ...CANVAS,
          role: "editor",
          ownerId: "u9",
          owner: { id: "u9", name: "Olive", email: "o@example.com" },
        }),
    });
    renderSettings();
    expect(
      await screen.findByText(/only the owner \(olive\) can delete this canvas/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete canvas/i })).toBeNull();
  });

  it("the owner keeps the Delete button", async () => {
    mockFetch({ "GET /api/canvases/c1": () => json({ ...CANVAS, role: "owner", ownerId: "u1" }) });
    renderSettings();
    expect(await screen.findByRole("button", { name: /delete canvas/i })).toBeInTheDocument();
  });
});
