// D152 (#405): the read-only volumes of Orcie's own files are named by image id (orcie-ro-<id>-<i>), so every new image left
// the old ones behind (752 on the test host, ~0.8 GB each). A sudo start now removes ours for other image ids that no container
// uses; one in use stays (not an error), and unlabelled ones or another workspace's are never touched (D34).
// Author: [automapal-orcie-be-2].
import { describe, expect, it } from "vitest";
import { createDockerRuntime, SUDO_RO_DIRS, WORKSPACE_LABEL, type Exec } from "../../src/adapters/docker-runtime.js";
import type { ContainerSpec } from "../../src/ports.js";

const IDS: Record<string, string> = { "orcie-agent:old": "aaaaaaaaaaaa", "orcie-agent:new": "bbbbbbbbbbbb", "orcie-agent:other": "cccccccccccc" };
const spec = (agentId: string, image: string): ContainerSpec => ({ agentId, image, storageDir: "/srv/a", env: { AGENT_TOKEN: "tok" }, cpus: 1, memoryMb: 512, servicePort: 7000, user: "1001:1002", sudo: true });
const ro = (id: string) => SUDO_RO_DIRS.map((_, i) => `orcie-ro-${id}-${i}`);
const inspectJson = (image: string) => JSON.stringify({ Id: "cid-1", State: { Running: true, StartedAt: "2026-12-05T10:00:00Z" }, Image: "sha256:x", Config: { Image: image, Labels: { [WORKSPACE_LABEL]: "default" } }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } } });

