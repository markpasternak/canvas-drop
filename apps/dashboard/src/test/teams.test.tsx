import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/Toast.js";
import { ThemeProvider } from "../lib/theme.js";
import { routeTree } from "../router.js";

const ME = {
  id: "u1",
  email: "owner@example.com",
  name: "Owner",
  avatarUrl: null,
  isAdmin: false,
  canPublishPublic: false,
  authMode: "dev",
  orgs: [{ id: "o1", name: "Acme" }],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch(handlers: Record<string, () => Response | Promise<Response>>) {
  const calls: { method: string; url: string; body?: string }[] = [];
  const defaults: Record<string, () => Response> = {
    "GET /api/me": () => json(ME),
    "GET /api/teams": () => json({ teams: [] }),
    "GET /api/people/search": () => json({ people: [] }),
  };
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const path = new URL(url, "http://localhost").pathname;
    calls.push({ method, url: path, body: init?.body as string | undefined });
    const handler = handlers[`${method} ${path}`] ?? defaults[`${method} ${path}`];
    if (handler) return handler();
    return json({ error: "not_mocked" }, 500);
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

function renderTeams() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/teams"] }),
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("teams page", () => {
  it("clears a no-match filter without losing a new team name", async () => {
    const calls = mockFetch({
      "GET /api/teams": () =>
        json({
          teams: [
            { id: "t1", orgId: null, name: "Design", slug: "design", mine: true, canManage: true },
          ],
        }),
    });
    renderTeams();
    const user = userEvent.setup();
    const filter = await screen.findByRole("searchbox", { name: "Find a team" });
    const name = screen.getByLabelText("New team name");
    await user.type(name, "Editorial");
    await user.type(filter, "xyz");
    await user.click(screen.getByRole("button", { name: "Clear team search" }));
    expect(filter).toHaveValue("");
    expect(name).toHaveValue("Editorial");
    expect(screen.getByText("Design")).toBeVisible();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("distinguishes a failed team list and roster from empty data and retries each", async () => {
    let listFailed = true;
    let rosterFailed = true;
    mockFetch({
      "GET /api/teams": () =>
        listFailed
          ? json({ error: "unavailable" }, 503)
          : json({
              teams: [
                {
                  id: "t1",
                  orgId: null,
                  name: "Design",
                  slug: "design",
                  mine: true,
                  canManage: true,
                },
              ],
            }),
      "GET /api/teams/t1/members": () =>
        rosterFailed
          ? json({ error: "unavailable" }, 503)
          : json({
              members: [{ userId: "u2", email: "ada@example.com", name: "Ada" }],
              pending: [],
            }),
    });
    renderTeams();
    const user = userEvent.setup();
    expect(await screen.findByText("Couldn't load your teams")).toBeVisible();
    expect(screen.queryByText("No teams yet")).not.toBeInTheDocument();
    listFailed = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await user.click(await screen.findByRole("button", { name: /^Members/ }));
    expect(await screen.findByText("Couldn't load this team's members")).toBeVisible();
    rosterFailed = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Ada")).toBeVisible();
    expect(screen.getByRole("button", { name: "Hide members" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("names the member and access impact before removing a team member", async () => {
    const calls = mockFetch({
      "GET /api/teams": () =>
        json({
          teams: [
            { id: "t1", orgId: null, name: "Design", slug: "design", mine: true, canManage: true },
          ],
        }),
      "GET /api/teams/t1/members": () =>
        json({ members: [{ userId: "u2", email: "ada@example.com", name: "Ada" }], pending: [] }),
      "DELETE /api/teams/t1/members/u2": () => json({ ok: true }),
    });
    renderTeams();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Members/ }));
    await user.click(
      within((await screen.findByText("Ada")).closest("li") as HTMLElement).getByRole("button", {
        name: /Remove/,
      }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Remove Ada from Design?" }),
    ).toHaveTextContent(/access/);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Remove member" }));
    await vi.waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/members/u2"))).toBe(true),
    );
  });

  it("a no-org user can create a PERSONAL team (no org id in the POST)", async () => {
    const calls = mockFetch({
      "GET /api/me": () => json({ ...ME, orgs: [] }),
      "POST /api/teams": () =>
        json({ team: { id: "t9", orgId: null, name: "Family", slug: "family" } }),
    });
    const user = userEvent.setup();
    renderTeams();

    // No org → no "Team type" selector; the create form is available straight away.
    expect(screen.queryByLabelText(/team type/i)).toBeNull();
    await user.type(await screen.findByLabelText(/new team name/i), "Family");
    await user.click(screen.getByRole("button", { name: /create team/i }));

    await vi.waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.url === "/api/teams");
      expect(post?.body).toContain("Family");
      expect(post?.body).toContain('"orgId":null');
    });
  });

  it("lists teams and creates an ORG team when the org type is chosen", async () => {
    const calls = mockFetch({
      "GET /api/teams": () =>
        json({
          teams: [
            {
              id: "t1",
              orgId: null,
              name: "Design",
              slug: "design",
              mine: true,
              canManage: true,
            },
          ],
        }),
      "POST /api/teams": () =>
        json({ team: { id: "t2", orgId: "o1", name: "Growth", slug: "growth" } }),
    });
    const user = userEvent.setup();
    renderTeams();

    expect(await screen.findByText("Design")).toBeInTheDocument();
    // An org member sees the Personal/Org selector; pick the org to attach the team.
    await user.selectOptions(await screen.findByLabelText(/team type/i), "o1");
    await user.type(await screen.findByLabelText(/new team name/i), "Growth");
    await user.click(screen.getByRole("button", { name: /create team/i }));

    await vi.waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.url === "/api/teams");
      expect(post?.body).toContain("Growth");
      expect(post?.body).toContain("o1");
    });
  });

  it("expands a team roster and adds a member; shows pending sign-ins", async () => {
    const calls = mockFetch({
      "GET /api/teams": () =>
        json({
          teams: [
            { id: "t1", orgId: "o1", name: "Design", slug: "design", mine: true, canManage: true },
          ],
        }),
      "GET /api/teams/t1/members": () =>
        json({
          members: [{ userId: "u2", email: "ada@example.com", name: "Ada Lovelace" }],
          pending: [{ id: "inv1", email: "waiting@example.com", invitedAt: 1 }],
        }),
      "POST /api/teams/t1/members": () =>
        json({ ok: true, status: "pending", emailDelivery: { status: "sent" } }),
    });
    const user = userEvent.setup();
    renderTeams();

    await user.click(await screen.findByRole("button", { name: /^members$/i }));
    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    // The pending invitee appears with a Pending sign-in badge (not yet a member).
    expect(await screen.findByText("waiting@example.com")).toBeInTheDocument();
    expect(screen.getByText("Pending sign-in")).toBeInTheDocument();

    await user.type(await screen.findByLabelText(/person's email/i), "new@example.com");
    await user.click(screen.getByRole("button", { name: /^add person$/i }));
    expect(
      await screen.findByText("Team access pending until sign-in. Email sent"),
    ).toBeInTheDocument();
    await vi.waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.url === "/api/teams/t1/members");
      expect(post?.body).toContain("new@example.com");
    });
  });

  it("keeps the next email if the previous addition finishes late", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const calls = mockFetch({
      "GET /api/teams": () =>
        json({
          teams: [
            { id: "t1", orgId: null, name: "Design", slug: "design", mine: true, canManage: true },
          ],
        }),
      "GET /api/teams/t1/members": () => json({ members: [], pending: [] }),
      "POST /api/teams/t1/members": () => pending,
    });
    renderTeams();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^members$/i }));
    const email = await screen.findByLabelText(/person's email/i);
    await user.type(email, "first@example.com{Enter}");
    await user.clear(email);
    await user.type(email, "second@example.com{Enter}");
    finish(json({ ok: true, status: "pending", emailDelivery: { status: "sent" } }));
    await screen.findByText(/Team access pending/);
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(email).toHaveValue("second@example.com");
  });
  it("a member can cancel a pending invite from its roster row", async () => {
    const calls = mockFetch({
      "GET /api/teams": () =>
        json({
          teams: [
            { id: "t1", orgId: "o1", name: "Design", slug: "design", mine: true, canManage: true },
          ],
        }),
      "GET /api/teams/t1/members": () =>
        json({
          members: [{ userId: "u2", email: "ada@example.com", name: "Ada Lovelace" }],
          pending: [{ id: "inv1", email: "waiting@example.com", invitedAt: 1 }],
        }),
      "DELETE /api/teams/t1/pending/inv1": () => json({ ok: true }),
    });
    const user = userEvent.setup();
    renderTeams();

    await user.click(await screen.findByRole("button", { name: /^members$/i }));
    const pendingRow = (await screen.findByText("waiting@example.com")).closest("li");
    expect(pendingRow).not.toBeNull();
    await user.click(within(pendingRow as HTMLElement).getByRole("button", { name: /remove/i }));

    expect(await screen.findByText("Pending invite canceled")).toBeInTheDocument();
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/teams/t1/pending/inv1")).toBe(
      true,
    );
  });

  it("leaving a team asks for confirmation first", async () => {
    const calls = mockFetch({
      "GET /api/me": () => json({ ...ME, id: "u-me", email: "me@example.com", name: "Me" }),
      "GET /api/teams": () =>
        json({
          teams: [
            { id: "t1", orgId: "o1", name: "Design", slug: "design", mine: true, canManage: false },
          ],
        }),
      "GET /api/teams/t1/members": () =>
        json({
          members: [{ userId: "u-me", email: "me@example.com", name: "Me" }],
          pending: [],
        }),
      "DELETE /api/teams/t1/members/u-me": () => json({ ok: true }),
    });
    const user = userEvent.setup();
    renderTeams();

    await user.click(await screen.findByRole("button", { name: /^members$/i }));
    await user.click(await screen.findByRole("button", { name: /^leave$/i }));
    // Nothing fired yet — the confirm dialog owns the action.
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    const dialog = await screen.findByRole("dialog", { name: /leave .*design/i });
    await user.click(within(dialog).getByRole("button", { name: /leave team/i }));

    expect(await screen.findByText("You left the team")).toBeInTheDocument();
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/teams/t1/members/u-me")).toBe(
      true,
    );
  });

  it("does NOT offer rename/delete for a team the caller can't manage", async () => {
    mockFetch({
      "GET /api/teams": () =>
        json({
          teams: [
            { id: "t1", orgId: "o1", name: "Ops", slug: "ops", mine: false, canManage: false },
          ],
        }),
    });
    renderTeams();
    await screen.findByText("Ops");
    expect(screen.queryByRole("button", { name: /^delete$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^rename$/i })).toBeNull();
  });
});
