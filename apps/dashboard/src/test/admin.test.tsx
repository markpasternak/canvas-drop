import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/Toast.js";
import { ThemeProvider } from "../lib/theme.js";
import { routeTree } from "../router.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type Handler = (init?: RequestInit) => Response | Promise<Response>;
const calls: Array<{ method: string; path: string; body?: string }> = [];

function mockFetch(handlers: Record<string, Handler>) {
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const path =
        new URL(url, "http://localhost").pathname + new URL(url, "http://localhost").search;
      calls.push({ method, path, body: init?.body as string | undefined });
      const key = `${method} ${new URL(url, "http://localhost").pathname}`;
      return (
        handlers[`${method} ${path}`]?.(init) ??
        handlers[key]?.(init) ??
        json({ error: "not_mocked" }, 500)
      );
    }),
  );
}

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <ToastProvider>
          {/* biome-ignore lint/suspicious/noExplicitAny: test router instance */}
          <RouterProvider router={router as any} />
        </ToastProvider>
      </QueryClientProvider>
    </ThemeProvider>,
  );
  return { ...view, router, qc };
}

const ROW = {
  id: "c1",
  slug: "happy-otter",
  url: "http://x/c/happy-otter",
  title: "Happy Otter",
  status: "active",
  access: "private",
  publicationState: "published",
  galleryListed: true,
  galleryTemplatable: false,
  galleryFeatured: false,
  disabledReason: null,
  hasPassword: false,
  sharedExpiresAt: null,
  owner: { id: "u1", email: "alice@example.com", name: "Alice" },
  ownerCanPublishPublic: true,
  publicLinkEffective: false,
  expiryState: "none",
  context: "personal",
  exposure: {
    specificPeopleCount: 0,
    teamCount: 0,
    pendingInviteCount: 0,
    externalPeopleCount: 0,
  },
  sizeBytes: 2048,
  usageOps: 1280,
  lastActivityAt: Date.now(),
  createdAt: Date.now(),
  deletedAt: null,
};

const OVERVIEW = {
  canvasCountByStatus: { active: 3, disabled: 1, archived: 2, deleted: 4 },
  publicLinkCount: 2,
  userCount: 7,
  totalFileBytes: 4096,
  totalOps: 9001,
  totalViews: 3120,
  uniqueViewers: 48,
  totalDeploys: 27,
  newCanvases: 5,
  newUsers: 2,
  recentWindowDays: 7,
  oldestDeletedAt: Date.now() - 12 * 86400000,
  topCanvases: [{ canvasId: "c1", ops: 1280, slug: "happy-otter", title: "Happy Otter" }],
  aiCostUsd: 1.5,
  aiTokens: 5120,
  aiCalls: 12,
};

const AI_USAGE = {
  byCanvas: [
    {
      canvasId: "c1",
      slug: "happy-otter",
      title: "Happy Otter",
      ownerEmail: "alice@example.com",
      costUsd: 4.0,
      calls: 9,
    },
  ],
};

const CONFIG_FIELDS = [
  {
    key: "ai.models",
    env: "CANVAS_DROP_AI_MODELS",
    group: "AI",
    label: "Model allowlist",
    help: "Models canvases may call. Comma-separated plain IDs.",
    type: "csv",
    secret: false,
    editable: true,
    source: "environment",
    overridden: false,
    value: "claude-fast",
  },
  {
    key: "ai.apiKey",
    env: "CANVAS_DROP_AI_API_KEY",
    group: "AI",
    label: "Provider API key",
    help: "Server-side only. Used by the server to call the AI provider.",
    type: "string",
    secret: true,
    editable: true,
    source: "database",
    overridden: true,
    set: true,
    last4: "1234",
  },
  {
    key: "email.smtp.host",
    env: "CANVAS_DROP_SMTP_HOST",
    group: "Email",
    label: "SMTP host",
    help: "Outgoing mail server for sign-in and access emails.",
    type: "string",
    secret: false,
    editable: false,
    source: "default",
    overridden: false,
    value: "smtp.local",
  },
  {
    key: "auth.mode",
    env: "CANVAS_DROP_AUTH_MODE",
    group: "Auth",
    label: "Auth mode",
    type: "enum",
    secret: false,
    editable: false,
    source: "environment",
    overridden: false,
    value: "oidc",
  },
  {
    key: "storage.s3.secretKey",
    env: "CANVAS_DROP_S3_SECRET_KEY",
    group: "Storage",
    label: "S3 secret key",
    type: "string",
    secret: true,
    editable: false,
    source: "default",
    overridden: false,
    set: false,
  },
];

const USER_ROW = {
  email: "alice@example.com",
  kind: "org_member",
  orgMember: true,
  userId: "u1",
  name: "Alice",
  avatarUrl: null,
  isAdmin: false,
  isBlocked: false,
  canPublishPublic: true,
  createdAt: Date.now(),
  lastSeenAt: Date.now(),
  canvasCount: 1,
  permitId: null,
  permitCreatedAt: null,
  permitCreatedBy: null,
  pendingCount: 0,
  pendingCanvasCount: 0,
  pendingTeamCount: 0,
  pendingGrants: [],
};

const ADMIN_ME = {
  id: "admin",
  email: "admin@example.com",
  name: "Admin",
  avatarUrl: null,
  isAdmin: true,
};

/** A canvas page in the offset-pagination shape (plan 006). */
function canvasPage(rows: unknown[], total = rows.length): Response {
  return json({ canvases: rows, total, limit: 50, offset: 0 });
}

afterEach(() => {
  vi.restoreAllMocks();
  // CollapsibleSection persists open/closed state — reset so tests don't leak it.
  localStorage.clear();
});

