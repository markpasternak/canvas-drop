import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { loadConfig } from "../../packages/shared/src/config/env.js";

// The dashboard SPA. In dev, Vite serves with HMR on :5173 and proxies the API,
// auth, and Bearer-deploy paths to the Hono server (:3000). In prod, `vite build`
// emits hashed assets to dist/ which the Hono process serves (area E, U3).
//
// Dev-server-only knobs (ignored by `vite build`, so they never touch the prod
// deploy): the dashboard port and the proxy target are env-overridable so several
// agents can run fully isolated dev instances in parallel. Each agent sets its own
// backend on CANVAS_DROP_PORT and its dashboard on CANVAS_DROP_DASHBOARD_PORT, with
// the proxy pointed at THAT agent's backend. Unset → the original 5173/:3000
// defaults, so a plain `pnpm dev` behaves exactly as before.
const DASHBOARD_PORT = Number(process.env.CANVAS_DROP_DASHBOARD_PORT) || 5173;
const API_TARGET = `http://localhost:${Number(process.env.CANVAS_DROP_PORT) || 3000}`;

// Vite can be listening while the server is still migrating or the SDK is
// still building. Only advertise URLs once all three services are ready.
const readyAddresses: Plugin = {
  name: "dev-ready-addresses",
  apply: "serve",
  configureServer(server) {
    const config = loadConfig();
    server.httpServer?.once("listening", async () => {
      for (let attempt = 0; attempt < 90 && server.httpServer?.listening; attempt++) {
        try {
          const opts = { signal: AbortSignal.timeout(1500), redirect: "error" as const };
          const health = await fetch(`${API_TARGET}/healthz`, opts);
          if (health.ok && (await health.json()).status === "ok") {
            const sdk = await fetch(`${API_TARGET}/sdk/v1.js`, { ...opts, method: "HEAD" });
            if (sdk.ok && sdk.headers.get("content-type")?.includes("javascript")) {
              const origin = new URL(config.baseUrl).origin;
              const urls = [
                `Dashboard  http://localhost:${DASHBOARD_PORT}`,
                `Server     ${API_TARGET}`,
                `Docs       ${API_TARGET}/docs`,
                config.mcp.enabled ? `MCP        ${origin}/mcp` : "MCP        Disabled",
              ];
              if (origin !== API_TARGET)
                urls.push(`Canvas links use ${origin}. Check CANVAS_DROP_BASE_URL for this port.`);
              server.config.logger.info(`Canvas Drop ready\n${urls.join("\n")}`);
              return;
            }
          }
        } catch {
          /* the backend can still be starting */
        }
        await new Promise((resolve) => setTimeout(resolve, 750));
      }
      if (server.httpServer?.listening)
        server.config.logger.warn(
          `Check ${API_TARGET}/healthz and /sdk/v1.js. The server or SDK is not ready.`,
        );
    });
  },
};
export default defineConfig({
  plugins: [react(), tailwindcss(), readyAddresses],
  build: {
    outDir: "dist",
    // Hashed filenames → immutable caching; index.html stays no-cache (U3).
    sourcemap: true,
  },
  server: {
    port: DASHBOARD_PORT,
    // Fail loudly if the port is taken instead of silently hopping to the next one
    // — a surprise port usually means a stale dev server (or another project) is
    // still running, which is exactly what you want to know about.
    strictPort: true,
    proxy: {
      "/api": { target: API_TARGET, changeOrigin: false },
      "/auth": { target: API_TARGET, changeOrigin: false },
      "/v1": { target: API_TARGET, changeOrigin: false },
      // The script used in the docs examples lives on the canvas server.
      "/sdk/": { target: API_TARGET, changeOrigin: false },
      // The public docs surface is server-rendered by Hono (`/docs/*`, `/llms.txt`,
      // `/skill.zip`), NOT a SPA route. Without these, the dashboard's "Docs" link
      // falls through to the SPA's catch-all 404 in dev. (Prod is fine — there the
      // Hono server serves both the built SPA and these paths.)
      "/docs": { target: API_TARGET, changeOrigin: false },
      "/llms.txt": { target: API_TARGET, changeOrigin: false },
      "/canvas-drop-plugin.zip": { target: API_TARGET, changeOrigin: false },
      "/skill.zip": { target: API_TARGET, changeOrigin: false },
      // The signed-out landing/marketing page + its OG card are server-rendered by
      // Hono too (not SPA routes), so the sign-out redirect and the "view landing"
      // link resolve in dev instead of hitting the SPA's catch-all 404.
      "/welcome": { target: API_TARGET, changeOrigin: false },
      "/.well-known/oauth-protected-resource/mcp": { target: API_TARGET, changeOrigin: false },
      "^/mcp$": { target: API_TARGET, changeOrigin: false },
      "/examples/workshop-planner.zip": { target: API_TARGET, changeOrigin: false },
      "/fonts/": { target: API_TARGET, changeOrigin: false },
      "^/(privacy|terms)(?:[/?]|$)": { target: API_TARGET, changeOrigin: false },
      "/og.png": { target: API_TARGET, changeOrigin: false },
    },
  },
});
