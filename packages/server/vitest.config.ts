import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { assertNoStrayJs } from "../../tools/stray-js.mjs";

// A stale src/x.js from a stray tsc run would be imported instead of src/x.ts; refuse to run (lead #294, tools/stray-js.mjs).
assertNoStrayJs(import.meta.url);
// Each test file gets a temp dir of its own; the orcie-* folders it leaves are named after it and removed (lead #428,
// tools/test-tmp-guard.mjs) [automapal-orcie-be-4].
const guard = fileURLToPath(new URL("../../tools/test-tmp-guard.setup.mjs", import.meta.url));

// The end-to-end suites start real listeners and a SQLite file each; under a loaded machine the
// default 5 s was too tight and produced timeouts that pass on re-run.
// ORCIE_TEST_SQLITE_SYNC=OFF: a test's database is thrown away, so its commits skip the fsync that made the suites time out
// at load ~40 (sqlite-setup.ts runLevel; honoured only under vitest) [automapal-orcie-be-2].
//
// Threads (c4-r2) [automapal-orcie-be-2]: the dev container caps processes and threads together (pids.max 256, shared by
// every agent in it), and the suite ran into that cap. Each node starts 4 V8 workers and 4 libuv workers of its own, and a
// test that spawns openssl, tar, sh or node at the cap gets EAGAIN ("Cannot fork", "spawnSync openssl EAGAIN"), or a
// `node` that couldn't start its threads hangs for good. Those were the "timeouts under load" (d144, d139, agent-ready).
// Four workers, and one V8 and two libuv threads in every node the suite starts (the workers and the children their tests
// spawn, through the env they inherit), keep the suite well under it. A machine that is busy is not faster with more workers.
const small = "--v8-pool-size=1";
// ORCIE_TEST_WORKERS (a whole number from 1) overrides the 4, e.g. 1 to rerun a flake alone or more on an idle machine.
const workers = /^[1-9][0-9]*$/.test(process.env["ORCIE_TEST_WORKERS"] ?? "") ? Number(process.env["ORCIE_TEST_WORKERS"]) : 4;
process.env["UV_THREADPOOL_SIZE"] ??= "2";
if (!(process.env["NODE_OPTIONS"] ?? "").includes("--v8-pool-size")) process.env["NODE_OPTIONS"] = `${process.env["NODE_OPTIONS"] ?? ""} ${small}`.trim();
export default defineConfig({
  test: { testTimeout: 20_000, hookTimeout: 20_000, maxWorkers: workers, execArgv: [small], setupFiles: [guard], env: { ORCIE_TEST_SQLITE_SYNC: "OFF" } },
});
// The three slowest end-to-end files (agent-limits, external-client, d148) raise their own limit to 60 s with vi.setConfig; a hang elsewhere shows after 20 s.
