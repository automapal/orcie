// D121: the npm calls behind `orcie update` and the daily check. Fixed arguments only; the one variable part, the version, is
// checked as x.y.z before it reaches npm. The npm next to this Node is preferred (a login item's PATH often lacks it).
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { renameWithRetry } from "../adapters/platform.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { selfArgs } from "./self-spawn.js";
import { cacheFile, NPM_NAME, validVersion, type UpdateCache } from "./update.js";

export function npmCommand(execPath = process.execPath, platform = process.platform, exists = existsSync): { cmd: string; shell: boolean } {
  if (platform === "win32") {
    const local = join(dirname(execPath), "npm.cmd");
    return { cmd: exists(local) ? `"${local}"` : "npm.cmd", shell: true }; // a .cmd runs only through the shell (Node's CVE-2024-27980 fix)
  }
  const local = join(dirname(execPath), "npm");
  return { cmd: exists(local) ? local : "npm", shell: false };
}

export function npmLatest(timeoutMs = 15_000): Promise<string | undefined> {
  const { cmd, shell } = npmCommand();
  return new Promise((done) => {
    execFile(cmd, ["view", `${NPM_NAME}@latest`, "version", "--json"], { shell, timeout: timeoutMs, maxBuffer: 64 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) return done(undefined);
      try { const v = JSON.parse(String(stdout)) as unknown; done(validVersion(v) ? v : undefined); } catch { done(undefined); }
    });
  });
}

export function npmInstall(prefix: string, version: string): Promise<number> {
  if (!validVersion(version)) return Promise.resolve(2);
  const { cmd, shell } = npmCommand();
  if (shell && /["%&|<>^!\r\n]/.test(prefix)) return Promise.resolve(2); // cmd.exe would read these; our own install path never has them
  const args = ["install", "--global", "--prefix", shell ? `"${prefix}"` : prefix, `${NPM_NAME}@${version}`, "--no-audit", "--no-fund"];
  return new Promise((done) => {
    const p = spawn(cmd, args, { shell, stdio: "inherit", windowsHide: true });
    p.on("error", () => done(1));
    p.on("exit", (code) => done(code ?? 1));
  });
}

export function readCacheText(dataDir: string): string | undefined {
  try { return readFileSync(cacheFile(dataDir), "utf8"); } catch { return undefined; }
}

export function writeCache(dataDir: string, c: UpdateCache): void {
  try {
    mkdirSync(dataDir, { recursive: true });
    const tmp = `${cacheFile(dataDir)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(c), { mode: 0o600 });
    renameWithRetry(tmp, cacheFile(dataDir));
  } catch { /* the check is best effort */ }
}

/**
 * Starts `node update-check.js <dataDir>` detached, so the caller never waits on the registry. `script` defaults to the copy next
 * to this file, right for the CLI; the server (dist/main.js) passes dist/cli/update-check.js.
 */
export function refreshInBackground(dataDir: string, script = join(dirname(fileURLToPath(import.meta.url)), "update-check.js")): void {
  try {
    const p = spawn(process.execPath, selfArgs(script, [dataDir]), { detached: true, stdio: "ignore", windowsHide: true });
    p.on("error", () => { /* best effort */ });
    p.unref();
  } catch { /* best effort */ }
}
