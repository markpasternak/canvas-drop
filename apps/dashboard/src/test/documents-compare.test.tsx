import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  jsonChanges,
  structuredReview,
  tableChanges,
} from "../../../../packages/shared/src/canvas/structured-review.js";
import DocumentCompare from "../components/DocumentCompare.js";
import { previewResponse } from "../lib/api.js";

it("matches reordered rows and columns, detects changed cells and treats formulas as text", () => {
  const a = "City,Count\nOslo,2\nPortland,42";
  const b = "Count,City\n=1+1,Portland\n2,Oslo";
  expect(tableChanges("a.csv", a, b)).toMatchObject({
    key: "City",
    updated: 1,
    changes: [{ row: "Portland", column: "Count", before: "42", after: "=1+1" }],
  });
  expect(tableChanges("a.csv", a, b, "").updated).toBe(2);
  expect(tableChanges("a.tsv", "id\tqty\n1\t5", "id\tname\n2\tx")).toMatchObject({
    added: 1,
    removed: 1,
    addedColumns: ["name"],
    removedColumns: ["qty"],
  });
});
it("avoids ambiguous keys, malformed tables and clipped completeness claims", () => {
  const duplicate = "a,b\n1,2\n1,2";
  expect(tableChanges("a.csv", duplicate, duplicate).key).toBe("");
  expect(() => tableChanges("a.csv", duplicate, duplicate, "a")).toThrow();
  expect(() => tableChanges("a.csv", "a,a\n1,2", "a,b")).toThrow();
  expect(() => tableChanges("a.csv", "a,b\n1", "a,b")).toThrow();
  expect(structuredReview("a.csv", "n\n" + "1\n".repeat(215), "n\n1")).toMatchObject({
    partial: true,
  });
});
it("skips quoted punctuation and long escaped strings while detecting repeated fields", () => {
  const text = JSON.stringify({ name: '"'.repeat(32000), nested: { name: '\\"}:{"' } });
  expect(jsonChanges(text, text).changes).toHaveLength(0);
  expect(() => jsonChanges(text.slice(0, -1) + ', "name" \n :1}', "{}")).toThrow();
});
it("compares JSON by path, preserves nulls and shows nested additions", () => {
  const diff = jsonChanges(
    '{"a.b":[null],"other":1}',
    '{"other":1,"a.b":[false],"__proto__":{"k":2}}',
  );
  expect(diff.changes).toEqual([
    { path: '$["a.b"][0]', before: "null", after: "false" },
    { path: "$.__proto__.k", after: "2" },
  ]);
  expect(jsonChanges('{"a":1,"b":2}', '{"b":2,"a":1}').changes).toHaveLength(0);
  expect(() => jsonChanges('{"a":1,"\\u0061":2}', "{}")).toThrow();
  expect(() => jsonChanges("9007199254740993", "1")).toThrow();
  expect(jsonChanges("[]", JSON.stringify(Array(900).fill(1))).partial).toBe(true);
  expect(structuredReview("a.json", "[]", JSON.stringify(Array(90).fill(1)))).toMatchObject({
    partial: true,
  });
});
it("marks changed Markdown blocks without live HTML, links or images", () => {
  const { container } = render(
    <DocumentCompare
      path="a.md"
      left="A"
      right="B"
      before="# Old"
      after={"# New\n\n[link](https://example.com)\n\n<script>alert(1)</script>"}
    />,
  );
  expect(screen.getByText("New").closest("h2")?.parentElement?.className).toContain("emerald");
  expect(container.querySelector("script,a,img")).toBeNull();
});
it("keeps historical byte reads on management endpoints", async () => {
  const base = "/api/canvases/c/versions/1/preview/" + "a".repeat(36) + "/";
  for (const src of [
    "https://example.com" + base + "document/doc.pdf",
    base + "site/file",
    base + "document/../../file",
    base + "document/%2e%2e/x",
  ]) {
    await expect(previewResponse(src, new AbortController().signal)).rejects.toMatchObject({
      status: 409,
    });
  }
});
