// #641 audit (Q65): other Lima/Colima VMs sharing the Mac's memory. One test per want of the issue, plus its Test line. A want
// that holds is a plain `it`; a gap would be an `it.fails` naming it. The server runs for real with a VmEngine whose others()
// is the real adapter's (openColimaVm) reading a fake `limactl list --json` of two running VMs, one stopped and Orcie's own, so
// the parse, the route, the warning and the doctor row are the shipped code. The web side is checked in its source and its own
// tests (apps/web/test/settings). A live walk needs a Mac with a second VM. Author: [automapal-orcie-be-4]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { suggestedVmMemGiB, type DoctorBody, type VmSize, type VmStatus } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openColimaVm, type Exec, type VmEngine } from "../../src/adapters/colima-vm.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const repo = resolve(import.meta.dirname, "../../../..");
const read = (p: string) => readFileSync(join(repo, p), "utf8");
const GiB = 1024 ** 3;
// The owner's Mac in #634: a 32 GB Colima default profile and an 8 GB one, plus a stopped VM and Orcie's own (never listed).
const LIMA = [
  JSON.stringify({ name: "colima", status: "Running", cpus: 8, memory: 32 * GiB, disk: 100 * GiB }),
  JSON.stringify({ name: "colima-dev", status: "Running", cpus: 2, memory: 8 * GiB, disk: 60 * GiB }),
  JSON.stringify({ name: "colima-old", status: "Stopped", cpus: 2, memory: 4 * GiB, disk: 60 * GiB }),
  JSON.stringify({ name: "colima-orcie", status: "Running", cpus: 4, memory: 8 * GiB, disk: 60 * GiB }),
].join("\n");

function vm(): VmEngine {
  const exec: Exec = async (_b, args, _t, env) => ({ code: 0, stdout: args[0] === "list" && env?.LIMA_HOME ? LIMA : "" });
  const real = openColimaVm({ platform: "darwin", exists: (p) => p.startsWith("/opt/homebrew/bin/"), exec, home: "/Users/o" });
  const size: VmSize = { cpus: 4, memGiB: 8, diskGiB: 60 };
  return { others: () => real.others(), runtime: async () => "colima", read: async () => ({ size, memUsedGiB: 3, diskUsedGiB: 20 }),
    resize: async () => ({ ok: true }), containers: async () => [] };
}

let srv: RunningServer | undefined; let dir = "";
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
/** A server on a Mac with `memGiB` of memory, with agents Cy (browser on) and Di (off); the owner's full session. */
async function mac(memGiB: number) {
  dir = mkdtempSync(join(tmpdir(), "d641-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hostResources: { cpus: 10, memoryMb: memGiB * 1024 }, workspaceId: "main", vm: vm(), browserAvailable: true });
  const who = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
    method, headers: { "content-type": "application/json", cookie: who.cookie, "x-csrf-token": who.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  for (const [name, browser] of [["Cy", true], ["Di", false]] as const) expect((await call("POST", "/api/agents", { name, providerId: "fake", browser })).status).toBeLessThan(300);
  const status = async () => (await (await call("GET", "/api/system/vm")).json()) as VmStatus;
  const doctorVm = async () => ((await (await call("GET", "/api/doctor")).json()) as DoctorBody).checks.find((c) => c.id === "vm")!;
  return { status, doctorVm };
}

describe("#641 audit: other VMs sharing the Mac's memory", () => {
  it("1a: Settings → Docker VM lists the other running VMs with their memory and the command that stops one", async () => {
    const d = (await (await mac(64)).status()).detail!;
    // Running ones only, never Orcie's own (colima-orcie), Colima profiles named as `colima stop <profile>`.
    expect(d.others.map((o) => [o.name, o.memGiB, o.stop])).toEqual([["colima", 32, "colima stop"], ["colima-dev", 8, "colima stop dev"]]);
    const section = read("apps/web/src/VmSection.tsx");
    expect(section).toMatch(/d\.others\.map\(\(o\) => <li key=\{o\.name\}>\{tr\("settings\.vm\.other", \{ name: o\.name, mem: gib\(o\.memGiB\) \}\)\} <code>\{o\.stop\}<\/code><\/li>\)/);
    expect(read("apps/web/test/settings/vm-section.test.tsx")).toContain("vm-others");
  });

  it("1b: `orcie doctor` lists them too: the server's Docker VM row names each with its memory and stop command, and the CLI prints that row", async () => {
    const row = await (await mac(64)).doctorVm();
    expect(row).toMatchObject({ level: "ok", params: { others: ["colima", "colima-dev"], othersMemGiB: ["32.0", "8.0"], othersStop: ["colima stop", "colima stop dev"] } });
    expect(row.detail).toContain("other VMs running: colima (32.0 GB, stop with `colima stop`), colima-dev (8.0 GB, stop with `colima stop dev`)");
    // The CLI asks the server for the same row (?vm=1) and prints its detail; fleet-cli's #193 test shows it printed verbatim.
    expect(read("packages/server/src/cli/fleet.ts")).toMatch(/o\.vm \? "vm=1"/);
    expect(read("packages/server/test/ops/fleet-cli.test.ts")).toContain("#193 prints the server's Docker VM row (asked with ?vm=1)");
  });

  it("2: Settings shows the VM's memory against the agents' limits and suggests limits + 2 GiB per browser sidecar + 1 GiB", async () => {
    const d = (await (await mac(64)).status()).detail!;
    expect(d.vm.memGiB).toBe(8);
    expect(d.browsers).toBe(1); // Cy only
    expect(d.agentsCeiling.memGiB).toBeGreaterThan(0);
    expect(d.suggestedMemGiB).toBe(Math.ceil(d.agentsCeiling.memGiB + 2 * 1 + 1));
    expect(suggestedVmMemGiB(4, 3)).toBe(11);
    expect(read("apps/web/src/VmSection.tsx")).toMatch(/settings\.vm\.memSuggested", \{ mem: gib\(d\.suggestedMemGiB\), limits: gib\(d\.agentsCeiling\.memGiB\), browsers: d\.browsers, vm: gib\(d\.vm\.memGiB\) \}/);
  });

  it("3: a doctor warning when the VM's memory plus the other VMs' is over 75% of the Mac's (8 + 32 + 8 = 48 GiB)", async () => {
    // 48 is exactly 75% of 64: no warning. Over it on a 63 GiB Mac: host_mem_tight, in the doctor with the stop commands.
    const roomy = await mac(64);
    expect((await roomy.status()).warnings).not.toContain("host_mem_tight");
    expect((await roomy.doctorVm()).level).toBe("ok");
    await srv!.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true });
    const tight = await mac(63);
    expect((await tight.status()).warnings).toContain("host_mem_tight");
    const row = await tight.doctorVm();
    expect(row).toMatchObject({ level: "warn", code: "vm.warnings", params: { warnings: expect.arrayContaining(["host_mem_tight"]) } });
    expect(row.detail).toContain("this VM and the other VMs together ask for more than 75% of the Mac's memory");
    expect(row.fix).toContain("`colima stop dev`");
  });

  it("Test: a doctor unit test with a fake `limactl list --json` of two VMs", () => {
    const t = read("packages/server/test/ops/doctor-route.test.ts");
    expect(t).toContain("#641: a fake `limactl list --json` with two VMs");
    expect(t).toMatch(/name: "colima", status: "Running"[^\n]*\n\s*JSON\.stringify\(\{ name: "colima-dev", status: "Running"/);
  });
});
