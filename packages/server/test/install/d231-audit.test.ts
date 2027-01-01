// #231/#213 audit (Q32): a bare Linux server, one test per criterion. #231: install.sh as root installs system-wide and says so,
// `sudo orcie setup` is the server setup with or without --server/--headless, a home-folder install is told the exact reinstall,
// and the docs and site give the same two commands. #213: on a bare box (root's short PATH, no system npm or Claude CLI) setup and
// sign-in use absolute paths and Orcie's own Node. A criterion that holds is a plain `it`; a gap is an `it.fails` that passes
// once the gap is closed (then it should become a plain `it`). install.sh runs for real against a local release host with a fake
// `id` playing root, as test/install/d231-root-install.test.ts does; nothing here needs root. Author: [automapal-orcie-be]
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudeSignInPlan, locateBin, signInCommand } from "../../src/adapters/claude-provider.js";
import { REINSTALL, rootMeansServer, serverSetup, systemBin, type ServerIo } from "../../src/cli/server-install.js";

const repo = resolve(import.meta.dirname, "../../../..");
const read = (p: string) => readFileSync(join(repo, p), "utf8");
const tmps: string[] = [];
afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); tmps.push(d); return d; };
const which = (c: string) => { const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() : undefined; };
const TOOLS = ["sh", "cp", "mkdir", "rm", "mv", "cat", "tar", "gzip", "grep", "cut", "tr", "sed", "mktemp", "uname", "chmod", "printf", "head", "sha256sum", "shasum", "dirname", "ln", "wc", "env", "curl"];

