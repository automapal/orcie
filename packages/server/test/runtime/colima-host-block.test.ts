// Lead ruling 2026-12-17 (GAPS: a Colima VM Orcie didn't create): on a Mac every agent gets the host block unless Orcie's own VM has
// its gateway rule right now, read back from the VM at the agent's start. Addresses of the Mac are looked up in the VM at each start.
import { describe, expect, it } from "vitest";
import { ADDRESS_SCRIPT, RULE_CHECK_SCRIPT, createVmHostBlock, parseHostAddresses } from "../../src/adapters/host-block-vm.js";
import { COLIMA_HOST_ADDRESSES, HOST_BLOCK_LABEL, HOST_BLOCK_SCRIPT, WORKSPACE_LABEL, createDockerRuntime as createRuntimeOn, hostExtra, type Exec } from "../../src/adapters/docker-runtime.js";
import { LINUX, MAC } from "../../test-support/linux-platform.js";
import type { ContainerSpec } from "../../src/ports.js";
import { DOCKER_CONTEXT } from "../../src/cli/engine.js";
import { GATEWAY_COMMENT } from "../../src/cli/vm-harden.js";
/** Linux unless a test says otherwise (see linux-platform.ts). */
const createDockerRuntime = (o: Parameters<typeof createRuntimeOn>[0]) => createRuntimeOn({ platform: LINUX, ...o });

type Ran = { cmd: string; args: string[] };
/** A Mac with colima installed; `context` is what `docker context show` says, `ssh` answers the scripts run in the VM. */
function io(o: { context: string; ssh?: (script: string, sudo: boolean) => { code: number; stdout: string }; t?: { now: number } }) {
  const ran: Ran[] = [];
  const t = o.t ?? { now: 0 };
  return {
    ran, t,
    io: {
      env: { platform: "darwin", host: { cpus: 4, memGiB: 16 }, home: "/Users/x", path: "/usr/bin", exists: (p: string) => p === "/opt/homebrew/bin/colima" },
      cask: false, interactive: false, yes: false, log: () => undefined, confirm: async () => false, sleep: async () => undefined, now: () => t.now,
      run: async (cmd: string, args: readonly string[]) => {
        ran.push({ cmd, args: [...args] });
        if (cmd === "docker") return { code: 0, stdout: `${o.context}\n`, stderr: "" };
        const sudo = args.includes("sudo");
        const r = o.ssh?.(String(args.at(-1)), sudo) ?? { code: 1, stdout: "" };
        return { ...r, stderr: "" };
      },
    },
  };
}
const ssh = (m: ReturnType<typeof io>) => m.ran.filter((r) => r.cmd.endsWith("colima"));

