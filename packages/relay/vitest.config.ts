import { defineConfig } from "vitest/config";

// The end-to-end suites start real listeners and a SQLite file each; under a loaded machine the
// default 5 s was too tight and produced timeouts that pass on re-run.
// Threads (c4-r2) [automapal-orcie-be-2]: the dev container caps processes and threads together (pids.max 256, shared by every
// agent in it). At the cap a test's fake CLI or child can't fork and the test fails with no output. Four workers, and one V8 and two
// libuv threads in every node the suite starts (workers and, through the env, their children); see packages/server/vitest.config.ts.
const small = "--v8-pool-size=1";
process.env["UV_THREADPOOL_SIZE"] ??= "2";
if (!(process.env["NODE_OPTIONS"] ?? "").includes("--v8-pool-size")) process.env["NODE_OPTIONS"] = `${process.env["NODE_OPTIONS"] ?? ""} ${small}`.trim();
export default defineConfig({ test: { testTimeout: 20_000, hookTimeout: 20_000, maxWorkers: 4, execArgv: [small] } });
