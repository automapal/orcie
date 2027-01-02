// #194 audit [automapal-orcie-be-3]: the Linux per-agent disk limit, one test per criterion (issue 194, docs/design/disk-limit.md,
// be-4's close-out list). A plain `it` holds on main; an `it.fails` is a gap, with the reason in its title.
// Gaps:
// - walk steps 1-4 (docs/walks/194-linux-disk.md): preflight on a real box, the 20/2 GB sizes through a real agent, a full disk
//   stopping only that agent, and the disk surviving service, engine and box restarts. They need sudo on a real Ubuntu box and
//   the owner, so no test here can stand in for them.
// #1214 (the env file's ORCIE_DISK_LIMIT=0 never reached the server) is fixed on main: ops.ts SERVER_ENV_PASSTHROUGH, criterion 3.
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DISK_ALMOST_FULL, DISK_SIZES_GB, diskAlmostFull } from "@orcie/contract";
import { createDisks, DISK_DEFAULT_GB, DISK_MAX_GB } from "../../src/adapters/agent-disks.js";
import type { Exec } from "../../src/adapters/docker-runtime.js";
import { diskLimitUnsupported, serverEnvFile, type ServerIo } from "../../src/cli/server-install.js";
import { passthroughEnv } from "../../src/cli/ops.js";
import { checkResourceChange } from "../../src/domain/resources.js";

