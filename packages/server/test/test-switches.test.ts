// Test-only start-up switches are refused without test login (lead, G4): ORCIE_TEST_BLOCK_FIRST_TURN must be exactly 1 and needs
// ORCIE_TEST_LOGIN=1, or start-up stops before anything listens. A release build refuses every ORCIE_TEST_* by prefix, which
// tools/check-release-package.sh checks.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const MAIN = fileURLToPath(new URL("../dist/main.js", import.meta.url));
function start(extra: Record<string, string>): Promise<{ code: number | null; err: string }> {
  const dir = mkdtempSync(join(tmpdir(), "orcie-switch-"));
  const child = spawn(process.execPath, ["--no-warnings", MAIN], {
    env: { PATH: process.env.PATH, HOME: dir, ORCIE_DATA_DIR: dir, ORCIE_PORT: "0", ORCIE_HOST: "127.0.0.1", ...extra }, stdio: ["ignore", "ignore", "pipe"],
  });
  let err = ""; child.stderr!.on("data", (c) => (err += c));
  return new Promise((ok) => {
    const t = setTimeout(() => { child.kill("SIGKILL"); }, 15_000);
    child.once("exit", (code) => { clearTimeout(t); rmSync(dir, { recursive: true, force: true }); ok({ code, err }); });
  });
}

const CASES: Array<{ why: string; env: Record<string, string> }> = [
  { why: "without test login", env: { ORCIE_TEST_BLOCK_FIRST_TURN: "1" } },
  { why: "with a value other than 1", env: { ORCIE_TEST_BLOCK_FIRST_TURN: "yes", ORCIE_TEST_LOGIN: "1" } },
];
it.each(CASES)("ORCIE_TEST_BLOCK_FIRST_TURN stops start-up $why", async ({ env }) => {
  const r = await start(env);
  expect(r.code).not.toBe(0);
  expect(r.code).not.toBe(null); // it exited by itself, before serving
  expect(r.err).toContain("ORCIE_TEST_BLOCK_FIRST_TURN is a test-only setting");
}, 20_000);
