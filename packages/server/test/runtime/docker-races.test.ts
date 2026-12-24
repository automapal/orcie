// The commander's 14:44 restart on acceptance: `rm (… removal of container …-browser-egress is already in progress)` and
// `run (… Conflict. The container name … is already in use)`. Two calls changed the same container at once. The runtime now
// makes one Docker change at a time per agent, per agent browser and for the workspace's egress proxy.
import { describe, expect, it } from "vitest";
import { createDockerRuntime, WORKSPACE_LABEL, type Exec } from "../../src/adapters/docker-runtime.js";
import type { ContainerSpec } from "../../src/ports.js";
import { CONFINED_STATUS, withNets } from "../../test-support/fake-nets.js";

const spec = (agentId: string): ContainerSpec => ({ agentId, image: "orcie-agent:1", storageDir: `/srv/${agentId}`, env: { AGENT_TOKEN: "t" }, cpus: 1, memoryMb: 512, servicePort: 7000 });
const bspec = (agentId: string) => ({ agentId, cpus: 1, image: "orcie-browser:1", storageDir: `/srv/browser/${agentId}`, seccompProfile: "/opt/x/chromium.json" });
const tick = () => new Promise((r) => setTimeout(r, 2));

/** A Docker that, like the real one, refuses a `run` whose name is taken and an `rm` of a container already being removed. */
function engine() {
  type C = { id: string; image: string; running: boolean; startedAt: string; removing?: boolean };
  const cs = new Map<string, C>();
  const conflicts: string[] = [];
  let n = 0;
  const exec: Exec = async (a) => {
    const out = (stdout = "", code = 0, stderr = "") => ({ code, stdout, stderr });
    await tick();
    if (a[0] === "container" && a[1] === "inspect") {
      const c = cs.get(String(a.at(-1)));
      if (!c) return out("", 1);
      if (a.includes("{{json .NetworkSettings.Networks}}")) return out("{}");
      return out(JSON.stringify({ Id: c.id, State: { Running: c.running, StartedAt: c.startedAt }, Image: c.image, Config: { Image: c.image, Labels: { [WORKSPACE_LABEL]: "default" } }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "41000" }] } } }));
    }
    if (a[0] === "image") return out(a.at(-1) === "orcie-browser:1" ? "sha256:bbb\n" : "sha256:aaa\n");
    if (a[0] === "network") return a[1] === "inspect" ? out("true default\n") : out();
    if (a[0] === "volume") return a[1] === "inspect" ? out("default\n") : out();
    if (a[0] === "exec" && a.at(-1) === "/proc/1/status") return out(CONFINED_STATUS); // D121: the hardening read
    if (a[0] === "exec") return out("orcie-browser (enforce)\n");
    if (a[0] === "run") {
      const name = a[a.indexOf("--name") + 1]!;
      await tick();
      if (cs.has(name)) { conflicts.push(`run ${name}`); return out("", 125, `Conflict. The container name "/${name}" is already in use`); }
      cs.set(name, { id: `c${++n}`, image: a.includes("orcie-browser:1") ? "sha256:bbb" : "sha256:aaa", running: true, startedAt: `2026-12-05T10:00:${String(n).padStart(2, "0")}Z` });
      return out();
    }
    if (a[0] === "rm") {
      const key = String(a.at(-1));
      const name = [...cs].find(([k, c]) => k === key || c.id === key)?.[0];
      if (!name) return out();
      const c = cs.get(name)!;
      if (c.removing) { conflicts.push(`rm ${name}`); return out("", 1, `removal of container ${name} is already in progress`); }
      c.removing = true; await tick(); await tick();
      cs.delete(name);
      return out();
    }
    return out();
  };
  return { exec, cs, conflicts, stopEgress: () => { for (const [k, c] of cs) if (k.endsWith("-browser-egress")) c.running = false; } };
}

describe("one Docker change at a time (commander's 14:44 race)", () => {
  it("two starts of the same agent at once: one container, no name conflict", async () => {
    const e = engine();
    const rt = createDockerRuntime({ workspaceId: "default", exec: withNets(e.exec)});
    const [a, b] = await Promise.all([rt.ensure(spec("ann")), rt.ensure(spec("ann"))]);
    expect(a.state).toBe("running"); expect(b.state).toBe("running");
    expect(e.conflicts).toEqual([]);
  });
  it("two browsers starting together, with the egress proxy down: it is recreated once, no rm or run conflict", async () => {
    const e = engine();
    const rt = createDockerRuntime({ workspaceId: "default", exec: withNets(e.exec)});
    await rt.startBrowser!(bspec("ann"));
    e.stopEgress();
    await Promise.all([rt.removeBrowser!("ann"), rt.removeBrowser!("bob")]);
    await Promise.all([rt.startBrowser!(bspec("ann")), rt.startBrowser!(bspec("bob")), rt.startBrowser!(bspec("cy"))]);
    expect(e.conflicts).toEqual([]);
    expect([...e.cs.keys()].filter((k) => k.endsWith("-browser-egress"))).toHaveLength(1);
  });
  it("a start and a remove of the same browser at once never collide", async () => {
    const e = engine();
    const rt = createDockerRuntime({ workspaceId: "default", exec: withNets(e.exec)});
    await rt.startBrowser!(bspec("ann"));
    await Promise.all([rt.removeBrowser!("ann"), rt.removeBrowser!("ann"), rt.startBrowser!(bspec("ann")).catch(() => undefined)]);
    expect(e.conflicts).toEqual([]);
  });
  it("a remove queued behind a start that hasn't begun its readiness wait still ends that wait at once", async () => {
    const e = engine();
    const rt = createDockerRuntime({ workspaceId: "default", exec: withNets(e.exec), waitReady: { fetch: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch, everyMs: 5, timeoutMs: 30_000 } });
    const p = rt.ensure(spec("ann")).catch((x: Error) => x.message);
    await tick(); // the start is still running `docker run`: no wait to abort yet
    await rt.remove("ann");
    expect(await p).toMatch(/removed/);
    // No wall-clock bound (it flaked under load): had the wait not been ended, it would run to its 30 s timeout and this test
    // would hit its own 10 s limit, which a slow machine can't cause.
  }, 10_000);
});