describe("is Orcie's own VM's gateway rule in place right now (the only reason to skip the block)", () => {
  it("own VM and the VM prints 1: skip. It prints 0 (rule missing, even if an earlier boot recorded it on): the block runs", async () => {
    const on = io({ context: DOCKER_CONTEXT, ssh: () => ({ code: 0, stdout: "1\n" }) });
    expect(await createVmHostBlock(on.io).skip()).toBe(true);
    expect(ssh(on)[0]!.args).toEqual(expect.arrayContaining(["ssh", "-p", "orcie", "--", "sudo", "sh", "-c"]));
    const gone = io({ context: DOCKER_CONTEXT, ssh: () => ({ code: 0, stdout: "0\n" }) });
    expect(await createVmHostBlock(gone.io).skip()).toBe(false);
  });
  it("a failed or odd read, a shared VM, Docker Desktop or no answer: the block runs, and nothing is run in a VM that isn't Orcie's", async () => {
    expect(await createVmHostBlock(io({ context: DOCKER_CONTEXT, ssh: () => ({ code: 1, stdout: "1\n" }) }).io).skip()).toBe(false);
    expect(await createVmHostBlock(io({ context: DOCKER_CONTEXT, ssh: () => ({ code: 0, stdout: "" }) }).io).skip()).toBe(false);
    for (const context of ["colima", "colima-work", "desktop-linux", "orbstack", ""]) {
      const m = io({ context, ssh: () => ({ code: 0, stdout: "1\n" }) });
      expect([context, await createVmHostBlock(m.io).skip()]).toEqual([context, false]);
      expect([context, ssh(m).filter((r) => r.args.includes("sudo"))]).toEqual([context, []]); // no root command in someone else's VM
    }
  });
  it("QA on edf55ef2: if finding out which VM Docker points at throws, the block runs", async () => {
    const m = io({ context: DOCKER_CONTEXT, ssh: () => ({ code: 0, stdout: "1\n" }) });
    const broken = { ...m.io, get env(): never { throw new Error("no environment"); } };
    expect(await createVmHostBlock(broken as unknown as typeof m.io).skip()).toBe(false);
    const rejects = { ...m.io, run: async () => { throw new Error("spawn failed"); } };
    expect(await createVmHostBlock(rejects).skip()).toBe(false);
    expect(await createVmHostBlock(rejects).extra()).toEqual([]);
  });
  it("the answer is kept for 30 s and read again after: a VM restarted without Orcie loses its rule, and the next start is blocked", async () => {
    let rule = "1\n";
    const m = io({ context: DOCKER_CONTEXT, ssh: () => ({ code: 0, stdout: rule }) });
    const b = createVmHostBlock(m.io);
    expect(await b.skip()).toBe(true);
    rule = "0\n";
    m.t.now = 10_000; expect(await b.skip()).toBe(true); // still the kept answer
    m.t.now = 31_000; expect(await b.skip()).toBe(false);
  });
  it("the check script asks for the one rule with Orcie's comment, on this VM's current host address, and IPv6 when the VM has it", () => {
    expect(RULE_CHECK_SCRIPT).toContain(`--comment ${GATEWAY_COMMENT}`);
    expect(RULE_CHECK_SCRIPT).toContain("host.lima.internal");
    expect(RULE_CHECK_SCRIPT).toContain('"-d $gw/32 "');
    expect(RULE_CHECK_SCRIPT).toContain("ip6tables");
    expect(RULE_CHECK_SCRIPT).not.toMatch(/-I |-A |-D |-F /); // reads only
  });
});

describe("the Mac's addresses as the VM knows them, read at each start", () => {
  it("host.lima.internal, the VM's default gateway and col0's network gateway; only plain IPv4, at most 8, no duplicates", () => {
    const out = ["H 192.168.5.2", "H 192.168.5.2", "H 192.168.5.2", "G 192.168.5.2", "C 192.168.106.2/24", "C 10.9.8.200/16", "C 1.2.3.4/32",
      "H 127.0.0.1", "H 0.0.0.0", "H 224.0.0.1", "G not-an-ip", "G 999.1.1.1", "X 8.8.8.8", "H 192.168.5.2; rm -rf /"].join("\n");
    expect(parseHostAddresses(out)).toEqual(["192.168.5.2", "192.168.106.1", "10.9.0.1"]);
    expect(parseHostAddresses(Array.from({ length: 20 }, (_, i) => `G 10.0.0.${i + 1}`).join("\n"))).toHaveLength(8);
    expect(parseHostAddresses("")).toEqual([]);
  });
  it("a shared VM is asked without root; a failed read gives none; Docker Desktop is never asked", async () => {
    const m = io({ context: "colima", ssh: () => ({ code: 0, stdout: "H 192.168.5.2\nC 192.168.106.2/24\n" }) });
    expect(await createVmHostBlock(m.io).extra()).toEqual(["192.168.5.2", "192.168.106.1"]);
    expect(ssh(m)[0]!.args).toEqual(["ssh", "-p", "default", "--", "sh", "-c", ADDRESS_SCRIPT]);
    expect(await createVmHostBlock(io({ context: "colima", ssh: () => ({ code: 1, stdout: "H 192.168.5.2\n" }) }).io).extra()).toEqual([]);
    const dd = io({ context: "desktop-linux", ssh: () => ({ code: 0, stdout: "H 192.168.5.2\n" }) });
    expect(await createVmHostBlock(dd.io).extra()).toEqual([]);
    expect(ssh(dd)).toEqual([]);
    expect(ADDRESS_SCRIPT).toContain("host.lima.internal");
    expect(ADDRESS_SCRIPT).toContain("col0");
  });
  it("the helper gets only valid IPv4 in its env, and its script drops and probes host.lima.internal and the fixed Colima addresses", () => {
    expect(hostExtra(["192.168.5.2", "192.168.5.2", "127.0.0.1", "0.0.0.0", "x", "10.0.0.1; id", "999.1.1.1", "10.0.0.2"])).toBe("192.168.5.2,10.0.0.2");
    expect(hostExtra(Array.from({ length: 12 }, (_, i) => `10.0.0.${i + 1}`)).split(",")).toHaveLength(8);
    expect(COLIMA_HOST_ADDRESSES).toEqual(["192.168.5.2", "192.168.106.1"]);
    expect(HOST_BLOCK_SCRIPT).toContain('"host.lima.internal"');
    expect(HOST_BLOCK_SCRIPT).toContain('"192.168.106.1"');
    expect(HOST_BLOCK_SCRIPT).toContain("ORCIE_HOSTBLOCK_EXTRA");
  });
});

