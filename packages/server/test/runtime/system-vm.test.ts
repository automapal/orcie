// D75/D79: Settings -> Docker VM. The server reads and resizes Orcie's own Colima profile ("orcie") only. A stand-in VmEngine
// records every resize; the real adapter's commands are checked against a fake exec (argv only, profile "orcie" only).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { maxVmSize, recommendedVmSize, suggestedVmMemGiB, type DoctorBody, type VmOther, type DoctorCheck, type SessionBody, type VmRuntime, type VmSize, type VmStatus } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openColimaVm, parseLimaList, stopCommand, type Exec, type VmEngine } from "../../src/adapters/colima-vm.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const HOST = { cpus: 10, memoryMb: 16 * 1024 };
interface Fake extends VmEngine { slowRead?: number; rt: VmRuntime; size: VmSize; resized: VmSize[]; release?: () => void; fail?: boolean; names: string[]; otherVms: VmOther[] }
function fakeVm(o: Partial<Pick<Fake, "rt" | "size" | "names" | "otherVms">> = {}): Fake {
  const f: Fake = {
    rt: o.rt ?? "colima", size: o.size ?? { cpus: 4, memGiB: 8, diskGiB: 60 }, resized: [], names: o.names ?? [], otherVms: o.otherVms ?? [],
    others: async () => f.otherVms,
    runtime: async () => f.rt,
    read: async () => { if (f.slowRead) await new Promise((r) => setTimeout(r, f.slowRead)); return { size: f.size, memUsedGiB: 3, diskUsedGiB: 20 }; },
    resize: (size) => new Promise((res) => { f.resized.push(size); f.release = () => { if (!f.fail) f.size = size; res(f.fail ? { ok: false, reason: "Orcie's engine didn't start again at the new size" } : { ok: true }); }; }),
    containers: async () => f.names,
  };
  return f;
}

