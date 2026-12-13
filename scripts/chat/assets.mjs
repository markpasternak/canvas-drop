import {
  button,
  call,
  context,
  copy,
  el,
  freshCanvas,
  link,
  main,
  section,
  show,
  status,
} from "./app.mjs";
import { share } from "./share.mjs";

function preview(f, src, large) {
  if (src?.startsWith("data:image/webp;base64,")) {
    const img = el("img", "asset-img");
    img.alt = f.path;
    img.src = src;
    return img;
  }
  if (large && /^data:(video|audio)\/[a-z0-9]+;base64,/.test(src)) {
    const player = el(src.startsWith("data:video") ? "video" : "audio", "");
    player.src = src;
    player.controls = true;
    player.preload = "metadata";
    player.onerror = () => status("Open the original file to play this format.");
    const details = el("small", "");
    player.onloadedmetadata = () => {
      if (Number.isFinite(player.duration)) details.textContent = `${player.duration.toFixed(1)} s`;
    };
    return el("div", "stack", player, details);
  }
  return el("div", "asset-kind", (f.mime.split("/")[1] || f.mime).slice(0, 14).toUpperCase());
}
const size = (f) =>
  [
    f.mime,
    f.size > 1048576 ? `${(f.size / 1048576).toFixed(1)} MB` : `${Math.ceil(f.size / 1024)} KB`,
    f.width && f.height ? `${f.width} × ${f.height}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
export async function assets(c, initial, first) {
  const id = c.id,
    picked = new Map();
  let filter = "",
    offset = 0;
  async function fetchFiles(args) {
    const response = await call("choose_canvas", { id, intent: "assets", files: true, ...args });
    const d = response.structuredContent;
    if (!d.canvases[0].manage || d.canvases[0].versionId !== c.versionId || !Array.isArray(d.files))
      throw Error("Files changed. Reopen Assets.");
    return { d, media: response._meta?.samples || {} };
  }
  async function verify(f, metadataOnly = false) {
    const { d, media } = await fetchFiles({
      path: f.path,
      ...(metadataOnly ? { intent: "inspect" } : {}),
    });
    const item = d.files[0];
    if (item?.path !== f.path || item.hash !== f.hash) throw Error("File changed. Reopen Assets.");
    return { item, src: media[item.hash] };
  }
  async function send() {
    const files = [];
    const selected = [...picked.values()];
    for (const entry of selected) {
      const { item } = await verify(entry, true);
      files.push({ path: item.path, hash: item.hash, url: item.url });
    }
    if (!files.length) return;
    await freshCanvas(c);
    if (selected.length !== picked.size || selected.some((f) => picked.get(f.path) !== f))
      throw Error("Selection changed. Choose the files again.");
    await context({ id, versionId: c.versionId, files }, files.map((f) => f.url).join(" · "));
  }
  async function replace(f) {
    await verify(f, true);
    const { path } = f;
    const begin = (await call("transfer_file", { id, path, action: "begin" })).structuredContent;
    if (begin.path !== path || !begin.url || !begin.reference || begin.state !== "waiting")
      throw Error("Reopen Assets and verify the upload.");
    section(
      c,
      `Replace ${path}`,
      el(
        "p",
        "",
        "Sign in to select the replacement. Review it before saving. The live link stays unchanged.",
      ),
      link("Choose file", begin.url),
      button(
        "Check upload",
        async () => {
          const next = (
            await call("transfer_file", { id, reference: begin.reference, action: "status" })
          ).structuredContent;
          if (next.reference !== begin.reference || next.path !== path)
            throw Error("Verify the replacement in the editor.");
          if (next.state === "saved" || (next.state === "ready" && next.uploadId)) {
            const review = await call("review_canvas", {
              id,
              path,
              ...(next.state === "ready" ? { uploadId: next.uploadId } : {}),
            });
            const transferred = next.files?.[0];
            if (
              next.files?.length !== 1 ||
              transferred?.path !== path ||
              !transferred.hash ||
              transferred.hash !== review.structuredContent.comparison?.after?.hash
            )
              throw Error("File changed after upload. Check the draft in the editor.");
            show(review);
          } else status(next.next || "Check the upload page.");
        },
        "primary",
      ),
      button("Cancel upload", async () => {
        const cancelled = (
          await call("transfer_file", { id, reference: begin.reference, action: "cancel" })
        ).structuredContent;
        await grid();
        status(
          cancelled.state === "cancelled"
            ? "Upload cancelled."
            : "Check the draft before starting another upload.",
        );
      }),
    );
  }
  async function detail(f) {
    const { item, src } = await verify(f);
    const url = new URL(item.url);
    url.searchParams.set("download", "1");
    section(
      c,
      item.path,
      button("Back to assets", grid, "quiet"),
      preview(item, src, true),
      el("small", "", size(item)),
      el(
        "div",
        "bar",
        link("Open original", item.url),
        copy("Copy URL", item.url),
        link("Download", url.href),
      ),
      el(
        "div",
        "bar",
        button("Replace file", () => replace(item), "primary"),
        button("Share", () => share(c, item)),
        button("Review", async () => show(await call("review_canvas", { id, path: item.path }))),
      ),
    );
    if (!src)
      main.append(el("small", "", "Open the original for full playback or document viewing."));
  }
  async function grid(start = offset, term = filter, existing) {
    const { d, media } = existing ?? (await fetchFiles({ offset: start, filter: term }));
    offset = d.offset;
    filter = d.filter ?? term;
    const search = el("input", "grow");
    search.type = "search";
    search.value = filter;
    search.maxLength = 120;
    search.placeholder = "Find a live file";
    search.setAttribute("aria-label", search.placeholder);
    const find = button("Find", async () => {
      await grid(0, search.value.trim());
    });
    search.onkeydown = (e) => {
      if (e.key === "Enter") find.click();
    };
    const sendButton = button("Use selection", send, "primary");
    const count = el("span", "grow");
    function update() {
      sendButton.disabled = !picked.size;
      count.textContent = `${picked.size} selected`;
    }
    update();
    const cards = el("div", "asset-grid");
    for (const f of d.files) {
      const toggle = el("input", "pick");
      toggle.type = "checkbox";
      toggle.checked = picked.has(f.path);
      toggle.setAttribute("aria-label", `Select ${f.path}`);
      toggle.onchange = () => {
        if (toggle.checked && picked.size >= 12) {
          toggle.checked = false;
          status("Choose up to 12 files.");
          return;
        }
        if (toggle.checked) picked.set(f.path, f);
        else picked.delete(f.path);
        update();
      };
      cards.append(
        el(
          "div",
          "asset",
          button(
            el(
              "div",
              "stack",
              preview(f, media[f.hash]),
              el("strong", "", f.path),
              el("small", "", size(f)),
            ),
            () => detail(f),
          ),
          toggle,
        ),
      );
    }
    const pages = el("div", "bar");
    if (offset)
      pages.append(
        button("Previous", () => {
          return grid(Math.max(0, offset - 8));
        }),
      );
    if (offset + d.files.length < d.fileTotal)
      pages.append(
        button("Next", () => {
          return grid(offset + 8);
        }),
      );
    section(
      c,
      "Assets",
      el("div", "bar", search, find),
      el(
        "small",
        "",
        `${d.fileTotal} live ${d.fileTotal === 1 ? "file" : "files"}${d.version ? ` · v${d.version}` : ""}`,
      ),
      cards,
      pages,
      el(
        "div",
        "bar decision",
        count,
        button("Clear", () => {
          picked.clear();
          return grid();
        }),
        sendButton,
      ),
    );
    if (!d.fileTotal)
      main.append(
        el("p", "", filter ? "No matching files." : "Publish a draft to see live files here."),
      );
  }
  if (initial) await detail(initial);
  else await grid(0, "", first);
}
