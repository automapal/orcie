// The per-agent disk limit against a real Docker engine (Colima or Linux). Opt-in: ORCIE_DISK_DOCKER=1 and ORCIE_DISK_IMAGE (a
// local agent image). The folder must be one the engine can see (Colima shares the home folder): ORCIE_DISK_TEST_DIR or ~/.cache.
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDisks, DiskTooSmall } from "../../src/adapters/agent-disks.js";
import { cliExec } from "../../src/adapters/docker-runtime.js";
import { linuxLoopUnsupported, noteSkip } from "../../test-support/disk-loop.js";

const IMAGE = process.env["ORCIE_DISK_IMAGE"] ?? "";
// #194: skips (with the reason) where loop mounts can't work, as agent-disks-linux.docker.test.ts does, instead of failing.
const why = process.env["ORCIE_DISK_DOCKER"] !== "1" ? "ORCIE_DISK_DOCKER=1 not set" : IMAGE === "" ? "ORCIE_DISK_IMAGE not set" : linuxLoopUnsupported();
noteSkip("agent-disks", why);
const exec = cliExec();
let root: string;
const ws = `disktest${process.pid}`;
const label = `com.automapal.orcie.workspace=${ws}`;
const disks = createDisks({ exec, workspaceId: ws, containerName: (a) => `automapal-orcie-${ws}-${a}`, label });
const user = "1000:1000";
const run = async (vol: string, cmd: string) => exec(["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", user, "--mount", `type=volume,src=${vol},dst=/data`, "--entrypoint", "sh", "--", IMAGE, "-c", cmd], undefined, 120_000);

