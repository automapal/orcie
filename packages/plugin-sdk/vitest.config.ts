import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { assertNoStrayJs } from "../../tools/stray-js.mjs";

// A stale src/x.js from a stray tsc run would be imported instead of src/x.ts; refuse to run (lead #294, tools/stray-js.mjs).
assertNoStrayJs(import.meta.url);
// Each test file gets a temp dir of its own (tools/test-tmp-guard.mjs). The checks are pure, so the defaults suffice otherwise.
const guard = fileURLToPath(new URL("../../tools/test-tmp-guard.setup.mjs", import.meta.url));
export default defineConfig({ test: { maxWorkers: 2, setupFiles: [guard] } });
