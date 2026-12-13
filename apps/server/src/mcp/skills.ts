import { createHash } from "node:crypto";
import {
  type McpServer,
  ProtocolError,
  ProtocolErrorCode,
  type ServerExtension,
} from "@modelcontextprotocol/server";
import { strToU8, zipSync } from "fflate";
import { z } from "zod";
import { TRUSTED_SKILL_FILES } from "../docs/generated-content.js";

// One explicit allowlist, compiled with the documentation for dev and dist.
// Canvas-supplied content must never enter a skill, even if named SKILL.md.
const read = (path: string) => TRUSTED_SKILL_FILES[path] ?? "";
const guide = read("canvas-drop/SKILL.md").replace(/^---[\s\S]*?\n---\s*/, "");
export const publicCatalog = { ttlMs: 300000, cacheScope: "public" as const };
const workflows = ["publish", "update", "assets", "build"].map((key) => {
  const name = `canvas-drop-${key}`;
  const text = read(`workflows/${key}.md`);
  const description = text.match(/^description: (.+)$/m)?.[1];
  if (!description || !text.startsWith(`---\nname: ${name}\n`))
    throw Error(`Invalid workflow ${name}`);
  const files: Record<string, string> = { "SKILL.md": text, "references/guide.md": guide };
  files["examples/poll.md"] = read("canvas-drop/examples/poll.md");
  const resources = Object.entries(files).map(([path, value]) => ({
    uri: `skill://${name}/${path}`,
    digest: `sha256:${createHash("sha256").update(value).digest("hex")}`,
    size: Buffer.byteLength(value),
  }));
  return {
    files,
    entry: { uri: `skill://${name}/SKILL.md`, frontmatter: { name, description }, resources },
  };
});
export const skills = workflows.map((w) => w.entry);
export function skillFiles(prefix: string) {
  const files: Record<string, Uint8Array> = {};
  for (const { files: source, entry } of workflows)
    for (const [path, value] of Object.entries(source))
      files[`${prefix + entry.frontmatter.name}/${path}`] = strToU8(value);
  return files;
}
let cachedPlugin: Uint8Array<ArrayBuffer> | undefined;
export function pluginZip() {
  cachedPlugin ??= buildPlugin();
  return cachedPlugin;
}
function buildPlugin() {
  return zipSync({
    "plugin.json": strToU8(
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: "canvas-drop",
        version: "1.0.0",
        description: "Publish sites, update files and build interactive Canvas Drop projects.",
      }),
    ),
    ...skillFiles("skills/"),
  });
}
export const skillExtension: ServerExtension = {
  id: "io.modelcontextprotocol/skills",
  setup(ctx) {
    const complete = { ...publicCatalog, resultType: "complete" as const };
    ctx.setRequestHandler(
      "skills/list",
      { params: z.object({ cursor: z.never().optional() }) },
      () => ({ ...complete, skills }),
    );
    ctx.setRequestHandler("skills/get", { params: z.object({ uri: z.string() }) }, ({ uri }) => {
      const skill = skills.find((s) => s.uri === uri);
      if (!skill) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown skill");
      return { ...complete, skill };
    });
  },
};
export function registerSkills(server: McpServer) {
  for (const { entry, files } of workflows) {
    for (const [path, text] of Object.entries(files)) {
      const uri = `skill://${entry.frontmatter.name}/${path}`;
      server.registerResource(
        `${entry.frontmatter.name}/${path}`,
        uri,
        { mimeType: "text/markdown", cacheHint: publicCatalog },
        async () => ({ contents: [{ uri, mimeType: "text/markdown", text }] }),
      );
    }
  }
}
