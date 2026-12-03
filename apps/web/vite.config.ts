import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Static build only: relative asset paths, no inline code (the server sends a 'self'-only CSP).
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  test: { environment: "jsdom", globals: true, setupFiles: ["test/setup.ts"] },
});
