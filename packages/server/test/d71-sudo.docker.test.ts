// D71 against a real Docker engine: with sudo on, `sudo -n true` works as the container's user. Opt-in: ORCIE_SUDO_DOCKER=1 and
// ORCIE_SUDO_IMAGE (a local agent image built from packages/agent/Dockerfile). The fake-engine tests passed while sudo was broken
// (commander on acceptance, cee94d0: no /etc/shadow line, so pam_unix refused the account); this runs the real thing.
import { afterAll, describe, expect, it } from "vitest";
import { agentSecurityFlags, cliExec, createDockerRuntime, SUDO_RO_DIRS, sudoUserScript } from "../src/adapters/docker-runtime.js";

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

  // D152: the real container, started the way the server starts it. Root can't write Orcie's own files or remount them.
  it("D152: as root in a sudo container, Orcie's files are read-only and can't be remounted; ld.so.preload is empty", async () => {
    const id = `orcie-d152-${process.pid}`;
    const rt = createDockerRuntime({ workspaceId: "d152-test", exec });
    names.push(`orcie-${id}`);
    try {
      await rt.ensure({ agentId: id, image: IMAGE, storageDir: "/tmp", env: { AGENT_TOKEN: "t" }, cpus: 1, memoryMb: 512, servicePort: 7000, user: "1001:1002", sudo: true });
      const name = (await exec(["ps", "-a", "--filter", "label=com.automapal.orcie.workspace=d152-test", "--format", "{{.Names}}"])).stdout.trim().split("\n")[0]!;
      names.push(name);
      for (const d of SUDO_RO_DIRS) {
        if ((await exec(["exec", "-u", "0", name, "test", "-d", d])).code !== 0) continue;
        const w = await exec(["exec", "-u", "0", name, "sh", "-c", `touch ${d}/x`]);
        expect(w.code, `${d} must be read-only`).not.toBe(0);
        expect((await exec(["exec", "-u", "0", name, "mount", "-o", "remount,rw", d])).code, `${d} must not remount`).not.toBe(0);
      }
      expect((await exec(["exec", "-u", "0", name, "sh", "-c", "test ! -s /etc/ld.so.preload"])).code).toBe(0);
      // root can still write elsewhere (this is sudo), e.g. /etc/ld.so.preload itself: which is why the server checks it each start
      expect((await exec(["exec", "-u", "0", name, "sh", "-c", "touch /etc/orcie-probe"])).code).toBe(0);
    } finally { await rt.removeWorkspace?.().catch(() => undefined); }
  }, 240_000);
});