let srv: RunningServer | undefined; let dir: string;
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });
async function start(vm?: VmEngine, browserAvailable?: boolean) {
  dir = mkdtempSync(join(tmpdir(), "vm-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hostResources: HOST, workspaceId: "main", ...(vm ? { vm } : {}), ...(browserAvailable !== undefined ? { browserAvailable } : {}) });
  return srv;
}
type Who = { cookie: string; csrf: string };
const call = (method: string, path: string, who: Who | null, body?: unknown, csrf = true) => fetch(`${srv!.url}${path}`, {
  method, headers: { "content-type": "application/json", ...(who ? { cookie: who.cookie } : {}), ...(who && csrf ? { "x-csrf-token": who.csrf } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const features = async (who: Who) => ((await (await call("GET", "/api/session", who)).json()) as SessionBody).features;
const status = async (who: Who) => (await (await call("GET", "/api/system/vm", who)).json()) as VmStatus;
const until = async (f: () => Promise<boolean>) => { for (let i = 0; i < 200; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error("never"); };
const host = { cpus: 10, memGiB: 16 };

describe("GET /api/system/vm and features.vm (D79: the runtime setup chose)", () => {
  it("Orcie's Colima profile: features.vm on; defaults and recommendedMax from the shared functions; detail for every owner session (D94)", async () => {
    const vm = fakeVm({ names: ["automapal-orcie-main-hr", "automapal-orcie-acceptance-hr", "automapal-orcie-acceptance-x", "postgres"] });
    const s = await start(vm);
    const plain = await ownerSession(s.url, dir, false);
    expect((await features(plain))?.vm).toBe(true);
    const p = await status(plain);
    expect(p).toMatchObject({ runtime: "colima", state: "ok", diskFreeGiB: 40, warnings: [] });
    expect(p.detail?.host).toEqual(host);
    const full = await ownerSession(s.url, dir, true);
    const d = (await status(full)).detail!;
    expect(d.defaults).toEqual(recommendedVmSize(host));
    expect(d.recommendedMax).toEqual(maxVmSize(host));
    expect(d.host).toEqual(host);
    expect(d.vm).toEqual({ cpus: 4, memGiB: 8, diskGiB: 60, memUsedGiB: 3, diskUsedGiB: 20 });
    // This Orcie's own containers are not listed; another stack is, by workspace, and any other container by name.
    expect(d.alsoStops).toEqual([{ kind: "orcie-stack", name: "acceptance", count: 2 }, { kind: "container", name: "postgres" }]);
  });
  it("#641: other Lima/Colima VMs with their stop command, the agents' limits with browsers, a suggested size, and host_mem_tight over 75% of the Mac", async () => {
    const big: VmOther = { name: "colima", memGiB: 32, cpus: 8, stop: "colima stop" };
    const s = await start(fakeVm({ otherVms: [big] }), true);
    const who = await ownerSession(s.url, dir, true);
    expect((await call("POST", "/api/agents", who, { name: "Cy", providerId: "fake", browser: true })).status).toBeLessThan(300);
    expect((await call("POST", "/api/agents", who, { name: "Di", providerId: "fake", browser: false })).status).toBeLessThan(300);
    const st = await status(who);
    // 8 GiB of Orcie's VM + 32 GiB of the other one is over 75% of the 16 GiB Mac.
    expect(st.warnings).toContain("host_mem_tight");
    const d = st.detail!;
    expect(d.others).toEqual([big]);
    expect(d.browsers).toBe(1);
    expect(d.suggestedMemGiB).toBe(suggestedVmMemGiB(d.agentsCeiling.memGiB, 1));
    expect(d.suggestedMemGiB).toBe(Math.ceil(d.agentsCeiling.memGiB + 2 + 1));
    const row = ((await (await call("GET", "/api/doctor", who)).json()) as DoctorBody).checks.find((c) => c.id === "vm")!;
    expect(row).toMatchObject({ code: "vm.warnings", params: { others: ["colima"], othersMemGiB: ["32.0"], othersStop: ["colima stop"] } });
    expect(row.detail).toContain("colima (32.0 GB, stop with `colima stop`)");
  });
  it("#641: no other VMs and room to spare: no host_mem_tight, others empty", async () => {
    const s = await start(fakeVm());
    const st = await status(await ownerSession(s.url, dir, true));
    expect(st.warnings).toEqual([]);
    expect(st.detail).toMatchObject({ others: [], browsers: 0 });
    expect(st.detail!.suggestedMemGiB).toBe(Math.ceil(st.detail!.agentsCeiling.memGiB + 1));
  });
  it("Docker Desktop or OrbStack: features.vm off, no detail, and a resize is not_resizable before anything runs", async () => {
    const vm = fakeVm({ rt: "docker-desktop" });
    const s = await start(vm);
    const full = await ownerSession(s.url, dir, true);
    expect((await features(full))?.vm).toBe(false);
    const st = await status(full);
    expect(st.runtime).toBe("docker-desktop");
    expect(st.detail).toBeUndefined();
    const r = await call("PUT", "/api/system/vm", full, { cpus: 2, memGiB: 4, diskGiB: 60, confirm: true });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { code: string }).code).toBe("not_resizable");
    expect(vm.resized).toEqual([]);
  });
  it("no engine wired (Linux, tests): features.vm off", async () => {
    const s = await start();
    expect((await features(await ownerSession(s.url, dir, false)))?.vm).toBe(false);
  });
  it("signed out: 401", async () => {
    await start(fakeVm());
    expect((await call("GET", "/api/system/vm", null)).status).toBe(401);
  });
});

describe("PUT /api/system/vm (owner, two-step sign-in, CSRF; restarts only the orcie profile)", () => {
  const ok = { cpus: 6, memGiB: 10, diskGiB: 80, confirm: true };
  it("D94: an owner session with no code set up resizes (no second-factor gate after sign-in)", async () => {
    const vm = fakeVm(); const s = await start(vm);
    const r = await call("PUT", "/api/system/vm", await ownerSession(s.url, dir, false), ok);
    expect(r.status).not.toBe(403);
    expect(vm.resized).not.toEqual([]);
  });
  it("without the CSRF token: 403, and nothing runs", async () => {
    const vm = fakeVm(); const s = await start(vm);
    expect((await call("PUT", "/api/system/vm", await ownerSession(s.url, dir, true), ok, false)).status).toBe(403);
    expect(vm.resized).toEqual([]);
  });
  it("each refusal before anything runs: confirm, sizes, a smaller disk, the same size", async () => {
    const vm = fakeVm(); const s = await start(vm);
    const full = await ownerSession(s.url, dir, true);
    const code = async (body: unknown) => { const r = await call("PUT", "/api/system/vm", full, body); return [r.status, ((await r.json()) as { code: string }).code]; };
    expect(await code({ ...ok, confirm: undefined })).toEqual([400, "confirm_needed"]);
    expect(await code({ ...ok, cpus: 9 })).toEqual([400, "bad_size"]); // max leaves 2 of 10
    expect(await code({ ...ok, memGiB: 13 })).toEqual([400, "bad_size"]); // max leaves a quarter of 16
    expect(await code({ ...ok, cpus: 2.5 })).toEqual([400, "bad_size"]);
    expect(await code({ ...ok, cpus: "4" })).toEqual([400, "bad_size"]);
    expect(await code({ ...ok, diskGiB: 40 })).toEqual([400, "disk_shrink"]);
    expect(await code({ cpus: 4, memGiB: 8, diskGiB: 60, confirm: true })).toEqual([400, "no_change"]);
    expect(vm.resized).toEqual([]);
  });
  it("a resize: 202, restarting until it ends, busy meanwhile, then ok at the new size; audited", async () => {
    const vm = fakeVm({ names: ["other-thing"] }); const s = await start(vm);
    const full = await ownerSession(s.url, dir, true);
    const r = await call("PUT", "/api/system/vm", full, ok);
    expect(r.status).toBe(202);
    expect(((await r.json()) as { alsoStops: unknown }).alsoStops).toEqual([{ kind: "container", name: "other-thing" }]);
    expect(vm.resized).toEqual([{ cpus: 6, memGiB: 10, diskGiB: 80 }]);
    expect((await status(full)).state).toBe("restarting");
    const again = await call("PUT", "/api/system/vm", full, { ...ok, cpus: 5 });
    expect([again.status, ((await again.json()) as { code: string }).code]).toEqual([409, "busy"]);
    vm.release!();
    await until(async () => (await status(full)).state === "ok");
    expect((await status(full)).detail!.vm).toMatchObject({ cpus: 6, memGiB: 10, diskGiB: 80 });
    const audit = JSON.stringify(await (await call("GET", "/api/audit", full)).json());
    expect(audit).toContain("vm.resize_started");
    expect(audit).toContain("vm.resized");
  });
  it("two PUTs at once (a double-click, two tabs): one 202 and one 409 busy; colima runs once", async () => {
    const vm = fakeVm(); const s = await start(vm);
    const full = await ownerSession(s.url, dir, true);
    vm.slowRead = 150; // both requests are inside the handler before either reaches the restart
    const [a, b] = await Promise.all([call("PUT", "/api/system/vm", full, ok), call("PUT", "/api/system/vm", full, ok)]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(((await (a.status === 409 ? a : b).json()) as { code: string }).code).toBe("busy");
    expect(vm.resized).toHaveLength(1);
    vm.release!();
    await until(async () => (await status(full)).state === "ok");
  });
  it("the slot is free again after a resize ends, ok or failed: the next PUT gets 202 each time", async () => {
    const vm = fakeVm(); const s = await start(vm);
    const full = await ownerSession(s.url, dir, true);
    expect((await call("PUT", "/api/system/vm", full, ok)).status).toBe(202);
    vm.release!();
    await until(async () => (await status(full)).state === "ok");
    vm.fail = true;
    expect((await call("PUT", "/api/system/vm", full, { ...ok, cpus: 5 })).status).toBe(202);
    vm.release!();
    await until(async () => (await status(full)).state === "failed");
    vm.fail = false;
    expect((await call("PUT", "/api/system/vm", full, { ...ok, cpus: 5 })).status).toBe(202);
    vm.release!();
  });
  it("a VM engine that throws at once (not a rejection) still ends failed and frees the slot", async () => {
    const vm = fakeVm(); vm.resize = () => { throw new Error("boom"); }; const s = await start(vm);
    const full = await ownerSession(s.url, dir, true);
    expect((await call("PUT", "/api/system/vm", full, ok)).status).toBe(202);
    await until(async () => (await status(full)).state === "failed");
    expect((await call("PUT", "/api/system/vm", full, ok)).status).toBe(202);
  });
  it("a refused PUT gives the slot back: the next good one starts", async () => {
    const vm = fakeVm(); const s = await start(vm);
    const full = await ownerSession(s.url, dir, true);
    expect((await call("PUT", "/api/system/vm", full, { ...ok, diskGiB: 40 })).status).toBe(400);
    expect((await call("PUT", "/api/system/vm", full, ok)).status).toBe(202);
    vm.release!();
  });
  it("a failed restart ends failed with a reason; it never stays restarting", async () => {
    const vm = fakeVm(); vm.fail = true; const s = await start(vm);
    const full = await ownerSession(s.url, dir, true);
    expect((await call("PUT", "/api/system/vm", full, ok)).status).toBe(202);
    vm.release!();
    await until(async () => (await status(full)).state === "failed");
    expect((await status(full)).reason).toMatch(/didn't start again/);
  });
});

describe("#193 the Docker VM row in GET /api/doctor and, for `orcie doctor`, GET /api/fleet?vm=1", () => {
  const bearer = () => ({ authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` });
  const doctorRow = async (who: Who) => ((await (await call("GET", "/api/doctor", who)).json()) as DoctorBody).checks.find((c) => c.id === "vm");
  const fleet = async (q: string) => (await (await fetch(`${srv!.url}/api/fleet${q}`, { headers: bearer() })).json()) as { vm?: DoctorCheck };
  it("Orcie's own profile: size and live use from the same reading as GET /api/system/vm, and the same row on /api/fleet?vm=1 only", async () => {
    const s = await start(fakeVm());
    const who = await ownerSession(s.url, dir, false);
    const row = await doctorRow(who);
    expect(row).toMatchObject({ id: "vm", code: "vm.ok", level: "ok", detail: "4 CPUs, 8 GB memory (3.0 GB in use), 60 GB disk (40.0 GB free)" });
    expect((await status(who)).warnings).toEqual([]);
    expect((await fleet("?vm=1")).vm).toEqual(row);
    // `orcie restart` polls /api/fleet every 2 s: without ?vm=1 the VM isn't read and there is no row.
    expect((await fleet("")).vm).toBeUndefined();
  });
  it("a warning GET /api/system/vm raises is the doctor's warning too (low disk, its fix first)", async () => {
    const vm = fakeVm({ size: { cpus: 4, memGiB: 8, diskGiB: 30 } }); // 20 GB used: 10 GB free, under VM_LOW_DISK_GIB
    const s = await start(vm);
    const who = await ownerSession(s.url, dir, false);
    expect((await status(who)).warnings).toEqual(["low_disk"]);
    const row = await doctorRow(who);
    expect(row).toMatchObject({ code: "vm.warnings", level: "warn", params: { warnings: ["low_disk"], diskFreeGiB: 10 } });
    expect(row?.fix).toContain("more disk");
  });
  it("while a resize restarts the VM, the row says so without reading the VM; a failed resize names its reason", async () => {
    const vm = fakeVm();
    const s = await start(vm);
    const full = await ownerSession(s.url, dir, true);
    expect((await call("PUT", "/api/system/vm", full, { cpus: 4, memGiB: 8, diskGiB: 80, confirm: true })).status).toBe(202);
    let reads = 0; const read = vm.read; vm.read = async () => { reads++; return read(); };
    expect(await doctorRow(full)).toMatchObject({ code: "vm.restarting", level: "warn" });
    expect(reads).toBe(0);
    vm.fail = true; vm.release!();
    await until(async () => (await status(full)).state === "failed");
    expect(await doctorRow(full)).toMatchObject({ code: "vm.resize_failed", level: "warn", params: { error: ["Orcie's engine didn't start again at the new size"] } });
  });
  it("the VM doesn't answer: a warning with what to run", async () => {
    const vm = fakeVm(); vm.read = async () => undefined;
    const s = await start(vm);
    expect(await doctorRow(await ownerSession(s.url, dir, false))).toMatchObject({ code: "vm.unreadable", level: "warn" });
  });
  it("Docker Desktop, OrbStack, Linux or no engine wired: no Docker VM row", async () => {
    let s = await start(fakeVm({ rt: "docker-desktop" }));
    expect(await doctorRow(await ownerSession(s.url, dir, false))).toBeUndefined();
    expect((await fleet("?vm=1")).vm).toBeUndefined();
    await srv!.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true });
    s = await start();
    expect(await doctorRow(await ownerSession(s.url, dir, false))).toBeUndefined();
  });
});

describe("the Colima adapter: Orcie's own profile only", () => {
  const GiB = 1024 ** 3;
  const run = (answers: Record<string, { code: number; stdout: string }>) => {
    const ran: string[][] = [];
    const exec: Exec = async (bin, args) => { ran.push([bin, ...args]); return answers[args.slice(0, 2).join(" ")] ?? answers[args[0]!] ?? { code: 0, stdout: "" }; };
    return { ran, exec };
  };
  const list = { code: 0, stdout: [JSON.stringify({ name: "default", status: "Running", cpus: 2, memory: 2 * GiB, disk: 100 * GiB }), JSON.stringify({ name: "orcie", status: "Running", cpus: 4, memory: 8 * GiB, disk: 60 * GiB })].join("\n") };
  const exists = (p: string) => p.startsWith("/opt/homebrew/bin/");
  it("colima only when Docker's context is colima-orcie; Colima's default profile is Docker Desktop's case for us", async () => {
    expect(await openColimaVm({ platform: "darwin", exists, exec: run({ "context show": { code: 0, stdout: "colima-orcie\n" }, "list --json": list }).exec }).runtime()).toBe("colima");
    expect(await openColimaVm({ platform: "darwin", exists, exec: run({ "context show": { code: 0, stdout: "colima\n" }, "list --json": list }).exec }).runtime()).toBe("docker-desktop");
    expect(await openColimaVm({ platform: "darwin", exists, exec: run({ "context show": { code: 0, stdout: "desktop-linux\n" } }).exec }).runtime()).toBe("docker-desktop");
    expect(await openColimaVm({ platform: "linux", exists, exec: run({}).exec }).runtime()).toBe("linux");
  });
  it("reads the orcie profile, not default; use comes from inside the VM", async () => {
    const { exec } = run({ "list --json": list, ssh: { code: 0, stdout: "" } });
    const ex: Exec = async (b, a) => a[0] === "ssh" ? (a.includes("meminfo") || a.includes("/proc/meminfo") ? { code: 0, stdout: "MemTotal:  8000000 kB\nMemAvailable: 5000000 kB\n" } : { code: 0, stdout: "Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/vdb1 62000000 20971520 41000000 34% /var/lib/docker\n" }) : exec(b, a, 0);
    expect(await openColimaVm({ platform: "darwin", exists, exec: ex }).read()).toEqual({ size: { cpus: 4, memGiB: 8, diskGiB: 60 }, memUsedGiB: 2.9, diskUsedGiB: 20 });
  });
  it("#641: other VMs come from limactl in both Lima's and Colima's LIMA_HOME, running only, never Orcie's own, once each", async () => {
    const plain = [JSON.stringify({ name: "default", status: "Running", cpus: 4, memory: 4 * GiB }), JSON.stringify({ name: "old", status: "Stopped", cpus: 2, memory: 2 * GiB })].join("\n");
    const colimaHome = [JSON.stringify({ name: "colima", status: "Running", cpus: 8, memory: 32 * GiB }), JSON.stringify({ name: "colima-orcie", status: "Running", cpus: 4, memory: 8 * GiB }),
      JSON.stringify({ name: "colima-work", status: "Running", cpus: 2, memory: 6 * GiB }), JSON.stringify({ name: "default", status: "Running", cpus: 4, memory: 4 * GiB })].join("\n");
    const calls: Array<{ bin: string; args: readonly string[]; env?: Readonly<Record<string, string>> }> = [];
    const exec: Exec = async (bin, args, _t, env) => { calls.push({ bin, args, ...(env ? { env } : {}) }); return { code: 0, stdout: env?.LIMA_HOME ? colimaHome : plain }; };
    const others = await openColimaVm({ platform: "darwin", exists, exec, home: "/Users/o" }).others();
    expect(others).toEqual([
      { name: "default", memGiB: 4, cpus: 4, stop: "limactl stop default" },
      { name: "colima", memGiB: 32, cpus: 8, stop: "colima stop" },
      { name: "colima-work", memGiB: 6, cpus: 2, stop: "colima stop work" },
    ]);
    expect(calls).toEqual([
      { bin: "/opt/homebrew/bin/limactl", args: ["list", "--json"] },
      { bin: "/opt/homebrew/bin/limactl", args: ["list", "--json"], env: { LIMA_HOME: "/Users/o/.colima/_lima" } },
    ]);
    // No limactl, not a Mac, or limactl failing: none, never an error.
    expect(await openColimaVm({ platform: "darwin", exists: () => false, exec }).others()).toEqual([]);
    expect(await openColimaVm({ platform: "linux", exists, exec }).others()).toEqual([]);
    expect(await openColimaVm({ platform: "darwin", exists, exec: async () => ({ code: 1, stdout: "" }) }).others()).toEqual([]);
  });
  it("#641: parseLimaList skips bad lines, names that aren't plain, and no memory; stopCommand by instance name", () => {
    const out = parseLimaList(["not json", JSON.stringify({ name: "a; rm -rf ~", status: "Running", memory: GiB }), JSON.stringify({ name: "x", status: "Running" }), JSON.stringify({ name: "ok", status: "Running", memory: 1.5 * GiB })].join("\n"));
    expect(out).toEqual([{ name: "ok", memGiB: 1.5, stop: "limactl stop ok" }]);
    expect([stopCommand("colima"), stopCommand("colima-dev"), stopCommand("docker")]).toEqual(["colima stop", "colima stop dev", "limactl stop docker"]);
  });
  it("a resize stops and starts profile orcie with argv only, never default", async () => {
    const { ran, exec } = run({});
    expect(await openColimaVm({ platform: "darwin", exists, exec }).resize({ cpus: 6, memGiB: 10, diskGiB: 80 })).toEqual({ ok: true });
    expect(ran).toEqual([["/opt/homebrew/bin/colima", "stop", "orcie"], ["/opt/homebrew/bin/colima", "start", "orcie", "--cpu", "6", "--memory", "10", "--disk", "80"]]);
  });
  it("a failed start is a failure with a plain reason", async () => {
    const { exec } = run({ "start orcie": { code: 1, stdout: "" } });
    expect(await openColimaVm({ platform: "darwin", exists, exec }).resize({ cpus: 6, memGiB: 10, diskGiB: 80 })).toMatchObject({ ok: false });
  });
});
