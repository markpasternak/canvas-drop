import { App } from "@modelcontextprotocol/ext-apps";
import { assets } from "./assets.mjs";
import { renderData } from "./data.mjs";
import { preview, viewport } from "./preview.mjs";
import { review } from "./review.mjs";
import { share } from "./share.mjs";
import { versions } from "./versions.mjs";
import { renderView } from "./views.mjs";
import { usage, workspace } from "./workspace.mjs";

export const app = new App({ name: "Canvas Drop", version: "1.0.0" }, {});
export const main = document.querySelector("main");
export const status = (message = "") => {
  document.querySelector("#status").textContent = message;
};
export function el(tag, cls, ...children) {
  const e = document.createElement(tag);
  e.className = cls;
  e.append(...children);
  return e;
}
export function field(label, choices, value) {
  const input = el("select", "");
  input.setAttribute("aria-label", label);
  for (const [key, text] of choices) input.add(new Option(text, key, false, key === value));
  return input;
}
export function copy(label, value) {
  return button(label, async () => {
    try {
      await navigator.clipboard.writeText(value);
      status("Copied to clipboard.");
    } catch {
      status(value);
      getSelection()?.selectAllChildren(document.getElementById("status"));
    }
  });
}
export function section(c, title, ...children) {
  const nav = el(
    "nav",
    "bar crumbs",
    button("Canvases", choose({})),
    button(c.title, choose({ id: c.id })),
  );
  nav.setAttribute("aria-label", "Workspace");
  main.replaceChildren(nav, el("h1", "", title), ...children);
  status("");
}
export async function freshCanvas(c) {
  const { structuredContent: data } = await call("choose_canvas", { id: c.id });
  const next = data.canvases[0];
  if (
    !next?.manage ||
    next.versionId !== c.versionId ||
    next.role !== c.role ||
    next.access !== c.access
  )
    throw Error("Access or publication changed. Reopen this canvas.");
  return next;
}
const panels = {
  usage: ["Usage", usage],
  workspace: ["Resume work", workspace],
  versions: ["Versions", versions],
  preview: ["Preview", preview],
  assets: ["Assets", assets],
  share: ["Share", share],
};
export async function openPanel(c, key, file) {
  if (!Object.hasOwn(panels, key) || !c.manage) throw Error(incomplete);
  await panels[key][1](await freshCanvas(c), file);
}
let busy = false;
export async function run(action) {
  if (busy) return;
  busy = true;
  main.setAttribute("aria-busy", "true");
  status("Checking…");
  try {
    await action();
  } catch (err) {
    status(err.message || "Try opening this view again.");
  } finally {
    busy = false;
    main.removeAttribute("aria-busy");
  }
}
export function button(label, action, cls = "") {
  const b = el("button", cls, label);
  b.type = "button";
  b.onclick = () => run(action);
  return b;
}
export function link(label, url) {
  if (!app.getHostCapabilities()?.openLinks) return el("small", "reference", url);
  return button(label, async () => {
    if (!/^https?:$/.test(new URL(url).protocol)) throw Error("Invalid link");
    if ((await app.openLink({ url })).isError) throw Error("Link blocked by host");
    status("");
  });
}
const incomplete = "Incomplete result. Reopen this view in chat.";
// Some bridges forward only the JSON text copy of a tool result. Read the
// entire block as data, never a fragment from prose, an error or tool input.
function dataOf(r) {
  if (r.isError) throw Error(r.content?.[0]?.text || "Request failed. Reopen this view.");
  if (r.structuredContent != null) return r.structuredContent;
  const [block] = r.content ?? [];
  if (r.content?.length === 1 && block?.type === "text") {
    try {
      const value = JSON.parse(block.text);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch {
      // Only a complete response can be used to continue.
    }
  }
  throw Error(incomplete);
}
export async function call(name, args) {
  if (!app.getHostCapabilities()?.serverTools)
    throw Error("Ask for this detail in chat. This host does not support in-view actions.");
  const r = await app.callServerTool({ name, arguments: args });
  const data = dataOf(r);
  if (
    name === "review_canvas" &&
    (data.view !== (args.verifyPreview ? "verified" : args.preview ? "viewport" : "review") ||
      data.id !== args.id ||
      data.path !== args.path ||
      data.uploadId !== args.uploadId)
  )
    throw Error(incomplete);
  if (
    name === "choose_canvas" &&
    (data.view !== "choose" ||
      !Array.isArray(data.canvases) ||
      (args.id && (data.canvases.length !== 1 || data.canvases[0]?.id !== args.id)))
  )
    throw Error(incomplete);
  return { ...r, structuredContent: data };
}
export async function context(data, ref) {
  if (app.getHostCapabilities()?.updateModelContext?.text) {
    try {
      const r = await app.updateModelContext({
        content: [{ type: "text", text: JSON.stringify({ canvasDropSelection: data }) }],
      });
      if (!r?.isError) {
        status("Selected for your next message.");
        return true;
      }
    } catch {}
  }
  status(`Include this reference in your reply — ${ref}`);
}
const choose = (args) => async () => show(await call("choose_canvas", args));
function nav(total, offset, args) {
  const row = el("div", "bar");
  if (offset > 0)
    row.append(button("Previous", choose({ ...args, offset: Math.max(0, offset - 8) })));
  if (total > 8)
    row.append(el("small", "", `${String(offset + 1)}–${Math.min(offset + 8, total)} of ${total}`));
  if (offset + 8 < total) row.append(button("Next", choose({ ...args, offset: offset + 8 })));
  return row;
}
function cover(c, src) {
  if (src?.startsWith("data:image/webp;base64,")) {
    const img = el("img", "cover");
    img.alt = "";
    img.src = src;
    return img;
  }
  const mark = el("span", "cover", c.title.slice(0, 2).toUpperCase());
  mark.style.setProperty(
    "--hue",
    String([...c.slug].reduce((n, s) => ((n * 7) % 360) + s.charCodeAt(0), 0) % 360),
  );
  return mark;
}
async function select(c, intent, file) {
  const r = await call("choose_canvas", { id: c.id, intent, path: file?.path });
  const data = r.structuredContent;
  const fresh = data.canvases[0];
  const current = data.files?.[0];
  if (
    c.versionId !== fresh.versionId ||
    fresh.role !== c.role ||
    fresh.access !== c.access ||
    c.id !== fresh.id ||
    file?.path !== current?.path ||
    file?.hash !== current?.hash
  ) {
    show({ ...r, structuredContent: { ...data, exact: false } });
    throw Error("Version or access changed. Check this selection again.");
  }
  if (fresh.manage && Object.hasOwn(panels, intent)) return panels[intent][1](fresh, current);
  return selected(fresh, intent, current);
}
async function selected(fresh, intent, current) {
  const info = el("div", "bar", el("strong", "grow", current?.path || fresh.title));
  if (fresh.manage && !current)
    info.append(button("Files", choose({ id: fresh.id, files: true, intent })));
  if (fresh.url || current) info.append(link("Open", current?.url || fresh.url));
  if (!fresh.url && fresh.editor) info.append(link("Open editor", fresh.editor));
  if (fresh.manage)
    info.append(
      button("Review", async () =>
        show(await call("review_canvas", { id: fresh.id, path: current?.path })),
      ),
    );
  info.append(button("Change", choose({ intent })));
  main.replaceChildren(
    info,
    el("small", "", `${fresh.workspace} · ${fresh.role} · /${fresh.slug}`),
  );
  const actions = el("nav", "bar actions");
  actions.setAttribute("aria-label", "Canvas actions");
  if (fresh.manage) {
    for (const [key, [label]] of Object.entries(panels))
      actions.append(button(label, () => openPanel(fresh, key, current)));
    if (fresh.fallback) actions.append(link("Open dashboard", fresh.fallback));
  }
  if (current?.url || fresh.url) actions.append(copy("Copy link", current?.url || fresh.url));
  main.append(actions);
  await context(
    { id: fresh.id, versionId: fresh.versionId, intent, path: current?.path, hash: current?.hash },
    current?.url || fresh.url || fresh.editor || fresh.id,
  );
}
function picker(data, meta) {
  const { canvases, files, offset } = data;
  const projectOnly = ["workspace", "usage", "versions", "preview"].includes(data.intent);
  const intent = projectOnly && files ? "inspect" : data.intent;
  const c = canvases[0];
  if (!app.getHostCapabilities()?.serverTools) {
    main.append(el("h1", "", "Include a reference in your reply"));
    for (const row of files ?? canvases)
      main.append(
        el(
          "div",
          "",
          el("strong", "", row.path ?? row.title),
          el(
            "small",
            "",
            row.path
              ? c?.fallback && intent !== "inspect" && data.exact
                ? c.fallback
                : row.url
              : (row.fallback ?? row.url ?? row.editor ?? row.id),
          ),
        ),
      );
    return;
  }
  if (intent === "assets" && c?.manage && files && !data.exact && canvases.length === 1) {
    assets(c, null, { d: data, media: meta?.samples || {} }).catch((e) => status(e.message));
    return;
  }
  if ((data.exact ?? meta?.exact) && c && canvases.length === 1) {
    if (c.manage && Object.hasOwn(panels, intent)) {
      panels[intent][1](c, files?.[0]).catch((e) => {
        status(e.message);
        if (c.fallback) main.append(link("Open dashboard", c.fallback));
      });
      return;
    }
    selected(c, intent, files?.[0]);
    return;
  }
  const bar = el(
    "div",
    "bar",
    el(
      "h1",
      "grow",
      files
        ? c.title
        : canvases.length === 1 && data.total === 1
          ? "Canvas details"
          : "Choose a canvas",
    ),
  );
  if (!files) {
    if (intent === "workspace")
      bar.replaceChildren(el("h1", "grow", "Resume work"), button("All canvases", choose({})));
    else bar.append(button("Resume work", choose({ intent: "workspace" })));
  }
  if (files && c?.manage) bar.append(button("Project", choose({ id: c.id, intent })));
  main.append(bar);
  if (files) {
    bar.append(button("Canvases", choose({ intent })));
    main.append(el("small", "", data.version ? `Live · v${data.version}` : "No live version"));
    for (const f of files)
      main.append(
        button(
          el("span", "grow", f.path, el("small", "", `${f.mime} · ${f.size.toLocaleString()} B`)),
          () => select(c, intent, f),
          "item",
        ),
      );
    main.append(
      nav(data.fileTotal, offset, { intent, files: true, id: c.id, filter: data.filter }),
    );
    if (c.editor) main.append(link("Open editor", c.editor));
    return;
  }
  const { q, pinned } = data.query ?? meta?.query ?? {};
  const query = { q, pinned };
  const search = el("form", "bar");
  const field = el("input", "grow");
  field.type = "search";
  field.placeholder = "Search canvases";
  field.setAttribute("aria-label", field.placeholder);
  field.value = query.q ?? "";
  field.maxLength = 512;
  search.onsubmit = (e) => {
    e.preventDefault();
    run(choose({ q: field.value, intent }));
  };
  const submit = el("button", "", "Search");
  submit.type = "button";
  submit.onclick = () => run(choose({ q: field.value, intent }));
  field.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit.click();
    }
  };
  search.append(
    field,
    submit,
    button(query.pinned ? "All" : "Pinned", choose({ pinned: !query.pinned, intent })),
  );
  main.append(search);
  if (!canvases.length)
    main.append(
      el(
        "p",
        "",
        query.pinned
          ? "No pinned canvases. Select All to browse."
          : "No matches. Try a title, slug or tag.",
      ),
    );
  for (const item of canvases) {
    const details = el(
      "span",
      "grow",
      el("strong", "", item.title),
      el("small", "", [item.workspace, item.role, item.access].filter(Boolean).join(" · ")),
      el("small", "", `/${item.slug} · ${new Date(item.updatedAt).toLocaleDateString()}`),
    );
    if (intent === "workspace" && item.manage) {
      const p = item.progress;
      details.prepend(el("small", "", item.pinned ? "Pinned" : ""));
      details.append(
        el(
          "small",
          p?.changed ? "pending" : "",
          p === null
            ? "No draft"
            : !p
              ? "Open to check changes"
              : (p.stale ? "Live changed · " : "") +
                (p.changed
                  ? `${p.changed} changed · ${new Date(p.updatedAt).toLocaleDateString()}`
                  : "No file changes"),
        ),
      );
    }
    const pick = button(
      cover(item, meta?.covers?.[item.id]),
      () => select(item, intent),
      "item grow",
    );
    pick.append(details);
    const row = el("div", "bar result", pick);
    if (item.manage)
      row.append(
        button(
          "Files",
          choose({ intent: projectOnly ? "inspect" : intent, id: item.id, files: true }),
        ),
      );
    else if (item.url) row.append(link("Open", item.url));
    main.append(row);
  }
  main.append(nav(data.total, offset, { ...query, intent }));
}
export function show(result) {
  main.replaceChildren();
  status("");
  try {
    const data = dataOf(result);
    if (["calculator", "report"].includes(data.view)) renderView(data);
    else if (["table", "dashboard", "comparison", "scenario", "gallery"].includes(data.view))
      renderData(data, result._meta);
    else if (data.view === "viewport") viewport(data, result._meta);
    else if (data.view === "review") review(data, result._meta);
    else if (data.view === "choose") picker(data, result._meta);
    else throw Error(incomplete);
    return true;
  } catch {
    main.replaceChildren();
  }
  status(result.isError ? result.content?.[0]?.text || "Reopen this view in chat." : incomplete);
  return false;
}
function theme({ theme }) {
  if (theme) document.documentElement.dataset.theme = theme;
}
app.onhostcontextchanged = theme;
app.ontoolresult = show;
app
  .connect()
  .then(() => theme(app.getHostContext() ?? {}))
  .catch(() => status("Open this view in an MCP Apps host."));
