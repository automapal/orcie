// D121, Docker Desktop: every agent container is blocked from the host before its service starts, on every start, fail closed.
import { describe, it, expect } from "vitest";
import { Script } from "node:vm";
import { createDockerRuntime, DOCKER_DESKTOP_VM_RANGE, HOST_BLOCK_CHAIN, HOST_BLOCK_DIR, HOST_BLOCK_LABEL, HOST_BLOCK_SCRIPT, WORKSPACE_LABEL, type Exec } from "../src/adapters/docker-runtime.js";
import type { ContainerSpec } from "../src/ports.js";
import { withNets } from "./fake-nets.js";
import { hostBlocked, runStamp, waitForHostBlock } from "../../agent/src/host-block.js";

const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent-codex:1", storageDir: "/srv/a", env: { AGENT_TOKEN: "tok-secret-0123456789" }, cpus: 1, memoryMb: 512, servicePort: 7000 };
const NS = "net:[4026532999]";
const BOOT = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const stat = (start: number) => `1 (docker-init) S 0 1 1 0 -1 4194560 100 0 0 0 0 0 0 0 20 0 1 0 ${start} 1000 10 18446744073709551615`;
const STAMP = `${NS} ${BOOT} 5000`;

/** A Docker with the agent's container; `o.marker` is what the marker reads (undefined: none), `o.helper` the helper's exit. */
function docker(o: { running?: boolean; labels?: Record<string, string>; marker?: () => string | undefined; helper?: number; start?: () => number } = {}) {
  const calls: string[][] = [];
  let created = false, helped = false, written: string | undefined;
  const labels = () => ({ [WORKSPACE_LABEL]: "default", ...(o.labels ?? {}) });
  const exec: Exec = async (a) => {
    calls.push([...a]);
    const out = (stdout = "", code = 0) => ({ code, stdout, stderr: "" });
    const t = String(a.at(-1));
    if (a[0] === "container" && a[1] === "inspect") {
      if (t.endsWith("-browser")) return out("", 1);
      if (!(o.running || created)) return out("", 1);
      return out(JSON.stringify({ Id: "cid-1", State: { Running: true, StartedAt: "2026-12-15T10:00:00Z" }, Image: "sha256:aaa", Config: { Image: spec.image, Labels: created ? Object.fromEntries(Object.entries(labelsOfRun()).concat([[WORKSPACE_LABEL, "default"]])) : labels() }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } } }));
    }
    if (a[0] === "image") return out("sha256:aaa\n");
    if (a[0] === "volume") return a[1] === "inspect" ? out("default\n") : out();
    if (a[0] === "run" && a.includes("--rm")) {
      helped = true;
      // the helper writes the stamp it was given, as the script does (unless it fails)
      const e = a[a.indexOf("--env") + 1] ?? ""; if (!o.helper) written = e.replace(/^ORCIE_HOSTBLOCK_STAMP=/, "");
      return out("", o.helper ?? 0);
    }
    if (a[0] === "run") { created = true; return out(); }
    if (a[0] === "exec" && a.includes("sh") && t.includes("/proc/1/stat")) return out(`${NS}\n${BOOT}\n${stat(o.start ? o.start() : 5000)}\n`);
    if (a[0] === "exec" && t === `${HOST_BLOCK_DIR}/ready`) { const m = o.marker ? o.marker() : helped && written ? `${written}\n` : undefined; return m === undefined ? out("", 1) : out(m); }
    return out();
  };
  const labelsOfRun = (): Record<string, string> => {
    const r = calls.find((c) => c[0] === "run" && !c.includes("--rm"));
    const l: Record<string, string> = {};
    if (r) for (let i = 0; i < r.length - 1; i++) if (r[i] === "--label") { const [k, ...v] = r[i + 1]!.split("="); l[k!] = v.join("="); }
    return l;
  };
  return { exec, calls, helperRuns: () => calls.filter((c) => c[0] === "run" && c.includes("--rm")) };
}
const rt = (exec: Exec, on = true) => createDockerRuntime({ workspaceId: "default", exec: withNets(exec), ...(on ? { hostBlock: { image: "orcie-agent:1" } } : {}) });