describe("admin dashboard", () => {
  it.each([
    ["save", false],
    ["reset", false],
    ["save", true],
    ["reset", true],
  ] as const)(
    "retains template content after acknowledged %s and failed refresh (newer edit: %s)",
    async (operation, newerEdit) => {
      let written = false;
      let retrying = false;
      let finish: ((response: Response) => void) | undefined;
      const refreshed = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      const template = {
        key: "team_invite",
        subject: "Original",
        bodyHtml: "<p>Original</p>",
        bodyText: "Original",
        overridden: true,
      };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/config": () => json({ fields: [] }),
        "GET /api/admin/email-templates": () =>
          retrying
            ? refreshed.then((response) => response.clone())
            : written
              ? json({ error: "unavailable" }, 503)
              : json({ templates: [template] }),
        [`${operation === "save" ? "PUT" : "DELETE"} /api/admin/email-templates/team_invite`]:
          () => {
            written = true;
            return json({ ok: true });
          },
      });
      renderAt("/admin/settings");
      const user = userEvent.setup();
      const subject = await screen.findByLabelText("Team access subject");
      await user.clear(subject);
      await user.type(subject, "Submitted");
      fireEvent.change(screen.getByLabelText("Team access HTML body"), {
        target: { value: "<p>Submitted</p>" },
      });
      fireEvent.change(screen.getByLabelText("Team access text body"), {
        target: { value: "Submitted" },
      });
      await user.click(
        screen.getByRole("button", {
          name: operation === "save" ? "Save" : "Reset to latest default",
        }),
      );
      await screen.findByText(
        operation === "save" ? "Saved · awaiting refresh" : "Reset · awaiting refresh",
      );
      await screen.findByText(/Your entered content is retained here/);
      expect(subject).toHaveValue("Submitted");
      expect(screen.getByLabelText("Team access HTML body")).toHaveValue("<p>Submitted</p>");
      expect(screen.getByLabelText("Team access text body")).toHaveValue("Submitted");
      expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
      expect(
        screen.queryByText(
          operation === "save" ? "Team access saved" : "Team access reset to default",
        ),
      ).not.toBeInTheDocument();
      retrying = true;
      await user.click(screen.getByRole("button", { name: "Try again" }));
      if (newerEdit) {
        await user.clear(subject);
        await user.type(subject, "Newer");
      }
      finish?.(
        json({
          templates: [
            {
              ...template,
              subject: "Effective",
              bodyHtml: "<p>Effective</p>",
              bodyText: "Effective",
              overridden: operation === "save",
            },
          ],
        }),
      );
      await waitFor(() =>
        expect(screen.queryByText("Couldn’t refresh email templates")).not.toBeInTheDocument(),
      );
      expect(subject).toHaveValue(newerEdit ? "Newer" : "Effective");
      expect(screen.getByLabelText("Team access HTML body")).toHaveValue(
        newerEdit ? "<p>Submitted</p>" : "<p>Effective</p>",
      );
      expect(
        calls.filter((call) => call.method === "PUT" || call.method === "DELETE"),
      ).toHaveLength(1);
      if (newerEdit) expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
      else expect(screen.queryByText(/awaiting refresh/)).not.toBeInTheDocument();
    },
  );

  it("keeps newer input when retrying a previously acknowledged configuration refresh", async () => {
    let written = false;
    let retrying = false;
    let finish: ((response: Response) => void) | undefined;
    const refresh = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fields = (value: string) => [{ ...CONFIG_FIELDS[0], overridden: true, value }];
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/config": () =>
        retrying
          ? refresh
          : written
            ? json({ error: "unavailable" }, 503)
            : json({ fields: fields("Original") }),
      "GET /api/admin/email-templates": () => json({ templates: [] }),
      "PUT /api/admin/config/ai.models": () => {
        written = true;
        return json({ ok: true });
      },
    });
    renderAt("/admin/settings");
    const user = userEvent.setup();
    await user.clear(await screen.findByLabelText("Model allowlist"));
    await user.type(screen.getByLabelText("Model allowlist"), "Submitted");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/Change saved, but the effective value couldn't be refreshed/);
    retrying = true;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await user.clear(screen.getByLabelText("Model allowlist"));
    await user.type(screen.getByLabelText("Model allowlist"), "Newer");
    finish?.(json({ fields: fields("Submitted") }));
    await waitFor(() =>
      expect(screen.queryByText("Couldn’t refresh configuration")).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText("Model allowlist")).toHaveValue("Newer");
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it.each(["save", "reset"])(
    "keeps a confirmed %s distinct from a failed effective-value refresh",
    async (operation) => {
      let written = false;
      let unavailable = true;
      const fields = (value: string, overridden = true) => [
        { ...CONFIG_FIELDS[0], overridden, value },
      ];
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/config": () =>
          written && unavailable
            ? json({ error: "unavailable" }, 503)
            : json({ fields: fields(written ? "Effective" : "Original", !written) }),
        "GET /api/admin/email-templates": () => json({ templates: [] }),
        [`${operation === "save" ? "PUT" : "DELETE"} /api/admin/config/ai.models`]: () => {
          written = true;
          return json({ ok: true });
        },
      });
      renderAt("/admin/settings");
      const user = userEvent.setup();
      await user.clear(await screen.findByLabelText("Model allowlist"));
      await user.type(screen.getByLabelText("Model allowlist"), "Submitted");
      await user.click(
        screen.getByRole("button", { name: operation === "save" ? "Save" : "Reset override" }),
      );
      await screen.findByText("Saved · awaiting refresh");
      await screen.findByText(/Change saved, but the effective value couldn't be refreshed/);
      expect(screen.getByLabelText("Model allowlist")).toHaveValue("Submitted");
      expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
      expect(screen.queryByText(/reset to environment\/default/)).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Read-only" }));
      await user.click(screen.getByRole("button", { name: "Editable" }));
      expect(screen.getByLabelText("Model allowlist")).toHaveValue("Submitted");
      unavailable = false;
      await user.click(screen.getByRole("button", { name: "Refresh effective value" }));
      await waitFor(() =>
        expect(screen.getByLabelText("Model allowlist")).toHaveValue("Effective"),
      );
      expect(screen.queryByText("Saved · awaiting refresh")).not.toBeInTheDocument();
      expect(calls.filter((c) => c.method === "PUT" || c.method === "DELETE")).toHaveLength(1);
    },
  );

  it("counts restorable and purgeable selections according to cleanup state", async () => {
    const deletedAt = Date.now() - 40 * 86_400_000;
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases": () =>
        json({
          canvases: [
            { ...ROW, status: "deleted", deletedAt, purgeStartedAt: null, purgedAt: null },
            {
              ...ROW,
              id: "c2",
              title: "Cleanup started",
              status: "deleted",
              deletedAt,
              purgeStartedAt: Date.now() - 1000,
              purgedAt: null,
            },
            {
              ...ROW,
              id: "c3",
              title: "Cleanup complete",
              status: "deleted",
              deletedAt,
              purgeStartedAt: Date.now() - 1000,
              purgedAt: Date.now(),
            },
          ],
          total: 3,
          limit: 50,
          offset: 0,
        }),
    });
    renderAt("/admin/canvases?status=deleted");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "Select this page" }));
    expect(screen.getByRole("button", { name: "Restore selected" })).toHaveTextContent(
      "Restore selected · 1",
    );
    expect(screen.getByRole("button", { name: "Permanently purge selected" })).toHaveTextContent(
      "Permanently purge selected · 2",
    );
    await user.click(screen.getByRole("checkbox", { name: "Select Happy Otter" }));
    await user.click(screen.getByRole("checkbox", { name: "Select Cleanup started" }));
    expect(screen.queryByRole("button", { name: "Restore selected" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Permanently purge selected" }),
    ).not.toBeInTheDocument();
  });

  it.each(["save", "reset"])(
    "locks a configuration %s through filter remounts and delayed reconciliation",
    async (operation) => {
      let finishWrite: ((response: Response) => void) | undefined;
      let finishRead: ((response: Response) => void) | undefined;
      const write = new Promise<Response>((resolve) => {
        finishWrite = resolve;
      });
      const read = new Promise<Response>((resolve) => {
        finishRead = resolve;
      });
      let writing = false;
      const fields = (value: string) => [{ ...CONFIG_FIELDS[0], overridden: true, value }];
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/config": () =>
          writing
            ? read.then((response) => response.clone())
            : json({ fields: fields("Original") }),
        "GET /api/admin/email-templates": () => json({ templates: [] }),
        [`${operation === "save" ? "PUT" : "DELETE"} /api/admin/config/ai.models`]: () => {
          writing = true;
          return write;
        },
      });
      renderAt("/admin/settings");
      const user = userEvent.setup();
      await user.clear(await screen.findByLabelText("Model allowlist"));
      await user.type(screen.getByLabelText("Model allowlist"), "Submitted");
      await user.click(
        screen.getByRole("button", { name: operation === "save" ? "Save" : "Reset override" }),
      );
      await user.click(screen.getByRole("button", { name: "Read-only" }));
      await user.click(screen.getByRole("button", { name: "Editable" }));
      expect(screen.getByLabelText("Model allowlist")).toBeDisabled();
      await user.type(screen.getByLabelText("Model allowlist"), "Newer edit");
      expect(screen.getByLabelText("Model allowlist")).toHaveValue("Submitted");
      finishWrite?.(json({ ok: true }));
      await waitFor(() =>
        expect(
          calls.filter((c) => c.path === "/api/admin/config" && c.method === "GET").length,
        ).toBeGreaterThan(1),
      );
      expect(screen.getByLabelText("Model allowlist")).toBeDisabled();
      await user.type(screen.getByLabelText("Model allowlist"), "Still newer");
      const effective = operation === "save" ? "Submitted" : "Inherited";
      finishRead?.(json({ fields: fields(effective) }));
      await waitFor(() => expect(screen.getByLabelText("Model allowlist")).toBeEnabled());
      expect(screen.getByLabelText("Model allowlist")).toHaveValue(effective);
      expect(calls.filter((c) => c.method === "PUT" || c.method === "DELETE")).toHaveLength(1);
    },
  );

  it.each(["save", "reset"])(
    "prevents overlapping template actions while %s is pending",
    async (operation) => {
      let finish: ((response: Response) => void) | undefined;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/config": () => json({ fields: [] }),
        "GET /api/admin/email-templates": () =>
          json({
            templates: [
              {
                key: "team_invite",
                subject: "Join",
                bodyHtml: "<p>Join</p>",
                bodyText: "Join",
                overridden: true,
              },
            ],
          }),
        [`${operation === "save" ? "PUT" : "DELETE"} /api/admin/email-templates/team_invite`]: () =>
          pending,
      });
      renderAt("/admin/settings");
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("Team access subject"), " revised");
      await user.click(
        screen.getByRole("button", {
          name: operation === "save" ? "Save" : "Reset to latest default",
        }),
      );
      expect(screen.getByLabelText("Team access subject")).toBeDisabled();
      const counterpart = screen.getByRole("button", {
        name: operation === "save" ? "Reset to latest default" : "Save",
      });
      expect(counterpart).toBeDisabled();
      await user.click(counterpart);
      expect(calls.filter((c) => c.method === "PUT" || c.method === "DELETE")).toHaveLength(1);
      finish?.(json({ ok: true }));
      await waitFor(() => expect(screen.getByLabelText("Team access subject")).toBeEnabled());
    },
  );

  it("cancels the selected pending grant and preserves the other target", async () => {
    const grants = [
      {
        id: "invite-c",
        targetType: "canvas",
        targetId: "c1",
        targetName: "Quarterly report",
        role: "editor",
      },
      {
        id: "invite-t",
        targetType: "team",
        targetId: "t1",
        targetName: "Design team",
        role: "member",
      },
    ];
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/people": () =>
        json({
          people: [{ ...USER_ROW, pendingCount: grants.length, pendingGrants: grants }],
          total: 1,
          limit: 50,
          offset: 0,
        }),
      "DELETE /api/admin/people/invitations/invite-t": () => {
        grants.splice(1, 1);
        return json({ ok: true });
      },
    });
    renderAt("/admin/users");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Actions for Alice" }));
    await user.click(screen.getByRole("menuitem", { name: "Cancel pending access" }));
    expect(await screen.findByText("Quarterly report")).toBeVisible();
    expect(screen.getByText(/Canvas · editor/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Cancel access to Design team" }));
    expect(
      await screen.findByRole("dialog", { name: "Cancel access to Design team?" }),
    ).toBeVisible();
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Cancel this grant" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual([
        "/api/admin/people/invitations/invite-t",
      ]),
    );
    expect(await screen.findByText("Quarterly report")).toBeVisible();
  });

  it("restores the preview for a filtered skin draft, and restores the original on discard", async () => {
    const field = {
      ...CONFIG_FIELDS[0],
      key: "core.designSkin",
      label: "Design skin",
      type: "enum",
      group: "Core",
      editable: true,
      secret: false,
      value: "canvas",
      enumValues: ["canvas", "editorial", "studio", "workshop", "index"],
    };
    mockFetch({
      "GET /api/me": () => json({ ...ADMIN_ME, designSkin: "canvas" }),
      "GET /api/admin/config": () => json({ fields: [field] }),
      "GET /api/admin/email-templates": () => json({ templates: [] }),
    });
    renderAt("/admin/settings");
    const user = userEvent.setup();
    const root = document.documentElement;
    await user.selectOptions(await screen.findByLabelText("Design skin"), "index");
    await waitFor(() => expect(root.dataset.skin).toBe("index"));
    await user.click(screen.getByRole("button", { name: "Read-only" }));
    expect(screen.queryByLabelText("Design skin")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Editable" }));
    expect(await screen.findByLabelText("Design skin")).toHaveValue("index");
    expect(root.dataset.skin).toBe("index");
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(root.dataset.skin).toBe("canvas"));
  });

  it("keeps configuration drafts through filters, failed saves, refresh failures and canceled navigation", async () => {
    let failRead = false;
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/config": () =>
        failRead ? json({ error: "unavailable" }, 503) : json({ fields: CONFIG_FIELDS }),
      "GET /api/admin/email-templates": () => json({ templates: [] }),
      "PUT /api/admin/config/ai.apiKey": () => json({ error: "unavailable" }, 503),
    });
    const { qc } = renderAt("/admin/settings");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Provider API key"), "memory-only-draft");
    await user.click(screen.getByRole("button", { name: "Read-only" }));
    expect(screen.queryByLabelText("Provider API key")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Editable" }));
    expect(screen.getByLabelText("Provider API key")).toHaveValue("memory-only-draft");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Request failed")).toBeVisible();
    expect(screen.getByLabelText("Provider API key")).toHaveValue("memory-only-draft");
    failRead = true;
    await qc.invalidateQueries({ queryKey: ["admin", "config"] });
    expect(await screen.findByText("Couldn’t refresh configuration")).toBeVisible();
    expect(screen.getByLabelText("Provider API key")).toHaveValue("memory-only-draft");
    await user.click(screen.getByRole("link", { name: "Activity" }));
    expect(
      await screen.findByRole("dialog", { name: "Leave with unsaved changes?" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByLabelText("Provider API key")).toHaveValue("memory-only-draft");
    expect(JSON.stringify(localStorage)).not.toContain("memory-only-draft");
    expect(JSON.stringify(sessionStorage)).not.toContain("memory-only-draft");
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByLabelText("Provider API key")).toHaveValue("");
  });

  it("reset override displays the inherited effective value after refetch", async () => {
    let reset = false;
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/config": () =>
        json({
          fields: [
            {
              ...CONFIG_FIELDS[0],
              overridden: !reset,
              source: reset ? "environment" : "database",
              value: reset ? "inherited-model" : "override-model",
            },
          ],
        }),
      "GET /api/admin/email-templates": () => json({ templates: [] }),
      "DELETE /api/admin/config/ai.models": () => {
        reset = true;
        return json({ ok: true });
      },
    });
    renderAt("/admin/settings");
    expect(await screen.findByLabelText("Model allowlist")).toHaveValue("override-model");
    await userEvent.click(screen.getByRole("button", { name: "Reset override" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Model allowlist")).toHaveValue("inherited-model"),
    );
  });

  it("previews templates locally and retains edits when save and background refresh fail", async () => {
    let failRead = false;
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/config": () => json({ fields: [] }),
      "GET /api/admin/email-templates": () =>
        failRead
          ? json({ error: "unavailable" }, 503)
          : json({
              templates: [
                {
                  key: "team_invite",
                  subject: "Join {{teamName}}",
                  bodyHtml:
                    '<h1>{{teamName}}</h1><img src="https://remote.invalid/pixel"><script>alert(1)</script>',
                  bodyText: "Join the team",
                  overridden: false,
                },
              ],
            }),
      "PUT /api/admin/email-templates/team_invite": () => json({ error: "unavailable" }, 503),
    });
    const { qc } = renderAt("/admin/settings");
    const user = userEvent.setup();
    const field = await screen.findByLabelText("Team access subject");
    await user.clear(field);
    await user.type(field, "A revised invitation");
    await user.click(screen.getByText("Preview email"));
    const preview = screen.getByTitle("Team access email preview");
    expect(preview).toHaveAttribute("sandbox", "");
    expect(preview.getAttribute("srcdoc")).toContain("Example team");
    expect(preview.getAttribute("srcdoc")).not.toContain("remote.invalid");
    expect(preview.getAttribute("srcdoc")).not.toContain("<script");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Request failed")).toBeVisible();
    failRead = true;
    await qc.invalidateQueries({ queryKey: ["admin", "email-templates"] });
    expect(await screen.findByText("Couldn’t refresh email templates")).toBeVisible();
    expect(field).toHaveValue("A revised invitation");
    expect(calls.some((c) => /send|preview/.test(c.path))).toBe(false);
  });

  it.each([false, true])(
    "keeps archive results separate from refreshed eligibility (excluded selection: %s)",
    async (hasExcludedCanvas) => {
      let archived = false;
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () =>
          canvasPage([
            { ...ROW, status: archived ? "archived" : "active" },
            { ...ROW, id: "c2", title: "Other canvas", status: "archived" },
          ]),
        "POST /api/admin/canvases/operations/preview": () =>
          json({
            action: "archive",
            retentionDays: 30,
            items: [
              {
                id: "c1",
                title: ROW.title,
                updatedAt: 123,
                eligible: !archived,
                explanation: archived ? "Requires active status" : null,
                resources: null,
              },
              ...(hasExcludedCanvas
                ? [
                    {
                      id: "c2",
                      title: "Other canvas",
                      updatedAt: 123,
                      eligible: false,
                      explanation: "Requires active status",
                      resources: null,
                    },
                  ]
                : []),
            ],
          }),
        "POST /api/admin/canvases/operations/execute": () => {
          archived = true;
          return json({ outcomes: [{ id: "c1", status: "done", message: "Completed" }] });
        },
      });
      renderAt("/admin/canvases");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("checkbox", { name: "Select Happy Otter" }));
      if (hasExcludedCanvas)
        await user.click(screen.getByRole("checkbox", { name: "Select Other canvas" }));
      await user.click(screen.getByRole("button", { name: "Archive selected" }));
      const dialog = await screen.findByRole("dialog", { name: "Archive canvases" });
      await within(dialog).findByText("Ready");
      await user.type(within(dialog).getByLabelText("Reason for this operation"), "Retired");
      await user.type(within(dialog).getByLabelText("Type ARCHIVE 1 to confirm"), "ARCHIVE 1");
      await user.click(within(dialog).getByRole("button", { name: "Archive 1 selected" }));
      await within(dialog).findByRole("region", { name: "Operation results" });
      await waitFor(() =>
        expect(calls.filter((call) => call.path.endsWith("operations/preview"))).toHaveLength(2),
      );
      expect(within(dialog).queryByText(/Skipped:/)).not.toBeInTheDocument();
      expect(within(dialog).queryByText("Ready")).not.toBeInTheDocument();
      expect(within(dialog).getByText(/: Archived/)).toBeInTheDocument();
      expect(within(dialog).queryByText(/Completed/)).not.toBeInTheDocument();
      if (hasExcludedCanvas) {
        expect(
          within(dialog).getByText(/Not included: Requires active status/),
        ).toBeInTheDocument();
        expect(
          within(dialog).getByRole("button", { name: "Refresh preview for another attempt" }),
        ).toBeInTheDocument();
      } else {
        expect(
          within(dialog).getByRole("heading", { name: "1 canvas archived" }),
        ).toBeInTheDocument();
        expect(within(dialog).queryByText(/Requires active status/)).not.toBeInTheDocument();
        expect(
          within(dialog).queryByRole("button", { name: /another attempt/ }),
        ).not.toBeInTheDocument();
      }
      await user.click(within(dialog).getByRole("button", { name: "Done" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    },
  );

  it("previews only selected canvases and requires explicit confirmation before a bulk action", async () => {
    let previewUnavailable = false;
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases": () =>
        canvasPage([ROW, { ...ROW, id: "c2", title: "Other canvas" }], 150),
      "POST /api/admin/canvases/operations/preview": () =>
        previewUnavailable
          ? json({ error: "unavailable" }, 503)
          : json({
              action: "delete",
              retentionDays: 30,
              items: [
                {
                  id: "c1",
                  title: ROW.title,
                  updatedAt: 123,
                  eligible: true,
                  explanation: null,
                  resources: null,
                },
              ],
            }),
      "POST /api/admin/canvases/operations/execute": () =>
        json({
          outcomes: [
            { id: "c1", status: "changed", message: "Changed since preview. Review it again." },
          ],
        }),
    });
    renderAt("/admin/canvases");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "Select Happy Otter" }));
    await user.click(screen.getByRole("button", { name: "Delete selected" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete canvases" });
    await within(dialog).findByText("Ready");
    expect(
      JSON.parse(calls.find((c) => c.path.endsWith("operations/preview"))?.body ?? "{}"),
    ).toEqual({ action: "delete", ids: ["c1"] });
    const execute = within(dialog).getByRole("button", { name: "Delete 1 selected" });
    expect(execute).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Reason for this operation"), "Retired");
    await user.type(within(dialog).getByLabelText("Type DELETE 1 to confirm"), "DELETE 1");
    expect(calls.filter((c) => c.path.endsWith("operations/execute"))).toHaveLength(0);
    await user.click(execute);
    expect(await within(dialog).findByText(/Changed since preview/)).toBeInTheDocument();
    expect(
      JSON.parse(calls.find((c) => c.path.endsWith("operations/execute"))?.body ?? "{}"),
    ).toEqual({
      action: "delete",
      items: [{ id: "c1", updatedAt: 123 }],
      reason: "Retired",
      confirmation: "DELETE 1",
    });
    previewUnavailable = true;
    await user.click(
      within(dialog).getByRole("button", { name: "Refresh preview for another attempt" }),
    );
    await within(dialog).findByText(/Could not prepare the preview/);
    await user.type(within(dialog).getByLabelText("Type DELETE 1 to confirm"), "DELETE 1");
    expect(within(dialog).getByRole("button", { name: "Delete 1 selected" })).toBeDisabled();
  });

  it("shows purge in deleted row actions and explains real-file removal and retention", async () => {
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases": () =>
        canvasPage([{ ...ROW, status: "deleted", deletedAt: Date.now() }]),
      "POST /api/admin/canvases/operations/preview": () =>
        json({
          action: "purge",
          retentionDays: 30,
          items: [
            {
              id: "c1",
              title: ROW.title,
              updatedAt: 123,
              eligible: false,
              explanation: "Retained for 30 days after deletion",
              resources: {
                versions: 2,
                storageObjects: 8,
                versionBytes: 20,
                hasDraft: true,
                fileCount: 1,
                fileBytes: 10,
                kvRows: 3,
                eligibleAt: Date.now() + 30 * 86_400_000,
                cleanupStarted: false,
              },
            },
          ],
        }),
    });
    renderAt("/admin/canvases?status=deleted");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
    await user.click(screen.getByRole("menuitem", { name: "Permanently purge" }));
    const dialog = await screen.findByRole("dialog", { name: "Permanently purge canvases" });
    expect(await within(dialog).findByText(/8 actual storage files/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Skipped: Retained for 30 days/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox", { name: /to confirm/ })).not.toBeInTheDocument();
    expect(calls.some((c) => c.path.endsWith("operations/execute"))).toBe(false);
  });
  const inspection = {
    canvas: {
      ...ROW,
      ownerId: "u1",
      orgId: null,
      backendEnabled: true,
      runtimePolicy: {
        defaultMode: "participation",
        collections: { comments: { preset: "contributions" } },
        fileGroups: {},
        channels: {},
        connections: {},
      },
    },
    owner: { ...ROW.owner, blocked: false },
    people: [],
    teams: [],
    pending: [],
    usage: { operations: 12, versionCount: 2, deployedBytes: 100, uploadedFileBytes: 0 },
    connections: [],
    activity: { events: [], total: 0 },
  };

  it("opens the inspector in place, checks access, and restores filters, page and focus", async () => {
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases": () => canvasPage([ROW], 150),
      "GET /api/admin/canvases/c1/inspect": () => json(inspection),
      "GET /api/admin/canvases/c1/access-explanation": () =>
        json({
          email: "guest@example.com",
          subject: "account",
          result: "password_required",
          managementRole: "none",
          staticOnly: false,
          reasons: ["Direct viewer grant; the password must also be entered."],
          checkedAt: Date.now(),
        }),
    });
    const { router } = renderAt("/admin/canvases?public=true&password=false&page=2");
    const user = userEvent.setup();
    const trigger = await screen.findByRole("button", { name: /Inspect Happy Otter/i });
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Happy Otter" });
    expect(router.state.location.search).toMatchObject({
      public: true,
      password: false,
      page: 2,
      inspect: "c1",
    });
    expect(within(dialog).getByText("alice@example.com")).toBeInTheDocument();
    expect(
      within(dialog).getByText("Collection comments: Shared contributions"),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByText("Collection comments: Shared contributions"));
    expect(within(dialog).getAllByText("Author, owners and editors").length).toBeGreaterThan(0);
    await user.type(within(dialog).getByLabelText("Person's email"), "guest@example.com");
    await user.click(within(dialog).getByRole("button", { name: "Check access" }));
    expect(await within(dialog).findByText("Password required")).toBeInTheDocument();
    expect(calls.some((c) => c.path.includes("access-explanation?email=guest%40example.com"))).toBe(
      true,
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(router.state.location.search).toMatchObject({ public: true, password: false, page: 2 });
    expect(router.state.location.search).not.toHaveProperty("inspect");
    expect(trigger).toHaveFocus();
  });

  it("keeps the inspector closeable when its canvas is unavailable and allows retry", async () => {
    let available = false;
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
      "GET /api/admin/canvases/c1/inspect": () =>
        available ? json(inspection) : json({ error: "not_found" }, 404),
    });
    renderAt("/admin/canvases?inspect=c1");
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not load this canvas",
    );
    available = true;
    await userEvent.click(within(dialog).getByRole("button", { name: "Refresh" }));
    expect(await within(dialog).findByText("alice@example.com")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Close inspector" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("searches and pages activity using URL filters and opens the target inspector", async () => {
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
      "GET /api/admin/canvases/c1/inspect": () => json(inspection),
      "GET /api/admin/activity": () =>
        json({
          events: [
            {
              id: "a1",
              action: "canvas_disable",
              actorEmail: "admin@example.com",
              targetId: "c1",
              targetType: "canvas",
              canvasTitle: "Happy Otter",
              createdAt: Date.now(),
              details: { reason: "Outdated content" },
            },
          ],
          total: 30,
          actions: ["canvas_disable"],
        }),
    });
    const { router } = renderAt(
      "/admin/activity?actor=admin%40example.com&canvasId=c1&from=2026-09-01&to=2026-09-06",
    );
    const user = userEvent.setup();
    expect(await screen.findByText("Outdated content")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.path.includes("/activity?") &&
            c.path.includes("offset=25") &&
            c.path.includes("since=") &&
            c.path.includes("until="),
        ),
      ).toBe(true),
    );
    await user.type(
      screen.getByRole("searchbox", { name: "Search administrative activity" }),
      "outdated",
    );
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({
        q: "outdated",
        page: 1,
        canvasId: "c1",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Canvas disable" }));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ event: "a1", canvasId: "c1" }),
    );
    expect((await screen.findAllByText("All changes to this canvas"))[0]).toHaveAttribute(
      "href",
      expect.stringContaining("canvasId=c1"),
    );
    await user.click(screen.getByRole("link", { name: "Happy Otter" }));
    expect(await screen.findByRole("dialog", { name: "Happy Otter" })).toBeInTheDocument();
  });

  it("shows the Admin nav link only when me.isAdmin", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/ai-usage": () => json({ byCanvas: [] }),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
      "GET /api/canvases": () => json({ canvases: [] }),
    });
    renderAt("/");
    expect(await screen.findByRole("link", { name: "Admin" })).toBeInTheDocument();
  });

  it("hides the Admin nav link for a non-admin", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: false }),
      "GET /api/canvases": () => json({ canvases: [] }),
      "GET /api/canvases?limit=24&offset=0": () =>
        json({ canvases: [], total: 0, limit: 24, offset: 0 }),
    });
    renderAt("/");
    await waitFor(() => expect(calls.some((c) => c.path === "/api/me")).toBe(true));
    expect(screen.queryByRole("link", { name: "Admin" })).not.toBeInTheDocument();
  });

  it("renders overview stats and the admin workspace tabs", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/ai-usage": () => json({ byCanvas: [] }),
    });
    renderAt("/admin");
    expect(await screen.findByText("Total views")).toBeInTheDocument();
    // The page heading is "Administration" (the tab stays "Overview").
    expect(screen.getByRole("heading", { name: "Administration" })).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument(); // user count
    // New engagement/activity cards.
    expect(screen.getByText("3,120")).toBeInTheDocument();
    expect(screen.getByText("Unique viewers")).toBeInTheDocument();
    expect(screen.getByText("Deploys")).toBeInTheDocument();
    expect(screen.getByText("27")).toBeInTheDocument(); // deploys
    // "Happy Otter" appears in the Top-canvases section (and the attention lane).
    expect(screen.getAllByText("Happy Otter").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("happy-otter")).toBeInTheDocument();
    // No link opens another owner's canvas detail (admins 404 there). The
    // attention lane links to the filtered /admin/canvases table, never /canvases/$id.
    for (const link of screen.queryAllByRole("link")) {
      expect(link.getAttribute("href") ?? "").not.toMatch(/\/canvases\/[^/?]+$/);
    }
    const adminNav = screen.getByRole("navigation", { name: "Admin sections" });
    expect(within(adminNav).getByRole("link", { name: "Overview" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(adminNav).getByRole("link", { name: "Canvases" })).toBeInTheDocument();
    expect(within(adminNav).getByRole("link", { name: "People" })).toBeInTheDocument();
    expect(within(adminNav).getByRole("link", { name: "Configuration" })).toBeInTheDocument();
  });

  it("renders the all-canvases table on the Canvases tab", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    renderAt("/admin/canvases");
    expect(await screen.findByRole("heading", { name: "Canvases" })).toBeInTheDocument();
    expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "alice@example.com" })).toBeInTheDocument();
    expect(screen.getByText("2.0 KB")).toBeInTheDocument(); // row size
  });

  it("renders admin exposure badges on canvas rows", async () => {
    const exposed = {
      ...ROW,
      access: "public_link",
      publicLinkEffective: true,
      hasPassword: true,
      expiryState: "active",
      context: "team",
      exposure: {
        specificPeopleCount: 3,
        teamCount: 2,
        pendingInviteCount: 1,
        externalPeopleCount: 1,
      },
    };
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases": () => canvasPage([exposed]),
    });
    renderAt("/admin/canvases");
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Effective public")).toBeInTheDocument();
    expect(within(table).getByText("Password")).toBeInTheDocument();
    expect(within(table).getByText("Expires")).toBeInTheDocument();
    expect(within(table).getByText("2 teams · 3 people · 1 external")).toBeInTheDocument();
    expect(within(table).getByText("1 pending access")).toBeInTheDocument();
  });

  it("filters the Canvases table with exposure conditions", async () => {
    const external = { ...ROW, id: "external-row", title: "External Row" };
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases?external=true&limit=50&offset=0": () => canvasPage([external]),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    renderAt("/admin/canvases");
    const user = userEvent.setup();
    expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "External people" }));
    await user.click(screen.getByRole("option", { name: "External people: Yes" }));
    expect(await screen.findByText("External Row")).toBeInTheDocument();
    expect(
      calls.some((c) => c.path === "/api/admin/canvases?external=true&limit=50&offset=0"),
    ).toBe(true);
  });

  it("redirects old filtered /admin links to the Canvases tab with filters preserved", async () => {
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases?owner=u1&limit=50&offset=0": () => canvasPage([ROW]),
    });
    renderAt("/admin?owner=u1&page=1");
    expect(await screen.findByRole("heading", { name: "Canvases" })).toBeInTheDocument();
    expect(await screen.findByText(/Showing canvases owned by/)).toBeInTheDocument();
    expect(screen.getAllByText("alice@example.com").length).toBeGreaterThanOrEqual(1);
    expect(calls.some((c) => c.path === "/api/admin/canvases?owner=u1&limit=50&offset=0")).toBe(
      true,
    );
  });

  it("preserves negative AND conditions through URLs, saved views, removal and reload", async () => {
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    const mounted = renderAt(
      "/admin/canvases?access=public_link&password=false&external=false&q=Happy",
    );
    const user = userEvent.setup();
    await screen.findByText("Happy Otter");
    await waitFor(() =>
      expect(
        calls.some((c) =>
          c.path.includes("access=public_link&password=false&external=false&q=Happy"),
        ),
      ).toBe(true),
    );
    expect(screen.getByRole("combobox", { name: "Password" })).toHaveTextContent("Password: No");
    await user.click(screen.getByRole("button", { name: "Save view" }));
    await user.type(screen.getByLabelText("View name"), "Open without passwords");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save view" }));
    await user.click(screen.getByRole("button", { name: "Clear all" }));
    expect(screen.getByRole("combobox", { name: "Password" })).toHaveTextContent("Password: Any");
    await user.click(screen.getByRole("button", { name: "Open without passwords" }));
    await waitFor(() =>
      expect(screen.getByRole("searchbox", { name: "Search all canvases" })).toHaveValue("Happy"),
    );
    expect(screen.getByRole("combobox", { name: "External people" })).toHaveTextContent(
      "External people: No",
    );
    await user.click(screen.getByRole("button", { name: "Remove Password: No" }));
    expect(screen.getByRole("combobox", { name: "Password" })).toHaveTextContent("Password: Any");
    expect(screen.getByRole("combobox", { name: "External people" })).toHaveTextContent(
      "External people: No",
    );
    mounted.unmount();
    renderAt("/admin/canvases");
    await user.click(await screen.findByRole("button", { name: "Open without passwords" }));
    expect(screen.getByRole("combobox", { name: "Password" })).toHaveTextContent("Password: No");
  });

  it("keeps saved views and display preferences scoped to the signed-in admin", async () => {
    localStorage.setItem(
      "admin:canvas-views:v1:another-admin",
      JSON.stringify([{ name: "Another admin view", search: { password: false } }]),
    );
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    const mounted = renderAt("/admin/canvases");
    const user = userEvent.setup();
    await screen.findByText("Happy Otter");
    expect(screen.queryByText("Another admin view")).not.toBeInTheDocument();
    await user.click(screen.getByText("Table display"));
    await user.click(screen.getByRole("checkbox", { name: "Size" }));
    expect(screen.queryByRole("columnheader", { name: "Size" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Compact rows" }));
    mounted.unmount();
    renderAt("/admin/canvases");
    await screen.findByText("Happy Otter");
    expect(screen.queryByRole("columnheader", { name: "Size" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Compact rows", hidden: true })).not.toBeChecked();
  });

  it("links a user's canvas count to that user's filtered Canvases tab", async () => {
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/people": () => json({ people: [USER_ROW], total: 1, limit: 50, offset: 0 }),
      "GET /api/admin/canvases?owner=u1&limit=50&offset=0": () => canvasPage([ROW]),
    });
    renderAt("/admin/users");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "View 1 canvases owned by alice@example.com" }),
    );
    expect(await screen.findByRole("heading", { name: "Canvases" })).toBeInTheDocument();
    expect(await screen.findByText(/Showing canvases owned by/)).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/api/admin/canvases?owner=u1&limit=50&offset=0")).toBe(
      true,
    );
  });

  it("filters the Canvases table by owner when an owner email is clicked", async () => {
    mockFetch({
      "GET /api/me": () => json(ADMIN_ME),
      "GET /api/admin/canvases?owner=u1&limit=50&offset=0": () => canvasPage([ROW]),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    renderAt("/admin/canvases");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "alice@example.com" }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === "/api/admin/canvases?owner=u1&limit=50&offset=0")).toBe(
        true,
      ),
    );
    expect(await screen.findByText(/Showing canvases owned by/)).toBeInTheDocument();
  });

  it("collapses the platform overview and remembers it", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/ai-usage": () => json({ byCanvas: [] }),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    const first = renderAt("/admin");
    const user = userEvent.setup();
    // Wait for the overview data to render, then collapse it.
    expect(await screen.findByText("Total views")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Platform overview/i }));
    // Collapsed content stays in the DOM (so aria-controls resolves) but hidden.
    expect(screen.getByText("Total views")).not.toBeVisible();
    first.unmount();

    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/ai-usage": () => json({ byCanvas: [] }),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    renderAt("/admin");
    // The overview content stayed collapsed via localStorage.
    await screen.findByRole("button", { name: /Platform overview/i });
    expect(await screen.findByText("Total views")).not.toBeVisible();
  });

  it("renders the AI spend tile and the by-canvas breakdown — no per-user spend (plan 006)", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/ai-usage": () => json(AI_USAGE),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    renderAt("/admin");
    const user = userEvent.setup();
    // The AI spend tile lives in the always-visible stat strip.
    expect(await screen.findByText("AI spend")).toBeInTheDocument();
    expect(screen.getByText("$1.50")).toBeInTheDocument(); // platform spend
    // The breakdown sits in a section collapsed by default. There is NO by-user panel.
    expect(await screen.findByText("AI spend by canvas")).not.toBeVisible();
    expect(screen.queryByText("AI spend by user")).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /AI usage/i }));
    expect(await screen.findByText("AI spend by canvas")).toBeVisible();
    // $4.00 shows in the AI-spend panel (and the attention lane's top-spender row).
    expect(screen.getAllByText("$4.00").length).toBeGreaterThanOrEqual(1);
    // Spend is attributed to the canvas's owner (object fact).
    expect(screen.getAllByText("alice@example.com").length).toBeGreaterThanOrEqual(1);
  });

  it("remembers a collapsed section across remounts via localStorage", async () => {
    const handlers = {
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/ai-usage": () => json(AI_USAGE),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    };
    mockFetch(handlers);
    const first = renderAt("/admin");
    const user = userEvent.setup();
    // "Top canvases by usage" is open by default; collapse it. "1,280 ops" also
    // appears in the always-visible attention lane, so scope to the ranked list item.
    const toggle = await screen.findByRole("button", { name: /Top canvases by usage/i });
    const opsInList = () =>
      screen.getAllByText("1,280 ops").find((el) => el.closest("li") !== null) as HTMLElement;
    expect(opsInList()).toBeVisible();
    await user.click(toggle);
    expect(opsInList()).not.toBeVisible();
    first.unmount();

    // Remount: the collapsed state was persisted, so the list stays hidden.
    mockFetch(handlers);
    renderAt("/admin");
    await screen.findByRole("button", { name: /Top canvases by usage/i });
    await waitFor(() => expect(opsInList()).not.toBeVisible());
  });

  it("paginates with Previous/Next (offset) and shows the X–Y of N range", async () => {
    const page2 = {
      ...ROW,
      id: "c2",
      slug: "brave-lynx",
      title: "Brave Lynx",
      owner: { id: "u2", email: "bob@example.com", name: "Bob" },
    };
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      // total=60 so a second page exists (50/page); page 2 is fetched at offset=50.
      "GET /api/admin/canvases?limit=50&offset=50": () => canvasPage([page2], 60),
      "GET /api/admin/canvases": () => canvasPage([ROW], 60),
    });
    renderAt("/admin/canvases");
    const user = userEvent.setup();
    expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
    expect(screen.getByText("Showing 1–1 of 60")).toBeInTheDocument();
    // Page 2 not loaded yet; Previous is disabled on page 1.
    expect(screen.queryByText("Brave Lynx")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Brave Lynx")).toBeInTheDocument();
    // Page 1's row is no longer shown (offset pages replace, not append).
    await waitFor(() => expect(screen.queryByText("Happy Otter")).not.toBeInTheDocument());
  });

  it("switching the status filter resets to page 1 with a fresh query", async () => {
    const activeRow = { ...ROW, id: "a1", slug: "lone-active", title: "Lone Active" };
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/canvases?status=active&limit=50&offset=0": () => canvasPage([activeRow]),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    renderAt("/admin/canvases");
    const user = userEvent.setup();
    expect(await screen.findByText("Happy Otter")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Active" }));
    // New query (status=active) → only the active row shows.
    expect(await screen.findByText("Lone Active")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Happy Otter")).not.toBeInTheDocument());
  });

  it("overview failure shows a retry instead of silently vanishing", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json({ error: "boom" }, 500),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    renderAt("/admin");
    expect(await screen.findByText("Couldn't load the overview")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("deleted rows show the purge-age hint (days since deletion)", async () => {
    const deleted = {
      ...ROW,
      id: "c9",
      slug: "old-canvas",
      title: "Old Canvas",
      status: "deleted",
      deletedAt: Date.now() - 5 * 86400000,
    };
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/canvases?status=deleted&limit=50&offset=0": () => canvasPage([deleted]),
      "GET /api/admin/canvases": () => canvasPage([]),
    });
    renderAt("/admin/canvases");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Deleted" }));
    expect(await screen.findByText(/Deleted 5d ago · awaiting purge/)).toBeInTheDocument();
  });

  it("takedown flow: opens the reason dialog, then POSTs disable with the reason", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/ai-usage": () => json({ byCanvas: [] }),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
      "POST /api/admin/canvases/c1/disable": () => json({ ok: true }),
    });
    renderAt("/admin/canvases");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
    await user.click(await screen.findByRole("menuitem", { name: "Disable" }));
    const reason = await screen.findByLabelText("Reason");
    await user.type(reason, "abusive");
    await user.click(screen.getByRole("button", { name: "Disable canvas" }));
    await waitFor(() => {
      const call = calls.find((c) => c.path === "/api/admin/canvases/c1/disable");
      expect(call).toBeTruthy();
      expect(JSON.parse(call?.body ?? "{}").reason).toBe("abusive");
    });
  });

  it("caps the takedown reason at 500 chars with a live counter", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/ai-usage": () => json({ byCanvas: [] }),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    renderAt("/admin/canvases");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
    await user.click(await screen.findByRole("menuitem", { name: "Disable" }));
    const reason = (await screen.findByLabelText("Reason")) as HTMLTextAreaElement;
    await user.click(reason);
    await user.paste("x".repeat(600));
    // onChange slices to the server's 500 cap; the counter reflects the capped length.
    expect(reason.value.length).toBe(500);
    expect(screen.getByText("500/500")).toBeInTheDocument();
  });

  it("searches: typing filters the list via a debounced q param", async () => {
    const match = { ...ROW, id: "c7", slug: "weather-map", title: "Weather Map" };
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/canvases?q=weather&limit=50&offset=0": () => canvasPage([match]),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    renderAt("/admin/canvases");
    const user = userEvent.setup();
    expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: /search all canvases/i }), "weather");
    expect(await screen.findByText("Weather Map")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Happy Otter")).not.toBeInTheDocument());
  });

  it("links the overview audit section to searchable activity", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/overview": () => json(OVERVIEW),
      "GET /api/admin/ai-usage": () => json({ byCanvas: [] }),
      "GET /api/admin/canvases": () => canvasPage([ROW]),
    });
    renderAt("/admin");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Audit log/i }));
    expect(
      await screen.findByRole("link", { name: "Browse administrative activity" }),
    ).toHaveAttribute("href", "/admin/activity");
  });

  it("Configuration finder searches labels, keys, env vars, groups, help, source, and values", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/config": () => json({ fields: CONFIG_FIELDS }),
    });
    renderAt("/admin/settings");
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox", {
      name: /search configuration settings/i,
    });

    await user.click(screen.getByRole("button", { name: "All configuration" }));
    const checks = [
      { term: "Provider", visible: "Provider API key", hidden: "SMTP host" },
      { term: "CANVAS_DROP_AI_MODELS", visible: "Model allowlist", hidden: "SMTP host" },
      { term: "Email", visible: "SMTP host", hidden: "Auth mode" },
      { term: "access emails", visible: "SMTP host", hidden: "Model allowlist" },
      { term: "smtp.local", visible: "SMTP host", hidden: "Provider API key" },
      { term: "environment", visible: "Auth mode", hidden: "SMTP host" },
    ];

    for (const check of checks) {
      await user.clear(search);
      await user.type(search, check.term);
      expect(screen.getByText(check.visible)).toBeVisible();
      await waitFor(() => expect(screen.queryByText(check.hidden)).not.toBeInTheDocument());
    }
  });

  it("Configuration quick filters narrow editable, overridden, secret, and read-only rows", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/config": () => json({ fields: CONFIG_FIELDS }),
    });
    renderAt("/admin/settings");
    const user = userEvent.setup();
    expect(await screen.findByText("Model allowlist")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Editable" }));
    expect(screen.getByText("Model allowlist")).toBeVisible();
    expect(screen.getByText("Provider API key")).toBeVisible();
    expect(screen.queryByText("SMTP host")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Overridden" }));
    expect(screen.getByText("Provider API key")).toBeVisible();
    expect(screen.queryByText("Model allowlist")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Secrets" }));
    expect(screen.getByText("Provider API key")).toBeVisible();
    expect(screen.getByText("S3 secret key")).toBeVisible();
    expect(screen.queryByText("SMTP host")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Read-only" }));
    expect(screen.getByText("SMTP host")).toBeVisible();
    expect(screen.getByText("Auth mode")).toBeVisible();
    expect(screen.getByText("S3 secret key")).toBeVisible();
    expect(screen.queryByText("Provider API key")).not.toBeInTheDocument();
  });

  it("Configuration finder shows a clearable empty state", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/config": () => json({ fields: CONFIG_FIELDS }),
    });
    renderAt("/admin/settings");
    const user = userEvent.setup();
    const search = (await screen.findByRole("searchbox", {
      name: /search configuration settings/i,
    })) as HTMLInputElement;

    await user.type(search, "not-a-setting");
    expect(await screen.findByText("No settings match")).toBeVisible();
    expect(screen.queryByText("Model allowlist")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(search).toHaveValue("");
    expect(await screen.findByText("Model allowlist")).toBeVisible();
  });

  it("Configuration view edits the model allowlist via the unified config endpoint", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/config": () =>
        json({
          fields: [
            {
              key: "ai.models",
              env: "CANVAS_DROP_AI_MODELS",
              group: "AI",
              label: "Model allowlist",
              type: "csv",
              secret: false,
              editable: true,
              source: "environment",
              overridden: false,
              value: "claude-fast",
            },
          ],
        }),
      "PUT /api/admin/config/ai.models": () => json({ ok: true }),
    });
    renderAt("/admin/settings");
    const user = userEvent.setup();
    const adminNav = await screen.findByRole("navigation", { name: "Admin sections" });
    expect(within(adminNav).getByRole("link", { name: "Configuration" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByRole("link", { name: /back to admin/i })).not.toBeInTheDocument();
    const field = await screen.findByLabelText("Model allowlist");
    await user.clear(field);
    await user.type(field, "m1, m2");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      const call = calls.find(
        (c) => c.method === "PUT" && c.path === "/api/admin/config/ai.models",
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(call?.body ?? "{}").value).toEqual(["m1", "m2"]);
    });
  });

  it("Configuration view sets the AI provider key (write-only secret) via config", async () => {
    mockFetch({
      "GET /api/me": () =>
        json({ id: "u1", email: "a@x", name: "A", avatarUrl: null, isAdmin: true }),
      "GET /api/admin/config": () =>
        json({
          fields: [
            {
              key: "ai.apiKey",
              env: "CANVAS_DROP_AI_API_KEY",
              group: "AI",
              label: "Provider API key",
              type: "string",
              secret: true,
              editable: true,
              source: "default",
              overridden: false,
              set: false,
            },
          ],
        }),
      "PUT /api/admin/config/ai.apiKey": () => json({ ok: true }),
    });
    renderAt("/admin/settings");
    const user = userEvent.setup();
    const field = (await screen.findByLabelText("Provider API key")) as HTMLInputElement;
    expect(field.type).toBe("password"); // never shown as plain text
    await user.type(field, "sk-ant-secret-1234");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      const call = calls.find(
        (c) => c.method === "PUT" && c.path === "/api/admin/config/ai.apiKey",
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(call?.body ?? "{}").value).toBe("sk-ant-secret-1234");
    });
  });

  describe("operational exceptions and routine reviews", () => {
    function handlers(
      attention = {
        incompletePurgeCount: 0,
        purgeEligibleCount: 0,
        connections: [] as Array<{
          id: string;
          label: string;
          detail: string;
          affectedCanvasCount: number;
        }>,
      },
    ) {
      return {
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/overview": () => json(OVERVIEW),
        "GET /api/admin/ai-usage": () => json(AI_USAGE),
        "GET /api/admin/attention": () => json({ sinceMs: Date.now() - 86400000, ...attention }),
        "GET /api/admin/canvases": () => canvasPage([ROW]),
      };
    }
    it("keeps intentional public sharing and normal activity out of the exception lane", async () => {
      mockFetch(handlers());
      renderAt("/admin");
      expect(await screen.findByText("Nothing needs attention right now")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Routine reviews/ })).toBeInTheDocument();
      expect(screen.getByText("Public-link canvases").closest("a")).toHaveAttribute(
        "href",
        expect.stringContaining("access=public_link"),
      );
      expect(screen.getByText("Disabled canvases").closest("a")).toHaveAttribute(
        "href",
        expect.stringContaining("status=disabled"),
      );
      expect(screen.queryByText("Top AI spender")).not.toBeInTheDocument();
      expect(screen.queryByText("Most active canvas")).not.toBeInTheDocument();
    });
    it("links incomplete purge and observed connection failures to the relevant action", async () => {
      mockFetch(
        handlers({
          incompletePurgeCount: 2,
          purgeEligibleCount: 4,
          connections: [
            {
              id: "p1",
              label: "Stock connection",
              detail: "Three failures in 24 hours",
              affectedCanvasCount: 1,
            },
          ],
        }),
      );
      renderAt("/admin");
      const purge = (await screen.findByText("Incomplete canvas cleanup")).closest(
        "a",
      ) as HTMLElement;
      expect(purge).toHaveAttribute("href", expect.stringContaining("purge=incomplete"));
      expect(within(purge).getByText("2")).toBeInTheDocument();
      expect(purge.className).toMatch(/warning/);
      expect(screen.getByText("Retention elapsed").closest("a")).toHaveAttribute(
        "href",
        expect.stringContaining("purge=eligible"),
      );
      expect(screen.getByText("Stock connection").closest("a")).toHaveAttribute(
        "href",
        "/admin/connections#connection-p1",
      );
      expect(screen.queryByText("Nothing needs attention right now")).not.toBeInTheDocument();
    });
    it("does not report all-clear when attention checks fail", async () => {
      mockFetch({
        ...handlers(),
        "GET /api/admin/attention": () => json({ error: "unavailable" }, 503),
      });
      renderAt("/admin");
      expect(await screen.findByText(/Attention checks could not be loaded/)).toBeInTheDocument();
      expect(screen.queryByText("Nothing needs attention right now")).not.toBeInTheDocument();
    });
  });

  describe("admin featured toggle (U18)", () => {
    it("featured rows show a Featured badge in the table", async () => {
      const featured = { ...ROW, galleryFeatured: true };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([featured]),
      });
      renderAt("/admin/canvases");
      expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
      expect(screen.getByText("Featured")).toBeInTheDocument();
    });

    it("the Feature action POSTs galleryFeatured=true for an unfeatured canvas", async () => {
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([ROW]),
        "POST /api/admin/canvases/c1/feature": () => json({ ok: true }),
      });
      renderAt("/admin/canvases");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
      await user.click(await screen.findByRole("menuitem", { name: "Feature in gallery" }));
      await waitFor(() => {
        const call = calls.find((c) => c.path === "/api/admin/canvases/c1/feature");
        expect(call).toBeTruthy();
        expect(JSON.parse(call?.body ?? "{}").featured).toBe(true);
      });
    });

    it("offers Feature only for a gallery-listed + published row", async () => {
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([ROW]),
      });
      renderAt("/admin/canvases");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
      const item = await screen.findByRole("menuitem", { name: "Feature in gallery" });
      expect(item).toBeInTheDocument();
      expect(item).not.toHaveAttribute("aria-disabled", "true");
    });

    it("disables Feature for a NON-listed row with an explanatory hint", async () => {
      const notListed = { ...ROW, galleryListed: false };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([notListed]),
      });
      renderAt("/admin/canvases");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
      const item = await screen.findByRole("menuitem", { name: "Feature in gallery" });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAttribute("title", "Only gallery-listed canvases can be featured");
    });

    it("disables Feature for a listed-but-DRAFT (unpublished) row", async () => {
      const draft = { ...ROW, galleryListed: true, publicationState: "draft" as const };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([draft]),
      });
      renderAt("/admin/canvases");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
      const item = await screen.findByRole("menuitem", { name: "Feature in gallery" });
      expect(item).toHaveAttribute("aria-disabled", "true");
    });

    it("a featured row shows Unfeature (enabled) even when no longer gallery-listed", async () => {
      // Stale featured flag on a since-unlisted canvas → Unfeature must stay available.
      const featuredNotListed = { ...ROW, galleryListed: false, galleryFeatured: true };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([featuredNotListed]),
        "POST /api/admin/canvases/c1/feature": () => json({ ok: true }),
      });
      renderAt("/admin/canvases");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
      const item = await screen.findByRole("menuitem", { name: "Unfeature" });
      expect(item).not.toHaveAttribute("aria-disabled", "true");
    });

    it("a featured canvas shows Unfeature and POSTs galleryFeatured=false", async () => {
      const featured = { ...ROW, galleryFeatured: true };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([featured]),
        "POST /api/admin/canvases/c1/feature": () => json({ ok: true }),
      });
      renderAt("/admin/canvases");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
      await user.click(await screen.findByRole("menuitem", { name: "Unfeature" }));
      await waitFor(() => {
        const call = calls.find((c) => c.path === "/api/admin/canvases/c1/feature");
        expect(call).toBeTruthy();
        expect(JSON.parse(call?.body ?? "{}").featured).toBe(false);
      });
    });

    it("surfaces an error toast when the feature POST fails (doFeature catch)", async () => {
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([ROW]),
        "POST /api/admin/canvases/c1/feature": () =>
          json({ message: "Could not feature this canvas." }, 500),
      });
      renderAt("/admin/canvases");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
      await user.click(await screen.findByRole("menuitem", { name: "Feature in gallery" }));
      // The doFeature catch surfaces the failure instead of leaving the click silent.
      expect(await screen.findByText(/could not feature this canvas/i)).toBeInTheDocument();
    });
  });

  describe("admin canvases ↔ owner-list parity (template + gallery filters, Open, scope)", () => {
    it("makes the admin scope unmistakable: an Admin · All owners eyebrow + the owner column", async () => {
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([ROW]),
      });
      renderAt("/admin/canvases");
      expect(await screen.findByRole("heading", { name: "Canvases" })).toBeInTheDocument();
      // The cross-owner scope eyebrow distinguishes this from the owner "Your canvases".
      expect(screen.getByText("Admin · All owners")).toBeInTheDocument();
      // The owner column stays visible (admin sees who owns each).
      expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "alice@example.com" })).toBeInTheDocument();
    });

    it("filters by Template via ?templatable=true", async () => {
      const tmpl = {
        ...ROW,
        id: "ct",
        slug: "starter-kit",
        title: "Starter Kit",
        galleryTemplatable: true,
      };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases?templatable=true&limit=50&offset=0": () => canvasPage([tmpl]),
        "GET /api/admin/canvases": () => canvasPage([ROW]),
      });
      renderAt("/admin/canvases");
      const user = userEvent.setup();
      expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
      await user.click(screen.getByRole("combobox", { name: "Template" }));
      await user.click(screen.getByRole("option", { name: "Template: Yes" }));
      expect(await screen.findByText("Starter Kit")).toBeInTheDocument();
      await waitFor(() =>
        expect(
          calls.some((c) => c.path === "/api/admin/canvases?templatable=true&limit=50&offset=0"),
        ).toBe(true),
      );
    });

    it("filters by Gallery (listed) via ?listed=true", async () => {
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases?listed=true&limit=50&offset=0": () => canvasPage([ROW]),
        "GET /api/admin/canvases": () => canvasPage([ROW]),
      });
      renderAt("/admin/canvases");
      const user = userEvent.setup();
      expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
      await user.click(screen.getByRole("combobox", { name: "Gallery listing" }));
      await user.click(screen.getByRole("option", { name: "Gallery listing: Yes" }));
      await waitFor(() =>
        expect(
          calls.some((c) => c.path === "/api/admin/canvases?listed=true&limit=50&offset=0"),
        ).toBe(true),
      );
    });

    it("the Open action targets the canvas public URL in a new tab (whole_org → viewable)", async () => {
      const orgRow = { ...ROW, access: "whole_org" };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([orgRow]),
      });
      renderAt("/admin/canvases");
      const open = await screen.findByRole("link", {
        name: "Open Happy Otter in a new tab",
      });
      expect(open).toHaveAttribute("href", "http://x/c/happy-otter");
      expect(open).toHaveAttribute("target", "_blank");
      expect(open).toHaveAttribute("rel", "noreferrer");
    });

    it("offers Open for a public_link canvas and for a canvas the admin owns", async () => {
      const publicRow = { ...ROW, id: "cp", title: "Public One", access: "public_link" };
      const ownRow = {
        ...ROW,
        id: "co",
        title: "My Own",
        access: "private",
        owner: { id: "admin", email: "admin@example.com", name: "Admin" },
      };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([publicRow, ownRow]),
      });
      renderAt("/admin/canvases");
      expect(
        await screen.findByRole("link", { name: "Open Public One in a new tab" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Open My Own in a new tab" })).toBeInTheDocument();
    });

    it("hides Open for another owner's private canvas (admin can't view it), keeping the kebab", async () => {
      // ROW is private and owned by u1; ADMIN_ME is the admin (id "admin"), so Open
      // would lead to a gate/404 — it must be absent, while governance actions remain.
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([ROW]),
      });
      renderAt("/admin/canvases");
      expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: "Open Happy Otter in a new tab" }),
      ).not.toBeInTheDocument();
      // The governance kebab is still present for the row.
      expect(screen.getByRole("button", { name: "Actions for Happy Otter" })).toBeInTheDocument();
    });

    it("hides Open for another owner's specific_people canvas (not knowable client-side)", async () => {
      const specific = { ...ROW, access: "specific_people" };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([specific]),
      });
      renderAt("/admin/canvases");
      expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: "Open Happy Otter in a new tab" }),
      ).not.toBeInTheDocument();
    });

    it("hides Open for a disabled canvas even when the admin owns it (it serves a disabled page)", async () => {
      // Whole_org + owned by the admin would normally be viewable, but a disabled
      // canvas shows the "disabled" page to everyone, so Open must not appear.
      const disabledOwned = {
        ...ROW,
        status: "disabled",
        access: "whole_org",
        owner: { id: "admin", email: "admin@example.com", name: "Admin" },
        disabledReason: "policy",
      };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([disabledOwned]),
      });
      renderAt("/admin/canvases");
      expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: "Open Happy Otter in a new tab" }),
      ).not.toBeInTheDocument();
      // Governance kebab stays available (Enable, etc.).
      expect(screen.getByRole("button", { name: "Actions for Happy Otter" })).toBeInTheDocument();
    });

    it("hides Open for an ARCHIVED canvas even when the admin owns it (status guard)", async () => {
      // The status guard fires before any access/ownership check: an archived canvas
      // is offline and serves a status page to everyone, including its owner.
      const archivedOwned = {
        ...ROW,
        status: "archived",
        access: "whole_org",
        owner: { id: "admin", email: "admin@example.com", name: "Admin" },
      };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([archivedOwned]),
      });
      renderAt("/admin/canvases");
      expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: "Open Happy Otter in a new tab" }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Actions for Happy Otter" })).toBeInTheDocument();
    });

    it("hides Open for another owner's PASSWORD-protected whole_org canvas (hits the unlock gate)", async () => {
      // whole_org would normally be admin-viewable, but a password gate stands between
      // any non-owner and the content — so Open would just land on the unlock screen.
      const passworded = { ...ROW, access: "whole_org", hasPassword: true };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([passworded]),
      });
      renderAt("/admin/canvases");
      expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: "Open Happy Otter in a new tab" }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Actions for Happy Otter" })).toBeInTheDocument();
    });

    it("hides Open for another owner's EXPIRED public_link canvas (serves the expired page)", async () => {
      // public_link with a share window that has already lapsed serves the expired
      // page to everyone but the owner — Open must not appear for the admin.
      const expired = {
        ...ROW,
        access: "public_link",
        sharedExpiresAt: Date.now() - 60_000,
      };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([expired]),
      });
      renderAt("/admin/canvases");
      expect(await screen.findByText("Happy Otter")).toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: "Open Happy Otter in a new tab" }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Actions for Happy Otter" })).toBeInTheDocument();
    });

    it("offers Open for an active, no-password, unexpired whole_org canvas", async () => {
      // The positive case: reachable by any org member, no gate, no expiry → Open shows.
      const openable = { ...ROW, access: "whole_org", hasPassword: false, sharedExpiresAt: null };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([openable]),
      });
      renderAt("/admin/canvases");
      expect(
        await screen.findByRole("link", { name: "Open Happy Otter in a new tab" }),
      ).toBeInTheDocument();
    });

    it("shows a Template badge on a templatable row (owner-list badge vocabulary)", async () => {
      const tmpl = { ...ROW, galleryTemplatable: true };
      mockFetch({
        "GET /api/me": () => json(ADMIN_ME),
        "GET /api/admin/canvases": () => canvasPage([tmpl]),
      });
      renderAt("/admin/canvases");
      const title = await screen.findByText("Happy Otter");
      // "Template" also names the filter chip (a button); the row badge is the SPAN
      // inside this canvas's row — scope to the row and exclude the chip.
      const row = title.closest("tr") as HTMLElement;
      const badge = within(row).getByText("Template");
      expect(badge.tagName).not.toBe("BUTTON");
      expect(badge).toBeInTheDocument();
    });
  });
});

