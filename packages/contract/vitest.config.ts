import { defineConfig } from "vitest/config";
import { assertNoStrayJs } from "../../tools/stray-js.mjs";

// A stale src/x.js from a stray tsc run would be imported instead of src/x.ts; refuse to run (lead #294, tools/stray-js.mjs).
// [automapal-orcie-be-3]
assertNoStrayJs(import.meta.url);
export default defineConfig({});
