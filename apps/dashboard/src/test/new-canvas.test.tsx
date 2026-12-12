import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/Toast.js";
import { clearCreateRecovery } from "../lib/create-recovery.js";
import { ThemeProvider } from "../lib/theme.js";
import { routeTree } from "../router.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch(handlers: Record<string, () => Response>) {
  const calls: { method: string; url: string; body?: string }[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const path = new URL(url, "http://localhost").pathname;
    calls.push({ method, url: path, body: init?.body as string | undefined });
    const handler = handlers[`${method} ${path}`];
    if (handler) return handler();
    if (path === "/api/me")
      return json({
        id: "u1",
        name: "Owner",
        email: "owner@example.com",
        isAdmin: false,
        canPublishPublic: true,
        orgs: [],
        baseUrl: "http://localhost:3000",
        urlMode: "path",
        authMode: "dev",
      });
    return json({ error: "not_mocked" }, 500);
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

function renderNew() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/new"] }),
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
}

afterEach(() => {
  clearCreateRecovery();
  vi.restoreAllMocks();
});

describe("create flow — backend choice", () => {
  it("defaults the backend toggle to off", async () => {
    mockFetch({});
    renderNew();
    await userEvent.click(await screen.findByText("Optional settings"));
    expect(await screen.findByRole("switch", { name: /enable backend/i })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("creating via paste with backend enabled sends backendEnabled:true", async () => {
    const calls = mockFetch({
      "POST /api/canvases": () =>
        json({ id: "c1", slug: "s", url: "http://x/c/s", apiKey: "cd_k", deploy: { version: 1 } }),
    });
    const user = userEvent.setup();
    renderNew();

    await user.click(await screen.findByText("Optional settings"));
    await user.click(screen.getByRole("switch", { name: /enable backend/i }));
    await user.type(await screen.findByLabelText("HTML"), "<h1>hi</h1>");
    await user.click(screen.getByRole("button", { name: /create draft/i }));

    await vi.waitFor(() => {
      const post = calls.find((c) => c.url === "/api/canvases");
      expect(post?.body).toContain('"backendEnabled":true');
    });
  });

  it("the API (blank-create) path threads backendEnabled to POST /api/canvases", async () => {
    const calls = mockFetch({
      "POST /api/canvases": () =>
        json({ id: "c1", slug: "s", url: "http://x/c/s", apiKey: "cd_k" }),
    });
    const user = userEvent.setup();
    renderNew();

    await user.click(await screen.findByText("Optional settings"));
    await user.click(screen.getByRole("switch", { name: /enable backend/i }));
    await user.click(screen.getByRole("button", { name: /use the api/i }));
    await user.click(screen.getByRole("button", { name: /create canvas/i }));

    await vi.waitFor(() => {
      const post = calls.find((c) => c.url === "/api/canvases");
      expect(post?.method).toBe("POST");
      expect(post?.body).toContain('"backendEnabled":true');
    });
  });

  it("creating via paste without enabling backend sends backendEnabled:false", async () => {
    const calls = mockFetch({
      "POST /api/canvases": () =>
        json({ id: "c1", slug: "s", url: "http://x/c/s", apiKey: "cd_k", deploy: { version: 1 } }),
    });
    const user = userEvent.setup();
    renderNew();

    await user.type(await screen.findByLabelText("HTML"), "<h1>hi</h1>");
    await user.click(screen.getByRole("button", { name: /create draft/i }));

    await vi.waitFor(() => {
      const post = calls.find((c) => c.url === "/api/canvases");
      expect(post?.body).toContain('"backendEnabled":false');
    });
  });
});

describe("create flow — source-first ordering (U16)", () => {
  it("renders the source/method choice before the backend toggle", async () => {
    mockFetch({});
    renderNew();

    // The source/method picker (the four methods) is present.
    const methodRegion = await screen.findByRole("region", { name: /creation method/i });
    const pasteButton = within(methodRegion).getByRole("button", { name: /paste html/i });
    await userEvent.click(screen.getByText("Optional settings"));
    const backendSwitch = screen.getByRole("switch", { name: /enable backend/i });

    // DOM order: the source choice precedes the backend toggle.
    const position = pasteButton.compareDocumentPosition(backendSwitch);
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts the HTML before naming and optional settings", async () => {
    mockFetch({});
    renderNew();
    const html = await screen.findByLabelText("HTML");
    const title = screen.getByLabelText("Title");
    expect(html.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("switch", { name: /enable backend/i })).not.toBeVisible();
    expect(screen.getByText("Optional settings")).toBeVisible();
  });

  it("frames the backend toggle as optional", async () => {
    mockFetch({});
    renderNew();
    await userEvent.click(await screen.findByText("Optional settings"));
    expect(
      await screen.findByRole("switch", { name: /enable backend \(optional\)/i }),
    ).toBeInTheDocument();
  });

  it("the API path surfaces a deploy curl snippet before creating, then the one-time key after", async () => {
    const calls = mockFetch({
      "POST /api/canvases": () =>
        json({ id: "c1", slug: "s", url: "http://x/c/s", apiKey: "cd_one_time_key" }),
    });
    const user = userEvent.setup();
    renderNew();

    // Choose the agent/script path.
    await user.click(await screen.findByRole("button", { name: /use the api/i }));

    // The curl deploy snippet is surfaced up front (before any key exists).
    expect(await screen.findByText("Deploy command")).toBeInTheDocument();
    expect(screen.getByText(/publishes a live version/)).toBeVisible();
    const preCreate = document.body.textContent ?? "";
    expect(preCreate).toContain("/v1/canvases/");
    expect(preCreate).toContain("deploy");

    // Creating reveals the real one-time key + a working curl snippet.
    await user.click(screen.getByRole("button", { name: /create canvas/i }));
    expect(await screen.findByText("cd_one_time_key")).toBeInTheDocument();
    await vi.waitFor(() => {
      const postCreate = document.body.textContent ?? "";
      expect(postCreate).toContain("c1");
      expect(postCreate).toContain("/v1/canvases/c1/deploy");
    });
    expect(calls.find((c) => c.url === "/api/canvases")?.method).toBe("POST");
  });

  it("an unavailable slug blocks creation (slug validation still gates submit)", async () => {
    const calls = mockFetch({
      // Slug availability check returns unavailable.
      "GET /api/canvases/slug-available": () => json({ available: false }),
      "POST /api/canvases": () =>
        json({ id: "c1", slug: "s", url: "http://x/c/s", apiKey: "cd_k", deploy: { version: 1 } }),
    });
    const user = userEvent.setup();
    renderNew();

    await user.type(await screen.findByLabelText("HTML"), "<h1>hi</h1>");
    await user.click(screen.getByText("Optional settings"));
    const slugInput = await screen.findByLabelText(/custom slug|slug/i);
    await user.type(slugInput, "taken-slug");

    // Wait for the availability check to resolve as unavailable, which blocks submit.
    await vi.waitFor(() => {
      expect(screen.getByRole("button", { name: /create draft/i })).toBeDisabled();
    });

    await user.click(screen.getByRole("button", { name: /create draft/i }));
    // No create call fired while the slug is unavailable.
    expect(calls.find((c) => c.url === "/api/canvases")).toBeUndefined();
  });
});
