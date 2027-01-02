// #193 acceptance audit (Q177): the Docker VM's size. One test per criterion of the issue, against main as it is. A plain `it`
// is a criterion main meets; an `it.fails` is a gap, with the reason on the line above it. Setup is driven through the shipped
// ensureEngine with a fake Mac (Colima installed, no profile of Orcie's own yet); the resize and the doctor run against a real
// server with a fake VmEngine, so the route, the warnings and the doctor row are the shipped code. The web parts are in
// apps/web/test/settings/d193-audit.test.tsx. Author: [automapal-orcie-be-2]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recommendedVmSize, type DoctorBody, type VmSize, type VmStatus } from "@orcie/contract";
import { ensureEngine, type EngineIo } from "../../src/cli/engine.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { VmEngine } from "../../src/adapters/colima-vm.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const repo = resolve(import.meta.dirname, "../../../..");
const read = (p: string) => readFileSync(join(repo, p), "utf8");

/** A Mac with 10 CPUs and 16 GB, Colima and Docker from Homebrew, no "orcie" profile yet, and a person at the terminal. */
function mac() {
  const m = { ran: [] as string[][], asked: [] as string[], logs: [] as string[], up: false, t: 0 };
  const have = new Set(["/opt/homebrew/bin/colima", "/opt/homebrew/bin/docker"]);
  const io: EngineIo = {
    env: { platform: "darwin", darwinMajor: 23, host: { cpus: 10, memGiB: 16 }, home: "/Users/o", path: "/usr/bin:/bin", exists: (p) => have.has(p) },
    cask: true, interactive: true, yes: false,
    run: async (cmd, args) => {
      m.ran.push([cmd, ...args]);
      const base = cmd.split("/").pop();
      if (base === "docker" && args[0] === "version") return { code: m.up ? 0 : 1, stdout: "", stderr: "" };
      if (base === "colima" && args[0] === "start") m.up = true;
      return { code: 0, stdout: "", stderr: "" };
    },
    log: (l) => m.logs.push(l),
    confirm: async (q) => { m.asked.push(q); return true; },
    sleep: async (ms) => { m.t += ms; },
    now: () => m.t,
  };
  return { m, io };
}

let srv: RunningServer | undefined; let dir = "";
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

/** A server whose Docker VM (Orcie's own Colima) has `size`, with two agents; the owner's session past two-step sign-in. */
async function server(size: VmSize) {
  const resized: VmSize[] = [];
  let now = size;
  const vm: VmEngine = { others: async () => [], runtime: async () => "colima", read: async () => ({ size: now, memUsedGiB: 0.5, diskUsedGiB: 10 }),
    resize: async (want) => { resized.push(want); now = want; return { ok: true }; }, containers: async () => [] };
  dir = mkdtempSync(join(tmpdir(), "d193-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hostResources: { cpus: 10, memoryMb: 32 * 1024 }, workspaceId: "main", vm });
  const who = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
    method, headers: { "content-type": "application/json", cookie: who.cookie, "x-csrf-token": who.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  for (const name of ["Cy", "Di"]) expect((await call("POST", "/api/agents", { name, providerId: "fake" })).status).toBeLessThan(300);
  const status = async () => (await (await call("GET", "/api/system/vm")).json()) as VmStatus;
  const doctorVm = async () => ((await (await call("GET", "/api/doctor")).json()) as DoctorBody).checks.find((c) => c.id === "vm")!;
  return { call, status, doctorVm, resized };
}

describe("#193 audit: the Docker VM's size", () => {
  // Gap: setup never asks. ensureEngine starts the new profile at recommendedVmSize(host) and only says so (D79: "no question
  // asked"); EngineIo has no way to ask for a number, and the only question on this path is none at all.
  it.fails("1: setup asks for the VM's CPUs, memory and disk before it starts the VM", async () => {
    const { m, io } = mac();
    expect(await ensureEngine(io, "setup")).toMatchObject({ ok: true, how: "colima" });
    expect(m.asked.some((q) => /CPU/i.test(q) && /memory/i.test(q) && /disk/i.test(q))).toBe(true);
  });

  it("2: setup shows the size afterwards: the VM starts at that size, and setup's closing summary names it", async () => {
    const { m, io } = mac();
    const size = recommendedVmSize({ cpus: 10, memGiB: 16 });
    expect(await ensureEngine(io, "setup")).toEqual({ ok: true, how: "colima", size });
    expect(m.ran).toContainEqual(["/opt/homebrew/bin/colima", "start", "orcie", "--cpu", String(size.cpus), "--memory", String(size.memGiB), "--disk", String(size.diskGiB), "--vm-type", "vz"]);
    expect(m.logs).toContain(`Orcie uses ${size.cpus} CPUs, ${size.memGiB} GB memory and ${size.diskGiB} GB disk; change it any time in Settings → Docker VM.`);
    // setup keeps that size and prints it last; ops.test.ts runs setup and checks the line comes after the engine is running.
    expect(read("packages/server/src/cli/ops.ts")).toContain("if (vmSize) d.log(`Docker VM: ${vmSize.cpus} CPUs, ${vmSize.memGiB} GB memory, ${vmSize.diskGiB} GB disk (change it in Settings → Docker VM).`);");
    expect(read("packages/server/test/ops/ops.test.ts")).toContain("\"Docker VM: 4 CPUs, 8 GB memory, 60 GB disk (change it in Settings → Docker VM).\"");
  });

  it("3: Settings → Docker VM resizes: PUT /api/system/vm restarts the VM at the new size, and GET then reports it", async () => {
    const s = await server({ cpus: 4, memGiB: 8, diskGiB: 60 });
    expect((await s.call("PUT", "/api/system/vm", { cpus: 4, memGiB: 12, diskGiB: 80 })).status).toBe(400); // confirm first
    expect((await s.call("PUT", "/api/system/vm", { cpus: 4, memGiB: 12, diskGiB: 40, confirm: true })).status).toBe(400); // the disk only grows
    expect(s.resized).toEqual([]);
    const r = await s.call("PUT", "/api/system/vm", { cpus: 4, memGiB: 12, diskGiB: 80, confirm: true });
    expect(r.status).toBe(202);
    await expect.poll(async () => (await s.status()).state).toBe("ok");
    expect(s.resized).toEqual([{ cpus: 4, memGiB: 12, diskGiB: 80 }]);
    expect((await s.status()).detail?.vm).toMatchObject({ cpus: 4, memGiB: 12, diskGiB: 80 });
  });

  it("4: the doctor warns when the VM is too small for the agents (their memory ceilings add up to more than the VM has)", async () => {
    const small = await server({ cpus: 2, memGiB: 1, diskGiB: 60 });
    const ceiling = (await small.status()).detail!.agentsCeiling.memGiB;
    expect(ceiling).toBeGreaterThan(1);
    const row = await small.doctorVm();
    expect(row).toMatchObject({ level: "warn", code: "vm.warnings", params: { warnings: ["overcommit"] }, fix: "Give the VM more memory in Settings → Docker VM, or lower some agents' memory." });
    expect(row.detail).toContain("the agents together may use more memory than the VM has");
    await srv!.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true });
    // Big enough: the same agents, no warning.
    expect(await (await server({ cpus: 4, memGiB: Math.ceil(ceiling) + 1, diskGiB: 60 })).doctorVm()).toMatchObject({ level: "ok", code: "vm.ok" });
  });
});
