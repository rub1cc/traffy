import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";

const alias = { "@shared": resolve("src/shared") };

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/main/index.ts"),
          // Utility process: proxy, traffic store, rules, agents.
          engine: resolve("src/engine/index.ts"),
          // Worker thread inside the engine: which app owns a connection.
          "resolver-worker": resolve("src/engine/resolver/worker.ts"),
          // Stdio bridge AI agents launch (ELECTRON_RUN_AS_NODE=1 Traffy mcp-bridge.js).
          "mcp-bridge": resolve("src/engine/mcp/bridge.ts"),
        },
      },
    },
  },
  preload: {
    resolve: { alias },
  },
  renderer: {
    resolve: { alias },
    plugins: [react()],
  },
});
