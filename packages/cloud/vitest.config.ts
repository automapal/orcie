import { defineConfig } from "vitest/config";
import { assertNoStrayJs } from "../../tools/stray-js.mjs";

// A stale src/x.js from a stray tsc run would be imported instead of src/x.ts; refuse to run (lead #294, tools/stray-js.mjs).
assertNoStrayJs(import.meta.url);

// The end-to-end suites start real listeners and a SQLite file each; under a loaded machine the
// default 5 s was too tight and produced timeouts that pass on re-run.
// `*.browser.test.ts` drive a real Chromium (Playwright) and run with `npm run test:browser`, where the e2e browser is
// installed (tools/local-ci.sh with ORCIE_CI_E2E=1), so a plain `npm test` needs no browser.
const browser = process.env["ORCIE_BROWSER_TESTS"] === "1";
export default defineConfig({
  test: {
    testTimeout: 20_000, hookTimeout: 20_000,
    ...(browser ? { include: ["test/**/*.browser.test.ts"] } : { exclude: ["**/node_modules/**", "test/**/*.browser.test.ts"] }),
  },
});
