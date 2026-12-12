import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/Toast.js";
import { ThemeProvider } from "../lib/theme.js";
import { routeTree } from "../router.js";

function renderOnboarding(endpoint?: string | null, resource?: string, routed = true) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) =>
      path === "/mcp" && routed
        ? new Response("", {
            status: 401,
            headers: {
              "www-authenticate":
                'Bearer resource_metadata="https://tools.example.test/.well-known/oauth-protected-resource/mcp"',
            },
          })
        : new Response(
            JSON.stringify(
              path.startsWith("/.well-known/")
                ? { resource }
                : { id: "account", mcpEndpoint: endpoint },
            ),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
    ),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/onboarding"] }),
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

afterEach(() => vi.restoreAllMocks());

describe("onboarding — on-brand structure (U20)", () => {
  it("renders the creation paths inside a boxed, bordered panel", async () => {
    renderOnboarding();
    // The paths picker is a labeled region rendered as an on-brand boxed panel
    // (rounded border + surface), not a loose transparent list.
    const paths = await screen.findByRole("region", { name: /creation paths/i });
    expect(
      screen.getByRole("heading", { level: 1, name: "Ship your first canvas" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Connect your agent" }),
    ).toBeInTheDocument();
    expect(paths.className).toMatch(/rounded-xl/);
    expect(paths.className).toMatch(/border-border/);
    expect(paths.className).toMatch(/bg-surface/);
  });

  it("lets a maker retry an unavailable instance configuration", async () => {
    renderOnboarding();
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({ id: "account", mcpEndpoint: "https://tools.example.test/mcp" }),
        { headers: { "content-type": "application/json" } },
      ),
    );
    await userEvent.click(retry);
    expect(await screen.findByText("https://tools.example.test/mcp")).toBeVisible();
    expect(screen.queryByText("Retry setup")).toBeNull();
  });

  it("reports a missing route even when metadata exists", async () => {
    const url = "https://tools.example.test/mcp";
    renderOnboarding(url, url, false);
    await userEvent.click(await screen.findByText("Check route"));
    expect(await screen.findByText(/Couldn’t verify this route/)).toBeVisible();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([path, options]) =>
            path === "/mcp" && options?.credentials === "omit" && options?.redirect === "error",
        ),
    ).toBe(true);
  });
  it("distinguishes an instance with MCP disabled", async () => {
    renderOnboarding(null);
    expect(await screen.findByText(/MCP is turned off/)).toBeVisible();
    expect(screen.queryByText("Copy endpoint")).toBeNull();
    expect(
      screen.getByRole("region", { name: "Member quickstart" }).querySelectorAll("li"),
    ).toHaveLength(3);
  });
  it.each([true, false])(
    "verifies the configured endpoint against advertised metadata (matches %s)",
    async (matches) => {
      const url = "https://tools.example.test/mcp";
      renderOnboarding(url, matches ? url : "https://other.invalid/mcp");
      await userEvent.click(await screen.findByText("Check route"));
      expect(
        await screen.findByText(matches ? /instance advertises/ : /Couldn’t verify this route/),
      ).toBeVisible();
      expect(screen.getByText(url)).toBeVisible();
      expect(screen.getByText(/Call only whoami/)).toBeVisible();
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            ([path, options]) =>
              path === "/.well-known/oauth-protected-resource/mcp" &&
              options?.credentials === "omit",
          ),
      ).toBe(true);
      await userEvent.click(screen.getByText("Review a draft-only prompt"));
      const prompt = screen.getByText(/Call whoami first/).textContent;
      expect(prompt).toContain("expectedHash");
      expect(prompt).toContain("exact hash returned with the content I reviewed");
      expect(prompt).not.toContain("cd_secret");
      expect(prompt).not.toContain(url);
    },
  );
  it("offers agent connection, paste and upload with optional API details", async () => {
    renderOnboarding();
    expect(await screen.findByRole("button", { name: /paste/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /upload/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /connect your agent/i })).toHaveAttribute(
      "href",
      "/docs/agents/mcp",
    );
    await userEvent.click(screen.getByText(/Deploy from a script or CI/));
    expect(screen.getByRole("link", { name: "Deploy API address" })).toHaveAttribute(
      "href",
      "/docs/api/deploy-api",
    );
    const snippet = screen.getByText(/curl -fsS/).textContent;
    expect(snippet).toContain("$CANVAS_API/v1/canvases/$CANVAS_ID/deploy");
    expect(snippet).toContain("Bearer $CANVAS_KEY");
  });
});