// The runtime: a fake docker, as in win-host-block.test.ts but only the calls this change decides.
const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: { AGENT_TOKEN: "tok-secret-0123456789" }, cpus: 1, memoryMb: 512, servicePort: 7000 };
const NS = "net:[4026532999]", BOOT = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0", STAMP = `${NS} ${BOOT} 5000`;
function docker() {
  const calls: string[][] = []; let created = false, written: string | undefined;
  const exec: Exec = async (a) => {
    calls.push([...a]);
    const out = (stdout = "", code = 0) => ({ code, stdout, stderr: "" });
    const t = String(a.at(-1));
    if (a[0] === "container" && a[1] === "inspect") {
      if (t.endsWith("-browser") || !created) return out("", 1);
      return out(JSON.stringify({ Id: "cid-1", State: { Running: true, StartedAt: "2026-12-15T10:00:00Z" }, Image: "sha256:aaa", Config: { Image: spec.image, Labels: { [WORKSPACE_LABEL]: "default" } }, NetworkSettings: { Ports: {} } }));
    }
    if (a[0] === "image") return out("sha256:aaa\n");
    if (a[0] === "volume") return a[1] === "inspect" ? out("default\n") : out();
    if (a[0] === "run" && a.includes("--rm")) { written = (a[a.indexOf("--env") + 1] ?? "").replace(/^ORCIE_HOSTBLOCK_STAMP=/, ""); return out(); }
    if (a[0] === "run") { created = true; return out(); }
    if (a[0] === "exec" && a.includes("sh") && t.includes("/proc/1/stat")) return out(`${NS}\n${BOOT}\n1 (docker-init) S 0 1 1 0 -1 4194560 100 0 0 0 0 0 0 0 20 0 1 0 5000 1000 10 18446744073709551615\n`);
    if (a[0] === "exec" && t.endsWith("/ready")) return written ? out(`${written}\n`) : out("", 1);
    return out();
  };
  return { exec, calls, helpers: () => calls.filter((c) => c[0] === "run" && c.includes("--rm")), agentRun: () => calls.find((c) => c[0] === "run" && !c.includes("--rm"))! };
}
const withNets = (exec: Exec): Exec => async (a, ...r) => (a[0] === "network" ? { code: 0, stdout: "", stderr: "" } : exec(a, ...r));
const hb = (extra: object) => ({ hostBlock: { image: "orcie-agent:1", ports: [8088], ...extra } });
const rt = (d: ReturnType<typeof docker>, extra: object) => createDockerRuntime({ workspaceId: "default", exec: withNets(d.exec), ...hb(extra) });

