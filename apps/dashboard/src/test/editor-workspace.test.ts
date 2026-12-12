import { describe, expect, it } from "vitest";
import { clearWorkspace, workspaceFor } from "../lib/editor-workspace.js";

describe("Editor preferences", () => {
  it("scopes positions to the authorized user and canvas and forgets them on lockout", () => {
    const a = workspaceFor("a", "c");
    a.path = "a.md";
    a.split = true;
    a.cursors.set("a.md", { anchor: 39, top: 200 });
    expect(workspaceFor("a", "c")).toMatchObject({ path: "a.md", split: true });
    expect(workspaceFor("b", "c").path).toBeUndefined();
    expect(workspaceFor("a", "b").cursors.size).toBe(0);
    expect(workspaceFor(undefined, "c")).not.toBe(workspaceFor(undefined, "c"));
    clearWorkspace("a", "c");
    expect(workspaceFor("a", "c").cursors.size).toBe(0);
  });
});
