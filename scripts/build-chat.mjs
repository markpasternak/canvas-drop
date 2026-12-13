import { readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["scripts/chat/app.mjs"],
  bundle: true,
  format: "iife",
  write: false,
  target: "es2022",
  minify: true,
  legalComments: "inline",
  charset: "ascii",
});
const css = await readFile("scripts/chat/app.css", "utf8");
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Canvas Drop</title><style>${css}</style></head><body><main></main><p id="status" role="status" aria-live="polite">Connecting to Canvas Drop…</p><script>${outputFiles[0].text}</script></body></html>`;
await writeFile(
  "apps/server/src/mcp/generated-app.ts",
  "// Generated with pnpm chat:build. Edit scripts/chat instead.\nexport const html = " +
    JSON.stringify(html) +
    ";\n",
);
