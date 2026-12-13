import { app, button, call, context, copy, el, main, status } from "./app.mjs";

// Normalize against the actual image, never the outer chat iframe.
export function annotate(d, img) {
  const opener = button("Point to a change", async () => {
    if (!img.complete || !img.naturalWidth) throw Error("Wait for the preview to load.");
    opener.remove();
    const settings = [...main.querySelectorAll("select,.preview-size")];
    for (const s of settings) s.disabled = true;
    const compare = main.querySelector(".compare-action");
    if (compare) compare.hidden = true;
    const surface = img.parentElement;
    surface.classList.add("marking");
    const band = el("div", "region");
    band.setAttribute("aria-hidden", "true");
    surface.append(band);
    const fields = [];
    const note = el("textarea", "");
    note.rows = 2;
    note.maxLength = 500;
    note.placeholder = "Describe the change here";
    note.setAttribute("aria-label", "Feedback");
    const values = el("div", "region-inputs");
    const summary = el("small", "");
    const rect = () => fields.map((f) => Number(f.value));
    const output = el("div", "stack");
    function draw() {
      output.replaceChildren();
      const [x, y, w, h] = rect();
      const valid =
        fields.every((f) => f.value && f.checkValidity()) && x + w <= 100 && y + h <= 100;
      band.hidden = !valid;
      summary.textContent = valid
        ? `Selected area · ${[Math.round((x * d.width) / 100), Math.round((y * d.height) / 100)].join(", ")} px · ${[Math.round((w * d.width) / 100), Math.round((h * d.height) / 100)].join(" × ")} px`
        : "Keep the selection inside the image. Values are percentages.";
      if (valid)
        Object.assign(band.style, { left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%` });
      return valid;
    }
    for (const [label, start] of [
      ["Left", 15],
      ["Top", 15],
      ["Width", 35],
      ["Height", 20],
    ]) {
      const f = el("input", "");
      f.type = "number";
      f.min = fields.length < 2 ? 0 : 1;
      f.max = 100;
      f.step = 1;
      f.value = start;
      f.oninput = draw;
      fields.push(f);
      values.append(el("label", "view-field", `${label} %`, f));
    }
    draw();
    function point(e) {
      const b = img.getBoundingClientRect();
      return [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height].map((n) =>
        Math.max(0, Math.min(100, Math.round(n * 100))),
      );
    }
    let start;
    function move(e) {
      if (!surface.classList.contains("marking") || !start || start.id !== e.pointerId) return;
      const [x, y] = point(e);
      const w = Math.abs(x - start.x),
        h = Math.abs(y - start.y);
      const click = w < 2 && h < 2;
      const coords = click
        ? [Math.max(0, Math.min(90, x - 5)), Math.max(0, Math.min(94, y - 3)), 10, 6]
        : [Math.min(start.x, x, 99), Math.min(start.y, y, 99), Math.max(w, 1), Math.max(h, 1)];
      for (let i = 0; i < 4; i++) fields[i].value = coords[i];
      draw();
    }
    img.draggable = false;
    img.onpointerdown = (e) => {
      if (!surface.classList.contains("marking") || !e.isPrimary || e.button !== 0) return;
      const [x, y] = point(e);
      start = { x, y, id: e.pointerId };
      img.setPointerCapture(e.pointerId);
      move(e);
    };
    img.onpointermove = move;
    img.onpointerup = (e) => {
      move(e);
      start = null;
    };
    img.onpointercancel = () => {
      start = null;
    };
    note.oninput = () => output.replaceChildren();
    const pan = button("Scroll image", () => {
      start = null;
      pan.textContent = surface.classList.toggle("marking") ? "Scroll image" : "Mark image";
      status("");
    });
    function end() {
      for (const s of settings) s.disabled = false;
      img.onpointerdown = img.onpointermove = img.onpointerup = img.onpointercancel = null;
      band.remove();
      surface.classList.remove("marking");
      if (compare) compare.hidden = false;
      controls.replaceWith(opener);
      status("");
      opener.focus();
    }
    const cancel = button("Cancel", end);
    const submit = button(
      "Use in chat",
      async () => {
        if (!draw() || !note.value.trim()) throw Error("Select an area and describe the change.");
        const selection = {
          id: d.id,
          versionId: d.versionId,
          revision: d.revision,
          preview: d.options,
          width: d.width,
          height: d.height,
          regionPercent: rect(),
          order: "left,top,width,height",
          note: note.value.trim(),
        };
        const result = await call("review_canvas", { id: d.id, verifyPreview: d.revision });
        const check = result.structuredContent;
        if (
          check.view !== "verified" ||
          check.revision !== d.revision ||
          check.versionId !== d.versionId ||
          !controls.isConnected ||
          JSON.stringify(rect()) !== JSON.stringify(selection.regionPercent) ||
          note.value.trim() !== selection.note
        )
          throw Error("Selection or project changed. Refresh Preview.");
        const ref = JSON.stringify(selection);
        const lock = (on) => {
          for (const input of [...fields, note]) input.disabled = on;
          surface.classList.toggle("marking", !on);
          pan.textContent = "Scroll image";
          pan.hidden = cancel.hidden = submit.hidden = on;
          start = null;
        };
        lock(true);
        const handed = await context(selection, ref);
        if (!controls.isConnected) return;
        const revise = button("Revise feedback", async () => {
          if (handed) {
            try {
              const response = await app.updateModelContext({ content: [] });
              if (response?.isError) throw Error();
            } catch {
              throw Error(
                "Could not clear the selection. It may still be attached to your next message.",
              );
            }
          }
          lock(false);
          output.replaceChildren();
          status("Review the selection and choose Use in chat again.");
          note.focus();
        });
        output.replaceChildren(
          el(
            "div",
            "bar",
            revise,
            button("Done", () => {
              end();
              if (handed) status("Selected for your next message.");
            }),
            copy("Copy feedback", ref),
          ),
          el("small", "", "No files changed. Ask the assistant to prepare a draft."),
        );
      },
      "primary",
    );
    const controls = el(
      "div",
      "stack",
      el("small", "", "Click or drag on the image, or enter percentages from the top left."),
      values,
      summary,
      note,
      el("div", "bar", pan, cancel, submit),
      output,
    );
    openerSlot.replaceChildren(controls);
    fields[0].focus({ preventScroll: true });
    status("");
  });
  const openerSlot = el("div", "annotation", opener);
  main.append(openerSlot);
}
