import qr from "qrcode-generator";
import {
  app,
  button,
  call,
  copy,
  el,
  field,
  link,
  main,
  run,
  section,
  show,
  status,
} from "./app.mjs";
import { annotate } from "./feedback.mjs";
import { audience } from "./review.mjs";

function code(url) {
  const matrix = qr(0, "M");
  matrix.addData(url);
  matrix.make();
  const pixels = matrix.getModuleCount();
  const image = el("canvas", "qr");
  image.width = image.height = (pixels + 8) * 5;
  image.setAttribute("role", "img");
  image.setAttribute("aria-label", "Scan to open the live page");
  const ctx = image.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, image.width, image.height);
  ctx.fillStyle = "black";
  for (let i = 0; i < pixels; i++)
    for (let j = 0; j < pixels; j++)
      if (matrix.isDark(i, j)) ctx.fillRect((j + 4) * 5, (i + 4) * 5, 5, 5);
  return image;
}
function match(d, opts) {
  return (
    d?.view === "viewport" &&
    d.id === opts.id &&
    ["device", "theme", "source", "full"].every((k) => d.options?.[k] === opts.preview[k]) &&
    d.revision &&
    d.width > 0
  );
}
async function capture(id, options) {
  const input = { id, preview: options };
  const response = await call("review_canvas", input);
  if (!match(response.structuredContent, input)) throw Error("Check this preview in the editor.");
  return response;
}
export async function preview(c) {
  const response = await capture(c.id, {
    device: "desktop",
    theme: "light",
    full: false,
    source: c.versionId ? "live" : "draft",
  });
  viewport(response.structuredContent, response._meta);
}
export function viewport(d, meta) {
  const { id, options: o } = d;
  if (!id || !o || !d.checks || !Array.isArray(d.checks.issues) || !d.revision)
    throw Error("Incomplete preview");
  if (!app.getHostCapabilities()?.serverTools) {
    main.append(
      el("h1", "", d.title),
      el("small", "", `${d.options.source} · ${d.width} × ${d.height}`),
      ...d.checks.issues.map((x) => el("p", "", x)),
      link("Open editor", d.editor),
    );
    if (meta?.image?.startsWith("data:image/webp;base64,")) {
      const img = el("img", "asset-img");
      img.src = meta.image;
      img.alt = "Offline preview";
      main.append(img);
    }
    return;
  }
  const c = { id, title: d.title };
  const device = field(
    "Device",
    [
      ["desktop", "Desktop"],
      ["tablet", "Tablet"],
      ["phone", "Phone"],
    ],
    o.device,
  );
  const theme = field(
    "Appearance",
    [
      ["light", "Light"],
      ["dark", "Dark"],
    ],
    o.theme,
  );
  const source = field(
    "Source",
    [["draft", "Draft"], ...(d.versionId ? [["live", "Live"]] : [])],
    o.source,
  );
  const refresh = async (args = {}) => {
    const next = await capture(id, {
      ...o,
      device: device.value,
      theme: theme.value,
      source: source.value,
      ...args,
    });
    viewport(next.structuredContent, next._meta);
  };
  for (const select of [source, device, theme])
    select.onchange = () =>
      run(async () => {
        try {
          await refresh();
        } catch (e) {
          source.value = o.source;
          device.value = o.device;
          theme.value = o.theme;
          throw e;
        }
      });
  section(
    c,
    "Preview",
    el(
      "div",
      "bar",
      source,
      device,
      theme,
      button(
        o.full ? "First screen" : "Full page",
        () => refresh({ full: !o.full }),
        "preview-size",
      ),
    ),
  );
  const label = [
    o.source === "draft" ? "Private draft" : `Live v${d.version}`,
    `${d.width} × ${d.height}`,
    o.theme,
  ].join(" · ");
  main.append(el("small", "", label));
  const image = meta?.image;
  if (image?.startsWith("data:image/webp;base64,")) {
    const stage = el("div", "proof");
    const img = el("img", "");
    img.alt = label;
    img.src = image;
    stage.append(el("div", "image-frame", img));
    if (o.device === "phone") stage.classList.add("narrow");
    main.append(stage);
    annotate(d, img);
    if (d.versionId && o.source === "draft")
      main.append(
        button(
          "Compare with live",
          async () => {
            const live = await capture(id, { ...o, source: "live" });
            if (
              live.structuredContent.versionId !== d.versionId ||
              live.structuredContent.revision !== d.revision ||
              !live._meta?.image?.startsWith("data:image/webp;base64,")
            )
              throw Error("Refresh the draft and live previews.");
            const old = el("img", "");
            old.alt = "Live";
            old.src = live._meta.image;
            const pair = el(
              "div",
              "split",
              el("div", "stack", "Live", old),
              el("div", "stack", "Draft", img),
            );
            stage.replaceWith(pair);
            main.querySelector(".annotation")?.remove();
            main.querySelector(".compare-action")?.remove();
            status("");
          },
          "compare-action",
        ),
      );
  } else
    main.append(
      el("p", "", d.reason || "Image unavailable. Open the editor to verify this layout."),
    );
  const alerts = [...d.checks.issues];
  if (d.scriptErrors) alerts.push("A script failed in the offline preview. Check the live page.");
  if (d.overflow) alerts.push("The page is wider than this screen.");
  if (d.truncated) alerts.push("Capture stops at 4,096 pixels.");
  if (d.omitted) alerts.push(`${d.omitted} requests unavailable in the offline preview.`);
  const checks = el(
    "details",
    "",
    el(
      "summary",
      "",
      `Readiness · ${alerts.length ? `${alerts.length} to check` : "Review results"}`,
    ),
    el(
      "p",
      "",
      `${d.checks.inspected} of ${d.checks.total} HTML and CSS files scanned. Only local references are checked.`,
    ),
    ...alerts.map((x) => el("p", "", x)),
  );
  checks.open = alerts.length > 0;
  main.append(
    checks,
    el(
      "small",
      "",
      `${audience(d.audience)} · Offline preview. Remote resources and backend data are unavailable.`,
    ),
  );
  if (d.url) {
    const qrBlock = el(
      "details",
      "",
      el("summary", "", "Open live on your phone"),
      code(d.url),
      el("small", "", "Scans open the published version with its existing access rules."),
      copy("Copy live URL", d.url),
    );
    main.append(qrBlock);
  }
  main.append(
    el(
      "div",
      "bar",
      button("Review draft", async () => {
        const result = await call("review_canvas", { id });
        if (o.source === "draft" && result.structuredContent.revision !== d.revision)
          throw Error("The draft changed. Refresh Preview before reviewing.");
        show(result);
      }),
      link("Open editor", d.editor),
    ),
  );
}
