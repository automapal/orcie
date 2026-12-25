// #231: install.sh run as root installs system-wide by default (/opt/orcie, /usr/local/bin), anyone else as before; and the
// `sudo orcie setup` on Linux is the server setup (was: stopped and pointed to `--server`). install.sh runs for real against a local release host,
// with a fake `id` first on PATH to play root, so nothing here ever needs (or uses) root. Author: automapal-orcie-be-3.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { rootMeansServer } from "../../src/cli/server-install.js";

const repo = join(__dirname, "../../../..");
const V = "0.9.2";
const tmps: string[] = [];
afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); tmps.push(d); return d; };
const which = (c: string) => { const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() : undefined; };
const TOOLS = ["sh", "cp", "mkdir", "rm", "mv", "cat", "tar", "gzip", "grep", "cut", "tr", "sed", "mktemp", "uname", "chmod", "printf", "head", "sha256sum", "shasum", "dirname", "ln", "wc", "env", "curl"]; // no node: the single binary needs none (#643 step 5) [automapal-orcie-be-4]

/** A release host laid out like GitHub's: latest/download/LATEST and download/vX.Y.Z/ with the single binary for this machine and
 * its sha256 (#643 step 5: no package any more [automapal-orcie-be-4]). */
const BIN = `orcie-${V}-${process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
function host(o: { badSum?: boolean } = {}) {
  const h = tmp("orcie-rel-");
  mkdirSync(join(h, "latest", "download"), { recursive: true }); writeFileSync(join(h, "latest", "download", "LATEST"), `${V}\n`);
  const d = join(h, "download", `v${V}`); mkdirSync(d, { recursive: true });
  const bin = join(d, BIN);
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = --release ] && { printf '%s\\n%s\\n' "${V}" 0123456789abcdef0123456789abcdef01234567; exit 0; }\necho orcie\n`); // it names its commit as a release binary does (`--release`), which install.sh writes into RELEASE [automapal-orcie-be-4]
  const sum = o.badSum ? "0".repeat(64) : createHash("sha256").update(readFileSync(bin)).digest("hex");
  writeFileSync(`${bin}.sha256`, `${sum}  ${BIN}\n`);
  return h;
}

