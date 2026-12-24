// #203, spec scenario 30: starting Orcie from a different working folder does not change which version runs: the server always
// reports the version of the installation it belongs to, on one status endpoint that says the release version and the build
// and nothing else. This runs the real built CLI (`orcie up`, then `down`) from a decoy folder that is its own git repository
// and carries a RELEASE file and package.json of another version, and asserts the two values /api/status reports.
// Author: automapal-orcie-be.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../../..");
const cli = join(root, "packages/server/dist/cli/orcie.js");
const isClone = !existsSync(join(root, "RELEASE")) && existsSync(join(root, ".git"));
const built = existsSync(cli) && existsSync(join(root, "packages/server/dist/main.js"));

const freePort = () => new Promise<number>((res, rej) => {
  const s = createServer(); s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
});

let tmp: string; let decoy: string; let data: string; let env: NodeJS.ProcessEnv;
const orcie = (...args: string[]) => execFileSync(process.execPath, ["--no-warnings", cli, ...args], { cwd: decoy, env, encoding: "utf8", timeout: 60_000 });
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "orcie-s30-"));
  decoy = join(tmp, "elsewhere"); data = join(tmp, "data");
  mkdirSync(decoy); mkdirSync(data, { mode: 0o700 }); mkdirSync(join(tmp, "home")); mkdirSync(join(tmp, "config"));
  // The decoy looks like another install: its own commit, a release file and a package version.
  writeFileSync(join(decoy, "RELEASE"), "9.9.9\nfffffff\n");
  writeFileSync(join(decoy, "package.json"), JSON.stringify({ name: "orcie", version: "9.9.9" }));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: decoy, stdio: "ignore", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  git("init", "-q"); git("add", "."); git("commit", "-q", "-m", "decoy");
  env = { PATH: process.env["PATH"], HOME: join(tmp, "home"), XDG_CONFIG_HOME: join(tmp, "config"), ORCIE_DATA_DIR: data, ORCIE_WORKSPACE: "default", TMPDIR: process.env["TMPDIR"] ?? tmpdir() };
});
afterEach(() => {
  try { orcie("down"); } catch { /* not started */ }
  rmSync(tmp, { recursive: true, force: true });
});

describe("spec scenario 30: the server reports its own installation's version, whatever the working folder", () => {
  it.skipIf(!isClone || !built)("`orcie up` from another folder (another repo, RELEASE 9.9.9): /api/status says this install's version and build, and nothing else", async () => {
    const port = await freePort();
    writeFileSync(join(data, "settings.json"), JSON.stringify({ version: 1, port, mode: "fake", image: "orcie-agent:1", model: "m" }), { mode: 0o600 });
    orcie("up");
    const token = readFileSync(join(data, "service-token"), "utf8").trim();
    const r = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { authorization: `Bearer ${token}` } });
    expect(r.status).toBe(200);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    expect(await r.json()).toEqual({ version: "dev", build: `dev+${head}` }); // exactly the two values: no host, path or person
    const decoyHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: decoy, encoding: "utf8" }).trim();
    expect(head).not.toBe(decoyHead);
  }, 90_000);
});