describe("the runtime decides at each agent start", () => {
  it("skip true (own VM, rule in place): no helper, no marker, label 0, Docker may restart the agent", async () => {
    const d = docker(); await rt(d, { skip: async () => true }).ensure(spec);
    expect(d.helpers()).toHaveLength(0);
    const run = d.agentRun();
    expect(run).toEqual(expect.arrayContaining(["--label", `${HOST_BLOCK_LABEL}=0`]));
    expect(run).not.toContain("ORCIE_HOST_BLOCK=1");
    expect(run[run.indexOf("--restart") + 1]).toBe("unless-stopped");
  });
  it("lead 2026-12-17: on a Mac even Orcie's own VM's agent is never restarted by Docker (restart no, label 2, still no helper); off a Mac it keeps unless-stopped", async () => {
    const mac = docker();
    await createDockerRuntime({ workspaceId: "default", exec: withNets(mac.exec), platform: MAC, ...hb({ skip: async () => true }) }).ensure(spec);
    expect(mac.helpers()).toHaveLength(0);
    const run = mac.agentRun();
    expect(run[run.indexOf("--restart") + 1]).toBe("no");
    expect(run).toEqual(expect.arrayContaining(["--label", `${HOST_BLOCK_LABEL}=2`]));
    expect(run).not.toContain("ORCIE_HOST_BLOCK=1");
    const linux = docker();
    await createDockerRuntime({ workspaceId: "default", exec: withNets(linux.exec), platform: LINUX, ...hb({ skip: async () => true }) }).ensure(spec);
    const l = linux.agentRun();
    expect(l[l.indexOf("--restart") + 1]).toBe("unless-stopped");
    expect(l).toEqual(expect.arrayContaining(["--label", `${HOST_BLOCK_LABEL}=0`]));
  });
  it("an agent made before this change (label 0, restart unless-stopped) is made again on a Mac, so its restart policy changes too", async () => {
    const d = docker(); await createDockerRuntime({ workspaceId: "default", exec: withNets(d.exec), platform: MAC, ...hb({ skip: async () => true }) }).ensure(spec);
    const second = docker(); // a container that is running with label 0
    const exec: Exec = async (a, ...r) => {
      if (a[0] === "container" && a[1] === "inspect" && !String(a.at(-1)).endsWith("-browser")) return { code: 0, stdout: JSON.stringify({ Id: "cid-1", State: { Running: true, StartedAt: "2026-12-15T10:00:00Z" }, Image: "sha256:aaa", Config: { Image: spec.image, Labels: { [WORKSPACE_LABEL]: "default", [HOST_BLOCK_LABEL]: "0" } }, NetworkSettings: { Ports: {} } }), stderr: "" };
      return second.exec(a, ...r);
    };
    await createDockerRuntime({ workspaceId: "default", exec: withNets(exec), platform: MAC, ...hb({ skip: async () => true }) }).ensure(spec);
    expect(second.calls.some((c) => c[0] === "rm" || (c[0] === "container" && c[1] === "rm"))).toBe(true);
    expect(second.calls.some((c) => c[0] === "run" && !c.includes("--rm"))).toBe(true);
  });
  it("skip false, a failed check, or no check at all (a shared VM, Docker Desktop, OrbStack): the helper runs, restart is no, and the VM's extra addresses go in", async () => {
    for (const skip of [async () => false, async () => { throw new Error("ssh failed"); }, undefined]) {
      const d = docker(); await rt(d, { ...(skip ? { skip } : {}), extra: async () => ["192.168.5.2", "10.1.2.3", "bad"] }).ensure(spec);
      expect(d.helpers()).toHaveLength(1);
      const run = d.agentRun();
      expect(run).toEqual(expect.arrayContaining(["--label", `${HOST_BLOCK_LABEL}=1`, "--env", "ORCIE_HOST_BLOCK=1"]));
      expect(run[run.indexOf("--restart") + 1]).toBe("no");
      expect(d.helpers()[0]).toEqual(expect.arrayContaining(["--env", "ORCIE_HOSTBLOCK_EXTRA=192.168.5.2,10.1.2.3"]));
    }
  });
  it("a failed address read doesn't stop the start: the helper still runs with its fixed list", async () => {
    const d = docker(); await rt(d, { skip: async () => false, extra: async () => { throw new Error("ssh failed"); } }).ensure(spec);
    expect(d.helpers()).toHaveLength(1);
    expect(d.helpers()[0]).toEqual(expect.arrayContaining(["--env", "ORCIE_HOSTBLOCK_EXTRA="]));
  });
});

