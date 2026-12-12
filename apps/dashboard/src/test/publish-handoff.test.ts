import { describe, expect, it } from "vitest";
import type { AllowlistEntry, Canvas } from "../lib/api.js";
import { fileAddress, publicationAction } from "../lib/publish-handoff.js";

const cv = {
  role: "owner",
  publicationState: "published",
  currentVersionId: "v1",
  status: "active",
  access: "private",
  sharedExpiresAt: null,
} as Canvas;
const owner = { kind: "owner" } as AllowlistEntry;
describe("publication handoff", () => {
  it("only offers Add a teammate when the audience is verified empty", () => {
    expect(publicationAction(cv, [owner])).toBe("add");
    expect(publicationAction(cv, undefined)).toBe("check");
    expect(publicationAction(cv, [owner, { kind: "pending" } as AllowlistEntry])).toBe("check");
    expect(publicationAction(cv, [owner, { kind: "member" } as AllowlistEntry])).toBe("copy");
    expect(publicationAction({ ...cv, status: "disabled" }, [owner])).toBe("check");
    expect(publicationAction({ ...cv, sharedExpiresAt: 1 }, [owner], 5)).toBe("check");
    expect(
      publicationAction({ ...cv, access: "public_link", publicLinkEnabled: false }, [owner]),
    ).toBe("check");
  });
  it("builds a canonical link to exactly the selected file", () => {
    expect(fileAddress("https://test/c/a/", "reports/a #1?.pdf")).toBe(
      "https://test/c/a/reports/a%20%231%3F.pdf",
    );
    expect(fileAddress("https://a.test/", "data.csv")).toBe("https://a.test/data.csv");
  });
});
