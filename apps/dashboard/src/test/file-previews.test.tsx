import { fireEvent, render, screen } from "@testing-library/react";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { TextAsset } from "../components/TextAsset.js";
import { binaryView, tableWindow, textView, zipDirectory } from "../lib/asset-preview.js";

describe("file previews", () => {
  it("selects only known formats", () => {
    expect(binaryView("INTRO.PDF")).toBe("Document");
    expect(binaryView("font.woff2")).toBe("Font");
    expect(binaryView("file.docx")).toBeNull();
    expect(textView("notes.md")).toBe("Read");
    expect(textView("chart.CSV")).toBe("Table");
    expect(textView("script.md.html")).toBeNull();
  });
  it("parses quoted fields, treats formulas literally and stops at the window", () => {
    expect(tableWindow('\ufeffa,b\r\n"one\ntwo","say ""OK"""\r\n=2+2,', ",").rows).toEqual([
      ["a", "b"],
      ["one\ntwo", 'say "OK"'],
      ["=2+2", ""],
    ]);
    expect(tableWindow("one\ttwo\n".repeat(205), "\t").clipped).toBe(true);
    expect(() => tableWindow('"a', ",")).toThrow();
    expect(tableWindow("x,".repeat(5000), ",").rows[0]).toHaveLength(48);
    const el = render(<TextAsset path="grid.csv" text={"name,items\nSummer,10\nWinter,2"} />);
    fireEvent.click(screen.getByRole("button", { name: "items" }));
    expect(el.container.querySelector("tbody td")).toHaveTextContent("Winter");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Sum" } });
    expect(screen.queryByText("Winter")).toBeNull();
  });
  it("escapes Markdown HTML, image URLs and active links without fetching", () => {
    const { container } = render(
      <TextAsset
        path="doc.md"
        text={
          '# Notes\n\n**bold** [link](https://example.org) ![photo](private.png)\n\n<iframe src="x"></iframe>\n\n<script>bad()</script>'
        }
      />,
    );
    expect(screen.getByRole("heading", { name: "Notes" })).toBeVisible();
    expect(container.querySelector("strong")).toHaveTextContent("bold");
    expect(container.querySelector("iframe,script,a,img")).toBeNull();
  });
  it("expands JSON by level with a source fallback", () => {
    const { rerender } = render(
      <TextAsset path="config.json" text={'{"items":{"one":"value"}}'} />,
    );
    expect(screen.queryByText('"value"')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /items/ }));
    expect(screen.getByText('"value"')).toBeVisible();
    rerender(<TextAsset path="config.json" text="bad" />);
    expect(screen.getByText(/Invalid JSON/)).toBeVisible();
  });
  it("reads only ZIP names and sizes, rejecting truncated directories", () => {
    const data = zipSync({
      "folder/readme.txt": strToU8("abc"),
      "large.txt": new Uint8Array(1_000_000),
    });
    const buffer = new Uint8Array(data).buffer;
    expect(zipDirectory(buffer)).toMatchObject({
      count: 2,
      entries: [
        { path: "folder/readme.txt", size: 3 },
        { path: "large.txt", size: 1_000_000 },
      ],
    });
    expect(() => zipDirectory(buffer.slice(0, -2))).toThrow();
    expect(() => zipDirectory(new ArrayBuffer(8))).toThrow();
  });
});
