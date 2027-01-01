// D121, Docker Desktop: every agent container is blocked from the host before its service starts, on every start, fail closed.
import { describe, it, expect } from "vitest";
import { Script } from "node:vm";
import { createDockerRuntime as createRuntimeOn, enginePlan, isDockerDesktop, DOCKER_DESKTOP_VM_RANGE, HOST_BLOCK_CHAIN, HOST_REACHABLE_EXIT, hostProbePorts, HOST_BLOCK_DIR, HOST_BLOCK_LABEL, HOST_BLOCK_HELPER_LABEL, hostBlockHelperName, HOST_BLOCK_SCRIPT, WORKSPACE_LABEL, type Exec } from "../../src/adapters/docker-runtime.js";
import { LINUX } from "../../test-support/linux-platform.js";
import type { ContainerSpec } from "../../src/ports.js";
import { withNets } from "../../test-support/fake-nets.js";
import { hostBlocked, runStamp, waitForHostBlock } from "@orcie/agent/host-block";
import { tempDir } from "../../test-support/temp-dir.js"; // removed when the test ends (lead #428)
/** Linux unless a test says otherwise (see linux-platform.ts). */
const createDockerRuntime = (o: Parameters<typeof createRuntimeOn>[0]) => createRuntimeOn({ platform: LINUX, ...o });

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
const rt = (exec: Exec, on = true) => createDockerRuntime({ workspaceId: "default", exec: withNets(exec), ...(on ? { hostBlock: { image: "orcie-agent:1", ports: [8088, 7792] } } : {}) });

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
    expect(h).toEqual(expect.arrayContaining(["--env", `ORCIE_HOSTBLOCK_STAMP=${STAMP}`, "--env", "ORCIE_HOSTBLOCK_PORTS=8088,7792"]));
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
  it("D121 head 3: the helper's probe reached the host (exit 3): the start fails with host_reachable and the agent stays waiting", async () => {
    const d = docker({ helper: HOST_REACHABLE_EXIT });
    await expect(rt(d.exec).ensure(spec)).rejects.toMatchObject({ code: "host_reachable" });
    expect(d.calls.some((c) => c[0] === "exec" && String(c.at(-1)) === `${HOST_BLOCK_DIR}/ready`)).toBe(false);
  });
  it("D121 head 3: the probe's ports are plain port numbers, at most 8, no repeats", () => {
    expect(hostProbePorts([8088, 7792, 8088, 0, 70000, 1.5, Number.NaN])).toBe("8088,7792");
    expect(hostProbePorts([1, 2, 3, 4, 5, 6, 7, 8, 9])).toBe("1,2,3,4,5,6,7,8");
    expect(hostProbePorts([])).toBe(""); // the script refuses that: fail closed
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
    expect(HOST_BLOCK_SCRIPT).toContain('" --dport 53 -j RETURN"');
    expect(HOST_BLOCK_SCRIPT).toContain('"-restore", ["--noflush"]');
    expect(HOST_BLOCK_SCRIPT.indexOf('writeFileSync("/out/ready"')).toBeGreaterThan(HOST_BLOCK_SCRIPT.lastIndexOf("apply("));
    expect(HOST_BLOCK_SCRIPT).not.toMatch(/\$\{/); // nothing left to fill in at run time
    expect(HOST_BLOCK_SCRIPT).toContain('writeFileSync("/out/ready", stamp + "\\n")');
    expect(HOST_BLOCK_SCRIPT).toContain("bad stamp");
    // head 3: the probe runs after the rules and before the marker, from the helper itself
    const probe = HOST_BLOCK_SCRIPT.indexOf("net.connect(");
    expect(probe).toBeGreaterThan(HOST_BLOCK_SCRIPT.lastIndexOf("apply("));
    expect(probe).toBeLessThan(HOST_BLOCK_SCRIPT.indexOf('writeFileSync("/out/ready"'));
    expect(HOST_BLOCK_SCRIPT).toContain(`process.exit(${HOST_REACHABLE_EXIT})`);
    expect(HOST_BLOCK_SCRIPT).toContain("bad ports");
  });
});