/** install.sh as user `uid` (a fake `id` answers for it), with the real tools and this machine's Node on PATH. */
function install(uid: number, o: { env?: Record<string, string>; args?: string[]; badSum?: boolean; umask?: string } = {}) {
  const home = tmp("orcie-home-"), bin = tmp("orcie-path-");
  for (const t of TOOLS) { const w = which(t); if (w) symlinkSync(w, join(bin, t)); }
  writeFileSync(join(bin, "id"), `#!/bin/sh\ncase "$1" in -u) echo ${uid} ;; -un) echo ${uid === 0 ? "root" : "tester"} ;; *) echo "uid=${uid}" ;; esac\n`); chmodSync(join(bin, "id"), 0o755);
  const script = join(repo, "scripts/install.sh");
  const r = spawnSync("sh", ["-c", `umask ${o.umask ?? "022"}; exec sh "$0" "$@"`, script, "--yes", ...(o.args ?? [])], {
    encoding: "utf8", timeout: 60_000,
    env: { PATH: bin, HOME: home, ORCIE_SKIP_DOCKER: "1", ORCIE_RELEASES: host({ badSum: o.badSum === true }), ...(o.env ?? {}) },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, home };
}
const ROOT_LINE = "Running as root: installing system-wide to /opt/orcie, with the command in /usr/local/bin.";
const nextLine = (uid: number) => (uid === 0 && process.platform === "linux" ? "Next:  sudo orcie setup" : "Next:  orcie setup");

describe("#231 install.sh as root", { timeout: 60_000 }, () => {
  it("defaults to /opt/orcie and /usr/local/bin, says so in one line, before anything is downloaded or written", () => {
    // A binary that fails its checksum: the run stops before writing, so it never touches /opt even where tests run as root.
    const r = install(0, { badSum: true });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain(ROOT_LINE);
    expect(r.out.indexOf(ROOT_LINE)).toBeLessThan(r.out.indexOf("Downloading"));
    expect(r.out).toContain("didn't match its checksum; nothing installed");
    expect(existsSync(join(r.home, ".local"))).toBe(false);
  });

  it("a folder given with ORCIE_INSTALL_DIR/ORCIE_BIN_DIR or --dir still wins, with no root line; the program is readable by the service user even under umask 077", () => {
    const d = tmp("orcie-sys-");
    const r = install(0, { env: { ORCIE_INSTALL_DIR: join(d, "opt"), ORCIE_BIN_DIR: join(d, "bin") }, umask: "077" });
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain("Running as root");
    expect(readFileSync(join(d, "bin", "orcie"), "utf8")).toContain(`exec "${join(d, "opt", "releases", V)}/orcie"`);
    expect(r.out).toContain(nextLine(0));
    for (const p of [join(d, "opt"), join(d, "opt", "releases", V), join(d, "opt", "releases", V, "orcie"), join(d, "bin", "orcie")]) {
      const m = statSync(p).mode & 0o777;
      expect(m & 0o022, p).toBe(0); // nobody but the owner writes it
      expect(m & 0o005, p).toBe(0o005); // the service user can read (and run) it
    }
    const r2 = install(0, { args: ["--dir", join(d, "other")], env: { ORCIE_BIN_DIR: join(d, "bin2") } });
    expect(r2.status, r2.out).toBe(0);
    expect(r2.out).not.toContain("Running as root");
    expect(existsSync(join(d, "other", "releases", V, "RELEASE"))).toBe(true);
  });

  it("anyone else: unchanged, into their own home, with no root line and plain `orcie setup` next", () => {
    const r = install(1000);
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain("Running as root");
    expect(existsSync(join(r.home, ".local", "share", "automapal-orcie", "install", "releases", V, "RELEASE"))).toBe(true);
    expect(existsSync(join(r.home, ".local", "bin", "orcie"))).toBe(true);
    expect(r.out).toContain("Next:  orcie setup\n");
  });

  it("lead #201: a non-root Linux install points to the root install for a server (sudo can't find ~/.local/bin); root and macOS don't", () => {
    const SERVER = "For a server on your network (https, cloud link): curl -fsSL https://orcie.automapal.com/releases/install.sh | sudo sh, then sudo orcie setup.";
    const user = install(1000);
    expect(user.status, user.out).toBe(0);
    if (process.platform === "linux") expect(user.out).toContain(`Next:  orcie setup\n${SERVER}\n`);
    else expect(user.out).not.toContain(SERVER);
    const d = tmp("orcie-sys-");
    const root = install(0, { env: { ORCIE_INSTALL_DIR: join(d, "opt"), ORCIE_BIN_DIR: join(d, "bin") } });
    expect(root.status, root.out).toBe(0);
    expect(root.out).not.toContain(SERVER);
  });
});

describe("sudo orcie setup on Linux is the server setup (owner, 2026-12-18)", () => {
  it("root on Linux means server mode; anyone else, and every other OS, keeps the desktop setup", () => {
    expect(rootMeansServer("linux", 0)).toBe(true);
    expect(rootMeansServer("linux", 1000)).toBe(false);
    expect(rootMeansServer("darwin", 0)).toBe(false);
    expect(rootMeansServer("win32", undefined)).toBe(false);
  });
  it("the CLI goes to serverSetup for --server or root on Linux, before the desktop setup, and no longer refuses", () => {
    const src = readFileSync(join(repo, "packages/server/src/cli/orcie.ts"), "utf8");
    const at = src.indexOf('case "setup": {');
    expect(at).toBeGreaterThan(0);
    const block = src.slice(at, src.indexOf("\n    }", at));
    expect(block).toMatch(/const server = flag\("--server"\) \|\| rootMeansServer\(process\.platform, process\.getuid\?\.\(\)\)/);
    expect(block.indexOf("if (server) return serverSetup(")).toBeLessThan(block.indexOf("return setup("));
    expect(block).not.toContain("Nothing changed");
  });
});
