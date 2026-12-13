import {
  button,
  call,
  copy,
  el,
  field,
  freshCanvas,
  link,
  main,
  run,
  section,
  status,
} from "./app.mjs";

const read = async (name, args) => (await call(name, args)).structuredContent;
const who = (row) => row.name || row.email || "Unnamed";
const teamName = (t) =>
  [t.name, t.orgId ? "Organization" : "Personal", t.slug || t.id, t.id]
    .filter((v, i, a) => a.indexOf(v) === i)
    .join(" · ");
const roles = [
  ["viewer", "Viewer"],
  ["editor", "Editor"],
];
const changed = "Sharing changed. Reopen Share to check the latest access.";
const address = (name) => {
  const e = el("input", "grow");
  e.type = "email";
  e.placeholder = "Email address";
  e.setAttribute("aria-label", name);
  e.maxLength = 254;
  e.required = true;
  return e;
};
function explain(e) {
  const paths = e.paths.join(", ");
  return [
    `${e.access} · ${e.role}`,
    paths,
    e.password ? "Password required" : "",
    e.expiresAt ? `Expires ${new Date(e.expiresAt).toLocaleString()}` : "",
    e.hidden ? "Some team memberships are private." : "",
    e.afterRemoval
      ? "After removal — " +
        e.afterRemoval +
        (e.afterRole ? ` · ${e.afterRole}` : "") +
        (e.afterPassword ? " · password required" : "")
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function audience(card) {
  if (card.status !== "active" || !card.versionId) return "No live version";
  if (card.sharedExpiresAt != null && card.sharedExpiresAt <= Date.now()) return "Sharing expired";
  if (card.source === "gateway") return "Gateway controls sign-in";
  if (!card.publicLinkEnabled) return "Sign-in required. Access is checked after sign-in.";
  return card.hasPassword
    ? "Password required"
    : "Anyone with the link can open the published files.";
}
function confirm(box, title, detail, action, accept, cancel) {
  const yes = button(
    action,
    async () => {
      yes.disabled = true;
      try {
        await accept();
      } catch (e) {
        cancel();
        throw Error(`${e.message} Refresh access before retrying.`);
      }
    },
    "primary",
  );
  const back = button("Cancel", () => {
    cancel();
    status("");
  });
  box.replaceChildren(
    el(
      "div",
      "stack view-output",
      el("strong", "", title),
      el("p", "", detail),
      el("div", "bar", back, yes),
    ),
  );
  status("");
  back.focus();
}
export async function share(c, file) {
  const id = c.id;
  const [{ entries }, card, { teams }] = await Promise.all([
    read("list_access", { id }),
    read("get_link_card", { id }),
    read("list_teams", {}),
  ]);
  if (card.versionId !== c.versionId || !Array.isArray(entries) || !Array.isArray(teams))
    throw Error(changed);
  if (card.files?.length && !file) {
    section(
      c,
      "Choose the link to share",
      el("small", "", "Each link opens one file. Grants cover the entire canvas."),
      ...card.files.map((f) => button(f.path, () => share(c, f))),
      link("All sharing settings", `${c.dashboard}/share`),
    );
    return;
  }
  if (file && card.files && !card.files.some((f) => f.path === file.path && f.url === file.url))
    throw Error(changed);
  const box = el("div", "stack");
  const reset = () => box.replaceChildren();
  const inspect = async (entry, memberId) =>
    read("explain_access", { id, entryId: entry.id, memberId });
  async function change(title, detail, action, tool, input) {
    const row = entries.find((e) => e.id === input.entryId);
    const teamId = input.teamId || row?.teamId;
    const visible = teamId && teams.some((t) => t.id === teamId);
    const snapshot = async () => (visible ? read("list_team_members", { id: teamId }) : null);
    const members = await snapshot();
    if (members) detail += ` Current members · ${members.members.length}`;
    if (teamId && !visible && tool === "set_access_role" && input.role === "editor")
      throw Error("Check this team in the dashboard before granting editor access.");

    confirm(
      box,
      title,
      detail,
      action,
      async () => {
        await freshCanvas(c);
        const [check, protection, membership] = await Promise.all([
          read("list_access", { id }),
          read("get_link_card", { id }),
          snapshot(),
        ]);
        if (
          JSON.stringify(protection) !== JSON.stringify(card) ||
          JSON.stringify(members) !== JSON.stringify(membership)
        )
          throw Error(changed);
        if (
          tool === "revoke_access" &&
          row.kind !== "team" &&
          detail !== explain(await inspect(row))
        )
          throw Error(changed);
        if (JSON.stringify(check.entries) !== JSON.stringify(entries)) throw Error(changed);
        const result = await read(tool, { id, ...input });
        if (
          tool === "update_canvas"
            ? result.id !== id || result.access !== input.access
            : result.ok !== true
        )
          throw Error("Check the sharing result in the dashboard.");
        const next = await read("choose_canvas", { id });
        const current = next.canvases?.[0];
        if (!current?.manage || current.id !== id) {
          main.replaceChildren();
          throw Error("Check your current access.");
        }
        await share(current, current.versionId === c.versionId ? file : undefined);
        status(
          [
            result.warning,
            result.status === "pending" ? "Pending sign-in." : "Sharing updated.",
            result.emailDelivery?.status,
          ]
            .filter(Boolean)
            .join(" "),
        );
      },
      reset,
    );
  }
  const url = file?.url || c.url;
  const controls = el("div", "bar", el("strong", "grow", "General access"));
  const mode = field(
    "General access",
    [
      ["private", "Restricted"],
      ["whole_org", "Whole org"],
      ["public_link", "Public link"],
    ],
    c.access === "restricted" ? "private" : c.access,
  );
  mode.onchange = () =>
    run(async () => {
      const access = mode.value;
      mode.value = c.access === "restricted" ? "private" : c.access;
      const label = {
        private: "Restrict access",
        whole_org: "Allow whole org",
        public_link: "Make public",
      }[access];
      await change(
        `${label}?`,
        (access === "public_link"
          ? "Anyone with the link can request every published file, including the chat view definition. "
          : access === "whole_org"
            ? "Your entire organization can view this canvas. "
            : "Only people and teams with access will keep it. ") +
          [
            "Named grants stay in place.",
            card.hasPassword ? "Password required." : "No password.",
            card.sharedExpiresAt
              ? `Expiry · ${new Date(card.sharedExpiresAt).toLocaleString()}`
              : "No expiry.",
          ].join(" "),
        label,
        "update_canvas",
        { access },
      );
    });
  controls.append(mode);
  if (url) controls.append(copy("Copy link", url));
  const preview = el(
    "details",
    "",
    el("summary", "", "Recipient preview"),
    el("p", "", audience(card)),
    el(
      "small",
      "",
      ["Link card", card.source, card.title, card.description].filter(Boolean).join(" · "),
    ),
  );
  if (card.sharedExpiresAt)
    preview.append(el("small", "", `Expiry · ${new Date(card.sharedExpiresAt).toLocaleString()}`));
  const list = el("div", "stack");
  for (const row of entries) {
    const teamRow = teams.find((t) => t.id === row.teamId);
    const name = teamRow
      ? teamName(teamRow)
      : row.teamId
        ? [who(row), row.teamId].join(" · ")
        : who(row);
    const line = el(
      "div",
      "bar result",
      el(
        "div",
        "grow",
        el("strong", "", name),
        el(
          "small",
          "",
          row.kind === "pending"
            ? "Pending sign-in"
            : row.kind === "team"
              ? "Team"
              : row.email && row.email !== name
                ? row.email
                : row.role,
        ),
      ),
    );
    if (row.kind === "team") {
      const team = teams.find((t) => t.id === row.teamId);
      if (team)
        line.append(button("Members", () => roster(c, team, row, inspect, () => share(c, file))));
    } else
      line.append(
        button(
          "Check",
          async () => {
            box.replaceChildren(el("p", "view-output", `${name} · ${explain(await inspect(row))}`));
            status("");
          },
          "quiet",
        ),
      );
    if (row.kind !== "owner") {
      const options = row.kind === "guest" ? roles.slice(0, 1) : roles;
      const select = field(`${name} role`, [...options, ["remove", "Remove access"]], row.role);
      select.onchange = () =>
        run(async () => {
          const role = select.value;
          select.value = row.role;
          if (role === "remove") {
            const effect =
              row.kind === "team"
                ? "Everyone loses this team grant. Other grants still apply. Check individual members first."
                : explain(await inspect(row));
            return change(`Remove access for ${name}?`, effect, "Remove access", "revoke_access", {
              entryId: row.id,
            });
          }
          return change(
            `Give ${name} ${role} access?`,
            role === "editor"
              ? "Editors can publish and manage sharing."
              : "Other grants can still give editing rights.",
            "Save role",
            "set_access_role",
            { entryId: row.id, role },
          );
        });
      line.append(select);
    }
    list.append(line);
  }
  const input = address("Person to add");
  const target = field(
    "Person or team",
    [
      ["", "Person"],
      ...teams
        .filter(
          (t) =>
            t.mine && (!t.orgId || t.orgId === c.orgId) && !entries.some((e) => e.teamId === t.id),
        )
        .map((t) => [t.id, teamName(t)]),
    ],
    "",
  );
  target.onchange = () => {
    input.hidden = !!target.value;
  };
  const role = field("New role", roles, "viewer");
  const add = button(
    "Add",
    async () => {
      if (!target.value && !input.reportValidity()) {
        status("");
        return;
      }
      const team = teams.find((t) => t.id === target.value);
      const email = input.value.trim();
      if (!team && entries.some((e) => e.email?.toLowerCase() === email.toLowerCase()))
        throw Error("Already listed. Use the role menu.");
      await change(
        `Add ${team ? teamName(team) : email} as ${role.value}?`,
        "This gives access to the whole canvas and its chat view. " +
          (role.value === "editor" ? "Editors can publish and manage sharing. " : "") +
          (team ? "All team members are included." : "An email may be sent."),
        "Grant access",
        "grant_access",
        {
          ...(team ? { teamId: team.id } : { email }),
          role: role.value,
          ...(!team && file ? { file: file.path } : {}),
        },
      );
    },
    "primary",
  );
  const directory = el(
    "details",
    "",
    el("summary", "", "Manage teams"),
    ...teams.map((t) =>
      button(teamName(t), () =>
        roster(
          c,
          t,
          entries.find((e) => e.teamId === t.id),
          inspect,
          () => share(c, file),
        ),
      ),
    ),
  );
  section(
    c,
    "Share",
    controls,
    el(
      "small",
      "",
      file
        ? `Link to ${file.path} · Grants cover the whole canvas.`
        : "Applies to the canvas and its published chat view.",
    ),
    preview,
    el("strong", "", "People and teams"),
    el("div", "bar invite", target, input, role, add),
    box,
    list,
    directory,
    link(
      "All sharing settings",
      `${c.dashboard}/share${file ? `?file=${encodeURIComponent(file.path)}` : ""}`,
    ),
  );
  if (!c.versionId) {
    for (const x of [mode, add]) x.disabled = true;
    status("Publish before sharing.");
  }
}
async function roster(c, t, row, inspect, back) {
  const id = t.id,
    { members, pending } = await read("list_team_members", { id });
  const box = el("div", "stack"),
    list = el("div", "stack");
  function ask(title, action, tool, args) {
    confirm(
      box,
      title,
      "Membership changes affect every canvas shared with this team. Invitations can send email.",
      action,
      async () => {
        await freshCanvas(c);
        const next = await read("list_team_members", { id });
        if (JSON.stringify([members, pending]) !== JSON.stringify([next.members, next.pending]))
          throw Error(changed);
        const result = await read(tool, { id, ...args });
        if (
          !result.ok &&
          !["granted", "pending", "already_added", "already_pending"].includes(result.status)
        )
          throw Error("Unable to verify team update.");
        await roster(c, t, row, inspect, back);
        status(
          [result.status?.replaceAll("_", " ") || "Team updated.", result.emailDelivery?.status]
            .filter(Boolean)
            .join(" · "),
        );
      },
      () => box.replaceChildren(),
    );
  }
  for (const m of [...members, ...pending]) {
    const line = el(
      "div",
      "bar result",
      el("div", "grow", who(m), el("small", "", m.userId ? m.email : "Pending")),
    );
    if (m.userId && row)
      line.append(
        button("Check access", async () => {
          status(explain(await inspect(row, m.userId)));
        }),
      );
    if (t.mine)
      line.append(
        m.userId
          ? button("Remove", () =>
              ask(`Remove ${m.email} from ${teamName(t)}?`, "Remove member", "remove_team_member", {
                userId: m.userId,
              }),
            )
          : button("Cancel invite", () =>
              ask(`Cancel invitation for ${m.email}?`, "Cancel invitation", "cancel_team_invite", {
                inviteId: m.id,
              }),
            ),
      );
    list.append(line);
  }
  const email = address("Team email");
  section(c, teamName(t), button("Back to Share", back), box, list);
  if (t.mine)
    main.append(
      el(
        "div",
        "bar invite",
        email,
        button("Add member", () => {
          if (email.reportValidity())
            ask(`Add ${email.value} to ${teamName(t)}?`, "Add member", "add_team_member", {
              email: email.value.trim(),
            });
        }),
      ),
    );
}