type Vol = { ws?: string; inUse?: boolean };
function docker(o: { ignoreFilter?: boolean; lsFails?: boolean } = {}) {
  const calls: string[][] = [];
  const volumes = new Map<string, Vol>();
  const created = new Map<string, string>(); // container name -> image
  const hold: { run?: Promise<void> } = {};
  const exec: Exec = async (argv) => {
    calls.push([...argv]);
    const a = argv.map(String);
    if (a[0] === "container" && a[1] === "inspect") {
      const img = created.get(a.at(-1)!);
      return img ? { code: 0, stdout: inspectJson(img), stderr: "" } : { code: 1, stdout: "", stderr: "" };
    }
    if (a[0] === "image") return { code: 0, stdout: `sha256:${IDS[a.at(-1)!]}0000\n`, stderr: "" };
    if (a[0] === "volume" && a[1] === "ls") {
      if (o.lsFails) throw new Error("docker went away");
      const want = a[a.indexOf("--filter") + 1]!.replace(/^label=/, "");
      const names = [...volumes].filter(([, v]) => o.ignoreFilter || (v.ws !== undefined && `${WORKSPACE_LABEL}=${v.ws}` === want)).map(([n]) => n);
      return { code: 0, stdout: names.join("\n") + "\n", stderr: "" };
    }
    if (a[0] === "volume" && a[1] === "inspect") {
      const v = volumes.get(a.at(-1)!);
      return v ? { code: 0, stdout: `${v.ws ?? "<no value>"}\n`, stderr: "" } : { code: 1, stdout: "", stderr: "no such volume" };
    }
    if (a[0] === "volume" && a[1] === "create") {
      volumes.set(a.at(-1)!, { ws: a[a.indexOf("--label") + 1]!.split("=")[1] });
      return { code: 0, stdout: "", stderr: "" };
    }
    if (a[0] === "volume" && a[1] === "rm") {
      const v = volumes.get(a.at(-1)!);
      if (!v) return { code: 1, stdout: "", stderr: "no such volume" };
      if (v.inUse) return { code: 1, stdout: "", stderr: `Error response from daemon: remove ${a.at(-1)}: volume is in use - [cid]` };
      volumes.delete(a.at(-1)!);
      return { code: 0, stdout: "", stderr: "" };
    }
    if (a[0] === "run" && a.includes("--rm")) return { code: 0, stdout: SUDO_RO_DIRS.map((_, i) => i).join("\n") + "\n", stderr: "" };
    if (a[0] === "run" && a.includes("--detach")) {
      if (hold.run) await hold.run;
      created.set(a[a.indexOf("--name") + 1]!, a.at(-1)!);
      for (const m of a.filter((x) => x.startsWith("type=volume,src=orcie-ro-"))) {
        const n = /src=([^,]+)/.exec(m)![1]!;
        // Docker creates a missing named volume empty and unlabelled: the failure the in-use guard is for.
        if (!volumes.has(n)) volumes.set(n, { inUse: true }); else volumes.get(n)!.inUse = true;
      }
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const removed = () => calls.filter((c) => c[0] === "volume" && c[1] === "rm").map((c) => c.at(-1)!);
  return { exec, calls, volumes, hold, removed };
}
const seed = (s: ReturnType<typeof docker>, id: string, v: Vol) => { for (const n of ro(id)) s.volumes.set(n, { ...v }); };

describe("D152 (#405): old read-only volumes are removed", () => {
  it("ours for another image id, unused: removed once the new image's volumes are ready; the new ones stay", async () => {
    const s = docker();
    seed(s, "aaaaaaaaaaaa", { ws: "default" });
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure(spec("alice", "orcie-agent:new"));
    expect(s.removed().sort()).toEqual(ro("aaaaaaaaaaaa").sort());
    expect([...s.volumes.keys()].sort()).toEqual(ro("bbbbbbbbbbbb").sort());
    // after the fill, before the agent's own run
    const fill = s.calls.findIndex((c) => c[0] === "run" && c.includes("--rm"));
    const firstRm = s.calls.findIndex((c) => c[0] === "volume" && c[1] === "rm");
    const run = s.calls.findIndex((c) => c[0] === "run" && c.includes("--detach"));
    expect(fill).toBeLessThan(firstRm);
    expect(firstRm).toBeLessThan(run);
    // never forced
    expect(s.calls.filter((c) => c[1] === "rm").some((c) => c.includes("--force") || c.includes("-f"))).toBe(false);
  });

  it("one a container still uses is refused by Docker and stays; the start succeeds", async () => {
    const s = docker();
    seed(s, "aaaaaaaaaaaa", { ws: "default", inUse: true });
    const info = await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure(spec("alice", "orcie-agent:new"));
    expect(info.state).toBe("running");
    expect(s.removed().sort()).toEqual(ro("aaaaaaaaaaaa").sort()); // tried, refused
    for (const n of ro("aaaaaaaaaaaa")) expect(s.volumes.has(n)).toBe(true);
  });

  it("D34: another workspace's and unlabelled ones are never removed, even if the list returned them", async () => {
    for (const ignoreFilter of [false, true]) {
      const s = docker({ ignoreFilter });
      seed(s, "aaaaaaaaaaaa", { ws: "other-ws" });
      seed(s, "cccccccccccc", {});
      await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure(spec("alice", "orcie-agent:new"));
      expect(s.removed()).toEqual([]);
      for (const n of [...ro("aaaaaaaaaaaa"), ...ro("cccccccccccc")]) expect(s.volumes.has(n)).toBe(true);
    }
  });

  it("only orcie-ro-<id>-<n> of ours: other labelled volumes (host block, browser socket, disks) are not this sweep's", async () => {
    const s = docker();
    for (const n of ["orcie-alice-host-block", "orcie-bob-browser-sock", "orcie-ro-aaaaaaaaaaaa", "orcie-ro-AAAA-0", "orcie-ro-aaaaaaaaaaaa-0-x"]) s.volumes.set(n, { ws: "default" });
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure(spec("alice", "orcie-agent:new"));
    expect(s.removed()).toEqual([]);
  });

  it("a start still using the old image keeps its volumes until its own run has mounted them", async () => {
    const s = docker();
    const rt = createDockerRuntime({ workspaceId: "default", exec: s.exec });
    let release!: () => void;
    s.hold.run = new Promise<void>((r) => { release = r; });
    const old = rt.ensure(spec("alice", "orcie-agent:old")); // filled, then held before its docker run
    await new Promise((r) => setTimeout(r, 20));
    expect(s.calls.some((c) => c[0] === "run" && c.includes("--detach"))).toBe(true);
    s.hold.run = undefined;
    await rt.ensure(spec("bob", "orcie-agent:new"));
    expect(s.removed()).toEqual([]); // alice's start was still using them
    release();
    await old;
    for (const n of ro("aaaaaaaaaaaa")) expect(s.volumes.get(n)).toEqual({ ws: "default", inUse: true }); // labelled, not recreated empty
  });

  it("an image whose volumes were removed is filled again on its next start (no stale cache, no empty unlabelled volume)", async () => {
    const s = docker();
    const rt = createDockerRuntime({ workspaceId: "default", exec: s.exec });
    await rt.ensure(spec("alice", "orcie-agent:old"));
    for (const n of ro("aaaaaaaaaaaa")) s.volumes.get(n)!.inUse = false; // alice's container went
    await rt.ensure(spec("bob", "orcie-agent:new"));
    expect(s.removed().sort()).toEqual(ro("aaaaaaaaaaaa").sort());
    await rt.ensure(spec("carol", "orcie-agent:old"));
    for (const n of ro("aaaaaaaaaaaa")) expect(s.volumes.get(n)?.ws).toBe("default");
    expect(s.calls.filter((c) => c[0] === "run" && c.includes("--rm"))).toHaveLength(3);
  });

  it("a sweep that fails never fails the start", async () => {
    const s = docker({ lsFails: true });
    seed(s, "aaaaaaaaaaaa", { ws: "default" });
    const info = await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure(spec("alice", "orcie-agent:new"));
    expect(info.state).toBe("running");
    expect(s.removed()).toEqual([]);
  });

  it("without sudo: no sweep", async () => {
    const s = docker();
    seed(s, "aaaaaaaaaaaa", { ws: "default" });
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure({ ...spec("alice", "orcie-agent:new"), sudo: false });
    expect(s.calls.some((c) => c[0] === "volume" && c[1] === "ls")).toBe(false);
    expect(s.removed()).toEqual([]);
  });
});