describe.skipIf(why !== undefined)("per-agent disk on real Docker", () => {
  beforeAll(() => {
    const base = process.env["ORCIE_DISK_TEST_DIR"] ?? join(homedir(), ".cache");
    mkdirSync(base, { recursive: true });
    root = mkdtempSync(join(base, "orcie-disk-test-"));
  });
  // Each release is its own volume, file and loop device, so they run in parallel; detaching still takes minutes on a small box.
  afterAll(async () => {
    await Promise.all(["ada", "bo", "cy", "di", "ed"].flatMap((a) => (["data", "browser"] as const).map((k) => disks.release(a, k, join(root, "disks"), IMAGE).catch(() => undefined))));
    rmSync(root, { recursive: true, force: true });
  }, 180_000);

  it("migrates the old folder without following links, enforces the size (dd stops with ENOSPC), keeps the host's space, and grows", async () => {
    const old = join(root, "agents", "ada");
    mkdirSync(join(old, "notes"), { recursive: true });
    writeFileSync(join(old, "notes", "a.txt"), "hello\n");
    symlinkSync("/", join(old, "root-link")); // must be copied as a link, never followed
    const vol = await disks.ensure({ agentId: "ada", kind: "data", dir: join(root, "disks"), gb: 1, user, image: IMAGE, migrateFrom: old });
    let r = await run(vol, "cat /data/notes/a.txt; readlink /data/root-link; test -L /data/root-link && echo is-link; ls /data/root-link/ | head -1 >/dev/null; df -k /data | tail -1");
    expect(r.stdout).toContain("hello\n/\nis-link\n");
    r = await run(vol, "dd if=/dev/zero of=/data/fill bs=1M count=2000 2>&1; echo exit=$?");
    expect(r.stdout).toMatch(/No space left on device/);
    expect(r.stdout).not.toContain("exit=0");
    const file = disks.file("ada", "data", join(root, "disks"));
    expect(statSync(file).size).toBe(1024 ** 3); // the file never grows past its size
    // Grow while attached: the filesystem gets the room.
    await disks.ensure({ agentId: "ada", kind: "data", dir: join(root, "disks"), gb: 2, user, image: IMAGE });
    r = await run(vol, "rm -f /data/fill; df -k /data | tail -1 | awk '{print $2}'");
    expect(Number(r.stdout.trim())).toBeGreaterThan(1.8 * 1024 * 1024);
  }, 300_000);

  it("survives a detach (the engine restarting): attached again after e2fsck, files kept; and packs an archive", async () => {
    const dir = join(root, "disks");
    let vol = await disks.ensure({ agentId: "bo", kind: "data", dir, gb: 1, user, image: IMAGE });
    await run(vol, "echo kept > /data/k");
    await disks.release("bo", "data", dir, IMAGE);
    vol = await disks.ensure({ agentId: "bo", kind: "data", dir, gb: 1, user, image: IMAGE });
    expect((await run(vol, "cat /data/k")).stdout).toBe("kept\n");
    mkdirSync(join(root, "archives"));
    await disks.archive("bo", "data", join(root, "archives"), "bo.tar.gz", user, IMAGE);
    expect(existsSync(join(root, "archives", "bo.tar.gz"))).toBe(true);
  }, 300_000);

  it("two disks detached and attached again in the other order: each agent still sees only its own files (QA 4)", async () => {
    const dir = join(root, "disks");
    const cy = await disks.ensure({ agentId: "cy", kind: "data", dir, gb: 1, user, image: IMAGE });
    const di = await disks.ensure({ agentId: "di", kind: "data", dir, gb: 1, user, image: IMAGE });
    await run(cy, "echo i-am-cy > /data/who"); await run(di, "echo i-am-di > /data/who");
    await disks.release("cy", "data", dir, IMAGE); await disks.release("di", "data", dir, IMAGE);
    const di2 = await disks.ensure({ agentId: "di", kind: "data", dir, gb: 1, user, image: IMAGE }); // di first this time
    const cy2 = await disks.ensure({ agentId: "cy", kind: "data", dir, gb: 1, user, image: IMAGE });
    expect((await run(cy2, "cat /data/who")).stdout).toBe("i-am-cy\n");
    expect((await run(di2, "cat /data/who")).stdout).toBe("i-am-di\n");
  }, 300_000);

  it("the browser profile disk stops a dd fill too, with nosuid,nodev on the mount (QA 5)", async () => {
    const vol = await disks.ensure({ agentId: "cy", kind: "browser", dir: join(root, "disks"), gb: 1, user, image: IMAGE });
    const r = await exec(["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", "--user", user, "--mount", `type=volume,src=${vol},dst=/browser`, "--entrypoint", "sh", "--", IMAGE, "-c", "dd if=/dev/zero of=/browser/fill bs=1M count=2000 2>&1; grep ' /browser ' /proc/mounts"], undefined, 120_000);
    expect(r.stdout).toMatch(/No space left on device/);
    expect(r.stdout).toMatch(/ \/browser ext4 [^ ]*nosuid[^ ]*nodev/);
    expect(statSync(disks.file("cy", "browser", join(root, "disks"))).size).toBe(1024 ** 3);
  }, 300_000);

  it("shrinks offline with the files kept, and refuses a size the files don't fit (Profile's disk field)", async () => {
    const dir = join(root, "disks");
    const vol = await disks.ensure({ agentId: "ed", kind: "data", dir, gb: 2, user, image: IMAGE });
    await run(vol, "dd if=/dev/urandom of=/data/keep bs=1M count=300 2>/dev/null && md5sum /data/keep > /data/keep.md5");
    await expect(disks.shrink({ agentId: "ed", kind: "data", dir, gb: 1, user, image: IMAGE })).resolves.toBeUndefined();
    expect(statSync(disks.file("ed", "data", dir)).size).toBe(1024 ** 3);
    const back = await disks.ensure({ agentId: "ed", kind: "data", dir, gb: 1, user, image: IMAGE });
    expect((await run(back, "cd /data && md5sum -c keep.md5")).stdout).toMatch(/keep: OK/);
    expect(Number((await run(back, "df -Pk /data | tail -1 | awk '{print $2}'")).stdout)).toBeLessThan(1024 * 1024);
    // 2 GB again, 1.2 GB of files, then 1 GB: refused, and the disk keeps its size and its files.
    await disks.ensure({ agentId: "ed", kind: "data", dir, gb: 2, user, image: IMAGE });
    await run(back, "dd if=/dev/zero of=/data/big bs=1M count=1200 2>/dev/null; sync");
    await expect(disks.shrink({ agentId: "ed", kind: "data", dir, gb: 1, user, image: IMAGE })).rejects.toBeInstanceOf(DiskTooSmall);
    expect(statSync(disks.file("ed", "data", dir)).size).toBe(2 * 1024 ** 3);
    const again = await disks.ensure({ agentId: "ed", kind: "data", dir, gb: 2, user, image: IMAGE });
    expect((await run(again, "cd /data && md5sum -c keep.md5 && ls -s big")).stdout).toMatch(/keep: OK/);
  }, 600_000);

  it("refuses an id with ../ and a disk folder with ..", async () => {
    await expect(disks.ensure({ agentId: "../x", kind: "data", dir: join(root, "disks"), gb: 1, user, image: IMAGE })).rejects.toThrow(/invalid agent id/);
    await expect(disks.ensure({ agentId: "ok", kind: "data", dir: `${root}/../x`, gb: 1, user, image: IMAGE })).rejects.toThrow(/invalid disk folder/);
  });
});
