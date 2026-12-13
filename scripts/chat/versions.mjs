import { button, call, el, field, link, main, run, section, show, status } from "./app.mjs";

const read = async (name, args) => (await call(name, args)).structuredContent;
const stale = "The release or access changed. Reopen Versions.";
export async function versions(c) {
  const id = c.id;
  const history = await read("list_versions", { id });
  const releases = history.versions.filter((v) => v.status === "ready");
  const current = releases.find((v) => v.current);
  if (
    (current?.id ?? null) !== c.versionId ||
    !history.guard?.token ||
    !history.guard.audience ||
    !history.guard.label
  )
    throw Error(stale);
  const list = el("div", "stack");
  section(
    c,
    "Versions",
    el(
      "small",
      "",
      "Each release contains published files. Restoring files leaves permissions and backend data in place.",
    ),
    list,
  );
  if (!releases.length) list.append(el("p", "", "No published versions yet."));
  const label = (v) => `v${v.number}${v.current ? " · Live" : ""}`;
  for (const v of releases) {
    const row = el(
      "div",
      "bar result",
      el(
        "div",
        "grow",
        el("strong", "", label(v)),
        el(
          "small",
          "",
          `${new Date(v.createdAt).toLocaleString()} · ${v.createdByName || v.source}`,
        ),
        el(
          "small",
          "",
          `${v.fileCount + (v.fileCount === 1 ? " file · " : " files · ") + (v.totalBytes / 1024).toFixed(1)} KB`,
        ),
      ),
      button(v.current ? "Inspect" : "Compare", () => compare(v, current)),
    );
    list.append(row);
  }
  main.append(link("Open version history", `${c.dashboard}/versions`));
  const back = () => versions(c);
  async function inspect(v, path) {
    if (!v) return { files: [] };
    const out = await read("inspect_version", { id, version: v.number, versionId: v.id, path });
    if (
      out.versionId !== v.id ||
      (path && out.path !== path) ||
      (!path && !Array.isArray(out.files))
    )
      throw Error(stale);
    return out;
  }
  async function compare(v, other) {
    const [snapshot, base] = await Promise.all([
      inspect(v),
      v.id === other?.id ? { files: [] } : inspect(other),
    ]);
    const source = new Map(snapshot.files.map((f) => [f.path, f]));
    const prior = new Map(base.files.map((f) => [f.path, f]));
    const paths = [...new Set([...source.keys(), ...prior.keys()])].sort();
    const changed = paths.filter((p) => source.get(p)?.hash !== prior.get(p)?.hash);
    const pick = field(
      "Compare against",
      releases.map((x) => [x.id, label(x)]),
      other?.id || v.id,
    );
    pick.onchange = () =>
      run(async () => {
        try {
          await compare(
            v,
            releases.find((x) => x.id === pick.value),
          );
        } catch (e) {
          pick.value = other?.id || v.id;
          throw e;
        }
      });
    const detail = el("div", "stack");
    const group = el("div", "stack");
    const comparing = other && other.id !== v.id;
    section(
      c,
      label(v),
      el("div", "bar", button("All versions", back), el("label", "bar", "Against", pick)),
      el(
        "small",
        "",
        comparing
          ? `${changed.length + (changed.length === 1 ? " file change from " : " file changes from ") + label(other)} to ${label(v)}`
          : `${snapshot.files.length} files in this release`,
      ),
      detail,
      group,
    );
    const entries = comparing
      ? [...changed, ...paths.filter((p) => source.get(p)?.hash === prior.get(p)?.hash)]
      : paths;
    let next = 0;
    function page() {
      group.replaceChildren();
      for (const path of entries.slice(next, next + 16)) {
        const a = source.get(path),
          b = prior.get(path);
        const change = !comparing
          ? "File"
          : !a
            ? "Removed"
            : !b
              ? "Added"
              : a.hash !== b.hash
                ? "Modified"
                : "Unchanged";
        group.append(
          button(
            el("div", "grow", path, el("small", "", `${change} · ${(a || b).mime}`)),
            async () => {
              const [old, now] = await Promise.all([
                b ? inspect(other, path) : null,
                a ? inspect(v, path) : null,
              ]);
              detail.replaceChildren(el("strong", "", path));
              for (const [snap, info, version] of [
                [old, b, other],
                [now, a, v],
              ]) {
                if (!snap) continue;
                detail.append(
                  el(
                    "small",
                    "",
                    `${label(version)} · ${info.size} bytes · ${info.hash.slice(0, 12)}`,
                  ),
                );
                if (typeof snap.text === "string") detail.append(el("pre", "diff", snap.text));
              }
              if (a)
                detail.append(
                  button("Restore to draft", async () => {
                    const draft = await read("get_draft", { id });
                    const original = draft.files.find((f) => f.path === path);
                    const change = draft.changes.find((f) => f.path === path);
                    if (original && !original.hash) throw Error("Check this file in the editor.");
                    const ok = button(
                      change ? "Replace unpublished change" : "Restore file",
                      async () => {
                        ok.disabled = true;
                        const restored = await read("restore_draft_file", {
                          id,
                          path,
                          version: v.number,
                          versionId: v.id,
                          expectedHash: original?.hash ?? "none",
                        });
                        if (restored.files?.find((f) => f.path === path)?.hash !== a.hash)
                          throw Error("Verify this draft in the editor.");
                        const review = await call("review_canvas", { id, path });
                        if (
                          review.structuredContent.comparison?.after?.hash !== a.hash ||
                          !show(review)
                        )
                          throw Error("Review changed. Open the editor.");
                        status("Restored to draft only.");
                      },
                      "primary",
                    );
                    detail.replaceChildren(
                      el("strong", "", `Restore ${path} from ${label(v)}?`),
                      ...(change
                        ? [
                            el(
                              "strong",
                              "pending",
                              change.kind === "deleted"
                                ? "This undoes a pending deletion."
                                : `This will replace an unpublished edit${original?.updatedByName ? ` by ${original.updatedByName}` : ""}.`,
                            ),
                          ]
                        : []),
                      el(
                        "small",
                        "",
                        original
                          ? `Draft · ${original.size} bytes · ${original.hash.slice(0, 12)}`
                          : "Absent from draft",
                      ),
                      el("small", "", `Replacement · ${a.size} bytes · ${a.hash.slice(0, 12)}`),
                      el(
                        "p",
                        "",
                        original
                          ? "This replaces the current draft file. Other files stay unchanged."
                          : "This adds the file to the draft only.",
                      ),
                      el(
                        "div",
                        "bar",
                        button("Cancel", () => compare(v, other)),
                        ok,
                      ),
                    );
                  }),
                );
              status("");
              detail.scrollIntoView({ block: "nearest" });
            },
            "item result",
          ),
        );
      }
      const nav = el("div", "bar");
      if (next)
        nav.append(
          button("Previous", () => {
            next -= 16;
            page();
            status("");
          }),
        );
      if (next + 16 < entries.length)
        nav.append(
          button("Next", () => {
            next += 16;
            page();
            status("");
          }),
        );
      group.append(nav);
    }
    page();
    if (!v.current)
      main.append(
        button(
          `Make v${v.number} live`,
          async () => {
            const check = await read("list_versions", { id });
            if (JSON.stringify(check.guard) !== JSON.stringify(history.guard)) throw Error(stale);
            if (
              !check.versions?.some(
                (x) => x.id === v.id && x.number === v.number && x.status === "ready",
              )
            )
              throw Error(stale);
            const confirm = button(
              "Confirm publication",
              async () => {
                confirm.disabled = true;
                confirm.after(
                  button("Check current release", async () => {
                    const latest = (await read("choose_canvas", { id })).canvases[0];
                    if (!latest.manage) throw Error(stale);
                    await versions(latest);
                    status(
                      latest.versionId === v.id
                        ? `Live version verified · v${v.number}`
                        : "The selected release is not live. Review the current list.",
                    );
                  }),
                );
                const result = await read("rollback_canvas", {
                  id,
                  version: v.number,
                  versionId: v.id,
                  expectedPublicationToken: history.guard.token,
                  expectedAudience: history.guard.audience,
                });
                if (
                  result.id !== id ||
                  result.currentVersionId !== v.id ||
                  result.version !== v.number
                )
                  throw Error("Verify the current version before trying again.");
                const latest = await read("list_versions", { id });
                if (!latest.versions.some((x) => x.current && x.id === v.id)) throw Error(stale);
                await versions({ ...c, versionId: v.id });
                status(`Live version verified · v${v.number}`);
              },
              "primary",
            );
            section(
              c,
              `Publish v${v.number}?`,
              el(
                "p",
                "",
                "The live URL will serve all files from this release. Your draft, settings, grants and backend data stay in place.",
              ),
              el("strong", "", history.guard.label),
              el("div", "bar", button("Cancel", back), confirm),
            );
          },
          "primary",
        ),
      );
    status("");
  }
  status("");
}