const IMG = `sha256:${"a".repeat(64)}`;
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "orcie-d194-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** A scripted Docker: no loop device attached yet unless `attached`; every call recorded. */
function engine(o: { attached?: string; fsckCode?: number } = {}) {
  const calls: string[][] = [];
  const exec: Exec = async (argv) => {
    const a = [...argv]; calls.push(a);
    const priv = a.includes("--privileged"), ep = a[a.indexOf("--entrypoint") + 1];
    if (a[0] === "image") return { code: 0, stdout: `${IMG}\n`, stderr: "" };
    if (a[0] === "run" && priv && ep === "losetup" && a.includes("-j")) return { code: 0, stdout: o.attached ? `${o.attached}: []: (/disks/x)\n` : "", stderr: "" };
    if (a[0] === "run" && priv && ep === "e2fsck") return { code: o.fsckCode ?? 0, stdout: "", stderr: "" };
    if (a[0] === "run" && priv && ep === "losetup" && a.includes("--show")) return { code: 0, stdout: "/dev/loop7\n", stderr: "" };
    if (a[0] === "volume" && a[1] === "inspect") return { code: 1, stdout: "", stderr: "" };
    if (a[0] === "ps") return { code: 0, stdout: "", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const disks = createDisks({ exec, workspaceId: "default", containerName: (id) => `orcie-default-${id}`, label: "com.automapal.orcie.workspace=default" });
  return { exec, calls, disks };
}
const spec = (over: { gb?: number; kind?: "data" | "browser" } = {}) => ({ agentId: "alice", kind: over.kind ?? "data", dir: join(root, "disks"), gb: over.gb ?? 1, user: "1000:1000", image: "orcie-agent:1" } as const);
const verb = (c: string[]) => `${c[c.indexOf("--entrypoint") + 1]} ${c[c.indexOf(IMG) + 1]}`;
const priv = (calls: string[][]) => calls.filter((c) => c.includes("--privileged"));

describe("#194 audit: the Linux per-agent disk limit", () => {
  it("1. on by default at 40 GB /data (owner 2027-01-02; was 20) and 2 GB browser; ORCIE_DISK_LIMIT=0 turns it off; ORCIE_DISK_GB/ORCIE_BROWSER_DISK_GB take 1-2000", () => {
    expect(DISK_DEFAULT_GB).toEqual({ data: 20, browser: 2 });
    expect(DISK_MAX_GB).toBe(2000);
    // main.ts reads the env at start and exports nothing for it, so its two lines are read from the source (as cloud-wiring.test does).
    const main = readFileSync(fileURLToPath(new URL("../../src/main.ts", import.meta.url)), "utf8");
    expect(main).toContain(`...(env["ORCIE_DISK_LIMIT"] === "0" ? {} : { disks: { dataGb: diskGb(env["ORCIE_DISK_GB"], 40), browserGb: diskGb(env["ORCIE_BROWSER_DISK_GB"], 2) } }),`);
    const body = /^const diskGb = \(v: string \| undefined, dflt: number\) => (.+);$/m.exec(main)?.[1];
    expect(body).toBeDefined();
    const diskGb = new Function("v", "dflt", `return ${body};`) as (v: string | undefined, d: number) => number;
    expect(diskGb(undefined, 20)).toBe(20);
    expect(diskGb("1", 20)).toBe(1);
    expect(diskGb("2000", 20)).toBe(2000);
    for (const bad of ["0", "2001", "-5", "1.5", "40GB", "", "99999"]) expect(diskGb(bad, 20), bad).toBe(20);
  });

  it("2. preflight: rootless Docker or no loop device writes ORCIE_DISK_LIMIT=0 with the reason; a box that can loop-mount gets no such line", async () => {
    const io = (o: { rootless?: boolean; loop?: boolean; loopAfterModprobe?: boolean }) => {
      let loop = o.loop ?? true;
      const runs: string[][] = [];
      return { runs, io: {
        exists: (p: string) => (p === "/dev/loop-control" ? loop : false),
        run: async (cmd: string, args: string[]) => {
          runs.push([cmd, ...args]);
          if (cmd === "modprobe" && o.loopAfterModprobe) loop = true;
          return cmd === "docker" ? { code: 0, stdout: o.rootless ? '["name=seccomp","name=rootless"]' : '["name=seccomp"]', stderr: "" } : { code: 0, stdout: "", stderr: "" };
        },
      } as unknown as ServerIo };
    };
    expect(await diskLimitUnsupported(io({ rootless: true }).io)).toMatch(/rootless/);
    const noLoop = io({ loop: false });
    expect(await diskLimitUnsupported(noLoop.io)).toMatch(/loop-control/);
    expect(noLoop.runs).toContainEqual(["modprobe", "loop"]);
    expect(await diskLimitUnsupported(io({ loop: false, loopAfterModprobe: true }).io)).toBeUndefined();
    expect(await diskLimitUnsupported(io({}).io)).toBeUndefined();
    expect(serverEnvFile(8088, "default", false)).toMatch(/^ORCIE_DISK_LIMIT=0$/m);
    expect(serverEnvFile(8088, "default", true)).not.toContain("ORCIE_DISK_LIMIT");
  });

  it("3. #1214 fixed: `orcie up` passes the env file's disk switch and sizes on to the server", () => {
    expect(passthroughEnv({ ORCIE_DISK_LIMIT: "0", ORCIE_DISK_GB: "40", ORCIE_BROWSER_DISK_GB: "4", PATH: "/bin" }))
      .toEqual({ ORCIE_DISK_LIMIT: "0", ORCIE_DISK_GB: "40", ORCIE_BROWSER_DISK_GB: "4" });
  });

  it("4. the privileged helper: argv only with fixed verbs, the image pinned by id, only disks/ and /dev mounted, no network", async () => {
    const e = engine();
    await e.disks.ensure(spec());
    const p = priv(e.calls);
    expect(p.length).toBeGreaterThan(0);
    for (const c of p) {
      expect(c.flatMap((x, i) => (c[i - 1] === "--mount" ? [x] : []))).toEqual([`type=bind,src=${join(root, "disks")},dst=/disks`, "type=bind,src=/dev,dst=/dev"]);
      expect(c).toContain(IMG);
      expect(c).not.toContain("orcie-agent:1");
      expect(c[c.indexOf("--network") + 1]).toBe("none");
      expect(["losetup -j", "losetup -f", "losetup -d", "losetup -c", "e2fsck -p", "e2fsck -f", "resize2fs /dev/loop7"]).toContain(verb(c));
      expect(c.some((x) => /^(sh|bash|\/bin\/sh)$/.test(x) || x === "-c" && c[c.indexOf(x) - 1] !== "losetup")).toBe(false);
    }
    // Only the helper is privileged; formatting runs unprivileged with no capabilities.
    const mkfs = e.calls.find((c) => c.includes("mkfs.ext4"))!;
    expect(mkfs).not.toContain("--privileged");
    expect(mkfs).toEqual(expect.arrayContaining(["--cap-drop", "ALL", "--network", "none"]));
    // An id that isn't a valid agent id runs nothing.
    const bad = engine();
    await expect(bad.disks.ensure({ ...spec(), agentId: "../etc" })).rejects.toThrow(/invalid agent id/);
    expect(bad.calls).toEqual([]);
  });

  it("5. the disks: a sparse image of the size, 0600, formatted ext4; the volume is mounted nosuid,nodev (the browser's too)", async () => {
    for (const kind of ["data", "browser"] as const) {
      const e = engine();
      const vol = await e.disks.ensure(spec({ kind, gb: 2 }));
      const st = statSync(join(root, "disks", `alice-${kind}.disk`));
      expect(st.size).toBe(2 * 1024 ** 3);
      expect(st.blocks * 512).toBeLessThan(1024 ** 2); // sparse: nothing written yet
      expect(st.mode & 0o777).toBe(0o600);
      expect(e.calls.find((c) => c.includes("mkfs.ext4"))).toEqual(expect.arrayContaining(["-E", "root_owner=1000:1000", `/disks/alice-${kind}.disk`]));
      const create = e.calls.find((c) => c[0] === "volume" && c[1] === "create")!;
      expect(create).toEqual(expect.arrayContaining(["--opt", "type=ext4", "--opt", "o=nosuid,nodev", "--opt", "device=/dev/loop7"]));
      expect(create.at(-1)).toBe(vol);
      rmSync(join(root, "disks"), { recursive: true, force: true });
    }
  });

  it("6. reattach: e2fsck -p runs before every losetup -f; a disk e2fsck can't fix is never attached; an attached one is reused", async () => {
    const e = engine();
    await e.disks.ensure(spec());
    const order = priv(e.calls).map(verb);
    expect(order.indexOf("e2fsck -p")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("e2fsck -p")).toBeLessThan(order.indexOf("losetup -f"));
    const dirty = engine({ fsckCode: 4 });
    await expect(dirty.disks.ensure(spec())).rejects.toThrow(/manual check/);
    expect(priv(dirty.calls).map(verb)).not.toContain("losetup -f");
    const again = engine({ attached: "/dev/loop3" });
    await again.disks.ensure(spec());
    expect(priv(again.calls).map(verb)).toEqual(["losetup -j"]);
  });

  it("7. per-agent size: PUT resources takes diskGb 10, 20 or 40 on its own, nothing else", () => {
    expect(DISK_SIZES_GB).toEqual([10, 20, 40]);
    const engineRes = { cpus: 4, memoryMb: 8192 } as never;
    for (const g of [10, 20, 40]) expect(checkResourceChange({ diskGb: g }, engineRes, [])).toEqual({ ok: true, value: { diskGb: g } });
    for (const g of [5, 30, 80, "20", 20.5]) expect(checkResourceChange({ diskGb: g }, engineRes, []).ok, String(g)).toBe(false);
    expect(checkResourceChange({ diskGb: 20, cpus: 2 }, engineRes, [])).toEqual({ ok: false, error: "send diskGb on its own" });
  });

  it("8. almost full: at 90% of /data or more; unknown sizes never count", () => {
    expect(DISK_ALMOST_FULL).toBe(0.9);
    expect(diskAlmostFull({ diskGb: 20, diskUsedGb: 18 })).toBe(true);
    expect(diskAlmostFull({ diskGb: 20, diskUsedGb: 17.9 })).toBe(false);
    expect(diskAlmostFull({ diskGb: 20 })).toBe(false);
    expect(diskAlmostFull({ diskUsedGb: 19 })).toBe(false);
    expect(diskAlmostFull({ diskGb: 0, diskUsedGb: 0 })).toBe(false);
  });

  it.fails("9. gap: walk steps 1-4 on a real Ubuntu box (preflight, real sizes, a full disk stops only that agent, restarts) need sudo and the owner", () => {
    throw new Error("docs/walks/194-linux-disk.md steps 1-4 have not been run on a real box");
  });
});
