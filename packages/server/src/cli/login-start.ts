// Windows audit B5: what the logon task runs: node login-start.js <dataDir> <workspace>. A console program started by a task has
// a visible window for as long as it runs, so this starts `orcie watch` hidden and detached, with its output in watch.log, and
// exits at once.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { selfArgs } from "./self-spawn.js";

const [dataDir, workspace] = process.argv.slice(2);
if (!dataDir || !workspace) { process.exitCode = 2; }
else {
  mkdirSync(dataDir, { recursive: true });
  const fd = openSync(join(dataDir, "watch.log"), "a", 0o600);
  const child = spawn(process.execPath, selfArgs(join(dirname(fileURLToPath(import.meta.url)), "orcie.js"), ["watch"]), {
    detached: true, windowsHide: true, stdio: ["ignore", fd, fd],
    env: { ...process.env, ORCIE_DATA_DIR: dataDir, ORCIE_WORKSPACE: workspace },
  });
  child.unref(); closeSync(fd);
}
