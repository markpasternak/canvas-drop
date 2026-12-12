import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Gallery } from "../components/Gallery.js";
import { ImageInspector, referenceKind } from "../components/ImageInspector.js";
import { api } from "../lib/api.js";

const file = { path: "icons/dot.svg", size: 21, hash: "new", mime: "image/svg+xml" };
function inspect() {
  const replace = vi.fn(),
    openFile = vi.fn();
  render(
    <ImageInspector
      id="one"
      file={file}
      live={{ ...file, hash: "old" }}
      revision={9}
      openFile={openFile}
      replace={replace}
      canReplace
    />,
  );
  return { replace, openFile };
}
it("keeps SVG on an image surface and compares only on demand", () => {
  inspect();
  expect(screen.queryByAltText("Live version")).toBeNull();
  expect(screen.getByAltText(file.path).tagName).toBe("IMG");
  fireEvent.click(screen.getByText("Compare live"));
  const live = screen.getByAltText("Live version");
  expect(live.getAttribute("src")).toContain("published-image?path=icons%2Fdot.svg&hash=old");
  fireEvent.change(screen.getByRole("slider"), { target: { value: "42" } });
  expect(live.style.clipPath).toContain("58%");
  fireEvent.error(live);
  expect(screen.queryByRole("slider")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("unavailable");
});
it("requires confirmation for a single compatible drop", () => {
  const { replace } = inspect();
  const drop = (name: string) =>
    fireEvent.drop(screen.getByLabelText("Image preview"), {
      dataTransfer: { files: [new File(["svg"], name)] },
    });
  drop("photo.png");
  expect(screen.getByRole("status")).toHaveTextContent("Drop one SVG");
  drop("ok.svg");
  fireEvent.click(screen.getByText("Cancel"));
  expect(replace).not.toHaveBeenCalled();
  drop("ok.svg");
  fireEvent.click(screen.getByText("Replace draft image"));
  expect(replace).toHaveBeenCalledOnce();
});
it("jumps to a reference through the saved draft revision", async () => {
  const search = vi.spyOn(api, "searchDraft").mockResolvedValue({
    changed: false,
    hits: [{ path: "index.html", line: 4, excerpt: "dot.svg" }],
    nextOffset: null,
    failed: 0,
    limited: false,
  } as Awaited<ReturnType<typeof api.searchDraft>>);
  try {
    const { openFile } = inspect();
    fireEvent.click(screen.getByText("Find references"));
    fireEvent.click(await screen.findByText("index.html · Line 4"));
    expect(search.mock.calls[0]?.[1]).toMatchObject({
      query: "dot.svg",
      excludePath: file.path,
      revision: 9,
    });
    expect(openFile).toHaveBeenCalledWith("index.html", 4);
  } finally {
    search.mockRestore();
  }
});
it("only mounts a page of small images and filters by folder", () => {
  const files = Array.from({ length: 35 }, (_, i) => ({ ...file, path: `${i}/a.svg` }));
  const { container } = render(
    <Gallery
      id="one"
      files={[...files, { ...file, path: "big.svg", size: 9876543 }]}
      selected={null}
      pick={() => {}}
    />,
  );
  expect(container.querySelectorAll("img")).toHaveLength(24);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "big" } });
  expect(screen.getByRole("button", { name: "big.svg" })).toBeInTheDocument();
  expect(container.querySelectorAll("img")).toHaveLength(0);
});

it("resolves nested usage and ignores an identically named file elsewhere", () => {
  const hit = {
    line: 2,
    path: "blog/info.html",
    excerpt: '<img src="../icons/road%20map.png?q=1">',
  };
  expect(referenceKind(hit, "icons/road map.png")).toBe("Reference");
  expect(referenceKind(hit, "maps/road map.png")).toBeNull();
  expect(
    referenceKind({ ...hit, excerpt: "background:url(../icons/dot.svg)" }, "icons/dot.svg"),
  ).toBe("Reference");
});
it("never loads an oversized SVG automatically", () => {
  const { container } = render(
    <ImageInspector
      id="one"
      file={{ ...file, size: 9 * 1024 * 1024 }}
      revision={8}
      canReplace
      openFile={vi.fn()}
      replace={vi.fn()}
    />,
  );
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByText(/Inline previews are limited/)).toBeVisible();
});
