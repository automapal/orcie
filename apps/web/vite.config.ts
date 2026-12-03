import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// Static build only: same-origin asset paths, no inline code (the server sends a 'self'-only CSP).
export default defineConfig({
  base: "/", // absolute same-origin paths: a deep link such as /c/x must still find /assets/...
  // Build against the contract source, so the web build never depends on a prior contract build.
  resolve: { alias: { "@orcie/contract": fileURLToPath(new URL("../../packages/contract/src/index.ts", import.meta.url)) } },
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  test: { environment: "jsdom", globals: true, setupFiles: ["test/setup.ts"] },
});
