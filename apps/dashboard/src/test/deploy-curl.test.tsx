import { describe, expect, it } from "vitest";
import { deployCurl } from "../lib/deploy-curl.js";

describe("deployCurl", () => {
  it("uses the supplied API host and path prefix and uploads a zip", () => {
    const snippet = deployCurl({ apiBaseUrl: "https://ship.example.org:444/team/", id: "cnv_abc" });
    expect(snippet).toContain(
      'curl -fsS -X PUT "https://ship.example.org:444/team/v1/canvases/cnv_abc/deploy"',
    );
    expect(snippet).toContain("--data-binary @site.zip");
    expect(snippet).toContain("Bearer $CANVAS_KEY");
  });
  it("keeps the existing settings variable", () => {
    expect(
      deployCurl({
        apiBaseUrl: "https://deploy.example.org",
        id: "a",
        keyVariable: "CANVAS_DROP_KEY",
      }),
    ).toContain("Bearer $CANVAS_DROP_KEY");
  });
  it("leaves an explicit API variable if the server doesn't report the destination", () => {
    const snippet = deployCurl({ id: "one" });
    expect(snippet).toContain("Set CANVAS_API");
    expect(snippet).toContain("$CANVAS_API/v1/canvases/one/deploy");
  });
  it("escapes a literal dollar in the configured prefix", () => {
    expect(deployCurl({ apiBaseUrl: "https://deploy.example.org/$team", id: "one" })).toContain(
      "/\\$team/v1/",
    );
  });
});