describe("admin canvases — reassign owner dialog (editor-roles plan U7; review #1)", () => {
  const USERS = {
    users: [
      {
        id: "u1",
        email: "alice@example.com",
        name: "Alice",
        avatarUrl: null,
        isAdmin: false,
        isBlocked: false,
        canPublishPublic: true,
        createdAt: 0,
        lastSeenAt: null,
        canvasCount: 3,
      },
      {
        id: "u2",
        email: "bob@example.com",
        name: "Bob",
        avatarUrl: null,
        isAdmin: false,
        isBlocked: false,
        canPublishPublic: true,
        createdAt: 0,
        lastSeenAt: null,
        canvasCount: 1,
      },
      {
        id: "u3",
        email: "blocked@example.com",
        name: "Blocked Bo",
        avatarUrl: null,
        isAdmin: false,
        isBlocked: true,
        canPublishPublic: true,
        createdAt: 0,
        lastSeenAt: null,
        canvasCount: 0,
      },
    ],
    total: 3,
    limit: 8,
    offset: 0,
  };
  const base = {
    "GET /api/me": () =>
      json({ id: "u9", email: "admin@x", name: "Admin", avatarUrl: null, isAdmin: true }),
    "GET /api/admin/overview": () => json(OVERVIEW),
    "GET /api/admin/ai-usage": () => json({ byCanvas: [] }),
    "GET /api/admin/canvases": () => canvasPage([ROW]),
    "GET /api/admin/users": () => json(USERS),
  };

  async function openDialog() {
    renderAt("/admin/canvases");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Actions for Happy Otter" }));
    await user.click(await screen.findByRole("menuitem", { name: "Reassign owner" }));
    return user;
  }

  it("searches members, hides the current owner and blocked accounts, and POSTs { toUserId, reason }", async () => {
    mockFetch({
      ...base,
      "POST /api/admin/canvases/c1/reassign-owner": () =>
        json({ ok: true, canvas: ROW, previousOwnerEditor: true, publicLinkReverted: false }),
    });
    const user = await openDialog();
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Reassign owner" });
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByLabelText("New owner"), "bo");
    // Bob is offered; the current owner (Alice) and the blocked account are not.
    expect(await within(dialog).findByText("bob@example.com")).toBeInTheDocument();
    expect(within(dialog).queryByText("alice@example.com")).toBeNull();
    expect(within(dialog).queryByText("blocked@example.com")).toBeNull();
    await user.click(within(dialog).getByText("bob@example.com"));
    expect(submit).toBeDisabled(); // a reason is required
    await user.type(within(dialog).getByLabelText("Reason"), "Alice left the company");
    await user.click(submit);
    await waitFor(() => {
      const call = calls.find((c) => c.path === "/api/admin/canvases/c1/reassign-owner");
      expect(call).toBeTruthy();
      expect(JSON.parse(call?.body ?? "{}")).toEqual({
        toUserId: "u2",
        reason: "Alice left the company",
      });
    });
    expect(await screen.findByText(/Reassigned to bob@example.com/)).toBeInTheDocument();
  });

  it("names the public-link revert in the success toast, and surfaces a refusal as an error toast", async () => {
    mockFetch({
      ...base,
      "POST /api/admin/canvases/c1/reassign-owner": () =>
        json({ ok: true, canvas: ROW, previousOwnerEditor: true, publicLinkReverted: true }),
    });
    let user = await openDialog();
    let dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("New owner"), "bob");
    await user.click(await within(dialog).findByText("bob@example.com"));
    await user.type(within(dialog).getByLabelText("Reason"), "offboarding");
    await user.click(within(dialog).getByRole("button", { name: "Reassign owner" }));
    expect(await screen.findByText(/public link was turned off/i)).toBeInTheDocument();

    mockFetch({
      ...base,
      "POST /api/admin/canvases/c1/reassign-owner": () =>
        json({ code: "NOT_ELIGIBLE", message: "That person can't own this canvas." }, 400),
    });
    user = await openDialog();
    dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("New owner"), "bob");
    await user.click(await within(dialog).findByText("bob@example.com"));
    await user.type(within(dialog).getByLabelText("Reason"), "offboarding");
    await user.click(within(dialog).getByRole("button", { name: "Reassign owner" }));
    expect(await screen.findByText(/can't own this canvas/i)).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument(); // stays open for a retry
  });
});
