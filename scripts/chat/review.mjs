import { app, button, call, context, el, link, main, show, status } from "./app.mjs";
import { share } from "./share.mjs";

const inspect = (input) => async () => show(await call("review_canvas", input));
const digest = (hash) => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash);
const size = (s) =>
  s
    ? [
        `${(s.size / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KB`,
        s.width && s.height ? `${s.width} × ${s.height}` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "Absent";
export function audience(a) {
  const name =
    {
      restricted: "Restricted",
      whole_org: "Whole organization",
      public_link: a.publicLink ? "Public link" : "Public link paused",
    }[a.access] ?? a.access;
  return [
    name,
    a.people ? `${a.people} direct grants` : "",
    a.teams ? `${a.teams} teams` : "",
    a.password ? "Password protected" : "",
    a.expiresAt ? `Expires ${new Date(a.expiresAt).toLocaleString()}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function comparison(c, previews) {
  const { before, after, table, lines, truncated } = c;
  const note = el("small", "", `Live · ${size(before)}   →   Proposed · ${size(after)}`);
  main.append(note);
  const images = el("div", "images");
  for (const [which, title] of [
    ["before", "Live"],
    ["after", "Proposed"],
  ]) {
    const src = previews?.[which];
    const side = which === "before" ? before : after;
    if (!src) {
      if (side && /^(image|video|audio)\//.test(side.mime))
        main.append(
          el(
            "small",
            "",
            `${title} preview unavailable. Check the original file before publishing.`,
          ),
        );
      continue;
    }
    if (src.startsWith("data:image/webp;base64,")) {
      const image = el("img", which);
      image.alt = title;
      image.onerror = () => {
        image.replaceWith(el("p", "", `${title} image could not load.`));
        images.classList.remove("compare");
      };
      image.src = src;
      images.append(image);
    } else if (/^data:(video|audio)\/[a-z0-9]+;base64,/.test(src)) {
      const media = el(src.startsWith("data:video") ? "video" : "audio", "");
      media.controls = true;
      media.preload = "metadata";
      media.src = src;
      const label = el("small", "", title);
      media.onerror = () => {
        label.textContent = `${title} preview could not load.`;
      };
      media.onloadedmetadata = () => {
        if (Number.isFinite(media.duration))
          label.textContent = `${title} · ${media.duration.toFixed(1)} s`;
      };
      main.append(label, media);
    }
  }
  if (images.childElementCount) {
    main.append(
      el(
        "small",
        "",
        images.childElementCount === 2
          ? "Proposed on the left · Live on the right"
          : images.firstChild.alt,
      ),
      images,
    );
    if (images.childElementCount === 2) {
      images.classList.add("compare");
      const slider = el("input", "slider");
      slider.type = "range";
      slider.setAttribute("aria-label", "Reveal proposed image");
      slider.oninput = () => images.style.setProperty("--split", `${slider.value}%`);
      main.append(slider);
    }
  }
  if (table) {
    const rows = (t) => t.rows + (t.clipped ? "+" : "");
    main.append(
      el("strong", "", `${rows(table.before)} → ${rows(table.after)} rows`),
      el(
        "small",
        "",
        `Changed columns${table.before.clipped || table.after.clipped ? " in sample" : ""} · ${table.changed.join(", ") || "None"}`,
      ),
    );
    const grid = el("table", "");
    for (const [index, row] of table.after.sample.entries())
      grid.append(el("tr", "", ...row.map((value) => el(index ? "td" : "th", "", value))));
    main.append(el("div", "scroll", grid));
  }
  if (lines?.length) {
    const diff = el("pre", "diff");
    for (const line of lines)
      diff.append(
        el(
          "div",
          line.symbol === "+" ? "added" : "removed",
          `${line.symbol} ${line.number}  ${line.value}`,
        ),
      );
    main.append(diff);
  }
  if (truncated || (!lines && !images.childElementCount && !main.querySelector("video,audio")))
    main.append(el("small", "", "Preview limited. Verify the source before publishing."));
}
function confirmButton(label, args, d) {
  return button(
    label,
    () => {
      const footer = el("div", "bar");
      const back = button("Cancel", () => {
        footer.remove();
        status("");
      });
      const confirm = button(
        "Confirm",
        async () => {
          footer.remove();
          let receipt;
          try {
            receipt = (await call("confirm_publication", args)).structuredContent;
            const ok =
              args.scope === "save"
                ? receipt.view === "saved" && receipt.hash
                : receipt.view === "published" &&
                  receipt.scope === args.scope &&
                  Number.isInteger(receipt.version) &&
                  receipt.version > 0 &&
                  receipt.versionId &&
                  receipt.audience?.access &&
                  Array.isArray(receipt.remaining);
            if (
              !ok ||
              receipt.id !== d.id ||
              receipt.path !== d.path ||
              (d.path && receipt.hash !== d.comparison.after.hash)
            )
              throw Error("Could not verify the result. Check the editor before retrying.");
          } catch (e) {
            main.replaceChildren(
              el("strong", "", "Check the current file and version before trying again."),
              button("Refresh review", inspect({ id: d.id, path: d.path, uploadId: d.uploadId })),
              link("Open editor", d.editor),
            );
            throw e;
          }
          const saved = receipt.view === "saved";
          main.replaceChildren(
            el("h1", "", saved ? "Saved to draft" : `Published v${receipt.version}`),
            el("strong", "", receipt.path || d.title),
          );
          if (!saved) {
            main.append(
              el("p", "", audience(receipt.audience)),
              ...[...(receipt.url ? [receipt.url] : (receipt.links ?? []))].map((url) =>
                el("small", "reference", url),
              ),
            );
            if (receipt.url && app.getHostCapabilities()?.openLinks)
              main.append(link("Open", receipt.url));
            main.append(
              button("Share", async () => {
                const selected = (
                  await call("choose_canvas", {
                    id: d.id,
                    ...(receipt.path ? { path: receipt.path } : {}),
                  })
                ).structuredContent;
                const item = selected.canvases[0];
                if (!item.manage || item.versionId !== receipt.versionId)
                  throw Error("Check the latest publication before sharing.");
                await share(item, selected.files?.[0]);
              }),
            );
            if (receipt.remaining?.length)
              main.append(
                el(
                  "p",
                  "",
                  `Draft still based on the earlier version. Unpublished changes — ${receipt.remaining.join(", ")}`,
                ),
              );
          }
          main.append(button("Review draft", inspect({ id: d.id })));
          await context(
            {
              id: d.id,
              path: receipt.path,
              versionId: receipt.versionId,
              hash: receipt.hash,
              result: receipt.view,
            },
            receipt.url ?? d.editor,
          );
        },
        "primary",
      );
      main.querySelector(".decision")?.remove();
      footer.classList.add("decision");
      footer.append(
        el(
          "strong",
          "grow",
          `${label}? ${d.title} · ${d.destination ?? d.slug} · ${args.scope === "save" ? "Live stays unchanged." : audience(d.audience)}`,
        ),
        back,
        confirm,
      );
      main.append(footer);
      confirm.focus();
      status("");
    },
    args.scope === "save" ? "" : "primary",
  );
}
function history(d) {
  return button("Restore a version", async () => {
    const r = await call("list_versions", { id: d.id });
    const versions = r.structuredContent.versions.filter((v) => v.status === "ready");
    const list = el("div", "stack", el("strong", "", `Restore ${d.path} to the draft`));
    for (const v of versions.slice(0, 20)) {
      list.append(
        button(`Restore from v${v.number}${v.current ? " (live)" : ""}`, async () => {
          const restored = await call("restore_draft_file", {
            id: d.id,
            version: v.number,
            versionId: v.id,
            path: d.path,
            expectedHash: d.comparison.after?.hash ?? "none",
          });
          const hash = restored.structuredContent.files?.find((f) => f.path === d.path)?.hash;
          if (!digest(hash)) throw Error("Check the draft in the editor before retrying.");
          const refreshed = await call("review_canvas", { id: d.id, path: d.path });
          if (refreshed.structuredContent.comparison?.after?.hash !== hash || !show(refreshed))
            throw Error("The draft changed. Check the editor before retrying.");
          status("Restored to draft only.");
        }),
      );
    }
    list.append(button("Cancel", inspect({ id: d.id, path: d.path })));
    main.replaceChildren(list);
    status("");
  });
}
export function review(d, meta) {
  const canCall = !!app.getHostCapabilities()?.serverTools;
  const { actions, path, id } = d;
  if (!id || !d.audience?.access || !Array.isArray(d.changes)) throw Error("Incomplete review");
  for (const [scope, choice] of Object.entries(actions)) {
    if (
      d.conflict ||
      !["draft", "save", "file"].includes(scope) ||
      (scope === "draft" ? !d.changes.length : !digest(d.comparison?.after?.hash)) ||
      !digest(choice.stamp) ||
      !Number.isInteger(choice.expiresAt) ||
      choice.scope !== scope ||
      choice.id !== id ||
      choice.path !== path ||
      choice.uploadId !== d.uploadId ||
      (scope === "draft") !== !path
    )
      throw Error("Mismatched review");
  }
  main.append(
    el(
      "div",
      "bar",
      el("h1", "grow", path || d.title),
      el("small", "", d.version ? `Live v${d.version}` : "First publication"),
    ),
    el(
      "small",
      "reference",
      [path ? d.title : null, d.destination ?? `/${d.slug}`].filter(Boolean).join(" · "),
    ),
    el("p", "audience", audience(d.audience)),
  );
  if (d.rootless)
    main.append(el("strong", "", "This release has no home page. Share a file link."));
  if (d.comparison) comparison(d.comparison, meta?.previews);
  if (d.stale)
    main.append(
      el("strong", "", "The draft started from an older version. Check changes against live."),
    );
  if (d.writer) main.append(el("small", "", `Draft last edited by ${d.writer}`));
  const other = d.changes.filter((x) => x.path !== path);
  if (other.length) {
    const group = el(
      "details",
      "",
      el(
        "summary",
        "",
        path
          ? `${other.length} other draft changes stay private`
          : `${other.length} changes in this draft`,
      ),
    );
    group.open = !path;
    for (const change of other)
      group.append(
        canCall
          ? button(`${change.kind} · ${change.path}`, inspect({ id, path: change.path }), "item")
          : el("div", "", change.path),
      );
    main.append(group);
  }
  if (d.conflict) main.append(el("strong", "", d.next));
  if (!path && !d.changes.length) main.append(el("p", "", "No unpublished changes."));
  if (canCall) {
    const controls = el("div", "bar");
    if (actions.save) controls.append(confirmButton("Save to draft", actions.save, d));
    if (actions.file) controls.append(confirmButton("Publish this file", actions.file, d));
    if (actions.draft) controls.append(confirmButton("Publish entire draft", actions.draft, d));
    if (path) controls.append(button("Review draft", inspect({ id })));
    if (path && !d.uploadId && d.version) controls.append(history(d));
    controls.append(button("Refresh", inspect({ id, path, uploadId: d.uploadId })));
    main.append(controls);
  }
  main.append(link("Open editor", d.editor));
}
