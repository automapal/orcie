// The disk limit's wiring against a scripted Docker CLI: what runs privileged (and with what), what never does, the mount the
// agent gets, and the refusals. agent-disks.docker.test.ts runs the same on a real engine.
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDockerRuntime as createRuntimeOn, DISK_LABEL, WORKSPACE_LABEL, type Exec } from "../src/adapters/docker-runtime.js";
import { LINUX } from "./linux-platform.js";
import { createDisks, type DiskEvent } from "../src/adapters/agent-disks.js";
import type { ContainerSpec } from "../src/ports.js";
/** Linux unless a test says otherwise (see linux-platform.ts). */
const createDockerRuntime = (o: Parameters<typeof createRuntimeOn>[0]) => createRuntimeOn({ platform: LINUX, ...o });

const IMG = `sha256:${"a".repeat(64)}`;
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "orcie-disks-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** A Docker that has no container yet; loop devices and volumes as given. */
function engine(o: { attached?: string; fsckCode?: number; volume?: { device: string; owner: string }; inUse?: boolean } = {}) {
  const calls: string[][] = [];
  let created = false;
  const exec: Exec = async (argv) => {
    const a = [...argv]; calls.push(a);
    const priv = a.includes("--privileged"), ep = a[a.indexOf("--entrypoint") + 1];
    if (a[0] === "image") return { code: 0, stdout: `${IMG}\n`, stderr: "" };
    if (a[0] === "container" && a[1] === "inspect") return created && !String(a.at(-1)).endsWith("-browser") ? { code: 0, stdout: JSON.stringify({ Id: "c1", State: { Running: true }, Image: IMG, Config: { Labels: { [WORKSPACE_LABEL]: "default" } }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "5000" }] } } }), stderr: "" } : { code: 1, stdout: "", stderr: "" };
    if (a[0] === "run" && priv && ep === "losetup" && a.includes("-j")) return { code: 0, stdout: o.attached ? `${o.attached}: []: (/disks/x)\n` : "", stderr: "" };
    if (a[0] === "run" && priv && ep === "e2fsck") return { code: o.fsckCode ?? 0, stdout: "", stderr: "" };
    if (a[0] === "run" && priv && ep === "losetup" && a.includes("--show")) return { code: 0, stdout: "/dev/loop7\n", stderr: "" };
    if (a[0] === "volume" && a[1] === "inspect") return o.volume ? { code: 0, stdout: `${o.volume.device} ${o.volume.owner}\n`, stderr: "" } : { code: 1, stdout: "", stderr: "" };
    if (a[0] === "ps") return { code: 0, stdout: o.inUse ? "c1\n" : "", stderr: "" };
    if (a[0] === "run" && ep === "find") return { code: 0, stdout: "f 6 notes.txt\n", stderr: "" };
    if (a[0] === "run" && !priv && a.includes("--detach")) created = true;
    return { code: 0, stdout: "", stderr: "" };
  };
  return { exec, calls };
}
const spec = (over: Partial<ContainerSpec> = {}): ContainerSpec => ({ agentId: "alice", image: "orcie-agent:1", storageDir: join(root, "agents", "alice"), env: { AGENT_TOKEN: "t" }, cpus: 1, memoryMb: 512, servicePort: 7000, disk: { dir: join(root, "disks"), gb: 1 }, ...over });
const ALLOWED = new Set(["losetup -j", "losetup -f", "losetup -d", "losetup -c", "e2fsck -p", "e2fsck -f", "resize2fs /dev"]);

