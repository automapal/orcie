// #213 audit (Q178): a server install on a bare box under sudo. One test per criterion of the issue. A criterion that holds is
// a plain `it`; a gap is an `it.fails` naming it. Setup runs the shipped serverSetup on a fake root box whose programs live only
// in /usr/bin and /usr/sbin (root's secure_path under sudo) and Orcie's bundled Node folder; sign-in runs the shipped locateBin
// and claudeSignInPlan the way orcie.ts wires them; the doctor runs the shipped `orcie doctor`. A live walk needs a fresh
// Ubuntu box with sudo. Author: [automapal-orcie-be-2]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serverSetup, unitPath, type ServerIo } from "../../src/cli/server-install.js";
import { claudeSignInPlan, locateBin } from "../../src/adapters/claude-provider.js";
import { doctor } from "../../src/cli/fleet.js";
import type { Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";

const NODE_DIR = "/opt/orcie/node/bin";
const SECURE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin";
const SYSTEM = ["useradd", "usermod", "id", "getent", "runuser", "systemctl", "modprobe", "apparmor_parser", "docker", "groupadd", "chown", "chmod", "install", "loginctl", "ip", "uname"];

/** A fresh Ubuntu box as root: every system program in /usr/bin or /usr/sbin, docker installed, Orcie's bundled Node. */
function box() {
  const files = new Map<string, string>([["/etc/os-release", 'NAME="Ubuntu"\nID=ubuntu\nVERSION_ID="24.04"\n'], ["/run/systemd/system", ""], ["/dev/loop-control", ""],
    [`${NODE_DIR}/node`, ""], [`${NODE_DIR}/npm`, ""], ...SYSTEM.flatMap((c) => [[`/usr/bin/${c}`, ""], [`/usr/sbin/${c}`, ""]] as Array<[string, string]>)]);
  const ran: Array<{ cmd: string; args: readonly string[] }> = []; const users = new Set<string>(); let docker = false;
  const io: ServerIo = {
    platform: "linux", arch: "x64", uid: 0, interactive: true, launcher: "/opt/orcie/orcie", root: "/opt/orcie", path: unitPath(NODE_DIR),
    exists: (p) => files.has(p), stat: () => ({ uid: 0, mode: 0o755 }), read: (p) => files.get(p),
    write: (p, c) => { files.set(p, c); }, mkdir: (p) => { files.set(p, ""); },
    remove: (p) => { for (const k of [...files.keys()]) if (k === p || k.startsWith(`${p}/`)) files.delete(k); },
    run: async (cmd, args) => {
      ran.push({ cmd, args }); const name = basename(cmd);
      if (name === "id" && args[0] === "-u") return { code: users.has(args[1]!) ? 0 : 1, stdout: "", stderr: "" };
      if (name === "id" && args[0] === "-nG") return { code: 0, stdout: docker ? "orcie docker" : "orcie", stderr: "" };
      if (name === "getent") return { code: 0, stdout: "docker:x:1", stderr: "" };
      if (name === "runuser" && args.slice(-3).join(" ") === "lan link --url") return { code: 0, stdout: "http://192.168.1.20:7787/\n", stderr: "" };
      if (name === "useradd") users.add(args.at(-1)!);
      if (name === "usermod") docker = true;
      return { code: 0, stdout: "", stderr: "" };
    },
    ask: async () => "", log: () => {},
  } as ServerIo;
  return { io, ran };
}

// The doctor's own world: settings in docker mode, no running server, and `run` answering per program.
let root = ""; let dataDir = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "d213-")); dataDir = join(root, ".data"); mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8090, mode: "docker", image: "orcie-agent:1", model: "m", dockerNamespace: "ns" })); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
async function doctorSays(run: Deps["run"]): Promise<string> {
  const out: string[] = [];
  const deps: Deps = { root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
    prebuilt: true, os: "linux", npmBin: `${NODE_DIR}/npm`, log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f, run,
    portFree: async () => true, get: async () => undefined, post: async () => ({ status: 200, body: {} }), spawnServer: () => 8, alive: () => false,
    signal: () => {}, sleep: async () => {}, signInClaude: async () => {} };
  await doctor(deps);
  return out.join("\n");
}
const ok = { code: 0, stdout: "1.0\n", stderr: "" }; const missing = { code: 127, stdout: "", stderr: "not found" };