describe("host block on Docker Desktop (D121)", () => {
  it("a new agent gets the marker read-only and ORCIE_HOST_BLOCK=1, then the helper runs in its namespace with NET_ADMIN", async () => {
    const d = docker();
    await rt(d.exec).ensure(spec);
    const run = d.calls.find((c) => c[0] === "run" && !c.includes("--rm"))!;
    expect(run).toEqual(expect.arrayContaining(["--env", "ORCIE_HOST_BLOCK=1", "--mount", `type=volume,src=${"automapal-orcie-default-alice"}-hostblock,dst=${HOST_BLOCK_DIR},readonly`, "--label", `${HOST_BLOCK_LABEL}=1`]));
    expect(run).not.toContain("NET_ADMIN"); // the agent itself never gets it
    const [h] = d.helperRuns();
    expect(h).toEqual(expect.arrayContaining(["--network", "container:cid-1", "--cap-drop", "ALL", "--cap-add", "NET_ADMIN", "--security-opt", "no-new-privileges", "--read-only", "--entrypoint", "node"]));
    expect(h![h!.indexOf("--") + 1]).toBe("orcie-agent:1"); // the image with iptables, whatever the agent's image
    expect(h!.at(-1)).toBe(HOST_BLOCK_SCRIPT);
    expect(h).toEqual(expect.arrayContaining(["--env", `ORCIE_HOSTBLOCK_STAMP=${STAMP}`]));
    // the marker volume was emptied (removed and made again) before the agent's run
    const rmAt = d.calls.findIndex((c) => c[0] === "volume" && c[1] === "rm" && String(c.at(-1)).endsWith("-hostblock"));
    expect(rmAt).toBeGreaterThanOrEqual(0);
    expect(rmAt).toBeLessThan(d.calls.indexOf(run));
    expect(h).not.toContain("--privileged");
  });
  it("the helper runs on every ensure, whatever the agent's marker says; one restarted (new namespace) is blocked again", async () => {
    const same = docker({ running: true, labels: { [HOST_BLOCK_LABEL]: "1" }, marker: () => `${STAMP}\n` }); // a marker that already matches
    await rt(same.exec).ensure(spec);
    // QA on e8bb3a1f: what the agent reports is never trusted to skip the helper (a sudo agent could fake it); it runs every time
    expect(same.helperRuns()).toHaveLength(1);
    const stale = docker({ running: true, labels: { [HOST_BLOCK_LABEL]: "1" } });
    await rt(stale.exec).ensure(spec);
    expect(stale.helperRuns()).toHaveLength(1);
  });
  it("QA on 93ebb907: an old marker with the same namespace id but another run (PID 1 start time) doesn't count", async () => {
    // Docker restarted the container: the kernel gave the new namespace the old id, and the old marker is still there.
    const d = docker({ running: true, labels: { [HOST_BLOCK_LABEL]: "1" }, start: () => 7000 });
    await rt(d.exec).ensure(spec);
    expect(d.helperRuns()).toHaveLength(1);
    expect(d.helperRuns()[0]).toEqual(expect.arrayContaining(["--env", `ORCIE_HOSTBLOCK_STAMP=${NS} ${BOOT} 7000`]));
  });
  it("fails closed: a failed helper, or a marker that still doesn't name the namespace, fails the start with host_block_failed", async () => {
    const failed = docker({ helper: 1 });
    await expect(rt(failed.exec).ensure(spec)).rejects.toMatchObject({ code: "host_block_failed" });
    const wrong = docker({ marker: () => "net:[1]\n" });
    await expect(rt(wrong.exec).ensure(spec)).rejects.toMatchObject({ code: "host_block_failed" });
    let s = 5000; // the container restarted while the helper ran: the stamp read back differs
    const moved = docker({ start: () => (s += 1000) });
    await expect(rt(moved.exec).ensure(spec)).rejects.toMatchObject({ code: "host_block_failed" });
  });
  it("QA on e8bb3a1f: a host-blocked agent is never restarted by Docker on its own (restart no); without the block, as before", async () => {
    const on = docker();
    await rt(on.exec).ensure(spec);
    const r1 = on.calls.find((c) => c[0] === "run" && !c.includes("--rm"))!;
    expect(r1[r1.indexOf("--restart") + 1]).toBe("no");
    const off = docker();
    await rt(off.exec, false).ensure(spec);
    const r2 = off.calls.find((c) => c[0] === "run")!;
    expect(r2[r2.indexOf("--restart") + 1]).toBe("unless-stopped");
  });
  it("off (Linux, Orcie's own VM): no marker, no env, no helper", async () => {
    const d = docker();
    await rt(d.exec, false).ensure(spec);
    const run = d.calls.find((c) => c[0] === "run")!;
    expect(run).not.toContain("ORCIE_HOST_BLOCK=1");
    expect(run.some((x) => x.includes("-hostblock,"))).toBe(false); // no marker volume (the label says 0)
    expect(run).toEqual(expect.arrayContaining(["--label", `${HOST_BLOCK_LABEL}=0`]));
    expect(d.helperRuns()).toHaveLength(0);
  });
  it("the helper script parses, blocks the VM range and both address families, keeps DNS on port 53, and writes the marker last", () => {
    expect(() => new Script(HOST_BLOCK_SCRIPT)).not.toThrow();
    expect(HOST_BLOCK_SCRIPT).toContain(DOCKER_DESKTOP_VM_RANGE);
    expect(HOST_BLOCK_SCRIPT).toContain("host.docker.internal");
    expect(HOST_BLOCK_SCRIPT).toContain('apply("ip6tables"');
    expect(HOST_BLOCK_SCRIPT).toContain(`"-I", "OUTPUT", "1", "-j", "${HOST_BLOCK_CHAIN}"`);
    expect(HOST_BLOCK_SCRIPT).toMatch(/"--dport", "53", "-j", "RETURN"/);
    expect(HOST_BLOCK_SCRIPT.indexOf('writeFileSync("/out/ready"')).toBeGreaterThan(HOST_BLOCK_SCRIPT.lastIndexOf("apply("));
    expect(HOST_BLOCK_SCRIPT).not.toMatch(/\$\{/); // nothing left to fill in at run time
    expect(HOST_BLOCK_SCRIPT).toContain('writeFileSync("/out/ready", stamp + "\\n")');
    expect(HOST_BLOCK_SCRIPT).toContain("bad stamp");
  });
});

describe("the agent waits for the host block (packages/agent/src/host-block.ts)", () => {
  const files = (marker: string | undefined, start = 5000) => (p: string) => {
    if (p === "/proc/sys/kernel/random/boot_id") return `${BOOT}\n`;
    if (p === "/proc/1/stat") return stat(start);
    if (marker === undefined) throw new Error("no marker");
    return marker;
  };
  it("only a marker naming exactly this run counts: namespace, boot id and PID 1 start time", () => {
    expect(runStamp(files(undefined), () => NS)).toBe(STAMP);
    expect(hostBlocked(files(`${STAMP}\n`), () => NS)).toBe(true);
    expect(hostBlocked(files("net:[1]\n"), () => NS)).toBe(false);
    expect(hostBlocked(files(undefined), () => NS)).toBe(false);
    expect(hostBlocked(files(`${NS}\n`), () => NS)).toBe(false); // the namespace alone, as 93ebb907 wrote it
    expect(hostBlocked(files(""), () => "")).toBe(false);
  });
  it("QA on 93ebb907: the old run's marker with the same namespace id doesn't count after a restart", () => {
    expect(hostBlocked(files(`${STAMP}\n`, 7000), () => NS)).toBe(false);
    expect(hostBlocked(files(`${NS} ${BOOT} 7000\n`, 7000), () => NS)).toBe(true);
  });
  it("with ORCIE_HOST_BLOCK=1 it waits, with no time limit, until the marker is there; without it, it doesn't wait", async () => {
    let n = 0; const slept: number[] = [];
    await waitForHostBlock({ ORCIE_HOST_BLOCK: "1" }, () => ++n > 30, async (ms) => { slept.push(ms); });
    expect(slept).toHaveLength(30);
    let checked = false;
    await waitForHostBlock({}, () => { checked = true; return false; });
    expect(checked).toBe(false);
  });
});
