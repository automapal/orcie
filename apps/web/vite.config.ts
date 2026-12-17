import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants as zlib, gzipSync } from "node:zlib";

// The commit this page was built from, so the page can say which build it is and notice when the server runs a newer one.
// ORCIE_WEB_COMMIT wins (a build without git); otherwise git; otherwise "" (unknown, and the page never offers a reload).
function webCommit(): string {
  const env = process.env["ORCIE_WEB_COMMIT"];
  if (env !== undefined) return /^[0-9a-f]{7,40}$/.test(env) ? env : "";
  try {
    const c = execFileSync("git", ["rev-parse", "HEAD"], { cwd: fileURLToPath(new URL(".", import.meta.url)), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return /^[0-9a-f]{40}$/.test(c) ? c : "";
  } catch { return ""; }
}

// noVNC (B3 live view) draws the remote cursor as a data: URL, which the 'self'-only CSP blocks and our rules forbid. Its own
// canvas cursor (used on touch screens) needs neither, so the build always takes that path. Fails loudly if noVNC changes.
const novncCanvasCursor = {
  name: "novnc-canvas-cursor",
  enforce: "pre" as const,
  transform(code: string, id: string) {
    if (!id.replace(/\\/g, "/").endsWith("@novnc/novnc/core/util/cursor.js")) return undefined;
    const out = code.replace("const useFallback = !supportsCursorURIs || isTouchDevice;", "const useFallback = true;");
    if (out === code) throw new Error("noVNC cursor.js changed: re-check the canvas cursor patch in vite.config.ts");
    return out;
  },
};

// Bundle ruling (2026-12-06): the server sends hashed assets precompressed, so each text file under dist/assets gets a .br and a .gz
// beside it, written once here at the strongest settings (the server never compresses on the fly). A file is skipped when packing
// would not make it smaller.
const PACKED = /\.(js|css|svg|json|map|txt)$/;
const precompress = {
  name: "orcie-precompress",
  apply: "build" as const,
  closeBundle() {
    const dir = fileURLToPath(new URL("./dist/assets", import.meta.url));
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (!PACKED.test(name)) continue;
      const path = join(dir, name);
      const raw = readFileSync(path);
      const br = brotliCompressSync(raw, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: raw.length } });
      const gz = gzipSync(raw, { level: 9 });
      if (br.length < raw.length) writeFileSync(path + ".br", br);
      if (gz.length < raw.length) writeFileSync(path + ".gz", gz);
    }
  },
};

// Static build only: same-origin asset paths, no inline code (the server sends a 'self'-only CSP).
export default defineConfig({
  base: "/", // absolute same-origin paths: a deep link such as /c/x must still find /assets/...
  // Build against the contract source, so the web build never depends on a prior contract build.
  resolve: { alias: { "@orcie/contract": fileURLToPath(new URL("../../packages/contract/src/index.ts", import.meta.url)) } },
  plugins: [react(), novncCanvasCursor, precompress],
  define: { __ORCIE_WEB_COMMIT__: JSON.stringify(process.env["VITEST"] ? "" : webCommit()) },
  build: { outDir: "dist", emptyOutDir: true, assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  // 30 s per test (was 15 s: release-run load held 0.1.105-0.1.107): under full CI load (all packages at once) jsdom App tests have run past vitest's 5 s default (QA, "follows workingIn").
  test: { environment: "jsdom", globals: true, setupFiles: ["test/setup.ts"], testTimeout: 30_000 },
});
