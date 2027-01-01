// #1469 audit (Q34): orphan containers holding an agent's host-block volume, one test per criterion of the issue's "Done when"
// and its fix: (1) recreating an agent while orphans hold its volume removes them first and the turn succeeds, (2) a running
// container is never removed (the start fails closed), and never another workspace's, (3) the doctor flags the orphans, end to
// end from the runtime's listing to the doctor row, and (4) every container Orcie runs is named and labelled, the Claude
// sign-in probe too. A criterion that holds is a plain `it`; a gap is an `it.fails` that passes once the gap is closed (then
// it should become a plain `it`). The fake Docker follows test/win/win-host-block.test.ts. Author: [automapal-orcie-be]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { signInCommand } from "../../src/adapters/claude-provider.js";
import { PROBE_LABEL, probeArgs } from "../../src/adapters/docker-probe.js";
import { createDockerRuntime as createRuntimeOn, HOST_BLOCK_DIR, WORKSPACE_LABEL, type Exec } from "../../src/adapters/docker-runtime.js";
import { reachChecks } from "../../src/domain/doctor.js";
import type { ContainerSpec } from "../../src/ports.js";
import { withNets } from "../../test-support/fake-nets.js";
import { LINUX } from "../../test-support/linux-platform.js";

const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent-codex:1", storageDir: "/srv/a", env: { AGENT_TOKEN: "tok-secret-0123456789" }, cpus: 1, memoryMb: 512, servicePort: 7000 };
const VOL = "automapal-orcie-default-alice-hostblock";
const NS = "net:[4026532999]", BOOT = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const stat = `1 (docker-init) S 0 1 1 0 -1 4194560 100 0 0 0 0 0 0 0 20 0 1 0 5000 1000 10 18446744073709551615`;
type C = { id: string; ws: string; name: string; image?: string; helper?: string; mounts: string[]; state: string }; // mounts: "<volume>=<destination>"

/** A Docker where `cs` are other containers; any of them mounting a volume makes `volume rm` of it fail "volume is in use". */
function engine(cs: C[]) {
  const calls: string[][] = [];
  let created = false, written: string | undefined;
  const exec: Exec = async (a) => {
    calls.push([...a]);
    const out = (stdout = "", code = 0, stderr = "") => ({ code, stdout, stderr });
    const t = String(a.at(-1));
    if (a[0] === "ps") {
      const f = a.flatMap((x, i) => (a[i - 1] === "--filter" ? [x] : []));
      const lab = f.find((x) => x.startsWith("label="))?.slice(6);
      return out(cs.filter((c) => !lab || lab === `${WORKSPACE_LABEL}=${c.ws}`).map((c) => c.id).join("\n"));
    }
    const c = cs.find((x) => x.id === t);
    const mounts = c ? c.mounts.map((m) => `${m}\t`).join("") : "";
    if (a[0] === "container" && a[1] === "inspect" && c) {
      return a.some((x) => x.includes("|{{.Name}}|"))
        ? out(`${c.ws}|/${c.name}|${c.image ?? "orcie-agent:1"}|${mounts}|${c.state}\n`)
        : out(`${c.ws}|${c.helper ?? "<no value>"}|${mounts}|${c.state}\n`);
    }
    if (a[0] === "rm" && c) { cs.splice(cs.indexOf(c), 1); return out(); }
    if (a[0] === "container" && a[1] === "inspect") {
      if (t.endsWith("-browser") || !created) return out("", 1);
      return out(JSON.stringify({ Id: "cid-1", State: { Running: true, StartedAt: "2026-12-15T10:00:00Z" }, Image: "sha256:aaa", Config: { Image: spec.image, Labels: { [WORKSPACE_LABEL]: "default" } }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } } }));
    }
    if (a[0] === "image") return out("sha256:aaa\n");
    if (a[0] === "volume" && a[1] === "rm") {
      const by = cs.filter((x) => x.mounts.some((m) => m.startsWith(`${t}=`)));
      return by.length ? out("", 1, `Error response from daemon: remove ${t}: volume is in use - [${by.map((x) => x.id).join(", ")}]`) : out();
    }
    if (a[0] === "volume") return a[1] === "inspect" ? out("default\n") : out();
    if (a[0] === "run" && a.includes("--rm")) { const e = a[a.indexOf("--env") + 1] ?? ""; written = e.replace(/^ORCIE_HOSTBLOCK_STAMP=/, ""); return out(); }
    if (a[0] === "run") { created = true; return out(); }
    if (a[0] === "exec" && t.includes("/proc/1/stat")) return out(`${NS}\n${BOOT}\n${stat}\n`);
    if (a[0] === "exec" && t === `${HOST_BLOCK_DIR}/ready`) return written ? out(`${written}\n`) : out("", 1);
    return out();
  };
  return { exec, calls, removed: () => calls.filter((c) => c[0] === "rm").map((c) => c.at(-1)), agentRuns: () => calls.filter((c) => c[0] === "run" && !c.includes("--rm")) };
}
const rt = (exec: Exec) => createRuntimeOn({ platform: LINUX, workspaceId: "default", exec: withNets(exec), hostBlock: { image: "orcie-agent:1", ports: [8088, 7792] } });