// [automapal-orcie-be] #225: the real VM check wired into the Mac runtime, per Colima profile. `docker context show` says which
// profile Docker points at; the user's own `default` (context `colima`) and any other profile get the helper with that profile's
// addresses, and only Orcie's own profile with its rule read back skips it.
describe("#225: every Colima profile gets the block, the user's own default included", () => {
  const macStart = async (vm: ReturnType<typeof io>, b = createVmHostBlock(vm.io)) => {
    const d = docker();
    await createDockerRuntime({ workspaceId: "default", exec: withNets(d.exec), platform: MAC, ...hb(b) }).ensure(spec);
    const run = d.agentRun();
    return { helpers: d.helpers(), restart: run[run.indexOf("--restart") + 1], label: run.find((x) => x.startsWith(`${HOST_BLOCK_LABEL}=`)) };
  };
  const answers = (rule: string) => (script: string) => ({ code: 0, stdout: script === RULE_CHECK_SCRIPT ? rule : "H 192.168.5.2\nG 192.168.5.2\nC 192.168.107.2/24\n" });

  it("default, a named profile and an unknown engine: the helper runs with the VM's addresses, restart no, and no root command in the VM", async () => {
    for (const [context, profile] of [["colima", "default"], ["colima-work", "work"], ["colima-a.b_c-1", "a.b_c-1"]] as const) {
      const vm = io({ context, ssh: answers("1\n") }); // even a VM that would print 1 isn't asked: it isn't Orcie's
      const s = await macStart(vm);
      expect([context, s.helpers.length, s.restart, s.label]).toEqual([context, 1, "no", `${HOST_BLOCK_LABEL}=1`]);
      expect(s.helpers[0]).toEqual(expect.arrayContaining(["--env", "ORCIE_HOSTBLOCK_EXTRA=192.168.5.2,192.168.107.1"]));
      expect(ssh(vm).map((r) => r.args.slice(0, 3))).toEqual([["ssh", "-p", profile]]);
      expect(ssh(vm).filter((r) => r.args.includes("sudo"))).toEqual([]);
    }
    for (const context of ["desktop-linux", "orbstack", "default", ""]) {
      const vm = io({ context, ssh: answers("1\n") });
      const s = await macStart(vm);
      expect([context, s.helpers.length, s.restart]).toEqual([context, 1, "no"]);
      expect(s.helpers[0]).toEqual(expect.arrayContaining(["--env", "ORCIE_HOSTBLOCK_EXTRA="])); // the fixed Colima list still applies
      expect(ssh(vm)).toEqual([]);
    }
  });

  it("Orcie's own profile: no helper while its rule reads back; after a VM restart without `orcie up` the next start is blocked; after `orcie up` it isn't", async () => {
    let rule = "1\n";
    const vm = io({ context: DOCKER_CONTEXT, ssh: (script) => answers(rule)(script) });
    const b = createVmHostBlock(vm.io);
    expect(await macStart(vm, b)).toEqual({ helpers: [], restart: "no", label: `${HOST_BLOCK_LABEL}=2` });
    rule = "0\n"; vm.t.now = 31_000; // the VM restarted and lost its rule
    const blocked = await macStart(vm, b);
    expect([blocked.helpers.length, blocked.restart, blocked.label]).toEqual([1, "no", `${HOST_BLOCK_LABEL}=1`]);
    expect(blocked.helpers[0]).toEqual(expect.arrayContaining(["--env", "ORCIE_HOSTBLOCK_EXTRA=192.168.5.2,192.168.107.1"]));
    rule = "1\n"; vm.t.now = 62_000; // `orcie up` put it back
    expect((await macStart(vm, b)).helpers).toEqual([]);
    expect(ssh(vm).filter((r) => r.args.includes("sudo")).every((r) => r.args.includes("orcie"))).toBe(true);
  });
});