describe("#213 audit: server setup and Claude sign-in on a bare box under sudo", () => {
  it("1: `sudo orcie setup --server` runs every program by absolute path, never a bare name on root's secure_path", async () => {
    const b = box();
    expect(await serverSetup(b.io, { yes: true })).toBe(0);
    expect(b.ran.length).toBeGreaterThan(5);
    expect(b.ran.filter((r) => !r.cmd.startsWith("/")).map((r) => r.cmd)).toEqual([]);
    expect(b.ran.some((r) => r.cmd === "/usr/bin/docker" || r.cmd === "/usr/sbin/docker")).toBe(true);
  });
  it("1b: its first-run steps as orcie run the launcher by absolute path with the bundled Node folder on PATH", async () => {
    const b = box();
    expect(await serverSetup(b.io, { yes: true })).toBe(0);
    const asOrcie = b.ran.filter((r) => basename(r.cmd) === "runuser");
    expect(asOrcie.length).toBeGreaterThan(0);
    for (const r of asOrcie) {
      expect(r.args).toContain("/opt/orcie/orcie");
      expect(r.args.find((a) => a.startsWith("PATH="))!.split(":")).toContain(NODE_DIR);
    }
  });
  it("2: `sudo orcie provider signin claude` finds the user's claude and the system docker by absolute path", () => {
    const have = new Set(["/home/ann/.local/bin/claude", "/usr/bin/docker"]);
    const found = { env: { PATH: SECURE_PATH, SUDO_USER: "ann", HOME: "/root" }, nodeDir: NODE_DIR, exists: (p: string) => have.has(p) };
    const claudeBin = locateBin("claude", found); const dockerBin = locateBin("docker", found);
    expect(claudeBin).toBe("/home/ann/.local/bin/claude"); expect(dockerBin).toBe("/usr/bin/docker");
    expect(claudeSignInPlan({ paste: false, claudeBin: claudeBin!, dockerBin: dockerBin!, image: "orcie-agent:1" }).signInCmd!.cmd).toBe("/home/ann/.local/bin/claude");
    // No claude CLI (a server install): the agent image's CLI, through docker by its absolute path.
    expect(claudeSignInPlan({ paste: false, dockerBin: dockerBin!, image: "orcie-agent:1" }).signInCmd!.cmd).toBe("/usr/bin/docker");
  });
  it.fails("3: gap: with no docker found, sign-in falls back to a bare `docker` (signInCommand's `dockerBin ?? \"docker\"`) instead of saying Docker is missing", () => {
    const found = { env: { PATH: SECURE_PATH, SUDO_USER: "ann" }, nodeDir: NODE_DIR, exists: () => false };
    expect(locateBin("docker", found)).toBeUndefined();
    const plan = claudeSignInPlan({ paste: false, image: "orcie-agent:1" });
    expect(plan.signInCmd === undefined || plan.signInCmd.cmd.startsWith("/")).toBe(true);
    expect(plan.notice ?? "").toMatch(/docker.*(not installed|not found|missing)/i);
  });
  it("4a: the doctor says plainly when Orcie's bundled npm is missing, and that setup and sign-in don't need a system npm", async () => {
    const out = await doctorSays(async (cmd) => (cmd === `${NODE_DIR}/npm` ? missing : ok));
    expect(out).toContain("warn  Bundled npm: Orcie's bundled npm is missing or does not run");
    expect(out).toContain("do not need a system npm or Claude CLI");
  });
  it.fails("4b: gap: with Docker not installed the doctor has no Docker row and never names Docker; it only says the server is not running and to run `orcie up`", async () => {
    const out = await doctorSays(async (cmd) => (basename(cmd) === "docker" ? missing : ok));
    expect(out).toMatch(/docker/i);
    expect(out).toMatch(/(FAIL|warn)\s+Docker: .*(not installed|not found|missing)/i);
  });
});