/** The owner's Mac on #1469: Created helpers of 0.1.221 with random names, plus an ended one holding the volume elsewhere. */
const ORPHANS = (): C[] => [
  { id: "0ff1a9e00001", name: "nifty_ganguly", image: "orcie-agent:0.1.221", ws: "default", mounts: [`${VOL}=/out`], state: "created" },
  { id: "0ff1a9e00002", name: "eager_hopper", image: "orcie-agent:0.1.221", ws: "default", mounts: [`${VOL}=/out`], state: "created" },
  { id: "0ff1a9e00003", name: "dazzling_kare", image: "orcie-agent:0.1.221", ws: "default", mounts: [`${VOL}=/mnt/marker`], state: "exited" },
  { id: "0ff1a9e00004", name: "gone_gauss", image: "orcie-agent:0.1.221", ws: "default", mounts: [`${VOL}=/srv`], state: "dead" },
];

describe("#1469 orphans holding an agent's host-block volume", () => {
  it("(1) recreating the agent while orphans (Created, Exited, Dead; any mount point) hold its volume removes them before `volume rm`, and that turn and the next succeed", async () => {
    const cs = ORPHANS();
    const d = engine(cs);
    const r = rt(d.exec);
    await r.ensure(spec);
    expect(cs).toEqual([]);
    const rmVol = d.calls.findIndex((c) => c[0] === "volume" && c[1] === "rm" && c.at(-1) === VOL);
    for (const o of ORPHANS()) {
      const at = d.calls.findIndex((c) => c[0] === "rm" && c.at(-1) === o.id);
      expect(at, o.name).toBeGreaterThanOrEqual(0);
      expect(at, o.name).toBeLessThan(rmVol);
    }
    expect(d.agentRuns()).toHaveLength(1);
    await r.ensure({ ...spec, image: "orcie-agent:2" }); // the next turn, a recreate on a new image
    expect(d.agentRuns()).toHaveLength(2);
  });

  it("(2) a running container holding the volume (at /out or anywhere) is never removed, nor another workspace's: the start fails closed on the volume", async () => {
    for (const held of [
      { id: "5a11e0000001", name: "busy_bee", ws: "default", mounts: [`${VOL}=/out`], state: "running" },
      { id: "5a11e0000002", name: "busy_wasp", ws: "default", mounts: [`${VOL}=/mnt/marker`], state: "running" },
      { id: "f0f0f0000001", name: "theirs", ws: "other", mounts: [`${VOL}=/out`], state: "created" },
    ]) {
      const cs: C[] = [held];
      const d = engine(cs);
      await expect(rt(d.exec).ensure(spec), held.name).rejects.toThrow(/volume is in use/);
      expect(cs, held.name).toHaveLength(1);
      expect(d.removed(), held.name).not.toContain(held.id);
      expect(d.agentRuns(), held.name).toEqual([]);
    }
  });

  it("(3) the doctor flags them: the runtime lists ended ones of ours (not the agent's own, a running one or another workspace's), and the doctor shows one row with the fix", async () => {
    const cs: C[] = [
      ...ORPHANS(),
      { id: "a11ce0000001", name: "automapal-orcie-default-alice", ws: "default", mounts: [`${VOL}=${HOST_BLOCK_DIR}`], state: "exited" },
      { id: "5a11e0000001", name: "busy_bee", ws: "default", mounts: [`${VOL}=/out`], state: "running" },
      { id: "f0f0f0000001", name: "theirs", ws: "other", mounts: [`${VOL}=/out`], state: "created" },
    ];
    const d = engine(cs);
    const all = await rt(d.exec).hostBlockOrphans!();
    // Q98 [automapal-orcie-be-4]: the running one is listed too, marked running, for its own row (the (3) gap below)
    expect(all.filter((o) => o.running).map((o) => o.name)).toEqual(["busy_bee"]);
    const orphans = all.filter((o) => !o.running);
    expect(orphans.map((o) => o.name)).toEqual(["nifty_ganguly", "eager_hopper", "dazzling_kare", "gone_gauss"]);
    expect(orphans.every((o) => o.volume === VOL && o.image === "orcie-agent:0.1.221")).toBe(true);
    expect(d.removed()).toEqual([]); // the doctor only reads
    const rows = reachChecks({ probed: 1, unreachable: [], strays: [{ name: "nifty_ganguly", image: "orcie-agent:0.1.221" }], orphans });
    const row = rows.find((x) => x.id === "containers-hostblock-orphan");
    expect(row).toMatchObject({ level: "warn" });
    expect(row!.detail).toContain(VOL);
    expect(row!.detail).toContain("volume is in use");
    expect(row!.fix).toContain("`docker rm nifty_ganguly eager_hopper dazzling_kare gone_gauss`");
    expect(rows.find((x) => x.id === "containers-stray")).toBeUndefined(); // one row per container
    // the doctor route asks the containers for them, and a failed listing is no orphans (the doctor still answers)
    const server = readFileSync(resolve(import.meta.dirname, "../../src/adapters/http/server.ts"), "utf8");
    expect(server).toContain("const orphans = await c.hostBlockOrphans?.();");
    expect(server).toContain("out.orphans = Array.isArray(orphans) ? orphans : [];");
    expect(readFileSync(resolve(import.meta.dirname, "../../src/domain/agent-containers.ts"), "utf8")).toContain("async hostBlockOrphans() { try { return (await opts.runtime.hostBlockOrphans?.()) ?? []; } catch { return []; } },");
  });

  // Q98 [automapal-orcie-be-4]: gap fixed; the doctor has a row for a running holder (its own, with a fix that stops it).
  it("(3) a running container of ours holding an agent's volume fails that agent's every start, and the doctor shows a row for it", async () => {
    const d = engine([{ id: "5a11e0000001", name: "busy_bee", ws: "default", mounts: [`${VOL}=/out`], state: "running" }]);
    const orphans = await rt(d.exec).hostBlockOrphans!();
    const rows = reachChecks({ probed: 1, unreachable: [], strays: [], orphans });
    expect(rows.map((x) => x.detail).join("\n")).toContain("busy_bee");
    const row = rows.find((x) => x.id === "containers-hostblock-busy");
    expect(row).toMatchObject({ level: "warn" });
    expect(row!.detail).toContain(VOL);
    expect(row!.detail).toContain("volume is in use");
    expect(row!.fix).toContain("`docker rm --force busy_bee`");
    expect(rows.find((x) => x.id === "containers-hostblock-orphan")).toBeUndefined(); // not told "the next start removes it"
    expect(d.removed()).toEqual([]); // the doctor only reads
    // the agent's own helper mid-start (a one-shot --rm run) is no row
    const h = engine([{ id: "4e1e00000001", name: "automapal-orcie-default-alice.hostblock", ws: "default", mounts: [`${VOL}=/out`], state: "running" }]);
    expect(await rt(h.exec).hostBlockOrphans!()).toEqual([]);
  });

  it("(4) every `docker run` in the server names its container and labels it, the one-shot probes and the Claude sign-in probe too", () => {
    const src = resolve(import.meta.dirname, "../../src");
    const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : []; });
    const runs: string[] = [];
    for (const f of files(src)) {
      const t = readFileSync(f, "utf8");
      // a docker argv starts with "run" and a flag; npm's `run build` is not one
      for (const m of t.matchAll(/\[\s*(?:\/\/[^\n]*\n\s*)*"run",\s*"-/g)) { const at = m.index + m[0].indexOf('"run"'); runs.push(`${f.slice(src.length)}: ${t.slice(at, at + 300)}`); }
    }
    expect(runs.length).toBeGreaterThanOrEqual(8); // agent, helper, browser sidecar, egress, connectors, plugin, probe, sign-in
    for (const r of runs) {
      expect(r, r).toMatch(/"--name",/);
      expect(r, r).toMatch(/"--label",/);
    }
    expect(probeArgs("orcie-probe-0123456789ab", ["busybox"]).slice(0, 6)).toEqual(["run", "--rm", "--name", "orcie-probe-0123456789ab", "--label", PROBE_LABEL]);
    const signin = signInCommand({ dockerBin: "/usr/bin/docker", image: "orcie-agent:1" })!.args;
    expect(signin[signin.indexOf("--name") + 1]).toMatch(/^orcie-probe-[a-f0-9]{12}$/);
    expect(signin[signin.indexOf("--label") + 1]).toBe(PROBE_LABEL);
  });
});
