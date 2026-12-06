// D71 against a real Docker engine: with sudo on, `sudo -n true` works as the container's user. Opt-in: ORCIE_SUDO_DOCKER=1 and
// ORCIE_SUDO_IMAGE (a local agent image built from packages/agent/Dockerfile). The fake-engine tests passed while sudo was broken
// (commander on acceptance, cee94d0: no /etc/shadow line, so pam_unix refused the account); this runs the real thing.
import { afterAll, describe, expect, it } from "vitest";
import { agentSecurityFlags, cliExec, sudoUserScript } from "../src/adapters/docker-runtime.js";

const ON = process.env["ORCIE_SUDO_DOCKER"] === "1";
const IMAGE = process.env["ORCIE_SUDO_IMAGE"] ?? "";
const exec = cliExec();
const names: string[] = [];
const start = async (extra: string[]) => {
  const name = `orcie-d71-test-${process.pid}-${names.length}`;
  names.push(name);
  const r = await exec(["run", "-d", "--name", name, "--network", "none", "--user", "1001:1002", ...extra, "--entrypoint", "sleep", "--", IMAGE, "300"], undefined, 120_000);
  expect(r.code, r.stderr).toBe(0);
  return name;
};

describe.skipIf(!ON)("D71 sudo on real Docker", () => {
  afterAll(async () => { for (const n of names) await exec(["rm", "-f", n]).catch(() => undefined); });

  it("with sudo on: the user is added as root, then `sudo -n true` as that user exits 0 and `sudo -n id -u` is 0", async () => {
    const name = await start(agentSecurityFlags(true));
    expect((await exec(["exec", "-u", "0", name, "sh", "-c", sudoUserScript("1001", "1002")])).code).toBe(0);
    const r = await exec(["exec", name, "sudo", "-n", "true"]);
    expect(r.code, r.stderr).toBe(0);
    expect((await exec(["exec", name, "sudo", "-n", "id", "-u"])).stdout.trim()).toBe("0");
    // Run twice (a restart of the same container): no second passwd or shadow line.
    await exec(["exec", "-u", "0", name, "sh", "-c", sudoUserScript("1001", "1002")]);
    expect((await exec(["exec", "-u", "0", name, "sh", "-c", "grep -c '^agent:' /etc/passwd; grep -c '^agent:' /etc/shadow"])).stdout).toBe("1\n1\n");
  }, 180_000);

  it("with sudo off (no capabilities, no-new-privileges): `sudo -n true` fails", async () => {
    const name = await start(agentSecurityFlags(false));
    expect((await exec(["exec", name, "sudo", "-n", "true"])).code).not.toBe(0);
  }, 180_000);
});
