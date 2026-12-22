// #194: the per-agent disk limit on a Linux `setup --server` box, with the real defaults (20 GB /data, 2 GB browser) and a real
// Docker engine. Opt-in: ORCIE_DISK_DOCKER=1 and ORCIE_DISK_IMAGE (a local agent image). It skips itself (with the reason) where
// loop mounts can't work: not Linux, no /dev/loop-control, or rootless Docker. Walk: docs/walks/194-linux-disk.md.
// The disk files are sparse, so the 20 GB and 2 GB checks take almost no host space; the "full disk" checks use a 1 GB disk.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDisks, DISK_DEFAULT_GB } from "../src/adapters/agent-disks.js";
import { cliExec } from "../src/adapters/docker-runtime.js";

const IMAGE = process.env["ORCIE_DISK_IMAGE"] ?? "";
/** Why loop mounts can't work here, or undefined when they can. */
function loopUnsupported(): string | undefined {
  if (process.platform !== "linux") return "not Linux";
  if (!existsSync("/dev/loop-control")) return "no /dev/loop-control (modprobe loop)";
  try {
    if (/rootless/.test(execFileSync("docker", ["info", "--format", "{{json .SecurityOptions}}"], { encoding: "utf8", timeout: 20_000 }))) return "Docker is rootless";
  } catch { return "docker info failed"; }
  return undefined;
}
const why = process.env["ORCIE_DISK_DOCKER"] !== "1" ? "ORCIE_DISK_DOCKER=1 not set" : IMAGE === "" ? "ORCIE_DISK_IMAGE not set" : loopUnsupported();
if (why !== undefined) console.warn(`agent-disks-linux: skipped: ${why}`);

const exec = cliExec();
const ws = `disklinux${process.pid}`;
const disks = createDisks({ exec, workspaceId: ws, containerName: (a) => `automapal-orcie-${ws}-${a}`, label: `com.automapal.orcie.workspace=${ws}` });
const user = "1000:1000";
const GB = 1024 ** 3;
const sh = async (vol: string, dst: string, cmd: string) => exec(["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", user, "--mount", `type=volume,src=${vol},dst=${dst}`, "--entrypoint", "sh", "--", IMAGE, "-c", cmd], undefined, 120_000);
let root: string;
let dir: string;

describe.skipIf(why !== undefined)("per-agent disk on a Linux server box", () => {
  beforeAll(() => {
    const base = process.env["ORCIE_DISK_TEST_DIR"] ?? join(homedir(), ".cache");
    mkdirSync(base, { recursive: true });
    root = mkdtempSync(join(base, "orcie-disk-linux-"));
    dir = join(root, "disks");
  });
  afterAll(async () => {
    for (const a of ["big", "full", "other"]) for (const k of ["data", "browser"] as const) await disks.release(a, k, dir, IMAGE).catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  });

  it("the defaults are 20 GB for /data and 2 GB for the browser profile, as real ext4 mounts", async () => {
    expect(DISK_DEFAULT_GB).toEqual({ data: 20, browser: 2 });
    const d = await disks.ensure({ agentId: "big", kind: "data", dir, gb: DISK_DEFAULT_GB.data, user, image: IMAGE });
    const b = await disks.ensure({ agentId: "big", kind: "browser", dir, gb: DISK_DEFAULT_GB.browser, user, image: IMAGE });
    expect(statSync(disks.file("big", "data", dir)).size).toBe(20 * GB);
    expect(statSync(disks.file("big", "browser", dir)).size).toBe(2 * GB);
    expect(statSync(disks.file("big", "data", dir)).blocks * 512).toBeLessThan(GB); // sparse: only what is written takes space
    const kb = async (vol: string, dst: string) => Number((await sh(vol, dst, `df -Pk ${dst} | tail -1 | awk '{print $2}'`)).stdout.trim());
    expect(await kb(d, "/data")).toBeGreaterThan(18 * 1024 * 1024);
    expect(await kb(d, "/data")).toBeLessThan(20 * 1024 * 1024);
    expect(await kb(b, "/browser")).toBeGreaterThan(1.8 * 1024 * 1024);
    expect(await kb(b, "/browser")).toBeLessThan(2 * 1024 * 1024);
    expect((await sh(d, "/data", "grep ' /data ' /proc/mounts")).stdout).toMatch(/ ext4 /);
  }, 300_000);

  it("a full disk stops only that agent: the other agent still writes, and the host keeps its space", async () => {
    const full = await disks.ensure({ agentId: "full", kind: "data", dir, gb: 1, user, image: IMAGE });
    const other = await disks.ensure({ agentId: "other", kind: "data", dir, gb: 1, user, image: IMAGE });
    const r = await sh(full, "/data", "dd if=/dev/zero of=/data/fill bs=1M count=2000 2>&1; echo exit=$?");
    expect(r.stdout).toMatch(/No space left on device/);
    expect((await sh(full, "/data", "echo more > /data/x 2>&1; echo exit=$?")).stdout).toMatch(/No space left on device|exit=[1-9]/);
    expect((await sh(other, "/data", "echo fine > /data/ok && cat /data/ok")).stdout).toBe("fine\n");
    expect(statSync(disks.file("full", "data", dir)).size).toBe(GB); // the image never grows past its size
    expect(statSync(disks.file("other", "data", dir)).blocks * 512).toBeLessThan(GB / 4);
  }, 300_000);

  it("the disk survives a restart: detached (as when the engine restarts), then attached again with the files kept", async () => {
    const v = await disks.ensure({ agentId: "other", kind: "data", dir, gb: 1, user, image: IMAGE });
    await sh(v, "/data", "echo kept > /data/k; echo fine > /data/ok"); // writes both files itself, so it runs on its own
    await disks.release("other", "data", dir, IMAGE);
    const again = await disks.ensure({ agentId: "other", kind: "data", dir, gb: 1, user, image: IMAGE });
    expect((await sh(again, "/data", "cat /data/k /data/ok")).stdout).toBe("kept\nfine\n");
  }, 300_000);
});
