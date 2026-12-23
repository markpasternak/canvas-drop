import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { referencedFiles } from "../../../../packages/shared/src/canvas/check-local-references.js";
import { pixelChanges } from "../components/ImageCompare.js";
import { VisualPair } from "../components/VisualPair.js";

it("detects RGB and alpha differences without counting identical pixels", () => {
  const a = new Uint8ClampedArray([10, 11, 12, 255, 1, 2, 3, 155, 0, 0, 0, 0]);
  expect(pixelChanges(a, new Uint8ClampedArray([10, 11, 12, 255, 1, 2, 3, 255, 0, 1, 0, 0]))).toBe(
    2,
  );
});
it("links existing relative assets, skipping external, missing and malformed references", () => {
  expect(
    referencedFiles("", '<img src="theme.css">', new Set(["theme.css", "docs/theme.css"])),
  ).toEqual(["theme.css"]);
  expect(
    referencedFiles(
      "docs/start.html",
      '<link href="../theme.css?v=2"><img src="a%20b.png"><img src="bad%"><a href="missing"><img src="https://elsewhere.test/other.png">',
      new Set(["docs/a b.png", "theme.css", "other.png"]),
    ),
  ).toEqual(["theme.css", "docs/a b.png"]);
});
it("shares the keyboard divider with the overlay while preserving the original children", async () => {
  render(<VisualPair first={<span>one</span>} second={<span>two</span>} left="a" right="b" />);
  const first = screen.getByText("one");
  await userEvent.click(screen.getByText("Swipe"));
  fireEvent.change(screen.getByLabelText("Reveal first version"), { target: { value: "49" } });
  await userEvent.click(screen.getByText("Overlay"));
  expect(screen.getByLabelText("First version opacity")).toHaveValue("49");
  expect(screen.getByText("one")).toBe(first);
});