/** install.sh as user `uid` against a release whose binary fails its checksum: it stops before writing anything, even as real root. */
function install(uid: number) {
  const home = tmp("orcie-q32-home-"), bin = tmp("orcie-q32-path-"), rel = tmp("orcie-q32-rel-");
  for (const t of TOOLS) { const w = which(t); if (w) symlinkSync(w, join(bin, t)); }
  writeFileSync(join(bin, "id"), `#!/bin/sh\ncase "$1" in -u) echo ${uid} ;; -un) echo ${uid === 0 ? "root" : "tester"} ;; *) echo "uid=${uid}" ;; esac\n`); chmodSync(join(bin, "id"), 0o755);
  const V = "0.9.2", name = `orcie-${V}-${process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
  mkdirSync(join(rel, "latest", "download"), { recursive: true }); writeFileSync(join(rel, "latest", "download", "LATEST"), `${V}\n`);
  const d = join(rel, "download", `v${V}`); mkdirSync(d, { recursive: true });
  writeFileSync(join(d, name), "#!/bin/sh\necho orcie\n"); writeFileSync(join(d, `${name}.sha256`), `${"0".repeat(64)}  ${name}\n`);
  const r = spawnSync("sh", [join(repo, "scripts/install.sh"), "--yes"], { encoding: "utf8", timeout: 60_000, env: { PATH: bin, HOME: home, ORCIE_SKIP_DOCKER: "1", ORCIE_RELEASES: rel } });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, home };
}
const ROOT_LINE = "Running as root: installing system-wide to /opt/orcie, with the command in /usr/local/bin.";

/** A root Linux box with systemd, just enough for serverSetup's checks before it changes anything. */
function box(o: Partial<ServerIo> = {}) {
  const out: string[] = []; const ran: string[] = [];
  const files = new Set(["/etc/os-release", "/run/systemd/system", "/usr/bin/docker"]);
  const io: ServerIo = {
    platform: "linux", arch: "x64", uid: 0, interactive: false, launcher: "/opt/orcie/orcie", root: "/opt/orcie", path: "/usr/local/bin:/usr/bin:/bin",
    exists: (p) => files.has(p), stat: () => ({ uid: 0, mode: 0o755 }), read: (p) => (p === "/etc/os-release" ? 'ID=ubuntu\nVERSION_ID="24.04"\n' : undefined),
    write: () => {}, mkdir: () => {}, remove: () => {},
    run: async (cmd, args) => { ran.push([cmd, ...args].join(" ")); return { code: 0, stdout: "", stderr: "" }; },
    ask: async () => "", log: (l) => out.push(l), ...o,
  };
  return { io, out, ran };
}

describe("#231 root install and server setup", { timeout: 60_000 }, () => {
  it("(a) install.sh as root says it installs system-wide, once, before it downloads, and writes nothing under HOME", () => {
    const r = install(0);
    expect(r.status).not.toBe(0);
    expect(r.out.split(ROOT_LINE)).toHaveLength(2);
    expect(r.out.indexOf(ROOT_LINE)).toBeLessThan(r.out.indexOf("Downloading"));
    expect(existsSync(join(r.home, ".local"))).toBe(false);
    expect(install(1000).out).not.toContain("Running as root");
  });

  it("(b) `sudo orcie setup` is the server setup: --server and --headless change nothing, and it opens no browser", () => {
    expect(rootMeansServer("linux", 0)).toBe(true);
    expect(rootMeansServer("linux", 1000)).toBe(false);
    expect(rootMeansServer("darwin", 0)).toBe(false);
    const cli = read("packages/server/src/cli/orcie.ts");
    expect(cli).toContain('const server = flag("--server") || rootMeansServer(process.platform, process.getuid?.());');
    expect(cli).toMatch(/if \(server\) return serverSetup\(serverIo\(\), serverFlags\(\)\);\s*return setup\(/);
    // The binary hands all four to the CLI alike (the CLI decides, above).
    const sea = createRequire(import.meta.url)(join(repo, "tools/sea-launcher.cjs")) as { serverPlan(argv: string[], f: unknown): unknown };
    const f = { env: { PATH: "/usr/bin:/bin" }, uid: 0, user: "root", platform: "linux", home: "/root", exe: "/opt/orcie/releases/1/orcie", envFile: null, isExe: (p: string) => p === "/usr/sbin/runuser" };
    const plans = [["setup"], ["setup", "--server"], ["setup", "--headless"], ["setup", "--headless", "--server"]].map((a) => sea.serverPlan(a, f));
    for (const p of plans) expect(p).toEqual(plans[0]);
    expect(read("packages/server/src/cli/server-install.ts")).not.toMatch(/xdg-open|openBrowser|\bopen\(/);
  });

  it("(c) a home-folder install is refused with the exact system-wide reinstall, and nothing runs", async () => {
    const b = box({ root: "/home/me/orcie", launcher: "/home/me/orcie/orcie" });
    expect(await serverSetup(b.io, { yes: true })).toBe(1);
    expect(b.out.join("\n")).toContain(REINSTALL);
    expect(b.out.join("\n")).toContain("Nothing changed.");
    expect(b.ran).toEqual([]);
  });

  it("(c) the home-folder refusal gives the two commands in order: the root reinstall, then `sudo orcie setup`", async () => {
    const b = box({ root: "/home/me/orcie", launcher: "/home/me/orcie/orcie" });
    await serverSetup(b.io, { yes: true });
    const t = b.out.join("\n"); const at = t.indexOf(REINSTALL);
    expect(at).toBeGreaterThan(-1);
    expect(t.indexOf("sudo orcie setup", at)).toBeGreaterThan(at);
  });

  it("(d) the site and both install docs give the two commands in order: the root reinstall, then `sudo orcie setup`", () => {
    for (const f of ["site/index.html", "site/download.html", "docs/INSTALL.md", "docs/publish/INSTALL.md"]) {
      const t = read(f); const at = t.indexOf(REINSTALL);
      expect(at, f).toBeGreaterThan(-1);
      expect(t.indexOf("sudo orcie setup", at), f).toBeGreaterThan(at);
    }
  });
});

describe("#213 a bare server: absolute paths, no system npm or Claude CLI", () => {
  it("setup's system commands resolve to absolute paths on the unit's PATH (useradd, runuser in /usr/sbin)", () => {
    const have = new Set(["/usr/sbin/useradd", "/usr/sbin/runuser", "/usr/bin/docker"]);
    const path = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
    expect(systemBin("useradd", path, (p) => have.has(p))).toBe("/usr/sbin/useradd");
    expect(systemBin("runuser", path, (p) => have.has(p))).toBe("/usr/sbin/runuser");
    expect(systemBin("/usr/bin/docker", "", () => false)).toBe("/usr/bin/docker");
  });

  it("Claude sign-in runs the CLI it found by absolute path (SUDO_USER's ~/.local/bin too), else the agent image via absolute docker", () => {
    const found = locateBin("claude", { env: { PATH: "/usr/bin:/bin", SUDO_USER: "ann" }, nodeDir: "/opt/orcie/node/bin", exists: (p) => p === "/home/ann/.local/bin/claude" });
    expect(found).toBe("/home/ann/.local/bin/claude");
    expect(signInCommand({ claudeBin: found! })).toEqual({ cmd: "/home/ann/.local/bin/claude", args: ["setup-token"] });
    const none = claudeSignInPlan({ paste: false, dockerBin: "/usr/bin/docker", image: "orcie-agent:1" });
    expect(none.signInCmd?.cmd).toBe("/usr/bin/docker");
    expect(none.signInCmd?.args).toContain("orcie-agent:1");
    expect(none.notice).toMatch(/inside the agent image/);
  });

  it("npm is Orcie's own (next to its Node), and doctor says plainly no system npm or Claude CLI is needed", () => {
    expect(read("packages/server/src/cli/orcie.ts")).toContain('npmBin: join(dirname(process.execPath), "npm")');
    expect(read("packages/server/src/cli/fleet.ts")).toContain("Server setup and Claude sign-in do not need a system npm or Claude CLI.");
  });

  it("the web UI's server sign-in command is Orcie's own, not an npm install", () => {
    const web = read("apps/web/src/Providers.tsx");
    expect(web).toContain('CLAUDE_SERVER_COMMAND = "sudo orcie provider signin claude"');
    expect(web.match(/CLAUDE_SERVER_COMMAND = "[^"]*"/)?.[0]).not.toContain("npm");
  });
});
