// #642 slice 3: the connector sidecar in the Docker runtime: its own --internal network where only the egress proxy joins, the
// hardening, the HMAC label (never a value), reuse and recreate, the D34 refusals, the label-checked remove and the pipe.
// Author: [automapal-orcie-be-2]
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { CONNECTORS_LABEL, containerName, createDockerRuntime as createRuntimeOn, ENV_LABEL, envLabel, WORKSPACE_LABEL, type Exec } from "../../src/adapters/docker-runtime.js";
import { LINUX } from "../../test-support/linux-platform.js";
import { withNets } from "../../test-support/fake-nets.js";

const base = containerName("default", "alice");
const SC = `${base}-connectors`, NET = `${base}-connectors-net`, VOL = `${base}-connectors-cache`;
const EGRESS = "automapal-orcie-default-browser-egress";
const KEY = Buffer.alloc(32, 7);
const SPEC = { agentId: "alice", image: "orcie-connectors:1", egressImage: "orcie-browser:1", fingerprint: { local: "fp-hash-1" } };
const IMAGE_ID = "sha256:ccc";

type Box = { Id: string; State: { Running: boolean }; Image: string; Config: { Labels: Record<string, string> }; NetworkSettings: { Networks: Record<string, { IPAddress: string }> } };

/** A small stateful Docker: containers, networks, volumes and the egress proxy's control, by the argv the runtime sends. */
function world(o: { images?: Record<string, string>; unhold?: string; runStops?: boolean } = {}) {
  const calls: Array<{ argv: string[]; input?: string }> = [];
  const images: Record<string, string> = o.images ?? { "orcie-connectors:1": IMAGE_ID, "orcie-browser:1": "sha256:eee" };
  const boxes = new Map<string, Box>();
  const nets = new Map<string, { internal: boolean; ws: string }>();
  const vols = new Map<string, string>();
  const subnets = new Map<string, string>();
  let n = 0;
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const no = { code: 1, stdout: "", stderr: "" };
  const find = (k: string) => boxes.get(k) ?? [...boxes.values()].find((b) => b.Id === k);
  const inner: Exec = async (argv, input) => {
    calls.push({ argv: [...argv], ...(input !== undefined ? { input } : {}) });
    const a = argv;
    if (a[0] === "image" && a[1] === "inspect") { const id = images[String(a.at(-1))]; return id ? ok(`${id}\n`) : no; }
    if (a[0] === "container" && a[1] === "inspect") {
      const b = find(String(a.at(-1)));
      if (!b) return no;
      return ok(a.includes("{{json .NetworkSettings.Networks}}") ? JSON.stringify(b.NetworkSettings.Networks) : JSON.stringify(b));
    }
    if (a[0] === "run") {
      const name = a[a.indexOf("--name") + 1]!, labels: Record<string, string> = {};
      a.forEach((x, i) => { if (x === "--label") { const [k, ...v] = a[i + 1]!.split("="); labels[k!] = v.join("="); } });
      const ni = a.indexOf("--network");
      const box: Box = { Id: `id${++n}`, State: { Running: !o.runStops }, Image: images[String(a.at(-1)) === "/app/src/egress.mjs" ? String(a.at(-3)) : String(a.at(-1))] ?? "", Config: { Labels: labels }, NetworkSettings: { Networks: ni >= 0 ? { [a[ni + 1]!]: { IPAddress: a[a.indexOf("--ip") + 1]! } } : {} } };
      boxes.set(name, box);
      return ok(`${box.Id}\n`);
    }
    if (a[0] === "rm") { const b = find(String(a.at(-1))); if (b) for (const [k, v] of boxes) if (v === b) boxes.delete(k); return ok(); }
    if (a[0] === "network" && a[1] === "create") { nets.set(String(a.at(-1)), { internal: a.includes("--internal"), ws: a[a.indexOf("--label") + 1]!.split("=")[1]! }); return ok(); }
    if (a[0] === "network" && a[1] === "inspect") { const x = nets.get(String(a.at(-1))); return x ? ok(a.some((f) => f.includes(".Internal")) ? `${x.internal} ${x.ws}\n` : `${x.ws}\n`) : no; }
    if (a[0] === "network" && a[1] === "rm") { nets.delete(String(a.at(-1))); return ok(); }
    if (a[0] === "network" && a[1] === "connect") { const b = boxes.get(String(a.at(-1)))!; b.NetworkSettings.Networks[String(a.at(-2))] = { IPAddress: "" }; return ok(); }
    if (a[0] === "network" && a[1] === "disconnect") { const b = boxes.get(String(a.at(-1))); if (b) delete b.NetworkSettings.Networks[String(a.at(-2))]; return ok(); }
    if (a[0] === "volume" && a[1] === "inspect") { const ws = vols.get(String(a.at(-1))); return ws === undefined ? no : ok(`${ws}\n`); }
    if (a[0] === "volume" && a[1] === "create") { vols.set(String(a.at(-1)), a[a.indexOf("--label") + 1]!.split("=")[1]!); return ok(); }
    if (a[0] === "volume" && a[1] === "rm") { vols.delete(String(a.at(-1))); return ok(); }
    if (a[0] === "exec") return ok(`${o.unhold ?? JSON.stringify({ held: false })}\n`);
    return no;
  };
  const spawned: string[][] = [];
  const spawn = (argv: readonly string[]) => { spawned.push([...argv]); return { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => undefined, on: () => undefined }; };
  const rt = createRuntimeOn({ platform: LINUX, workspaceId: "default", envKey: KEY, exec: withNets(inner, subnets), spawn: spawn as never });
  const runs = () => calls.filter((c) => c.argv[0] === "run").map((c) => c.argv);
  return { rt, calls, boxes, nets, vols, subnets, runs, spawned };
}

