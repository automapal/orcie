// Q178 #213 acceptance audit (server, a bare box under sudo). On a bare Ubuntu box `sudo orcie setup --server` and
// `sudo orcie provider signin claude` said "npm/claude: not found": root's secure_path has neither Orcie's Node nor the
// user's ~/.local/bin. Accepted when both call the bundled Node/npm, claude and docker by absolute path (never a bare name
// looked up on root's PATH), and the doctor says plainly which program is missing. One test per criterion: a criterion
// that holds is a plain `it`; a gap is an `it.fails` with the reason, which passes once the gap is closed (then it should
// become a plain `it`). Pure functions and a fake box only; nothing here needs root, Docker or a network.
// test/install/d231-audit.test.ts (Q32) checks the lookups one by one; this one runs whole commands. Author: [automapal-orcie-be]
import { describe, expect, it } from "vitest";
import { claudeSignInPlan, extraBinDirs, locateBin } from "../../src/adapters/claude-provider.js";
import { serverSetup, serverUnit, systemBin, unitDocker, unitPath, type ServerIo } from "../../src/cli/server-install.js";
import { npmCommand } from "../../src/cli/update-npm.js";
import { checkPrerequisites, type Deps } from "../../src/cli/ops.js";

const NODE = "/opt/orcie/node/bin";
/** Root's PATH under sudo on Ubuntu (secure_path): no Orcie Node, no ~/.local/bin. */
const SECURE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin";
/** What a bare Ubuntu 24.04 server has, plus Orcie's own Node and Docker from apt. */
const BARE = ["/usr/sbin/useradd", "/usr/sbin/usermod", "/usr/sbin/userdel", "/usr/sbin/runuser", "/usr/sbin/modprobe", "/usr/sbin/apparmor_parser",
  "/usr/bin/systemctl", "/usr/bin/docker", "/usr/bin/id", "/usr/bin/getent", "/usr/bin/chown", "/usr/bin/chmod", "/usr/bin/install", "/usr/bin/journalctl", `${NODE}/node`, `${NODE}/npm`];

/** A root Linux box with systemd, Docker from apt and Orcie in /opt/orcie; records each command setup runs. */
function box(have: readonly string[] = BARE) {
  const out: string[] = []; const ran: string[] = [];
  const files = new Set(["/etc/os-release", "/run/systemd/system", "/dev/loop-control", ...have]);
  const io: ServerIo = {
    platform: "linux", arch: "x64", uid: 0, interactive: false, launcher: "/usr/local/bin/orcie", root: "/opt/orcie", path: unitPath(NODE),
    exists: (p) => files.has(p), stat: () => ({ uid: 0, mode: 0o755 }), realpath: (p) => p,
    read: (p) => (p === "/etc/os-release" ? 'ID=ubuntu\nVERSION_ID="24.04"\n' : undefined),
    write: () => {}, mkdir: () => {}, remove: () => {},
    run: async (cmd, args) => { ran.push(cmd); return { code: 0, stdout: args[0] === "--version" ? "Docker version 27.5.1\n" : "", stderr: "" }; },
    ask: async () => "y", log: (l) => out.push(l),
  };
  return { io, out, ran };
}

