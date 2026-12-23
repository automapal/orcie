// c4-r2: the suite runs under a container's pid cap that counts threads (pids.max 256). The test workers and every node a test
// spawns start with one V8 worker and two libuv workers (vitest.config.ts), so the suite doesn't run the box into EAGAIN.
// Author: automapal-orcie-be-2.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const linux = process.platform === "linux";
const childThreads = (): number => {
  // A file read starts the libuv pool; then the child counts its own threads.
  const r = spawnSync(process.execPath, ["-e", 'const fs = require("fs"); fs.readFile("/proc/self/stat", () => console.log(fs.readdirSync("/proc/self/task").length))'], { encoding: "utf8", timeout: 20_000 });
  expect(r.status, r.stderr).toBe(0);
  return Number(r.stdout.trim());
};

describe("c4-r2 small thread pools in tests", () => {
  it("the worker runs with one V8 platform thread and hands its children the same, with a two-thread libuv pool", () => {
    expect(process.execArgv).toContain("--v8-pool-size=1");
    expect(process.env["NODE_OPTIONS"]).toContain("--v8-pool-size=1");
    expect(process.env["UV_THREADPOOL_SIZE"]).toBe("2");
  });

  it.runIf(linux)("a node a test spawns starts at most 6 threads (it was 11: four V8 and four libuv workers)", () => {
    expect(readdirSync("/proc/self/task").length).toBeGreaterThan(0);
    expect(childThreads()).toBeLessThanOrEqual(6);
  });
});

describe("c4-r2 ORCIE_TEST_WORKERS", () => {
  afterEach(() => vi.unstubAllEnvs());
  const maxWorkers = async (v: string | undefined): Promise<unknown> => {
    vi.stubEnv("ORCIE_TEST_WORKERS", v);
    vi.resetModules();
    return ((await import(new URL("../../vitest.config.ts", import.meta.url).href)).default as { test?: { maxWorkers?: unknown } }).test?.maxWorkers;
  };

  it("sets the worker count, and anything but a whole number from 1 keeps 4", async () => {
    expect(await maxWorkers(undefined)).toBe(4);
    expect(await maxWorkers("1")).toBe(1);
    expect(await maxWorkers("12")).toBe(12);
    for (const bad of ["", "0", "-2", "1.5", "4x", "08", " 2"]) expect(await maxWorkers(bad), bad).toBe(4);
  });
});