// #2700 (8089's fe outage): a helper whose run was cut off stayed in Created, kept the marker volume in use, and every later
// start failed at `volume rm` ("volume is in use") for 38 turns.
describe("a leftover host-block helper never blocks later starts (#2700)", () => {
  const VOL = "automapal-orcie-default-alice-hostblock";
  type C = { id: string; ws: string; helper?: string; mounts: string[]; state?: string; name?: string; image?: string }; // mounts as "<volume>=<destination>"
  /** docker() plus other containers that can hold the marker volume; `leave[i]` true: the i-th helper run is cut off and stays. */
  function held(cs: C[], leave: boolean[] = []) {
    const base = docker();
    let n = 0;
    const exec: Exec = async (a) => {
      const out = (stdout = "", code = 0, stderr = "") => ({ code, stdout, stderr });
      if (a[0] === "ps") {
        base.calls.push([...a]);
        const f = a.flatMap((x, i) => (a[i - 1] === "--filter" ? [x] : []));
        const lab = f.find((x) => x.startsWith("label="))?.slice(6), vol = f.find((x) => x.startsWith("volume="))?.slice(7);
        return out(cs.filter((c) => (!lab || lab === `${WORKSPACE_LABEL}=${c.ws}`) && (!vol || c.mounts.some((m) => m.startsWith(`${vol}=`)))).map((c) => c.id).join("\n"));
      }
      const c = cs.find((x) => x.id === a.at(-1));
      if (a[0] === "container" && a[1] === "inspect" && c && a.some((x) => x.includes("|{{.Name}}|"))) { // the doctor's orphan listing
        base.calls.push([...a]);
        return out(`${c.ws}|/${c.name ?? c.id}|${c.image ?? "orcie-agent:1"}|${c.mounts.map((m) => `${m}\t`).join("")}|${c.state ?? "created"}\n`);
      }
      if (a[0] === "container" && a[1] === "inspect" && c) { base.calls.push([...a]); return out(`${c.ws}|${c.helper ?? "<no value>"}|${c.mounts.map((m) => `${m}\t`).join("")}|${c.state ?? "created"}\n`); }
      if (a[0] === "rm" && c) { base.calls.push([...a]); cs.splice(cs.indexOf(c), 1); return out(); }
      if (a[0] === "volume" && a[1] === "rm" && cs.some((x) => x.mounts.some((m) => m.startsWith(`${a.at(-1)}=`)))) { base.calls.push([...a]); return out("", 1, `Error response from daemon: remove ${a.at(-1)}: volume is in use - [${cs[0]!.id}]`); }
      if (a[0] === "run" && a.includes("--rm") && leave[n++]) {
        base.calls.push([...a]);
        const l = a[a.indexOf(`--label`, a.indexOf("--label") + 1) + 1]!;
        cs.push({ id: `dead0000000${n}`, ws: "default", helper: l.slice(l.indexOf("=") + 1), mounts: [`${VOL}=/out`] });
        return out("", 1, "signal: killed"); // the 60 s timeout: the CLI is killed, the container stays
      }
      return base.exec(a);
    };
    return { exec, calls: base.calls, helperRuns: base.helperRuns };
  }
  it("a helper stuck in Created (with or without the helper label) is removed before the volume is emptied, and the start succeeds", async () => {
    const cs: C[] = [
      { id: "c0ffee000001", ws: "default", mounts: [`${VOL}=/out`] }, // made before helpers had a name and label (as on 8089)
      { id: "c0ffee000002", ws: "default", helper: "alice", mounts: [`${VOL}=/out`] },
    ];
    const d = held(cs);
    await rt(d.exec).ensure(spec);
    expect(cs).toEqual([]);
    const rmAt = d.calls.findIndex((c) => c[0] === "volume" && c[1] === "rm");
    for (const id of ["c0ffee000001", "c0ffee000002"]) {
      const at = d.calls.findIndex((c) => c[0] === "rm" && c.includes("--force") && c.at(-1) === id);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(rmAt);
    }
    // the listing only asks for ours (D34), and each one is read again before it is removed
    const ps = d.calls.find((c) => c[0] === "ps")!;
    expect(ps.filter((_, i) => ps[i - 1] === "--filter")).toEqual([`label=${WORKSPACE_LABEL}=default`]);
    // the helper now has a name no agent can have, and says whose it is
    const [h] = d.helperRuns();
    expect(h).toEqual(expect.arrayContaining(["--name", `${hostBlockHelperName("default", "alice")}`, "--label", `${HOST_BLOCK_HELPER_LABEL}=alice`]));
    expect(hostBlockHelperName("default", "alice")).toBe("automapal-orcie-default-alice.hostblock");
  });
  it("a leftover Created container of this agent (from an older agent image, never started) holding the volume doesn't block the next turn", async () => {
    // lead, 2026-12-26: "volume ... remove <agent>-hostblock: volume is in use" on every turn.
    const cs: C[] = [
      { id: "01d1a6e00001", ws: "default", mounts: [`${VOL}=${HOST_BLOCK_DIR}`, "automapal-orcie-default-alice-browser-sock=/browser-sock"], state: "created" },
      { id: "01d1a6e00002", ws: "default", mounts: [`${VOL}=${HOST_BLOCK_DIR}`], state: "exited" },
    ];
    const d = held(cs);
    await rt(d.exec).ensure(spec);
    expect(cs).toEqual([]);
    const rmAt = d.calls.findIndex((c) => c[0] === "volume" && c[1] === "rm");
    for (const id of ["01d1a6e00001", "01d1a6e00002"]) {
      const at = d.calls.findIndex((c) => c[0] === "rm" && c.includes("--force") && c.at(-1) === id);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(rmAt);
    }
    // and the turn after that starts too (nothing left holding the volume)
    await rt(d.exec).ensure(spec);
  });
  it("only this agent's stale containers: another agent's, another workspace's, or one holding the volume elsewhere stay", async () => {
    const cs: C[] = [
      { id: "b0b000000002", ws: "default", mounts: ["automapal-orcie-default-bob-hostblock=" + HOST_BLOCK_DIR], state: "created" },
      { id: "f0f0f0000002", ws: "other", mounts: [`${VOL}=${HOST_BLOCK_DIR}`], state: "created" },
    ];
    const d = held(cs);
    await expect(rt(d.exec).ensure(spec)).rejects.toThrow(/volume/); // the other workspace's still holds it: this start fails, nothing of theirs removed
    expect(cs.map((c) => c.id)).toEqual(["b0b000000002", "f0f0f0000002"]);
    expect(d.calls.some((c) => c[0] === "rm")).toBe(false);
  });
  it("D34: a container that isn't ours, or ours but not a helper, is never removed (the start fails as before)", async () => {
    const foreign: C[] = [{ id: "f0f0f0000001", ws: "other", helper: "alice", mounts: [`${VOL}=/out`] }];
    const a = held(foreign);
    await expect(rt(a.exec).ensure(spec)).rejects.toThrow(/volume/);
    expect(foreign).toHaveLength(1);
    expect(a.calls.some((c) => c[0] === "rm")).toBe(false);
    // ours by label and mounting the volume where the agent does, but running: never removed (only a stale one is, below)
    const agentLike: C[] = [{ id: "a9e000000001", ws: "default", mounts: [`${VOL}=${HOST_BLOCK_DIR}`], state: "running" }];
    const b = held(agentLike);
    await expect(rt(b.exec).ensure(spec)).rejects.toThrow(/volume/);
    expect(agentLike).toHaveLength(1);
    expect(b.calls.some((c) => c[0] === "rm")).toBe(false);
    // another agent's helper (listed too, since the listing is by our label only) is left alone, and alice starts
    const bob: C[] = [{ id: "b0b000000001", ws: "default", helper: "bob", mounts: ["automapal-orcie-default-bob-hostblock=/out"] }];
    const c = held(bob);
    await rt(c.exec).ensure(spec);
    expect(bob).toHaveLength(1);
    expect(c.calls.some((x) => x[0] === "rm")).toBe(false);
  });
  // #1469 (the owner's Mac): two Created leftovers of orcie-agent:0.1.221 with random names (helpers from before they had a name
  // and their own label) held the volume at /out, and every lead turn failed "volume is in use - [<two ids>]".
  it("#1469: recreating an agent while orphans hold its volume removes them first (any mount point, never a running one), the doctor lists them, and the next turn works", async () => {
    const cs: C[] = [
      { id: "0ff1a9e00001", name: "nifty_ganguly", image: "orcie-agent:0.1.221", ws: "default", mounts: [`${VOL}=/out`], state: "created" },
      { id: "0ff1a9e00002", name: "eager_hopper", image: "orcie-agent:0.1.221", ws: "default", mounts: [`${VOL}=/out`], state: "created" },
      { id: "0ff1a9e00003", name: "dazzling_kare", image: "orcie-agent:0.1.221", ws: "default", mounts: [`${VOL}=/mnt/marker`], state: "exited" },
      { id: "a11ce0000001", name: "automapal-orcie-default-alice", ws: "default", mounts: [`${VOL}=${HOST_BLOCK_DIR}`], state: "exited" }, // the agent's own, replaced by ensure
    ];
    const d = held(cs);
    const r = rt(d.exec);
    // the doctor's view before: the three orphans, not the agent's own container
    expect(await r.hostBlockOrphans!()).toEqual([
      { name: "nifty_ganguly", image: "orcie-agent:0.1.221", volume: VOL },
      { name: "eager_hopper", image: "orcie-agent:0.1.221", volume: VOL },
      { name: "dazzling_kare", image: "orcie-agent:0.1.221", volume: VOL },
    ]);
    await r.ensure(spec);
    expect(cs.filter((c) => c.id.startsWith("0ff1a9e"))).toEqual([]);
    const rmAt = d.calls.findIndex((c) => c[0] === "volume" && c[1] === "rm");
    for (const id of ["0ff1a9e00001", "0ff1a9e00002", "0ff1a9e00003"]) {
      const at = d.calls.findIndex((c) => c[0] === "rm" && c.at(-1) === id);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(rmAt);
    }
    expect(await r.hostBlockOrphans!()).toEqual([]);
    await r.ensure({ ...spec, image: "orcie-agent-codex:2" }); // the next turn (a recreate on a new image) starts too
    expect(d.helperRuns()).toHaveLength(2);
  });
  it("#1469: a running container of ours that holds the volume (at /out or anywhere) is never removed: the start fails closed", async () => {
    for (const dest of ["/out", "/mnt/marker"]) {
      const cs: C[] = [{ id: "5a11e0000001", name: "busy_bee", ws: "default", mounts: [`${VOL}=${dest}`], state: "running" }];
      const d = held(cs);
      const r = rt(d.exec);
      await expect(r.ensure(spec)).rejects.toThrow(/volume/);
      expect(cs).toHaveLength(1);
      expect(d.calls.some((c) => c[0] === "rm" && c.at(-1) === "5a11e0000001")).toBe(false);
      // running: listed for the doctor's own row (#1469 (3), Q98 [automapal-orcie-be-4]), still never removed
      expect(await r.hostBlockOrphans!()).toEqual([{ name: "busy_bee", image: "orcie-agent:1", volume: VOL, running: true }]);
    }
  });
  it("#1469: the doctor's orphan listing reads only ours (D34), and skips one holding no host-block volume", async () => {
    const cs: C[] = [
      { id: "f0f0f0000003", name: "theirs", ws: "other", mounts: [`${VOL}=/out`], state: "created" },
      { id: "0dd000000001", name: "no_marker", ws: "default", mounts: ["automapal-orcie-default-alice-data=/data"], state: "exited" },
      { id: "b0b000000003", name: "old_bob_helper", ws: "default", mounts: ["automapal-orcie-default-bob-hostblock=/out"], state: "dead" },
    ];
    const d = held(cs);
    expect(await rt(d.exec).hostBlockOrphans!()).toEqual([{ name: "old_bob_helper", image: "orcie-agent:1", volume: "automapal-orcie-default-bob-hostblock" }]);
    const ps = d.calls.filter((c) => c[0] === "ps");
    expect(ps.every((c) => c.includes(`label=${WORKSPACE_LABEL}=default`))).toBe(true);
    expect(d.calls.some((c) => c[0] === "rm")).toBe(false); // read-only
  });
  it("a helper run that is cut off is removed at once: that start fails closed, the next one works", async () => {
    const cs: C[] = [];
    const d = held(cs, [true]);
    const r = rt(d.exec);
    await expect(r.ensure(spec)).rejects.toMatchObject({ code: "host_block_failed" });
    expect(cs).toEqual([]); // removed right after the failed run, not left for the next start
    const runAt = d.calls.findIndex((c) => c[0] === "run" && c.includes("--rm"));
    expect(d.calls.findIndex((c, i) => i > runAt && c[0] === "rm" && c.at(-1) === "dead00000001")).toBeGreaterThan(runAt);
    await r.ensure(spec);
    expect(d.helperRuns()).toHaveLength(2);
  });
});

