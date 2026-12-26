// #191 QA-1 (be-3's review): install.sh checks a version from GitHub the way the mirror path does (is_ver, so "." and ".."
// never make a download path), and curl follows redirects only to https. Runs the real script with a stand-in curl that
// logs its arguments, so no case touches the network. Author: [automapal-orcie-be].
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const repo = join(__dirname, "../../../..");
const tmps: string[] = [];
afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); tmps.push(d); return d; };
const which = (c: string) => { const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() : undefined; };
const TOOLS = ["sh", "cp", "mkdir", "rm", "mv", "cat", "tar", "gzip", "grep", "cut", "tr", "sed", "mktemp", "uname", "chmod", "id", "printf", "head", "sha256sum", "shasum", "dirname", "ln", "wc", "env"];

/** Runs install.sh with a curl that logs each call's arguments (one line per call) and then fails, or with `ok` writes "x". */
function install(args: string[], env: Record<string, string> = {}, ok = false) {
  const home = tmp("i191-home-"), bin = tmp("i191-path-"), log = join(home, "curl.log");
  for (const t of TOOLS) { const w = which(t); if (w) symlinkSync(w, join(bin, t)); }
  writeFileSync(join(bin, "curl"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n${ok ? `while [ $# -gt 0 ]; do [ "$1" = -o ] && printf x > "$2"; shift; done\nexit 0` : "exit 22"}\n`, { mode: 0o755 });
  const r = spawnSync("sh", [join(repo, "scripts/install.sh"), "--yes", ...args], {
    encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL",
    env: { PATH: bin, HOME: home, ORCIE_SKIP_DOCKER: "1", ORCIE_INSTALL_DIR: join(home, "install"), ORCIE_BIN_DIR: join(home, "bin"), ...env },
  });
  return { ...r, out: `${r.stdout}${r.stderr}`, curl: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}

describe("#191 install.sh from GitHub: the version is checked like the mirror's", { timeout: 60_000 }, () => {
  it("refuses --version . and .. (and other non-X.Y.Z) before anything is downloaded", () => {
    for (const v of [".", "..", "1..2", "1.2", "1.2.3.4"]) {
      const r = install(["--version", v], {}, true); // GitHub answers: the probe would succeed
      expect(r.out, v).toContain(`not a version: ${v}`);
      expect(r.curl, v).toEqual([]);
      const own = install(["--version", v], { ORCIE_RELEASES: tmp("i191-rel-") }); // a host of one's own: no probe
      expect(own.out, v).toContain(`not a version: ${v}`);
    }
  });
  it("refuses a LATEST of . or .. from the releases host", () => {
    for (const v of [".", "..", "1..2"]) {
      const rel = tmp("i191-rel-");
      mkdirSync(join(rel, "latest/download"), { recursive: true });
      writeFileSync(join(rel, "latest/download/LATEST"), `${v}\n`);
      const r = install([], { ORCIE_RELEASES: rel });
      expect(r.status, v).not.toBe(0);
      expect(r.out, v).toContain(`not a version: ${v}`);
    }
  });
});

describe("#191 install.sh's curl follows redirects only to https", { timeout: 60_000 }, () => {
  it("passes --proto-redir =https on the probe and on every download", () => {
    const r = install([], { ORCIE_MIRROR_BASE: "http://127.0.0.1:9/mirror" }); // GitHub "fails", then the mirror's LATEST fails
    expect(r.status).not.toBe(0);
    expect(r.curl).toHaveLength(2);
    expect(r.curl[0]).toContain("--connect-timeout"); // the probe
    expect(r.curl[1]).toContain("http://127.0.0.1:9/mirror/LATEST"); // fetch
    for (const c of r.curl) expect(c).toMatch(/(^| )--proto-redir =https /);
  });
});
