import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { assertNoStrayJs } from "../../tools/stray-js.mjs";

// A stale src/x.js from a stray tsc run would be imported instead of src/x.ts; refuse to run (lead #294, tools/stray-js.mjs).
assertNoStrayJs(import.meta.url);
// Each test file gets a temp dir of its own; the orcie-* folders it leaves are named after it and removed (lead #428,
// tools/test-tmp-guard.mjs) [automapal-orcie-be-4].
const guard = fileURLToPath(new URL("../../tools/test-tmp-guard.setup.mjs", import.meta.url));

// 15 s per test and hook (the default is 5 s): release runs load the machine and tests that start real processes (ffmpeg, a fake
// CLI) went past 5 s, holding 0.1.105-0.1.107. A deadline, not a speed. Tests that check timing keep their own explicit limits.
// Threads (c4-r2) [automapal-orcie-be-2]: the dev container caps processes and threads together (pids.max 256, shared by every
// agent in it). At the cap a test's fake CLI or child can't fork and the test fails with no output. Four workers, and one V8 and two
// libuv threads in every node the suite starts (workers and, through the env, their children); see packages/server/vitest.config.ts.
const small = "--v8-pool-size=1";
// ORCIE_TEST_WORKERS (a whole number from 1) overrides the 4, e.g. 1 to rerun a flake alone or more on an idle machine.
const workers = /^[1-9][0-9]*$/.test(process.env["ORCIE_TEST_WORKERS"] ?? "") ? Number(process.env["ORCIE_TEST_WORKERS"]) : 4;
process.env["UV_THREADPOOL_SIZE"] ??= "2";
if (!(process.env["NODE_OPTIONS"] ?? "").includes("--v8-pool-size")) process.env["NODE_OPTIONS"] = `${process.env["NODE_OPTIONS"] ?? ""} ${small}`.trim();
export default defineConfig({ test: { testTimeout: 15_000, hookTimeout: 15_000, maxWorkers: workers, execArgv: [small], setupFiles: [guard] } });