describe("#642 slice 3: the connector sidecar's container", () => {
  it("runs hardened on its own --internal network at a fixed address, with no env and no /data", async () => {
    const w = world();
    await w.rt.startConnectors!(SPEC);
    const run = w.runs().find((r) => r.includes(SC))!;
    expect(run).toEqual(expect.arrayContaining(["--network", NET, "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:1000", "--restart", "no"]));
    expect(run[run.indexOf("--ip") + 1]).toBe(w.boxes.get(SC)!.NetworkSettings.Networks[NET]!.IPAddress);
    expect(run).toContain(`type=volume,src=${VOL},dst=/cache`);
    expect(run.some((x) => x === "--env" || x === "-e" || x === "--env-file" || x.startsWith("--env="))).toBe(false);
    expect(run.join(" ")).not.toMatch(/\/data|--publish|-p |--privileged|--cap-add|--network-alias/);
    expect(run.slice(-2)).toEqual(["--", "orcie-connectors:1"]);
    expect(w.nets.get(NET)).toEqual({ internal: true, ws: "default" });
    const create = w.calls.find((c) => c.argv[0] === "network" && c.argv[1] === "create")!.argv;
    expect(create).toContain("--internal");
  });
  it("its only way out is the egress proxy, joined with its alias, and told the sidecar's address (held:false)", async () => {
    const w = world();
    await w.rt.startConnectors!(SPEC);
    expect(w.calls.some((c) => c.argv.join(" ") === `network connect --alias orcie-egress ${NET} ${EGRESS}`)).toBe(true);
    const ex = w.calls.find((c) => c.argv[0] === "exec")!;
    expect(ex.argv).toEqual(["exec", "-i", w.boxes.get(EGRESS)!.Id, "node", "/app/src/ctl.mjs", "egress"]);
    expect(JSON.parse(ex.input!)).toEqual({ cmd: "unhold", addr: w.boxes.get(SC)!.NetworkSettings.Networks[NET]!.IPAddress });
    await expect(world({ unhold: JSON.stringify({ held: true }) }).rt.startConnectors!(SPEC)).rejects.toThrow("the egress proxy didn't take the connector sidecar's address");
    await expect(world({ unhold: "nope" }).rt.startConnectors!(SPEC)).rejects.toThrow("the egress proxy didn't take");
  });
  it("the label holds only the HMAC: no fingerprint part or value is in its args, its env or docker inspect", async () => {
    const w = world();
    const secretish = { local: "fp-hash-VALUE-1", other: "fp-hash-VALUE-2" };
    await w.rt.startConnectors!({ ...SPEC, fingerprint: secretish });
    const box = w.boxes.get(SC)!;
    expect(box.Config.Labels).toEqual({ [WORKSPACE_LABEL]: "default", [CONNECTORS_LABEL]: "sidecar", [ENV_LABEL]: envLabel(KEY, IMAGE_ID, secretish) });
    expect(box.Config.Labels[ENV_LABEL]).toMatch(/^[0-9a-f]{64}$/);
    const everything = JSON.stringify(w.calls) + JSON.stringify([...w.boxes.values()]);
    expect(everything).not.toMatch(/VALUE/);
    expect(JSON.stringify(box)).not.toMatch(/"Env"/);
  });
  it("reuses a running one with the same image, label and address; a new fingerprint recreates it", async () => {
    const w = world();
    await w.rt.startConnectors!(SPEC);
    const first = w.boxes.get(SC)!.Id;
    await w.rt.startConnectors!(SPEC);
    expect(w.boxes.get(SC)!.Id).toBe(first);
    expect(w.runs().filter((r) => r.includes(SC))).toHaveLength(1);
    expect(w.calls.filter((c) => c.argv[0] === "exec")).toHaveLength(2); // the proxy is told again on each start
    await w.rt.startConnectors!({ ...SPEC, fingerprint: { local: "fp-hash-2" } });
    expect(w.boxes.get(SC)!.Id).not.toBe(first);
    expect(w.calls.some((c) => c.argv.join(" ") === `rm --force ${SC}`)).toBe(true);
    expect(w.calls.filter((c) => c.argv[0] === "network" && c.argv[1] === "create")).toHaveLength(1); // the network is kept
  });
  it("refuses a container or network with its name that isn't ours, and says how to fix a missing image", async () => {
    const w = world();
    w.boxes.set(SC, { Id: "x", State: { Running: true }, Image: IMAGE_ID, Config: { Labels: {} }, NetworkSettings: { Networks: {} } });
    await expect(w.rt.startConnectors!(SPEC)).rejects.toThrow("a container with this name is not ours (D34)");
    expect(w.runs()).toHaveLength(0);

    const n = world();
    n.nets.set(NET, { internal: false, ws: "someone-else" });
    await expect(n.rt.startConnectors!(SPEC)).rejects.toThrow("a network with this name is not ours (D34)");
    expect(n.calls.some((c) => c.argv[0] === "network" && c.argv[1] === "rm")).toBe(false);

    await expect(world({ images: {} }).rt.startConnectors!(SPEC)).rejects.toThrow("connectors image not found; run setup again to build it");
    await expect(world().rt.startConnectors!({ ...SPEC, image: "bad ref" })).rejects.toThrow("invalid connectors image reference");
    await expect(world().rt.startConnectors!({ ...SPEC, user: "root; x" })).rejects.toThrow("invalid container user");
  });
  it("our own network that isn't --internal is replaced, never used", async () => {
    const w = world();
    w.nets.set(NET, { internal: false, ws: "default" });
    await w.rt.startConnectors!(SPEC);
    expect(w.calls.some((c) => c.argv.join(" ") === `network rm ${NET}`)).toBe(true);
    expect(w.nets.get(NET)!.internal).toBe(true);
  });
  it("one that stops right after it starts is removed and reported", async () => {
    const w = world({ runStops: true });
    await expect(w.rt.startConnectors!(SPEC)).rejects.toThrow("the connector sidecar stopped right after it started; see its log");
    expect(w.boxes.has(SC)).toBe(false);
  });
  it("remove takes the container, the proxy's join, and only our network and volume", async () => {
    const w = world();
    await w.rt.startConnectors!(SPEC);
    await w.rt.removeConnectors!("alice");
    expect(w.boxes.has(SC)).toBe(false);
    expect(w.nets.has(NET)).toBe(false);
    expect(w.vols.has(VOL)).toBe(false);
    expect(NET in w.boxes.get(EGRESS)!.NetworkSettings.Networks).toBe(false);
    expect(w.boxes.has(EGRESS)).toBe(true); // the proxy serves the browsers too

    const f = world();
    f.nets.set(NET, { internal: true, ws: "someone-else" });
    f.vols.set(VOL, "someone-else");
    await f.rt.removeConnectors!("alice");
    expect(f.nets.has(NET)).toBe(true);
    expect(f.vols.has(VOL)).toBe(true);
  });
  it("the pipe is an exec into the checked container, by id; none if it isn't ours, running and a connector sidecar", async () => {
    const w = world();
    expect(await w.rt.connectorPipe!("alice")).toBeUndefined();
    await w.rt.startConnectors!(SPEC);
    expect(await w.rt.connectorPipe!("alice")).toBeDefined();
    expect(w.spawned).toEqual([["exec", "-i", w.boxes.get(SC)!.Id, "node", "/app/ctl.mjs"]]);
    w.boxes.get(SC)!.State.Running = false;
    expect(await w.rt.connectorPipe!("alice")).toBeUndefined();
    w.boxes.get(SC)!.State.Running = true;
    delete w.boxes.get(SC)!.Config.Labels[CONNECTORS_LABEL];
    expect(await w.rt.connectorPipe!("alice")).toBeUndefined();
    w.boxes.get(SC)!.Config.Labels = { [CONNECTORS_LABEL]: "sidecar" };
    expect(await w.rt.connectorPipe!("alice")).toBeUndefined();
    expect(w.spawned).toHaveLength(1);
  });
});