describe("D121 head 4: which engines get the host block and the sidecar without AppArmor", () => {
  it("Windows always; a Mac only when docker info says exactly Docker Desktop; Linux never", () => {
    expect(isDockerDesktop("win32", undefined)).toBe(true);
    expect(isDockerDesktop("darwin", "Docker Desktop\n")).toBe(true);
    for (const other of [undefined, "", "Ubuntu 24.04 LTS", "OrbStack", "Docker Desktop (fake)", "not Docker Desktop"]) expect([other, isDockerDesktop("darwin", other)]).toEqual([other, false]);
    expect(isDockerDesktop("linux", "Docker Desktop")).toBe(false);
  });
  it("QA on e4ed0592: a Mac whose Docker didn't answer keeps the host block on and the browser on AppArmor, for the whole run", () => {
    expect(enginePlan("darwin", undefined)).toEqual({ browserAppArmor: true, hostBlock: true, unknown: true });
    expect(enginePlan("darwin", "Docker Desktop")).toEqual({ browserAppArmor: false, hostBlock: true, unknown: false });
    expect(enginePlan("darwin", "Ubuntu 24.04 LTS")).toEqual({ browserAppArmor: true, hostBlock: false, unknown: false });
    expect(enginePlan("win32", undefined)).toEqual({ browserAppArmor: false, hostBlock: true, unknown: false });
    expect(enginePlan("linux", undefined)).toEqual({ browserAppArmor: true, hostBlock: false, unknown: false });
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

// QA on 965202d7: the real helper script, run against a fake iptables that records the rules after every call. Run twice (two
// turns' ensures on a running agent): after the first run there is never a moment with the jump in place and the chain empty,
// or with no jump at all.
describe("the helper script swaps the rules in one step (QA on 965202d7)", () => {
  it("never leaves a running agent with an empty chain or no jump, across repeated runs", async () => {
    const { writeFileSync, readFileSync, chmodSync, mkdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const dir = tempDir("orcie-hb-"); const bin = join(dir, "bin"); const out = join(dir, "out"); mkdirSync(bin); mkdirSync(out);
    const state = join(dir, "state.json"), log = join(dir, "log.json");
    writeFileSync(state, JSON.stringify({ OUTPUT: [], chain: null })); writeFileSync(log, "[]");
    // A tiny iptables: OUTPUT rules, one user chain, -S, -I, -D by number, and -restore --noflush of that chain.
    const fake = `#!/usr/bin/env node
const fs = require("fs"); const S = ${JSON.stringify(state)}, L = ${JSON.stringify(log)};
const st = JSON.parse(fs.readFileSync(S, "utf8")); const a = process.argv.slice(2);
const save = () => { fs.writeFileSync(S, JSON.stringify(st)); const l = JSON.parse(fs.readFileSync(L, "utf8")); l.push(JSON.parse(JSON.stringify(st))); fs.writeFileSync(L, JSON.stringify(l)); };
if (process.argv[1].endsWith("-restore")) {
  const t = fs.readFileSync(0, "utf8").split("\\n"); const rules = [];
  for (const x of t) if (x.startsWith("-A ${HOST_BLOCK_CHAIN} ")) rules.push(x);
  st.chain = rules; save(); process.exit(0);
}
if (a[0] === "-S" && a[1] === "OUTPUT") { console.log(["-P OUTPUT ACCEPT", ...st.OUTPUT].join("\\n")); process.exit(0); }
if (a[0] === "-S") { if (st.chain === null) process.exit(1); console.log(["-N ${HOST_BLOCK_CHAIN}", ...st.chain].join("\\n")); process.exit(0); }
if (a[0] === "-I" && a[1] === "OUTPUT") { st.OUTPUT.splice(Number(a[2]) - 1, 0, "-A OUTPUT -j " + a[4]); save(); process.exit(0); }
if (a[0] === "-D" && a[1] === "OUTPUT" && /^\\d+$/.test(a[2])) { st.OUTPUT.splice(Number(a[2]) - 1, 1); save(); process.exit(0); }
process.exit(2);
`;
    for (const n of ["iptables", "iptables-restore", "ip6tables", "ip6tables-restore"]) { writeFileSync(join(bin, n), fake); chmodSync(join(bin, n), 0o755); }
    // The container's /proc and /etc as files of the test's own (macOS has no /proc: commander's release run on 3e93109), so this
    // runs the same on every OS. The namespace link is a symlink whose target is the id, as the kernel's is.
    const { symlinkSync } = await import("node:fs");
    const ns = "net:[4026532777]";
    const fakeRoot = join(dir, "root"); mkdirSync(fakeRoot);
    symlinkSync(ns, join(fakeRoot, "ns-net"));
    writeFileSync(join(fakeRoot, "route"), "Iface\tDestination\tGateway\teth0\neth0\t00000000\t010011AC\n");
    writeFileSync(join(fakeRoot, "ipv6_route"), "");
    writeFileSync(join(fakeRoot, "if_inet6"), "00000000000000000000000000000001 01 80 10 80       lo\n");
    writeFileSync(join(fakeRoot, "resolv.conf"), "nameserver 192.168.65.7\n");
    const paths: Record<string, string> = { "/out/ready": join(out, "ready"), "/proc/self/ns/net": join(fakeRoot, "ns-net"), "/proc/net/route": join(fakeRoot, "route"),
      "/proc/net/ipv6_route": join(fakeRoot, "ipv6_route"), "/proc/net/if_inet6": join(fakeRoot, "if_inet6"), "/etc/resolv.conf": join(fakeRoot, "resolv.conf") };
    let script = HOST_BLOCK_SCRIPT;
    for (const [from, to] of Object.entries(paths)) { expect(script, from).toContain(`"${from}"`); script = script.replaceAll(`"${from}"`, JSON.stringify(to)); }
    const fakeNet = probeNet(dir);
    expect(script).toContain('require("node:net")'); script = script.replace('require("node:net")', `require(${JSON.stringify(fakeNet.module)})`);
    const env = { PATH: `${bin}:${process.env["PATH"]}`, ORCIE_HOSTBLOCK_STAMP: `${ns} 0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0 5000`, ORCIE_HOSTBLOCK_PORTS: "8088", ORCIE_FAKE_NET: "EPERM", ORCIE_HOSTBLOCK_EXTRA: "10.9.8.7,not-an-ip,999.1.1.1" };
    execFileSync(process.execPath, ["-e", script], { env });
    const first = JSON.parse(readFileSync(log, "utf8")).length;
    execFileSync(process.execPath, ["-e", script], { env });
    execFileSync(process.execPath, ["-e", script], { env });
    const states = JSON.parse(readFileSync(log, "utf8")) as Array<{ OUTPUT: string[]; chain: string[] | null }>;
    for (const s of states.slice(first)) {
      expect(s.OUTPUT[0]).toBe(`-A OUTPUT -j ${HOST_BLOCK_CHAIN}`);
      expect((s.chain ?? []).some((r) => r.includes(DOCKER_DESKTOP_VM_RANGE) && r.endsWith("-j DROP"))).toBe(true);
      expect(s.chain).toContain(`-A ${HOST_BLOCK_CHAIN} -d 172.17.0.1/32 -j DROP`); // the default gateway, from the route table
      // Mac run on edf55ef2: replies to a connection that came in (the server through the published port) go out before any drop
      const ct = `-A ${HOST_BLOCK_CHAIN} -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN`;
      expect(s.chain).toContain(ct);
      expect(s.chain!.indexOf(ct)).toBeLessThan(s.chain!.findIndex((r) => r.endsWith("-j DROP")));
      expect(s.chain).toContain(`-A ${HOST_BLOCK_CHAIN} -d 192.168.65.7 -p udp --dport 53 -j RETURN`); // DNS stays
      // Colima: the fixed host addresses and the one this start\'s VM reported are dropped; a value that isn\'t an IPv4 address is ignored
      for (const x of ["192.168.5.2", "192.168.106.1", "10.9.8.7"]) expect(s.chain).toContain(`-A ${HOST_BLOCK_CHAIN} -d ${x}/32 -j DROP`);
      expect((s.chain ?? []).join("\n")).not.toMatch(/not-an-ip|999\.1\.1\.1/);
    }
    const last = states.at(-1)!;
    expect(last.OUTPUT.filter((r) => r.endsWith(HOST_BLOCK_CHAIN))).toHaveLength(1);
    expect(readFileSync(join(out, "ready"), "utf8").trim()).toBe(env.ORCIE_HOSTBLOCK_STAMP);
    // head 3: every probe was dropped, and it tried the gateway and the host-gateway address on Orcie's port
    expect(fakeNet.tried().sort()).toEqual(expect.arrayContaining(["172.17.0.1:8088", "192.168.65.254:8088", "192.168.106.1:8088", "10.9.8.7:8088"]));

    // The probe gets through (a connection, or a refusal from the host itself): exit 3, no marker. Dropped or timed out: blocked.
    for (const [mode, code] of [["connect", HOST_REACHABLE_EXIT], ["ECONNREFUSED", HOST_REACHABLE_EXIT], ["ECONNRESET", HOST_REACHABLE_EXIT], ["timeout", 0], ["EHOSTUNREACH", 0]] as const) {
      const { rmSync } = await import("node:fs");
      rmSync(join(out, "ready"), { force: true });
      const r = (await import("node:child_process")).spawnSync(process.execPath, ["-e", script], { env: { ...env, ORCIE_FAKE_NET: mode }, encoding: "utf8" });
      expect([mode, r.status]).toEqual([mode, code]);
      expect([mode, (await import("node:fs")).existsSync(join(out, "ready"))]).toEqual([mode, code === 0]);
      if (code) expect(r.stderr).toContain("host reachable: ");
    }
    // Ports that aren't plain numbers: refused before any probe (fail closed, exit 1).
    for (const bad of ["", "8088;x", "1,2,3,4,5,6,7,8,9", "123456"]) {
      const r = (await import("node:child_process")).spawnSync(process.execPath, ["-e", script], { env: { ...env, ORCIE_HOSTBLOCK_PORTS: bad }, encoding: "utf8" });
      expect([bad, r.status]).toEqual([bad, 1]);
      expect(r.stderr).toContain("bad ports");
    }
  }, 60_000); // spawns many node processes: 22.8 s under release load against the 20 s default (commander, 0.1.116)
});

/** A stand-in for node:net in the helper: every connect ends as ORCIE_FAKE_NET says, and each target is logged. */
function probeNet(dir: string) {
  const { writeFileSync, readFileSync, existsSync } = require("node:fs") as typeof import("node:fs");
  const { join } = require("node:path") as typeof import("node:path");
  const module = join(dir, "fake-net.cjs"), log = join(dir, "net.log");
  writeFileSync(module, `const fs = require("fs"); const { EventEmitter } = require("events");
exports.connect = (o) => { fs.appendFileSync(${JSON.stringify(log)}, o.host + ":" + o.port + "\\n"); const c = new EventEmitter(); c.destroy = () => {};
  const m = process.env.ORCIE_FAKE_NET; setImmediate(() => m === "connect" ? c.emit("connect") : m === "timeout" ? c.emit("timeout") : c.emit("error", Object.assign(new Error(m), { code: m })));
  return c; };
`);
  return { module, tried: () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [] };
}
