// #213: on a server install, root's re-run of the launcher as the service user carries the unit's PATH, not sudo's
// (whose /snap/bin the unit cannot use), so `sudo orcie <cmd>` finds the same docker and node as the service.
// Author: automapal-orcie-be-2
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { unitPath } from "../../src/cli/server-install.js";

const launcher = join(dirname(fileURLToPath(import.meta.url)), "../../../../orcie");
let tmp = "";
afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); tmp = ""; });

/** Runs the launcher as a fake root on a server install; returns the PATH= each runuser call was given. */
function run(cmd: string, unitText: string | undefined) {
  tmp = mkdtempSync(join(tmpdir(), "d213p-"));
  const bin = join(tmp, "bin"); mkdirSync(bin); mkdirSync(join(tmp, "data"));
  const log = join(tmp, "calls.log");
  const fake = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  fake("id", 'case "$1" in -u) echo 0 ;; -un) echo root ;; esac');
  fake("systemctl", `echo "systemctl $*" >> "${log}"`);
  fake("runuser", `for a in "$@"; do case "$a" in PATH=*) echo "$a" >> "${log}" ;; esac; done`);
  const env = join(tmp, "orcie.env"); writeFileSync(env, `ORCIE_DATA_DIR=${join(tmp, "data")}\nORCIE_PORT=7777\nORCIE_SERVER_MODE=1\n`);
  const unit = join(tmp, "orcie.service"); if (unitText !== undefined) writeFileSync(unit, unitText);
  const sudoPath = `${bin}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin`;
  const r = spawnSync("bash", [launcher, cmd], { encoding: "utf8", env: { PATH: sudoPath, HOME: tmp, ORCIE_SERVER_ENV_FILE: env, ORCIE_SERVER_UNIT_FILE: unit } });
  let paths: string[] = []; try { paths = readFileSync(log, "utf8").trim().split("\n").filter((l) => l.startsWith("PATH=")); } catch { /* none */ }
  return { rc: r.status, paths, sudoPath };
}

const unitText = (path: string) => `[Service]\nEnvironment="HOME=/var/lib/orcie"\nEnvironment="PATH=${path}"\nExecStart=/x watch\n`;

describe("#213 root's re-run as the service user uses the unit's PATH", () => {
  const svc = unitPath("/opt/node/bin");
  for (const cmd of ["status", "doctor", "restart", "up"]) {
    it(`${cmd}: runuser gets the unit's PATH, with no /snap/bin`, () => {
      const r = run(cmd, unitText(svc));
      expect(r.rc).toBe(0);
      expect(r.paths).toEqual([`PATH=${svc}`]);
      expect(r.paths[0]).not.toContain("/snap/bin");
    });
  }
  it("with no unit file yet, it keeps the caller's PATH", () => {
    const r = run("status", undefined);
    expect(r.paths).toEqual([`PATH=${r.sudoPath}`]);
  });
});
