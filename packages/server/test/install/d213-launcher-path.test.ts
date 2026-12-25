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
function run(cmd: string, unitText: string | ((sbin: string) => string) | undefined, sbinOnly = false) {
  tmp = mkdtempSync(join(tmpdir(), "d213p-"));
  const bin = join(tmp, "bin"), sbin = join(tmp, "sbin"); mkdirSync(bin); mkdirSync(sbin); mkdirSync(join(tmp, "data"));
  const log = join(tmp, "calls.log");
  const fake = (name: string, body: string, dir = bin) => { writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755); };
  fake("id", 'case "$1" in -u) echo 0 ;; -un) echo root ;; esac');
  fake("systemctl", `echo "systemctl $*" >> "${log}"`);
  fake("runuser", `echo "runuser $0" >> "${log}"; for a in "$@"; do case "$a" in PATH=*) echo "$a" >> "${log}" ;; esac; done`, sbinOnly ? sbin : bin);
  const env = join(tmp, "orcie.env"); writeFileSync(env, `ORCIE_DATA_DIR=${join(tmp, "data")}\nORCIE_PORT=7777\nORCIE_SERVER_MODE=1\n`);
  const unit = join(tmp, "orcie.service"); if (unitText !== undefined) writeFileSync(unit, typeof unitText === "string" ? unitText : unitText(sbin));
  // sbinOnly: a bare root PATH (no sbin folder), as cron, a unit or `env -i` give; the fake runuser is then only on the unit's PATH
  const sudoPath = sbinOnly ? `${bin}:/usr/bin:/bin` : `${bin}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin`;
  const r = spawnSync("bash", [launcher, cmd], { encoding: "utf8", env: { PATH: sudoPath, HOME: tmp, ORCIE_SERVER_ENV_FILE: env, ORCIE_SERVER_UNIT_FILE: unit } });
  let lines: string[] = []; try { lines = readFileSync(log, "utf8").trim().split("\n"); } catch { /* none */ }
  return { rc: r.status, paths: lines.filter((l) => l.startsWith("PATH=")), runusers: lines.filter((l) => l.startsWith("runuser ")), sudoPath, sbin };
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
  // #213 gap 3 [automapal-orcie-be-2]
  for (const cmd of ["status", "restart"]) {
    it(`${cmd}: with a bare root PATH (no sbin folder), runuser is found by its full path on the unit's PATH`, () => {
      const r = run(cmd, (sbin) => unitText(`${sbin}:${svc}`), true);
      expect(r.rc).toBe(0);
      expect(r.runusers).toEqual([`runuser ${join(r.sbin, "runuser")}`]);
    });
  }
});