describe("Q178 #213 a bare server under sudo: absolute paths, and the missing program named", () => {
  it("(a) `sudo orcie setup --server` runs every program by absolute path, none by a bare name on root's PATH", async () => {
    const b = box();
    await serverSetup(b.io, { yes: true });
    expect(b.ran.length).toBeGreaterThan(5);
    expect(b.ran.filter((c) => !c.startsWith("/"))).toEqual([]);
    expect(b.ran).toContain("/usr/bin/docker");
    expect(b.ran).toContain("/usr/sbin/runuser");
  });

  it("(a) the service and setup's own runs get Orcie's bundled Node folder on their PATH, and no /snap/bin", () => {
    const path = unitPath(NODE);
    expect(path.split(":")).toContain(NODE);
    expect(path.split(":")).not.toContain("/snap/bin");
    expect(serverUnit("/usr/local/bin/orcie", path)).toContain(`PATH=${path}`);
    expect(systemBin("node", path, (p) => BARE.includes(p))).toBe(`${NODE}/node`);
    expect(systemBin("npm", path, (p) => BARE.includes(p))).toBe(`${NODE}/npm`);
  });

  it("(a) npm for `orcie update` is the one next to Orcie's Node, by absolute path", () => {
    expect(npmCommand(`${NODE}/node`, "linux", (p) => p === `${NODE}/npm`)).toEqual({ cmd: `${NODE}/npm`, shell: false });
  });

  it("(a) setup's Docker is the one the unit's PATH finds, by absolute path; a Docker only in /snap/bin is not taken", () => {
    expect(unitDocker({ path: unitPath(NODE), exists: (p) => BARE.includes(p) })).toBe("/usr/bin/docker");
    expect(unitDocker({ path: unitPath(NODE), exists: (p) => p === "/snap/bin/docker" })).toBeUndefined();
  });

  it("(b) `sudo orcie provider signin claude` finds the sudo-ing user's Claude CLI by absolute path, past root's secure_path", () => {
    const env = { PATH: SECURE_PATH, SUDO_USER: "ann", HOME: "/root" };
    expect(extraBinDirs(env, NODE)).toContain("/home/ann/.local/bin");
    const claude = locateBin("claude", { env, nodeDir: NODE, exists: (p) => p === "/home/ann/.local/bin/claude" });
    expect(claude).toBe("/home/ann/.local/bin/claude");
    expect(claudeSignInPlan({ paste: false, claudeBin: claude!, dockerBin: "/usr/bin/docker", image: "orcie-agent:1" }).signInCmd).toEqual({ cmd: "/home/ann/.local/bin/claude", args: ["setup-token"] });
  });

  it("(b) with no Claude CLI, sign-in runs the agent image's CLI through Docker by absolute path", () => {
    const env = { PATH: SECURE_PATH, SUDO_USER: "ann" };
    const docker = locateBin("docker", { env, nodeDir: NODE, exists: (p) => BARE.includes(p) });
    expect(docker).toBe("/usr/bin/docker");
    const plan = claudeSignInPlan({ paste: false, dockerBin: docker!, image: "orcie-agent:1" });
    expect(plan.signInCmd?.cmd).toBe("/usr/bin/docker");
    expect(plan.notice).toMatch(/Claude CLI is not on this computer/);
  });

  it.fails("(b) gap: with neither Claude CLI nor Docker found, sign-in still spawns a bare `docker` (spawn ENOENT) instead of naming both and going to the paste prompt", () => {
    // claudeSignInPlan gets no dockerBin, and signInCommand falls back to `o.dockerBin ?? "docker"` (claude-provider.ts).
    const plan = claudeSignInPlan({ paste: false, image: "orcie-agent:1" });
    expect(plan.signInCmd === undefined || plan.signInCmd.cmd.startsWith("/")).toBe(true);
    expect(plan.notice ?? "").toMatch(/Docker/);
  });

  it("(c) setup with no usable Docker says plainly that Docker is missing, where it looked and how to install it", async () => {
    const b = box(BARE.filter((p) => p !== "/usr/bin/docker"));
    expect(await serverSetup(b.io, { yes: true })).toBe(1);
    expect(b.out.join("\n")).toMatch(/Docker is not installed where the service looks \(\/usr\/local\/sbin:.*\/opt\/orcie\/node\/bin\)\. Install it .*apt install docker\.io/);
    expect(b.ran.filter((c) => !c.startsWith("/"))).toEqual([]);
  });

  it("(c) the doctor names Orcie's bundled npm when it is missing, and says no system npm or Claude CLI is needed", async () => {
    // The row itself runs in test/ops/fleet-cli.test.ts ("#213 plainly reports when bundled npm is missing"); here its words.
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../src/cli/fleet.ts", import.meta.url), "utf8");
    expect(src).toContain('detail: "Orcie\'s bundled npm is missing or does not run"');
    expect(src).toContain("Server setup and Claude sign-in do not need a system npm or Claude CLI.");
  });

  it.fails("(c) gap: the doctor's program rows say \"not found or not running\" for a program that isn't installed, not plainly that it is missing", async () => {
    // checkPrerequisites (ops.ts) gives one detail for both a missing program (exit 127 / ENOENT) and one that fails.
    const d = { nodeVersion: "v22.12.0", ownNode: true, prebuilt: true, os: "linux",
      run: async () => ({ code: 127, stdout: "", stderr: "git: not found" }) } as unknown as Deps;
    const git = (await checkPrerequisites(d, "docker")).find((c) => c.name === "git")!;
    expect(git.ok).toBe(false);
    expect(git.detail).toMatch(/not installed/);
  });
});