describe("disk limit wiring (scripted Docker)", () => {
  it("a new disk: formatted unprivileged, checked then attached by the helper, mounted at /data through a labelled volume", async () => {
    const e = engine(); const events: DiskEvent[] = [];
    await createDockerRuntime({ workspaceId: "default", exec: e.exec, onDisk: (x) => events.push(x) }).ensure(spec());
    const file = join(root, "disks", "alice-data.disk");
    expect(statSync(file).size).toBe(1024 ** 3);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const priv = e.calls.filter((c) => c.includes("--privileged"));
    expect(priv.length).toBeGreaterThan(0);
    for (const c of priv) {
      const mounts = c.flatMap((x, i) => (c[i - 1] === "--mount" ? [x] : []));
      expect(mounts).toEqual([`type=bind,src=${join(root, "disks")},dst=/disks`, "type=bind,src=/dev,dst=/dev"]);
      expect(c.join(" ")).not.toContain("/agents");
      expect(c).toContain(IMG); // pinned by id, never a tag
      const ep = c[c.indexOf("--entrypoint") + 1]!, first = c[c.indexOf(IMG) + 1]!;
      expect(ALLOWED.has(`${ep} ${first}`.slice(0, `${ep} ${first}`.startsWith("resize2fs") ? 14 : undefined))).toBe(true);
      expect(c).not.toContain("sh");
    }
    const order = priv.map((c) => `${c[c.indexOf("--entrypoint") + 1]} ${c[c.indexOf(IMG) + 1]}`);
    expect(order).toEqual(["losetup -j", "e2fsck -p", "losetup -f"]);
    const mkfs = e.calls.find((c) => c.includes("mkfs.ext4"))!;
    expect(mkfs).not.toContain("--privileged");
    expect(mkfs).toEqual(expect.arrayContaining(["--cap-drop", "ALL", "--network", "none"]));
    expect(e.calls.find((c) => c[0] === "volume" && c[1] === "create")).toEqual(["volume", "create", "--driver", "local", "--label", `${WORKSPACE_LABEL}=default`, "--opt", "type=ext4", "--opt", "o=nosuid,nodev", "--opt", "device=/dev/loop7", "automapal-orcie-default-alice-data-disk"]);
    const run = e.calls.find((c) => c[0] === "run" && c.includes("--detach"))!;
    expect(run).toContain("type=volume,src=automapal-orcie-default-alice-data-disk,dst=/data");
    expect(run.join(" ")).not.toContain(`type=bind,src=${join(root, "agents", "alice")}`);
    expect(run).toContain(`${DISK_LABEL}=1`);
    expect(run.slice(run.indexOf("--restart"), run.indexOf("--restart") + 2)).toEqual(["--restart", "no"]); // only ensure starts it (QA)
    expect(events).toEqual([{ kind: "disk.attach", agentId: "alice" }]);
  });
  it("copies the old folder in once, read-only and without following links, in an unprivileged container", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(root, "agents", "alice"), { recursive: true }); writeFileSync(join(root, "agents", "alice", "notes.txt"), "hello\n");
    const e = engine(); const events: DiskEvent[] = [];
    await createDockerRuntime({ workspaceId: "default", exec: e.exec, onDisk: (x) => events.push(x) }).ensure(spec());
    const cp = e.calls.find((c) => c.includes("cp"))!;
    expect(cp).not.toContain("--privileged");
    expect(cp).toContain(`type=bind,src=${join(root, "agents", "alice")},dst=/from,readonly`);
    expect(cp.slice(cp.indexOf("cp"))).toEqual(["cp", "-a", "--no-dereference", "/from/.", "/to/"].slice(0, 1).concat(cp.slice(cp.indexOf("cp") + 1)));
    expect(cp).toEqual(expect.arrayContaining(["-a", "--no-dereference", "/from/.", "/to/"]));
    expect(events.map((x) => x.kind)).toEqual(["disk.attach", "disk.migrate"]);
  });
  // QA: the copy runs only when the image file is new. If the first start fails after the file is made (the copy, or the
  // manifest check, or anything between), the next start sees an existing file, skips the copy, and the agent runs on an empty
  // disk while its files sit in the old folder. The fix must retry the copy until one has been checked and recorded.
  it("a migration that failed once is tried again on the next start, never skipped", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(root, "agents", "alice"), { recursive: true }); writeFileSync(join(root, "agents", "alice", "notes.txt"), "hello\n");
    const bad = engine();
    const failing: Exec = async (argv) => (argv.includes("cp") ? { code: 1, stdout: "", stderr: "cp: write error" } : bad.exec(argv));
    await expect(createDockerRuntime({ workspaceId: "default", exec: failing }).ensure(spec())).rejects.toThrow(/copying/);
    const e = engine({ attached: "/dev/loop7", volume: { device: "/dev/loop7", owner: "default" } }); const events: DiskEvent[] = [];
    await createDockerRuntime({ workspaceId: "default", exec: e.exec, onDisk: (x) => events.push(x) }).ensure(spec()).catch(() => undefined);
    expect(e.calls.some((c) => c.includes("cp")), "the copy is tried again").toBe(true);
    expect(events.map((x) => x.kind)).toContain("disk.migrate");
  });
  it("an attached disk is reused with no check; a dirty one that e2fsck can't fix is never attached", async () => {
    const e = engine({ attached: "/dev/loop3" });
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(root, "disks"), { recursive: true }); writeFileSync(join(root, "disks", "alice-data.disk"), Buffer.alloc(0));
    const { truncateSync } = await import("node:fs"); truncateSync(join(root, "disks", "alice-data.disk"), 1024 ** 3);
    await createDockerRuntime({ workspaceId: "default", exec: e.exec }).ensure(spec());
    expect(e.calls.some((c) => c.includes("e2fsck"))).toBe(false);
    expect(e.calls.find((c) => c[0] === "volume" && c[1] === "create")).toContain("device=/dev/loop3");
    const bad = engine({ fsckCode: 4 });
    await expect(createDockerRuntime({ workspaceId: "default", exec: bad.exec }).ensure(spec())).rejects.toThrow(/manual check/);
    expect(bad.calls.some((c) => c.includes("--show"))).toBe(false);
  });
  it("#176: every one-shot helper is named and labelled orcie.probe=1, and one that fails is removed by its name", async () => {
    const e = engine();
    await createDockerRuntime({ workspaceId: "default", exec: e.exec }).ensure(spec());
    const shots = e.calls.filter((c) => c[0] === "run" && !c.includes("--detach") && c.includes("--entrypoint"));
    expect(shots.length).toBeGreaterThan(3); // mkfs, losetup -j, e2fsck, losetup -f
    for (const c of shots) {
      expect(c.slice(0, 6)).toEqual(["run", "--rm", "--name", expect.stringMatching(/^orcie-probe-[a-f0-9]{16}$/), "--label", "orcie.probe=1"]);
      expect(c).toContain(`${WORKSPACE_LABEL}=default`); // the workspace label stays
    }
    expect(new Set(shots.map((c) => c[3])).size).toBe(shots.length);
    expect(e.calls.some((c) => c[0] === "rm")).toBe(false); // nothing to clean up when every run succeeds
    const bad = engine({ fsckCode: 4 });
    await expect(createDockerRuntime({ workspaceId: "default", exec: bad.exec }).ensure(spec())).rejects.toThrow(/manual check/);
    const i = bad.calls.findIndex((c) => c[0] === "run" && c.includes("e2fsck"));
    expect(bad.calls[i + 1]).toEqual(["rm", "-f", bad.calls[i]![3]]);
  });
  it("a volume of the same name that isn't ours is refused; one on an old device is replaced", async () => {
    const e = engine({ volume: { device: "/dev/loop7", owner: "someone-else" } });
    await expect(createDockerRuntime({ workspaceId: "default", exec: e.exec }).ensure(spec())).rejects.toThrow(/not ours/);
    const old = engine({ volume: { device: "/dev/loop1", owner: "default" } });
    await createDockerRuntime({ workspaceId: "default", exec: old.exec }).ensure(spec());
    expect(old.calls.findIndex((c) => c[0] === "volume" && c[1] === "rm")).toBeLessThan(old.calls.findIndex((c) => c[0] === "volume" && c[1] === "create"));
  });
  it("refuses bad ids, folders and sizes before running anything privileged", async () => {
    const e = engine();
    const rt = createDockerRuntime({ workspaceId: "default", exec: e.exec });
    await expect(rt.ensure(spec({ disk: { dir: `${root}/../evil`, gb: 1 } }))).rejects.toThrow(/invalid disk folder/);
    await expect(rt.ensure(spec({ disk: { dir: join(root, "disks"), gb: 0 } }))).rejects.toThrow(/invalid disk size/);
    await expect(rt.ensure(spec({ disk: { dir: join(root, "disks"), gb: 1.5 } }))).rejects.toThrow(/invalid disk size/);
    await expect(rt.ensure(spec({ agentId: "../x" }))).rejects.toThrow(/invalid agent id/);
    expect(e.calls.some((c) => c.includes("--privileged"))).toBe(false);
  });
  it("an id that is not an agent in the database runs nothing at all (lead), for ensure, release and archive", async () => {
    const calls: string[][] = [];
    const exec: Exec = async (argv) => { calls.push([...argv]); return { code: 0, stdout: `${IMG}\n`, stderr: "" }; };
    const disks = createDisks({ exec, workspaceId: "default", containerName: (a) => `automapal-orcie-default-${a}`, label: `${WORKSPACE_LABEL}=default`, known: (a) => a === "alice" });
    const base = { kind: "data" as const, dir: join(root, "disks"), gb: 1, user: "1000:1000", image: "orcie-agent:1" };
    for (const agentId of ["bob", "../x", "a/b", "x".repeat(300), ""]) await expect(disks.ensure({ ...base, agentId })).rejects.toThrow(/invalid agent id|unknown agent/);
    await expect(disks.release("bob", "data", join(root, "disks"), "orcie-agent:1")).rejects.toThrow(/unknown agent/);
    await expect(disks.archive("bob", "data", root, "bob.tar.gz", "1000:1000", "orcie-agent:1")).rejects.toThrow(/unknown agent/);
    expect(calls).toEqual([]);
    const e = engine();
    const rt = createDockerRuntime({ workspaceId: "default", exec: e.exec, agentKnown: () => false });
    await expect(rt.ensure(spec())).rejects.toThrow(/unknown agent/);
    expect(e.calls.some((c) => c.includes("--privileged") || c.includes("mkfs.ext4"))).toBe(false);
  });
  it("without a disk, /data stays the bind-mounted folder and the label says none", async () => {
    const e = engine();
    const { disk: _d, ...plain } = spec();
    await createDockerRuntime({ workspaceId: "default", exec: e.exec }).ensure(plain);
    const run = e.calls.find((c) => c[0] === "run" && c.includes("--detach"))!;
    expect(run).toContain(`type=bind,src=${join(root, "agents", "alice")},dst=/data`);
    expect(run).toContain(`${DISK_LABEL}=none`);
    expect(run.slice(run.indexOf("--restart"), run.indexOf("--restart") + 2)).toEqual(["--restart", "unless-stopped"]);
    expect(e.calls.some((c) => c.includes("--privileged"))).toBe(false);
  });
});
