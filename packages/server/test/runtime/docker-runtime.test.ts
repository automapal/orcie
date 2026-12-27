import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { BROWSER_APPARMOR_CURRENT, BROWSER_LABEL, containerName, createDockerRuntime as createRuntimeOn, sidecarSubnet, ENV_LABEL, envLabel, loadEnvLabelKey, LOG_LIMIT, SIDECAR_STOP_S, WORKSPACE_LABEL, sidecarInspectOk, sidecarStatusOk, type Exec, type SidecarInspect } from "../../src/adapters/docker-runtime.js";
import { LINUX } from "../../test-support/linux-platform.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { CONFINED_STATUS, withNets } from "../../test-support/fake-nets.js";
import type { ContainerSpec } from "../../src/ports.js";
/** Linux unless a test says otherwise (see linux-platform.ts). */
const createDockerRuntime = (o: Parameters<typeof createRuntimeOn>[0]) => createRuntimeOn({ platform: LINUX, ...o });

const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: { AGENT_TOKEN: "tok-secret", CLAUDE_CODE_OAUTH_TOKEN: "oauth-secret" }, cpus: 1, memoryMb: 512, servicePort: 7000 };
const inspectJson = (running: boolean, imageId = "sha256:aaa", labels: Record<string, string> = { [WORKSPACE_LABEL]: "default" }) => JSON.stringify({ Id: "cid-1", State: { Running: running, StartedAt: "2026-12-05T10:00:00Z" }, Image: imageId, Config: { Image: "orcie-agent:1", Labels: labels }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } } });

function script(handlers: Array<(a: readonly string[]) => { code: number; stdout?: string; stderr?: string }>) {
  const calls: string[][] = []; const envFiles: Array<{ mode: number; body: string }> = [];
  let i = 0;
  const exec: Exec = async (argv) => {
    calls.push([...argv]);
    const ei = argv.indexOf("--env-file");
    if (ei >= 0 && existsSync(argv[ei + 1]!)) envFiles.push({ mode: statSync(argv[ei + 1]!).mode & 0o777, body: readFileSync(argv[ei + 1]!, "utf8") });
    const r = handlers[Math.min(i++, handlers.length - 1)]!(argv);
    return { code: r.code, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };
  return { exec, calls, envFiles };
}

/** Answers by subcommand: container inspect, image inspect, rm, run. */
function docker(o: { container?: { running: boolean; id?: string; labels?: Record<string, string> }; imageId?: string; runCode?: number; runErr?: string; ws?: string }) {
  let created = false;
  const ours = { [WORKSPACE_LABEL]: o.ws ?? "default" };
  return script([(a) => {
    if (a[0] === "container" && a[1] === "inspect" && String(a.at(-1)).endsWith("-browser")) return { code: 1 }; // no browser sidecar
    if (a[0] === "container" && a[1] === "inspect") return o.container || created ? { code: 0, stdout: inspectJson(o.container?.running ?? true, created ? (o.imageId ?? "sha256:aaa") : o.container?.id, created ? ours : (o.container?.labels ?? ours)) } : { code: 1 };
    if (a[0] === "image") return o.imageId === "" ? { code: 1 } : { code: 0, stdout: `${o.imageId ?? "sha256:aaa"}\n` };
    if (a[0] === "run") { created = true; return { code: o.runCode ?? 0, stderr: o.runErr }; }
    return { code: 0 };
  }]);
}

describe("docker runtime", () => {
  // D46 (qa-security): containers made before D46 carry the provider token in their environment. A running container with the
  // same image and browser state is reused today without comparing its environment, so the token stays readable from
  // /proc/1/environ. Fails until ensure() recreates a container whose environment keys changed.
  it("recreates a running container whose environment keys changed (a pre-D46 container keeps no token)", async () => {
    const s = docker({ container: { running: true, id: "sha256:aaa" } });
    const d46 = { ...spec, env: { AGENT_TOKEN: "tok-secret" } };
    await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)}).ensure(d46);
    expect(s.calls.some((c) => c[0] === "rm")).toBe(true);
    expect(s.calls.some((c) => c[0] === "run")).toBe(true);
    expect(s.envFiles.at(-1)?.body ?? "").not.toMatch(/CLAUDE_CODE_OAUTH_TOKEN|oauth-secret/);
  });
  // Lead's rule: the label is an HMAC over the image id and the sorted name=value pairs, so a changed value alone (a rotated
  // AGENT_TOKEN) also recreates. Fails until ensure() compares that label.
  it("recreates a running container when only an environment value changed (same names, same image)", async () => {
    const runtime = (container: { running: boolean; id: string; labels?: Record<string, string> }) => docker({ container });
    // First ensure creates the container and labels it; read that label back as the existing container's.
    const first = docker({});
    await createDockerRuntime({ workspaceId: "default", exec: withNets(first.exec)}).ensure(spec);
    const run = first.calls.find((c) => c[0] === "run")!;
    const labels: Record<string, string> = { [WORKSPACE_LABEL]: "default" };
    for (let i = 0; i < run.length - 1; i++) if (run[i] === "--label") { const [k, ...v] = run[i + 1]!.split("="); labels[k!] = v.join("="); }
    const s = runtime({ running: true, id: "sha256:aaa", labels });
    await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)}).ensure({ ...spec, env: { ...spec.env, AGENT_TOKEN: "tok-rotated" } });
    expect(s.calls.some((c) => c[0] === "rm")).toBe(true);
    expect(s.envFiles.at(-1)?.body ?? "").toContain("AGENT_TOKEN=tok-rotated");
    // The label must not carry a value in the clear.
    expect(run.join(" ")).not.toMatch(/tok-secret|oauth-secret/);
  });
  it("creates a hardened container, loopback-only, secrets only via a private env file", async () => {
    const s = docker({});
    const info = await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)}).ensure(spec);
    expect(info).toEqual({ state: "running", image: "orcie-agent:1", imageId: "sha256:aaa", hostPort: 49152 });
    const run = s.calls.find((c) => c[0] === "run")!;
    expect(run.slice(0, 3)).toEqual(["run", "--detach", "--init"]); // D39 rule 3
    expect(run).toContain("127.0.0.1::7000");
    expect(run).toEqual(expect.arrayContaining(["--cap-drop", "ALL", "no-new-privileges", "--user", "1000:1000", "type=bind,src=/srv/a,dst=/data"]));
    expect(run.slice(-2)).toEqual(["--", "orcie-agent:1"]);
    expect(run).toEqual(expect.arrayContaining(["--pids-limit", "256", "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=256m"]));
    expect(run).not.toContain("--privileged");
    expect(run.join(" ")).toContain(LOG_LIMIT.join(" ")); // capped log, so a noisy agent can't fill the host disk
    expect(run.join(" ")).not.toMatch(/tok-secret|oauth-secret/);
    expect(s.envFiles[0]!.mode).toBe(0o600);
    expect(s.envFiles[0]!.body).toContain("AGENT_TOKEN=tok-secret");
    expect(existsSync(run[run.indexOf("--env-file") + 1]!)).toBe(false);
  });
  it("browser on (B2): a hardened sidecar on its own network, with no env and only /sock and /browser; the agent gets the socket only", async () => {
    const calls: string[][] = [];
    const sidecar = { running: false };
    const exec: Exec = async (a) => {
      calls.push([...a]);
      if (a[0] === "container" && a[1] === "inspect") {
        if (String(a.at(-1)).endsWith("-browser")) return sidecar.running ? { code: 0, stdout: inspectJson(true, "sha256:bbb"), stderr: "" } : { code: 1, stdout: "", stderr: "" };
        return { code: 0, stdout: inspectJson(true, "sha256:aaa"), stderr: "" }; // agent running, no browser label yet
      }
      if (a[0] === "image") return { code: 0, stdout: a.at(-1) === "orcie-browser:1" ? "sha256:bbb\n" : "sha256:aaa\n", stderr: "" };
      if (a[0] === "network" || a[0] === "volume") return { code: a[1] === "inspect" ? 1 : 0, stdout: "", stderr: "" };
      if (a[0] === "run" && a.includes("orcie-browser:1")) sidecar.running = true;
      if (a[0] === "exec" && a.at(-1) === "/proc/1/attr/current") return { code: 0, stdout: `${BROWSER_APPARMOR_CURRENT}\n`, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    };
    const rt = createDockerRuntime({ workspaceId: "default", exec: withNets(exec) });
    await rt.ensure({ ...spec, browser: { image: "orcie-browser:1", storageDir: "/srv/browser/alice", seccompProfile: "/opt/orcie/packages/browser/seccomp/chromium.json" } });
    // D62: ensure only mounts the socket volume (made first, labelled ours); the sidecar starts per turn.
    expect(calls.filter((c) => c[0] === "run").map((c) => c.at(-1))).toEqual(["orcie-agent:1"]);
    expect(calls).toContainEqual(["volume", "create", "--label", `${WORKSPACE_LABEL}=default`, `${containerName("default", "alice")}-browser-sock`]);
    await rt.startBrowser!({ agentId: "alice", cpus: 1, image: "orcie-browser:1", storageDir: "/srv/browser/alice", seccompProfile: "/opt/orcie/packages/browser/seccomp/chromium.json" });
    const base = containerName("default", "alice");
    // An internal network (no route out); the workspace's egress proxy joins it and is the only way out (QA on 6709669).
    // D69: on its own /28 of the pool, so the sidecar sits at a fixed address (.10) the egress proxy knows it by.
    const nc = calls.find((c) => c[0] === "network" && c[1] === "create")!;
    expect(nc).toEqual(["network", "create", "--internal", "--subnet", expect.stringMatching(/^10\.213\.\d+\.\d+\/28$/), "--label", `${WORKSPACE_LABEL}=default`, `${base}-browser-net`]);
    const sub = nc[4]!.split("/")[0]!.split(".").map(Number);
    const scRun = calls.find((c) => c[0] === "run" && c.includes("orcie-browser:1") && !c.includes("/app/src/egress.mjs"))!;
    expect(scRun[scRun.indexOf("--ip") + 1]).toBe(`10.213.${sub[2]}.${sub[3]! + 10}`);
    const runs = calls.filter((c) => c[0] === "run");
    const eg = runs.find((c) => c.includes("/app/src/egress.mjs"))!;
    expect(eg).toEqual(expect.arrayContaining(["--cap-drop", "ALL", "no-new-privileges", "--read-only", "--memory-swap", "256m"]));
    expect(eg).not.toContain("--mount");
    expect(eg).not.toContain("--env-file");
    expect(eg).not.toContain("--publish");
    expect(calls).toContainEqual(["network", "connect", "--alias", "orcie-egress", `${base}-browser-net`, "automapal-orcie-default-browser-egress"]);
    const sc = runs.find((c) => c.includes("orcie-browser:1") && !c.includes("/app/src/egress.mjs"))!, agent = runs.find((c) => c.includes("orcie-agent:1"))!;
    for (const r of [eg, sc, agent]) expect(r.join(" ")).toContain(LOG_LIMIT.join(" ")); // every container we start has a capped log
    expect(sc.filter((x, i) => sc[i - 1] === "--env")).toEqual(["ORCIE_EGRESS=orcie-egress:3128", "ORCIE_DOWNLOAD_MAX_MB=100"]); // #568: the cap (default 100), and nothing of the agent's
    expect(sc).toEqual(expect.arrayContaining(["--security-opt", "apparmor=orcie-browser"])); // D58
    expect(sc).toEqual(expect.arrayContaining(["--cap-drop", "ALL", "no-new-privileges", "seccomp=/opt/orcie/packages/browser/seccomp/chromium.json", "--read-only", "--network", `${base}-browser-net`, "--memory-swap", "2048m"]));
    expect(sc).not.toContain("--env-file");
    expect(sc).not.toContain("--publish");
    expect(sc).not.toContain("--privileged");
    expect(sc.join(" ")).not.toMatch(/unconfined|tok-secret|oauth-secret|--no-sandbox/);
    expect(sc.filter((x, i) => sc[i - 1] === "--mount")).toEqual([`type=volume,src=${base}-browser-sock,dst=/sock`, "type=bind,src=/srv/browser/alice,dst=/browser"]);
    // The agent's container is recreated with the socket volume and the label, and never with the browser storage.
    expect(agent.filter((x, i) => agent[i - 1] === "--mount")).toEqual(["type=bind,src=/srv/a,dst=/data", `type=volume,src=${base}-browser-sock,dst=/browser-sock`]);
    expect(agent).toContain(`${BROWSER_LABEL}=1`);
    expect(agent.join(" ")).not.toContain("/srv/browser");
    // Bad paths are refused before Docker is asked.
    await expect(rt.startBrowser!({ agentId: "alice", cpus: 1, image: "orcie-browser:1", storageDir: "/srv/../etc", seccompProfile: "/x.json" })).rejects.toThrow(/browser storage/);
    await expect(rt.startBrowser!({ agentId: "alice", cpus: 1, image: "-x", storageDir: "/srv/b", seccompProfile: "/x.json" })).rejects.toThrow(/browser image/);
    // Never as root (QA on 6709669): refused before anything runs, browser or not.
    const before = calls.length;
    await expect(rt.ensure({ ...spec, user: "0:0", browser: { image: "orcie-browser:1", storageDir: "/srv/b", seccompProfile: "/x.json" } })).rejects.toThrow(/root/);
    await expect(rt.ensure({ ...spec, user: "1000:0", browser: { image: "orcie-browser:1", storageDir: "/srv/b", seccompProfile: "/x.json" } })).rejects.toThrow(/root/);
    await expect(rt.startBrowser!({ agentId: "alice", cpus: 1, user: "0:0", image: "orcie-browser:1", storageDir: "/srv/b", seccompProfile: "/x.json" })).rejects.toThrow(/root/);
    expect(calls.slice(before).filter((c) => c[0] === "run")).toEqual([]);
    // Stopping the agent removes its browser first (pause, halt); D62: removed, never paused.
    calls.length = 0;
    await rt.stop("alice");
    // #635: the sidecar gets a graceful stop first (its Chromium writes the profile's cookies), then is removed.
    expect(calls.filter((c) => c[0] === "stop")).toEqual([["stop", "--time", String(SIDECAR_STOP_S), "cid-1"], ["stop", base]]);
    const at = (pred: (c: string[]) => boolean) => calls.findIndex(pred);
    expect(at((c) => c[0] === "stop" && c.includes("--time"))).toBeLessThan(at((c) => c[0] === "rm" && c.includes("--force")));
    expect(at((c) => c[0] === "rm" && c.includes("--force"))).toBeLessThan(at((c) => c[0] === "stop" && c.at(-1) === base));
  });
  it("browser off again: the agent is recreated without the socket, then the sidecar, its network and volume go", async () => {
    const calls: string[][] = [];
    const exec: Exec = async (a) => {
      calls.push([...a]);
      if (a[0] === "container" && a[1] === "inspect") return { code: 0, stdout: inspectJson(true, "sha256:aaa", { [WORKSPACE_LABEL]: "default", [BROWSER_LABEL]: "1" }), stderr: "" };
      if (a[0] === "network" || a[0] === "volume") return { code: 0, stdout: a[1] === "inspect" ? "default\n" : "", stderr: "" };
      if (a[0] === "image") return { code: 0, stdout: "sha256:aaa\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    };
    await createDockerRuntime({ workspaceId: "default", exec: withNets(exec) }).ensure(spec);
    const base = containerName("default", "alice");
    const i = (pred: (c: string[]) => boolean) => calls.findIndex(pred);
    const run = i((c) => c[0] === "run");
    expect(calls[run]).not.toContain(`${BROWSER_LABEL}=1`);
    expect(i((c) => c[0] === "rm" && c.at(-1) === `${base}-browser`)).toBeGreaterThan(run);
    expect(calls).toContainEqual(["network", "rm", `${base}-browser-net`]);
    expect(calls).toContainEqual(["volume", "rm", `${base}-browser-sock`]);
  });
  it("keeps a running container with the current image id and the same environment (its label matches, under the same key)", async () => {
    const envKey = Buffer.alloc(32, 7);
    const s = docker({ container: { running: true, id: "sha256:aaa", labels: { [WORKSPACE_LABEL]: "default", [ENV_LABEL]: envLabel(envKey, "sha256:aaa", spec.env) } } });
    await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec), envKey }).ensure(spec);
    expect(s.calls.map((c) => c[0])).toEqual(["container", "container", "image"]);
  });
  it("the env label: keyed, over the image id and every name=value; reveals nothing without the key", async () => {
    const k1 = Buffer.alloc(32, 1), k2 = Buffer.alloc(32, 2);
    const base = envLabel(k1, "sha256:aaa", { A: "1", B: "2" });
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(envLabel(k1, "sha256:aaa", { B: "2", A: "1" })).toBe(base); // order doesn't matter
    for (const other of [envLabel(k2, "sha256:aaa", { A: "1", B: "2" }), envLabel(k1, "sha256:bbb", { A: "1", B: "2" }), envLabel(k1, "sha256:aaa", { A: "1", B: "3" }),
      envLabel(k1, "sha256:aaa", { A: "1" }), envLabel(k1, "sha256:aaa", { A: "1", B: "2", C: "" }), envLabel(k1, "sha256:aaa", { A: "1=B=2" })]) expect(other).not.toBe(base);
    // A label under another key (another runtime, a lost key file) means recreate, never reuse.
    const s = docker({ container: { running: true, id: "sha256:aaa", labels: { [WORKSPACE_LABEL]: "default", [ENV_LABEL]: envLabel(k2, "sha256:aaa", spec.env) } } });
    await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec), envKey: k1 }).ensure(spec);
    const run = s.calls.find((c) => c[0] === "run")!;
    expect(s.calls.some((c) => c[0] === "rm")).toBe(true);
    expect(run).toContain(`${ENV_LABEL}=${envLabel(k1, "sha256:aaa", spec.env)}`);
    expect(() => createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec), envKey: Buffer.alloc(16) })).toThrow(/too short/);
  });
  it("the env label key is made once in the data folder, private, and the same on the next start", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-envkey-"));
    try {
      const k = loadEnvLabelKey(dir);
      expect(k.length).toBe(32);
      expect(statSync(join(dir, "env-label.key")).mode & 0o777).toBe(0o600);
      expect(loadEnvLabelKey(dir).equals(k)).toBe(true);
      writeFileSync(join(dir, "env-label.key"), "short");
      const k2 = loadEnvLabelKey(dir);
      expect(k2.length).toBe(32);
      expect(k2.equals(k)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("refuses a NUL in an environment value (it would blur the label's name=value boundaries)", async () => {
    await expect(createDockerRuntime({ workspaceId: "default", exec: withNets(docker({}).exec)}).ensure({ ...spec, env: { A: "1\u0000B=2" } })).rejects.toThrow(/invalid environment value/);
  });
  it("recreates when the same tag now points at a rebuilt image", async () => {
    const s = docker({ container: { running: true, id: "sha256:old" }, imageId: "sha256:new" });
    await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)}).ensure(spec);
    expect(s.calls.map((c) => c[0])).toEqual(["container", "container", "image", "rm", "run", "container"]);
  });
  it("fails clearly when the image is not built", async () => {
    const s = docker({ imageId: "" });
    await expect(createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)}).ensure(spec)).rejects.toThrow(/image not found/);
    expect(s.calls.some((c) => c[0] === "run")).toBe(false);
  });
  it("rejects ids, images, folders, env names and limits that could inject arguments", async () => {
    const rt = createDockerRuntime({ workspaceId: "default", exec: withNets(docker({}).exec)});
    await expect(rt.ensure({ ...spec, agentId: "a b" })).rejects.toThrow(/agent id/);
    await expect(rt.inspect("a/b")).rejects.toThrow();
    for (const image of ["--privileged", "-x", "", "img name", "img;rm", "a\nb"]) await expect(rt.ensure({ ...spec, image })).rejects.toThrow(/image reference/);
    for (const storageDir of ["rel/path", "/a:/etc", "/a,src=/etc", "/a/../b", "/a\nb", ""]) await expect(rt.ensure({ ...spec, storageDir })).rejects.toThrow(/storage folder/);
    await expect(rt.ensure({ ...spec, env: { "A=B": "x" } })).rejects.toThrow(/environment name/);
    await expect(rt.ensure({ ...spec, env: { A: "x\nB=y" } })).rejects.toThrow(/environment value/);
    await expect(rt.ensure({ ...spec, cpus: 0 })).rejects.toThrow(/cpus/);
    expect(() => createDockerRuntime({ workspaceId: "../x" })).toThrow();
  });
  it("runs as the given uid:gid and rejects anything else", async () => {
    const s = docker({});
    await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)}).ensure({ ...spec, user: "1001:1002" });
    expect(s.calls.find((c) => c[0] === "run")!).toEqual(expect.arrayContaining(["--user", "1001:1002"]));
    const rt = createDockerRuntime({ workspaceId: "default", exec: withNets(docker({}).exec)});
    for (const user of ["root", "0:0 --privileged", "1000", "-1:5"]) await expect(rt.ensure({ ...spec, user })).rejects.toThrow(/invalid user/);
    for (const user of ["0:0", "0:1000", "1000:0", "00:5", "1000:000"]) await expect(rt.ensure({ ...spec, user })).rejects.toThrow(/as root/);
  });
  it("accepts normal image references", async () => {
    for (const image of ["orcie-agent:1", "registry.local:5000/team/orcie-agent:1.2", "orcie-agent@sha256:abc123"]) {
      await createDockerRuntime({ workspaceId: "default", exec: withNets(docker({}).exec)}).ensure({ ...spec, image });
    }
  });
  it("reports missing and stopped, and failure messages carry no secrets", async () => {
    expect(await createDockerRuntime({ workspaceId: "w", exec: withNets(docker({ ws: "w" }).exec)}).inspect("alice")).toEqual({ state: "missing" });
    const stopped = createDockerRuntime({ workspaceId: "w", exec: withNets(docker({ ws: "w", container: { running: false, id: "sha256:aaa" } }).exec)});
    expect(await stopped.inspect("alice")).toEqual({ state: "stopped", image: "orcie-agent:1", imageId: "sha256:aaa" });
    const failing = createDockerRuntime({ workspaceId: "w", exec: withNets(docker({ ws: "w", runCode: 125, runErr: "boom" }).exec)});
    const err = await failing.ensure(spec).catch((e: Error) => e.message);
    expect(err).toMatch(/boom/);
    expect(err).not.toMatch(/tok-secret|oauth-secret/);
  });
});

describe("docker runtime: containers are ours only by label (D34)", () => {
  const foreign = { [WORKSPACE_LABEL]: "other" };
  it("names and labels every container it starts, and makes memory a hard limit", async () => {
    const s = docker({});
    await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)}).ensure(spec);
    const run = s.calls.find((c) => c[0] === "run")!;
    expect(run[run.indexOf("--name") + 1]).toBe("automapal-orcie-default-alice");
    expect(run[run.indexOf("--label") + 1]).toBe(`${WORKSPACE_LABEL}=default`);
    expect(run[run.indexOf("--memory") + 1]).toBe("512m");
    expect(run[run.indexOf("--memory-swap") + 1]).toBe("512m");
    expect(containerName("W", "Bob")).toBe("automapal-orcie-w-bob");
  });
  it("never replaces, stops, removes, updates, reads or execs a same-named container without our label", async () => {
    for (const labels of [foreign, {}]) {
      const s = docker({ container: { running: true, id: "sha256:aaa", labels } });
      const rt = createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)});
      expect(await rt.inspect("alice")).toEqual({ state: "missing" });
      await expect(rt.ensure(spec)).rejects.toThrow(/not ours/);
      await expect(rt.stop("alice")).rejects.toThrow(/not ours/);
      await expect(rt.remove("alice")).rejects.toThrow(/not ours/);
      await expect(rt.setLimits("alice", { cpus: 1, memoryMb: 512 })).rejects.toThrow(/not ours/);
      await expect(rt.logs("alice", 10)).rejects.toThrow(/not ours/);
      await expect(rt.exec("alice", ["true"])).rejects.toThrow(/not ours/);
      expect(s.calls.filter((c) => !(c[0] === "container" && c[1] === "inspect")).map((c) => c[0])).toEqual([]);
    }
  });
  it("acts on its own container after checking the label", async () => {
    const s = docker({ container: { running: true, id: "sha256:aaa" } });
    const rt = createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)});
    await rt.stop("alice"); await rt.setLimits("alice", { cpus: 2, memoryMb: 1024 }); await rt.remove("alice");
    expect(s.calls.find((c) => c[0] === "stop")).toEqual(["stop", "automapal-orcie-default-alice"]);
    expect(s.calls.find((c) => c[0] === "update")).toEqual(["update", "--cpus", "2", "--memory", "1024m", "--memory-swap", "1024m", "automapal-orcie-default-alice"]);
    expect(s.calls.find((c) => c[0] === "rm")).toEqual(["rm", "--force", "automapal-orcie-default-alice"]);
  });
  it("live view (B3): docker exec -i into its own running sidecar only, running vncpipe; nothing for a foreign or stopped one", async () => {
    const argvs: string[][] = [];
    const fakeSpawn = (argv: readonly string[]) => { argvs.push([...argv]); return { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => undefined, on: () => undefined }; };
    const mk = (labels: Record<string, string>, running: boolean) => createDockerRuntime({ workspaceId: "default", spawn: fakeSpawn as never, exec: withNets(script([(a) => (a[0] === "container" && a[1] === "inspect" ? { code: 0, stdout: inspectJson(running, "sha256:aaa", labels) } : a.at(-1) === "/proc/1/attr/current" ? { code: 0, stdout: `${BROWSER_APPARMOR_CURRENT}\n` } : { code: 0 })]).exec)});
    expect(await mk({ [WORKSPACE_LABEL]: "default" }, true).browserLive!("alice")).toBeDefined();
    expect(argvs).toEqual([["exec", "-i", "cid-1", "node", "/app/src/vncpipe.mjs"] /* by the container id that was checked (QA on #96) */]);
    expect(await mk({ [WORKSPACE_LABEL]: "other" }, true).browserLive!("alice")).toBeUndefined();
    expect(await mk({ [WORKSPACE_LABEL]: "default" }, false).browserLive!("alice")).toBeUndefined();
    expect(argvs).toHaveLength(1);
  });
  it("stopAll lists by our label only, rechecks each container's label, and leaves decoys alone", async () => {
    const labelOf: Record<string, string> = { aaaaaaaaaaaa: "default", bbbbbbbbbbbb: "other", cccccccccccc: "" };
    const s = script([(a) => {
      if (a[0] === "ps") return { code: 0, stdout: "aaaaaaaaaaaa\nbbbbbbbbbbbb\ncccccccccccc\n--all\n" };
      if (a[0] === "container" && a[1] === "inspect") return { code: 0, stdout: `${labelOf[a.at(-1)!] ?? ""}\n` };
      return { code: 0 };
    }]);
    const n = await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)}).stopAll();
    expect(n).toBe(1);
    const ps = s.calls.find((c) => c[0] === "ps")!;
    expect(ps).toEqual(["ps", "--filter", `label=${WORKSPACE_LABEL}=default`, "--format", "{{.ID}}"]);
    expect(ps.join(" ")).not.toMatch(/name=/);
    expect(s.calls.filter((c) => c[0] === "stop")).toEqual([["stop", "aaaaaaaaaaaa"]]);
  });
  it("removeWorkspace (uninstall) lists by our label only, rechecks each object's label, and removes only ours", async () => {
    const labelOf: Record<string, string> = { aaaaaaaaaaaa: "default", bbbbbbbbbbbb: "other", netours: "default", netother: "other", volours: "default", volother: "" };
    const s = script([(a) => {
      if (a[0] === "ps") return { code: 0, stdout: "aaaaaaaaaaaa\nbbbbbbbbbbbb\n" };
      if (a[0] === "network" && a[1] === "ls") return { code: 0, stdout: "netours\nnetother\n" };
      if (a[0] === "volume" && a[1] === "ls") return { code: 0, stdout: "volours\nvolother\n" };
      if (a[1] === "inspect") return { code: 0, stdout: `${labelOf[a.at(-1)!] ?? ""}\n` };
      return { code: 0 };
    }]);
    const r = await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec)}).removeWorkspace!();
    expect(r).toEqual({ containers: 1, networks: 1, volumes: 1 });
    expect(s.calls.filter((c) => c[0] === "rm" || c[1] === "rm")).toEqual([["rm", "--force", "aaaaaaaaaaaa"], ["network", "rm", "netours"], ["volume", "rm", "volours"]]);
    for (const c of s.calls.filter((c) => c.includes("--filter"))) expect(c.join(" ")).toContain(`label=${WORKSPACE_LABEL}=default`);
    // #190 [automapal-orcie-be-4]: uninstall --server without --purge keeps the volumes (the agents' data).
    const k = script([(a) => (a[0] === "ps" ? { code: 0, stdout: "aaaaaaaaaaaa\n" } : a[0] === "volume" && a[1] === "ls" ? { code: 0, stdout: "volours\n" } : a[1] === "inspect" ? { code: 0, stdout: "default\n" } : { code: 0 })]);
    expect(await createDockerRuntime({ workspaceId: "default", exec: withNets(k.exec) }).removeWorkspace!({ volumes: false })).toEqual({ containers: 1, networks: 0, volumes: 0 });
    expect(k.calls.some((c) => c[0] === "volume")).toBe(false);
  });
  // Author: automapal-orcie-be-2. #190: Docker missing (127) or stopped (1) is not "none of ours": removeWorkspace throws, and removes nothing.
  it("removeWorkspace throws when Docker doesn't answer the container list, instead of reporting nothing removed", async () => {
    for (const code of [1, 127]) {
      const s = script([() => ({ code, stdout: "", stderr: "Cannot connect to the Docker daemon" })]);
      await expect(createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec) }).removeWorkspace!({ volumes: false })).rejects.toThrow(/didn't answer/);
      expect(s.calls.some((c) => c[0] === "rm" || c[1] === "rm")).toBe(false);
    }
  });
  // 1290 follow-up [automapal-orcie-be-4]: a failed rm, a failed inspect or a failed network/volume list was silently
  // "0 removed", so uninstall said done with our containers still there.
  it("removeWorkspace names what is left when an rm, an inspect or a network/volume list fails", async () => {
    const s = script([(a) => {
      if (a[0] === "ps") return { code: 0, stdout: "aaaaaaaaaaaa\nbbbbbbbbbbbb\ncccccccccccc\n" };
      if (a[0] === "network" && a[1] === "ls") return { code: 1, stdout: "", stderr: "error" };
      if (a[0] === "volume" && a[1] === "ls") return { code: 0, stdout: "volours\n" };
      if (a[1] === "inspect") return a.at(-1) === "cccccccccccc" ? { code: 1, stdout: "" } : { code: 0, stdout: "default\n" };
      if (a[0] === "rm" && a.at(-1) === "bbbbbbbbbbbb") return { code: 1 };
      if (a[0] === "volume" && a[1] === "rm") return { code: 1 };
      return { code: 0 };
    }]);
    const r = await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec) }).removeWorkspace!();
    expect(r).toEqual({ containers: 1, networks: 0, volumes: 0, left: ["2 containers", "the networks (Docker didn't list them)", "1 volume"] });
    // the uninspectable one is never removed: it is listed under our label but unchecked (D34)
    expect(s.calls.filter((c) => c[0] === "rm").map((c) => c.at(-1))).toEqual(["aaaaaaaaaaaa", "bbbbbbbbbbbb"]);
    // another namespace's or an unlabelled object is not "left": it was never ours
    const k = script([(a) => (a[0] === "ps" ? { code: 0, stdout: "aaaaaaaaaaaa\nbbbbbbbbbbbb\n" } : a[1] === "inspect" ? { code: 0, stdout: a.at(-1) === "aaaaaaaaaaaa" ? "other\n" : "\n" } : { code: 0 })]);
    expect(await createDockerRuntime({ workspaceId: "default", exec: withNets(k.exec) }).removeWorkspace!({ volumes: false })).toEqual({ containers: 0, networks: 0, volumes: 0 });
  });
  // 1312 nit [automapal-orcie-be-4]: an object Docker says is gone ("No such …") at the inspect or the rm is not left.
  it("removeWorkspace does not count an object that is gone by the inspect or the rm as left", async () => {
    const s = script([(a) => {
      if (a[0] === "ps") return { code: 0, stdout: "aaaaaaaaaaaa\nbbbbbbbbbbbb\ncccccccccccc\n" };
      if (a[0] === "network" && a[1] === "ls") return { code: 0, stdout: "netours\n" };
      if (a[0] === "volume" && a[1] === "ls") return { code: 0, stdout: "volours\n" };
      if (a[1] === "inspect" && a.at(-1) === "bbbbbbbbbbbb") return { code: 1, stdout: "", stderr: "Error: No such container: bbbbbbbbbbbb" };
      if (a[1] === "inspect") return { code: 0, stdout: "default\n" };
      if (a[0] === "rm" && a.at(-1) === "cccccccccccc") return { code: 1, stderr: "Error response from daemon: No such container: cccccccccccc" };
      if (a[0] === "network" && a[1] === "rm") return { code: 1, stderr: "Error response from daemon: network netours not found" };
      if (a[0] === "volume" && a[1] === "rm") return { code: 1, stderr: "Error response from daemon: get volours: no such volume" };
      return { code: 0 };
    }]);
    const r = await createDockerRuntime({ workspaceId: "default", exec: withNets(s.exec) }).removeWorkspace!();
    // the network rm failed without "No such", so it is still named as left
    expect(r).toEqual({ containers: 1, networks: 0, volumes: 0, left: ["1 network"] });
    expect(s.calls.filter((c) => c[0] === "rm").map((c) => c.at(-1))).toEqual(["aaaaaaaaaaaa", "cccccccccccc"]);
  });
  it("no docker call in the runtime selects containers by name prefix", () => {
    const src = readFileSync(new URL("../../src/adapters/docker-runtime.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/name=\^/);
    expect(src).not.toMatch(/startsWith\(prefix\)/);
  });
});

describe("fake runtime", () => {
  it("tracks lifecycle without Docker", async () => {
    const r = new FakeRuntime();
    expect((await r.inspect("alice")).state).toBe("missing");
    expect((await r.ensure(spec)).state).toBe("running");
    await r.stop("alice"); expect((await r.inspect("alice")).state).toBe("stopped");
    await r.remove("alice"); expect((await r.inspect("alice")).state).toBe("missing");
  });
});

describe("D48: moving this install's containers out of the old shared namespace", () => {
  // Containers as `docker ps --all --filter label=…` and `container inspect` would show them, by id.
  const containers: Record<string, { label: string; name: string; mounts: string[] }> = {
    aaaaaaaaaaaa: { label: "default", name: "/automapal-orcie-default-hr", mounts: ["bind=/data/mine/agents/hr"] },
    bbbbbbbbbbbb: { label: "default", name: "/automapal-orcie-default-tester", mounts: ["bind=/data/theirs/agents/tester"] },
    cccccccccccc: { label: "default", name: "/automapal-orcie-default-ada-browser", mounts: ["bind=/data/mine/browser/ada", "volume=automapal-orcie-default-ada-browser-sock"] },
    dddddddddddd: { label: "default", name: "/automapal-orcie-default-mixed", mounts: ["bind=/data/mine/agents/mixed", "bind=/etc"] },
    eeeeeeeeeeee: { label: "default", name: "/someone-elses-thing", mounts: ["bind=/data/mine/x"] },
    ffffffffffff: { label: "default", name: "/automapal-orcie-default-vol", mounts: ["volume=other-volume", "bind=/data/mine/agents/vol"] },
  };
  function fake() {
    const removed: string[] = []; const calls: string[][] = [];
    const exec: Exec = async (a) => {
      calls.push([...a]);
      if (a[0] === "ps") return { code: 0, stdout: a.includes(`label=${WORKSPACE_LABEL}=default`) ? Object.keys(containers).join("\n") + "\n" : "", stderr: "" };
      if (a[0] === "container" && a[1] === "inspect") { const c = containers[String(a.at(-1))]; return c ? { code: 0, stdout: `${c.label}|${c.name}|${c.mounts.map((m) => `${m}\t`).join("")}\n`, stderr: "" } : { code: 1, stdout: "", stderr: "" }; }
      if (a[0] === "rm") { removed.push(String(a.at(-1))); return { code: 0, stdout: "", stderr: "" }; }
      return { code: 0, stdout: "", stderr: "" };
    };
    return { rt: createDockerRuntime({ workspaceId: "i0123456789", exec: withNets(exec) }), removed, calls };
  }
  it("removes only old-namespace containers whose bind mounts are all in this data folder (and volumes all the old namespace's)", async () => {
    const { rt, removed, calls } = fake();
    const { removed: names, left } = await rt.removeLegacy!("default", "/data/mine");
    expect(names.sort()).toEqual(["automapal-orcie-default-ada-browser", "automapal-orcie-default-hr"]);
    // the ones that touch this folder but stay are said, with why; another install's (tester) is not reported at all
    expect(left.sort((x, y) => x.name.localeCompare(y.name))).toEqual([
      { name: "automapal-orcie-default-mixed", reason: "mounts this data folder and something outside it" },
      { name: "automapal-orcie-default-vol", reason: "mounts this data folder and something outside it" },
      { name: "someone-elses-thing", reason: "not named as an Orcie container" },
    ]);
    expect(removed.sort()).toEqual(["aaaaaaaaaaaa", "cccccccccccc"]);
    // another install's (mounts elsewhere), a mount outside the folder, another product's name, a foreign volume: untouched
    for (const id of ["bbbbbbbbbbbb", "dddddddddddd", "eeeeeeeeeeee", "ffffffffffff"]) expect(removed).not.toContain(id);
    expect(calls.filter((c) => c[0] === "rm").every((c) => c.includes("--force"))).toBe(true);
  });
  it("a folder that is only a prefix of another's doesn't count (/data/mine vs /data/mine2), and the same namespace is a no-op", async () => {
    const { rt, removed } = fake();
    containers["111111111111"] = { label: "default", name: "/automapal-orcie-default-x", mounts: ["bind=/data/mine2/agents/x"] };
    await rt.removeLegacy!("default", "/data/mine");
    expect(removed).not.toContain("111111111111");
    delete containers["111111111111"];
    const same = createDockerRuntime({ workspaceId: "default", exec: withNets(async () => { throw new Error("must not run"); })});
    expect(await same.removeLegacy!("default", "/data/mine")).toEqual({ removed: [], left: [] });
  });
  it("a data folder reached through a symlink: Docker's form of the path (real or as given) both count", async () => {
    const base = mkdtempSync(join(tmpdir(), "d48-"));
    const real = join(base, "real"); const link = join(base, "link");
    mkdirSync(real); symlinkSync(real, link);
    const realPath = realpathSync(real);
    const saved = { ...containers };
    for (const k of Object.keys(containers)) delete containers[k];
    containers["aaaaaaaaaaab"] = { label: "default", name: "/automapal-orcie-default-viareal", mounts: [`bind=${realPath}/agents/a`] };
    containers["aaaaaaaaaaac"] = { label: "default", name: "/automapal-orcie-default-vialink", mounts: [`bind=${link}/agents/b`] };
    try {
      const { rt, removed } = fake();
      expect((await rt.removeLegacy!("default", link)).left).toEqual([]);
      expect(removed.sort()).toEqual(["aaaaaaaaaaab", "aaaaaaaaaaac"]);
    } finally {
      for (const k of Object.keys(containers)) delete containers[k];
      Object.assign(containers, saved); rmSync(base, { recursive: true, force: true });
    }
  });
});

// D58(d), QA's fail-closed rule: Docker accepting `--security-opt apparmor=orcie-browser` proves nothing (a docker-in-docker
// engine starts the sidecar `unconfined` with no error), so the sidecar's own /proc/1/attr/current must read exactly
// `orcie-browser (enforce)`. Anything else: the sidecar is removed, the start fails with wrong_profile, and no view or command
// reaches it.
describe("browser sidecar AppArmor check (D58(d))", () => {
  const browser = { image: "orcie-browser:1", storageDir: "/srv/browser/alice", seccompProfile: "/opt/x/chromium.json" };
  const sc = `${containerName("default", "alice")}-browser`;
  interface Sidecar { id: string; startedAt: string; running: boolean; exitCode?: number; ip?: string; restart?: string }
  /**
   * A Docker whose sidecar reads `profile` (or whose exec fails when undefined); `existing` is a sidecar already running.
   * `o.rm`/`o.kill`: exit codes for removing the sidecar; `o.exitsAtStart`: a new sidecar is not running when inspected.
   */
  function engine(profile: (n: number) => string | undefined, existing?: Partial<Sidecar> & { id: string }, o: { rm?: number; kill?: number; exitsAtStart?: boolean; exitCode?: number; crashOnRead?: number } = {}) {
    const calls: string[][] = [];
    let sidecar: Sidecar | undefined = existing ? { startedAt: "2026-12-05T09:00:00Z", running: true, ...existing } : undefined;
    let made = 0, reads = 0;
    const isSidecar = (t: unknown) => t === sc || (sidecar !== undefined && t === sidecar.id);
    const exec: Exec = async (a) => {
      calls.push([...a]);
      const out = (stdout = "", code = 0) => ({ code, stdout, stderr: "" });
      if (a[0] === "container" && a[1] === "inspect") {
        if (String(a.at(-1)).endsWith("-browser")) {
          if (!sidecar) return out("", 1);
          const j = JSON.parse(inspectJson(sidecar.running, "sha256:bbb"));
          return out(JSON.stringify({ ...j, Id: sidecar.id, State: { Running: sidecar.running, StartedAt: sidecar.startedAt, ...(sidecar.exitCode !== undefined ? { ExitCode: sidecar.exitCode } : {}) },
            ...(sidecar.restart ? { HostConfig: { RestartPolicy: { Name: sidecar.restart } } } : {}),
            ...(sidecar.ip ? { NetworkSettings: { Networks: { [`${sc}-net`]: { IPAddress: sidecar.ip } } } } : {}) }));
        }
        return out(inspectJson(true, "sha256:aaa"));
      }
      if (a[0] === "image") return out(a.at(-1) === "orcie-browser:1" ? "sha256:bbb\n" : "sha256:aaa\n");
      if (a[0] === "network") return a[1] === "inspect" ? out(`true default\n`) : out();
      if (a[0] === "volume") return a[1] === "inspect" ? out("default\n") : out(); // the socket volume, ours
      if (a[0] === "run" && a.includes("orcie-browser:1") && !a.includes("/app/src/egress.mjs")) { sidecar = { id: `c${++made}`, startedAt: `2026-12-05T10:00:0${made}Z`, running: !o.exitsAtStart, ...(o.exitsAtStart && o.exitCode !== undefined ? { exitCode: o.exitCode } : {}) }; return out(); }
      if (a[0] === "update" && isSidecar(a.at(-1)) && sidecar) { sidecar.restart = "no"; return out(); }
      if (a[0] === "rm" && isSidecar(a.at(-1))) { if (o.rm) return out("", o.rm); sidecar = undefined; return out(); }
      if (a[0] === "kill" && isSidecar(a.at(-1))) { if (o.kill) return out("", o.kill); if (sidecar) sidecar.running = false; return out(); }
      if (a[0] === "exec" && a.at(-1) === "/proc/1/attr/current") {
        // The read races a crash: the sidecar dies while it is read, and the read fails.
        if (o.crashOnRead !== undefined && sidecar) { sidecar.running = false; sidecar.exitCode = o.crashOnRead; reads++; return out("", 1); }
        const p = profile(reads++); return p === undefined ? out("", 1) : out(p);
      }
      return out();
    };
    return { exec, calls, restart: (at: string) => { if (sidecar) sidecar.startedAt = at; } };
  }
  const runs = (calls: string[][]) => calls.filter((c) => c[0] === "run" && !c.includes("/app/src/egress.mjs"));
  const reads = (calls: string[][]) => calls.filter((c) => c.at(-1) === "/proc/1/attr/current");
  const bspec = { agentId: "alice", cpus: 1, ...browser };
  /** D62: the sidecar starts on its own (startBrowser); a refusal comes back as the error's fixed code and removal. */
  const startOff = (rt: ReturnType<typeof createDockerRuntime>) => rt.startBrowser!(bspec).then(() => undefined, (e: { code: string; removal: string }) => ({ code: e.code, removal: e.removal }));
  const fakeSpawn = (argvs: string[][] = []) => (argv: readonly string[]) => { argvs.push([...argv]); return { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => undefined, on: () => undefined }; };

  it("wrong_profile: the sidecar is removed, and the start fails saying why (D62: the agent's turn goes on without it)", async () => {
    for (const bad of ["unconfined\n", "docker-default (enforce)\n", "orcie-browser (complain)\n", "orcie-browser (enforce) extra\n", " orcie-browser (enforce)\n", "", undefined]) {
      const e = engine(() => bad);
      const info = { browserOff: await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec)})) };
      expect(info.browserOff, JSON.stringify(bad)).toEqual({ code: "wrong_profile", removal: "removed" });
      const r = runs(e.calls);
      expect(r.map((c) => c.at(-1)), "one retry, then it stands").toEqual(["orcie-browser:1", "orcie-browser:1"]);
      for (const c of r) expect(c).toEqual(expect.arrayContaining(["--security-opt", "apparmor=orcie-browser"]));
      expect(e.calls).toContainEqual(["rm", "--force", "c1"]); // by the id that was read
      expect(e.calls).toContainEqual(["rm", "--force", "c2"]); // the retry is checked and removed just the same
      expect(JSON.stringify(info)).not.toContain("unconfined"); // nothing the sidecar wrote goes back
    }
  });
  it("a failed rm is not ignored: the sidecar is kept from restarting and killed, and the outcome is reported", async () => {
    const e = engine(() => "unconfined\n", undefined, { rm: 1 });
    expect((await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec)})))).toEqual({ code: "wrong_profile", removal: "killed" });
    expect(e.calls).toContainEqual(["update", "--restart=no", "c1"]);
    expect(e.calls).toContainEqual(["kill", "c1"]);
    const f = engine(() => "unconfined\n", undefined, { rm: 1, kill: 1 });
    expect((await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(f.exec)})))).toEqual({ code: "wrong_profile", removal: "kill_failed" });
  });
  it("retries once on wrong_profile (AppArmor up after dockerd, owner 2026-12-07): a confined second sidecar is kept", async () => {
    const e = engine((n) => (n === 0 ? "unconfined\n" : `${BROWSER_APPARMOR_CURRENT}\n`));
    expect(await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec) }))).toBeUndefined();
    expect(runs(e.calls)).toHaveLength(2);
    expect(e.calls).toContainEqual(["rm", "--force", "c1"]);
    expect(e.calls.some((c) => c[0] === "rm" && c.at(-1) === "c2")).toBe(false);
    expect(reads(e.calls).map((c) => c[1])).toEqual(["c1", "c2"]);
  });
  it("the retry waits browserRetryMs before the second start, so AppArmor has time to come up (QA on b944ec76)", async () => {
    const e = engine((n) => (n === 0 ? "unconfined\n" : `${BROWSER_APPARMOR_CURRENT}\n`));
    const at: number[] = [];
    const timed: Exec = (a, i, t) => { if (a[0] === "run" && !a.includes("/app/src/egress.mjs")) at.push(Date.now()); return e.exec(a, i, t); };
    expect(await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 300, exec: withNets(timed) }))).toBeUndefined();
    expect(at).toHaveLength(2);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(290); // timer slack only
  });
  it("no retry when the refused sidecar couldn't be removed, or the start failed for another reason", async () => {
    const e = engine(() => "unconfined\n", undefined, { rm: 1 });
    expect((await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec) })))?.removal).toBe("killed");
    expect(runs(e.calls)).toHaveLength(1);
    const f = engine(() => `${BROWSER_APPARMOR_CURRENT}\n`, undefined, { exitsAtStart: true, exitCode: 1 });
    expect((await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(f.exec) })))?.code).toBe("browser_start_failed");
    expect(runs(f.calls)).toHaveLength(1);
  });
  it("the sidecar is never restarted by the engine on its own: --restart no (it was unless-stopped without a disk)", async () => {
    const e = engine(() => `${BROWSER_APPARMOR_CURRENT}\n`);
    await createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec) }).startBrowser!(bspec);
    const r = runs(e.calls)[0]!;
    expect(r[r.indexOf("--restart") + 1]).toBe("no");
    expect(r).not.toContain("unless-stopped");
  });
  it("a running, confined sidecar from before keeps running (tabs kept), but its restart policy is set to no, once", async () => {
    const { subnet, addr } = sidecarSubnet(0);
    const e = engine(() => `${BROWSER_APPARMOR_CURRENT}\n`, { id: "c9", ip: addr, restart: "unless-stopped" });
    const rt = createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec, new Map([[`${sc}-net`, subnet]])) });
    await rt.startBrowser!(bspec);
    expect(runs(e.calls)).toHaveLength(0);
    expect(e.calls.filter((c) => c[0] === "update")).toEqual([["update", "--restart=no", "c9"]]);
    await rt.startBrowser!(bspec); // already no: nothing more to change
    expect(e.calls.filter((c) => c[0] === "update")).toHaveLength(1);
    expect(runs(e.calls)).toHaveLength(0);
  });
  it("a sidecar that is not running right after its start is browser_start_failed, not wrong_profile, and its profile is not read", async () => {
    const e = engine(() => `${BROWSER_APPARMOR_CURRENT}\n`, undefined, { exitsAtStart: true });
    const info = { browserOff: await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec)})) };
    expect(info.browserOff).toEqual({ code: "browser_start_failed", removal: "removed" });
    expect(e.calls).toContainEqual(["rm", "--force", "c1"]);
    expect(reads(e.calls)).toHaveLength(0);
    expect(runs(e.calls).map((c) => c.at(-1))).toEqual(["orcie-browser:1"]);
  });
  it("classifies an exited sidecar by its exit code: the entrypoint's 78 is wrong_profile, any other exit is browser_start_failed", async () => {
    for (const [exitCode, code] of [[78, "wrong_profile"], [1, "browser_start_failed"], [139, "browser_start_failed"]] as const) {
      const e = engine(() => `${BROWSER_APPARMOR_CURRENT}\n`, undefined, { exitsAtStart: true, exitCode });
      const info = { browserOff: await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec)})) };
      expect(info.browserOff?.code, String(exitCode)).toBe(code);
      expect(reads(e.calls)).toHaveLength(0);
    }
  });
  it("a sidecar that crashes while its profile is read is browser_start_failed, not wrong_profile (commander's real-Docker run on #96)", async () => {
    const e = engine(() => undefined, undefined, { crashOnRead: 1 });
    const info = { browserOff: await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec)})) };
    expect(info.browserOff).toEqual({ code: "browser_start_failed", removal: "removed" });
    expect(runs(e.calls).map((c) => c.at(-1))).toEqual(["orcie-browser:1"]); // the agent still starts
    // A failed read, then exit 78 on the re-inspect: the entrypoint refused, so wrong_profile (QA).
    const g = engine(() => undefined, undefined, { crashOnRead: 78 });
    expect((await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(g.exec)})))?.code).toBe("wrong_profile");
    // A failed read while the sidecar is still running stays wrong_profile.
    const f = engine(() => undefined);
    expect((await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(f.exec)})))?.code).toBe("wrong_profile");
  });
  it("starts the browser when the profile reads exactly orcie-browser (enforce), with or without a trailing NUL", async () => {
    for (const ok of [`${BROWSER_APPARMOR_CURRENT}\n`, `${BROWSER_APPARMOR_CURRENT}\0\n`, BROWSER_APPARMOR_CURRENT]) {
      const e = engine(() => ok);
      const info = { browserOff: await startOff(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec)})) };
      expect(info.browserOff).toBeUndefined();
      expect(runs(e.calls).map((c) => c.at(-1))).toEqual(["orcie-browser:1"]);
      expect(e.calls.some((c) => c[0] === "rm" && (c.at(-1) === sc || c.at(-1) === "c1"))).toBe(false);
      expect(reads(e.calls)[0]![1]).toBe("c1"); // read by container id, never by name
    }
  });
  it("recreates a running sidecar that isn't under the profile (one from before D58), and checks the new one", async () => {
    const e = engine((n) => (n === 0 ? "docker-default (enforce)\n" : `${BROWSER_APPARMOR_CURRENT}\n`), { id: "old" });
    await createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec)}).startBrowser!(bspec);
    expect(e.calls).toContainEqual(["rm", "--force", sc]);
    expect(runs(e.calls)[0]).toEqual(expect.arrayContaining(["apparmor=orcie-browser"]));
    expect(reads(e.calls).map((c) => c[1])).toEqual(["old", "c1"]);
  });
  it("the live view and control commands refuse a sidecar that reports unconfined, and never reach it", async () => {
    const argvs: string[][] = [];
    const e = engine(() => "unconfined\n", { id: "c9" });
    const rt = createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec), spawn: fakeSpawn(argvs) as never });
    expect(await rt.browserLive!("alice")).toBeUndefined();
    expect(await rt.browserControl!("alice", { cmd: "state" })).toBeUndefined();
    expect(argvs).toEqual([]);
    expect(e.calls.filter((c) => c[0] === "exec").map((c) => c.at(-1))).toEqual(["/proc/1/status", "/proc/1/attr/current", "/proc/1/status", "/proc/1/attr/current"]); // D121: the hardening read comes first
  });
  it("the view and commands go to the container id that was checked, never the name", async () => {
    const argvs: string[][] = [];
    const e = engine(() => `${BROWSER_APPARMOR_CURRENT}\n`, { id: "c9" });
    const rt = createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec), spawn: fakeSpawn(argvs) as never });
    await rt.browserLive!("alice"); await rt.browserControl!("alice", { cmd: "state" });
    expect(argvs[0]!.slice(0, 3)).toEqual(["exec", "-i", "c9"]);
    expect(e.calls.find((c) => c.includes("/app/src/ctl.mjs"))!.slice(0, 3)).toEqual(["exec", "-i", "c9"]);
  });
  it("the same container id started again (a daemon restart) is read again, and refused if it came back unconfined (QA on #96)", async () => {
    const e = engine((n) => (n === 0 ? `${BROWSER_APPARMOR_CURRENT}\n` : "unconfined\n"), { id: "c9" });
    const rt = createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec), spawn: fakeSpawn() as never });
    expect(await rt.browserLive!("alice")).toBeDefined();
    e.restart("2026-12-05T11:00:00Z"); // same id, a new run
    expect(await rt.browserLive!("alice")).toBeUndefined();
    expect(await rt.browserControl!("alice", { cmd: "state" })).toBeUndefined();
    expect(reads(e.calls)).toHaveLength(3); // the new run is read, and its refusal is not cached
  });
  it("a sidecar removed and recreated under the same name is read again: the cache is by container run, not name (commander on #96)", async () => {
    const e = engine(() => `${BROWSER_APPARMOR_CURRENT}\n`, { id: "c9" });
    const rt = createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec), spawn: fakeSpawn() as never });
    expect(await rt.browserLive!("alice")).toBeDefined(); // c9 read and cached
    await rt.remove("alice"); // the sidecar goes, and its cache entry with it
    await rt.startBrowser!(bspec); // a new sidecar, c1, under the same name
    expect(await rt.browserLive!("alice")).toBeDefined();
    expect(reads(e.calls).map((c) => c[1])).toEqual(["c9", "c1"]);
  });
  it("reads a confined sidecar's profile once per container run, not at every view or command", async () => {
    const argvs: string[][] = [];
    const e = engine(() => `${BROWSER_APPARMOR_CURRENT}\n`, { id: "c9" });
    const rt = createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(e.exec), spawn: fakeSpawn(argvs) as never });
    expect(await rt.browserLive!("alice")).toBeDefined();
    await rt.browserControl!("alice", { cmd: "state" });
    await rt.browserLive!("alice");
    expect(reads(e.calls)).toHaveLength(1);
    expect(argvs).toHaveLength(2);
  });
});

describe("D69: the egress proxy's hold, by the sidecar's fixed address", () => {
  const base = containerName("default", "alice");
  function eng(answer: string | undefined) {
    const calls: Array<{ argv: string[]; input?: string }> = [];
    const nets = new Map([[`${base}-browser-net`, "10.213.7.32/28"]]);
    const exec: Exec = withNets(async (argv, input) => {
      calls.push({ argv: [...argv], ...(input !== undefined ? { input } : {}) });
      if (argv[0] === "container" && argv[1] === "inspect" && String(argv.at(-1)).endsWith("-browser-egress")) return { code: 0, stdout: JSON.stringify({ Id: "egress1", State: { Running: true }, Config: { Labels: { [WORKSPACE_LABEL]: "default" } } }), stderr: "" };
      if (argv[0] === "exec") return answer === undefined ? { code: 1, stdout: "", stderr: "" } : { code: 0, stdout: `${answer}\n`, stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    }, nets);
    return { rt: createDockerRuntime({ workspaceId: "default", exec }), calls, nets };
  }
  it("sends hold with the sidecar's fixed address and the hosts to the proxy's control, by container id; true only when it says held", async () => {
    const e = eng(JSON.stringify({ held: true, cut: true }));
    expect(await e.rt.egressHold!("alice", ["login.example"])).toBe(true);
    const ex = e.calls.find((c) => c.argv[0] === "exec")!;
    expect(ex.argv).toEqual(["exec", "-i", "egress1", "node", "/app/src/ctl.mjs", "egress"]);
    expect(JSON.parse(ex.input!)).toEqual({ cmd: "hold", addr: "10.213.7.42", hosts: ["login.example"] });
    expect(await eng(JSON.stringify({ held: false })).rt.egressHold!("alice", ["login.example"])).toBe(false);
    expect(await eng(undefined).rt.egressHold!("alice", ["login.example"])).toBe(false);
    const u = eng(JSON.stringify({ held: false }));
    expect(await u.rt.egressHold!("alice", null)).toBe(true);
    expect(JSON.parse(u.calls.find((c) => c.argv[0] === "exec")!.input!)).toEqual({ cmd: "unhold", addr: "10.213.7.42" });
  });
  it("no sidecar network on a pool subnet (none yet, or one from before D69): false, and the proxy is not asked", async () => {
    const e = eng(JSON.stringify({ held: true }));
    e.nets.clear();
    expect(await e.rt.egressHold!("alice", ["login.example"])).toBe(false);
    expect(e.calls.some((c) => c.argv[0] === "exec")).toBe(false);
  });
});

// D121: the hardening every browser sidecar must have, read after its start on every OS; on Windows (no AppArmor in Docker
// Desktop's WSL 2 engine) it is the whole check. A sidecar missing any one of the checks is refused as wrong_profile.
describe("browser sidecar hardening check (D121)", () => {
  const net = `${containerName("default", "alice")}-browser-net`;
  const good = (): SidecarInspect => ({
    HostConfig: { ReadonlyRootfs: true, Privileged: false, CapAdd: null, SecurityOpt: ["no-new-privileges", "seccomp={\"defaultAction\":\"SCMP_ACT_ERRNO\"}"], NetworkMode: net },
    Mounts: [{ Type: "volume", Destination: "/sock", Name: "s" }, { Type: "bind", Destination: "/browser", Source: "/srv/b" }],
    NetworkSettings: { Networks: { [net]: {} } },
  });
  it("status: a seccomp filter, no-new-privileges and no effective capability, nothing less", () => {
    expect(sidecarStatusOk(CONFINED_STATUS)).toBe(true);
    for (const [k, v] of [["Seccomp", "0"], ["Seccomp", "1"], ["NoNewPrivs", "0"], ["CapEff", "00000000a80425fb"], ["CapEff", "0000000000000400"]] as const) {
      expect(sidecarStatusOk(CONFINED_STATUS.replace(new RegExp(`${k}:\\t\\S+`), `${k}:\t${v}`)), `${k} ${v}`).toBe(false);
    }
    for (const k of ["Seccomp", "NoNewPrivs", "CapEff"]) expect(sidecarStatusOk(CONFINED_STATUS.replace(new RegExp(`${k}:\\t\\S+\\n`), "")), `no ${k}`).toBe(false);
    expect(sidecarStatusOk("")).toBe(false);
  });
  it("inspect: read-only root, not privileged, no added capability, no-new-privileges, a real seccomp profile", () => {
    expect(sidecarInspectOk(good(), net)).toBe(true);
    const bad: Array<[string, (j: SidecarInspect) => void]> = [
      ["writable root", (j) => { j.HostConfig!.ReadonlyRootfs = false; }],
      ["no root field", (j) => { delete j.HostConfig!.ReadonlyRootfs; }],
      ["privileged", (j) => { j.HostConfig!.Privileged = true; }],
      ["a capability added", (j) => { j.HostConfig!.CapAdd = ["NET_ADMIN"]; }],
      ["no no-new-privileges", (j) => { j.HostConfig!.SecurityOpt = ["seccomp={}"]; }],
      ["no seccomp profile", (j) => { j.HostConfig!.SecurityOpt = ["no-new-privileges"]; }],
      ["seccomp unconfined", (j) => { j.HostConfig!.SecurityOpt = ["no-new-privileges", "seccomp=unconfined"]; }],
      ["no HostConfig", (j) => { delete j.HostConfig; }],
    ];
    for (const [what, f] of bad) { const j = good(); f(j); expect(sidecarInspectOk(j, net), what).toBe(false); }
  });
  it("inspect: only its own network, and only the socket volume and the profile mounted (no Docker socket, no other folder)", () => {
    const bad: Array<[string, (j: SidecarInspect) => void]> = [
      ["another network too", (j) => { j.NetworkSettings!.Networks!["bridge"] = {}; }],
      ["the default bridge", (j) => { j.NetworkSettings!.Networks = { bridge: {} }; j.HostConfig!.NetworkMode = "bridge"; }],
      ["the host network", (j) => { j.NetworkSettings!.Networks = { [net]: {} }; j.HostConfig!.NetworkMode = "host"; }],
      ["no network", (j) => { j.NetworkSettings!.Networks = {}; }],
      ["the Docker socket", (j) => { j.Mounts!.push({ Type: "bind", Source: "/var/run/docker.sock", Destination: "/var/run/docker.sock" }); }],
      ["a host folder instead of the socket volume", (j) => { j.Mounts![0] = { Type: "bind", Source: "C:\\Users", Destination: "/sock" }; }],
      ["a third mount", (j) => { j.Mounts!.push({ Type: "volume", Destination: "/x", Name: "x" }); }],
      ["no mounts listed", (j) => { j.Mounts = null; }],
    ];
    for (const [what, f] of bad) { const j = good(); f(j); expect(sidecarInspectOk(j, net), what).toBe(false); }
  });
  /** A Docker with one running sidecar; `status`/`inspect` change what it reports. */
  function engine(o: { status?: string; inspect?: (j: SidecarInspect) => void } = {}) {
    const calls: string[][] = [];
    let made = 0, running = false;
    const exec: Exec = async (a) => {
      calls.push([...a]);
      const out = (stdout = "", code = 0) => ({ code, stdout, stderr: "" });
      if (a[0] === "container" && a[1] === "inspect" && String(a.at(-1)).endsWith("-browser")) {
        if (!running) return out("", 1);
        const j = { ...JSON.parse(inspectJson(true, "sha256:bbb")), Id: `c${made}`, State: { Running: true, StartedAt: `2026-12-05T10:00:0${made}Z` }, ...good() } as SidecarInspect & Record<string, unknown>;
        o.inspect?.(j);
        return out(JSON.stringify(j));
      }
      if (a[0] === "container" && a[1] === "inspect") return out(inspectJson(true, "sha256:aaa"));
      if (a[0] === "image") return out(a.at(-1) === "orcie-browser:1" ? "sha256:bbb\n" : "sha256:aaa\n");
      if (a[0] === "network") return a[1] === "inspect" ? out("true default\n") : out();
      if (a[0] === "volume") return a[1] === "inspect" ? out("default\n") : out();
      if (a[0] === "run" && a.includes("orcie-browser:1") && !a.includes("/app/src/egress.mjs")) { made++; running = true; return out(); }
      if (a[0] === "rm" && String(a.at(-1)).startsWith("c")) { running = false; return out(); }
      if (a[0] === "exec" && a.at(-1) === "/proc/1/status") return out(o.status ?? CONFINED_STATUS);
      if (a[0] === "exec" && a.at(-1) === "/proc/1/attr/current") return out(`${BROWSER_APPARMOR_CURRENT}\n`);
      return out();
    };
    return { exec, calls };
  }
  const bspec = { agentId: "alice", cpus: 1, image: "orcie-browser:1", storageDir: "/srv/browser/alice", seccompProfile: "/opt/x/chromium.json" };
  const start = (rt: ReturnType<typeof createDockerRuntime>) => rt.startBrowser!(bspec).then(() => "started", (e: { code?: string }) => e.code ?? String(e));
  it("a sidecar missing any one Windows check is refused and removed (wrong_profile), with AppArmor and without", async () => {
    const cases: Array<[string, { status?: string; inspect?: (j: SidecarInspect) => void }]> = [
      ["no seccomp filter", { status: CONFINED_STATUS.replace("Seccomp:\t2", "Seccomp:\t0") }],
      ["no no-new-privileges", { status: CONFINED_STATUS.replace("NoNewPrivs:\t1", "NoNewPrivs:\t0") }],
      ["a capability", { status: CONFINED_STATUS.replace("CapEff:\t0000000000000000", "CapEff:\t0000000000000400") }],
      ["a writable root", { inspect: (j) => { j.HostConfig!.ReadonlyRootfs = false; } }],
      ["another network", { inspect: (j) => { j.NetworkSettings!.Networks!["bridge"] = {}; } }],
    ];
    for (const browserAppArmor of [true, false]) {
      for (const [what, o] of cases) {
        const e = engine(o);
        expect(await start(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, browserAppArmor, exec: withNets(e.exec) })), `${what}, AppArmor ${browserAppArmor}`).toBe("wrong_profile");
        expect(e.calls.some((c) => c[0] === "rm" && c.at(-1) === "c1"), what).toBe(true);
      }
      const ok = engine();
      expect(await start(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, browserAppArmor, exec: withNets(ok.exec) })), `confined, AppArmor ${browserAppArmor}`).toBe("started");
    }
  });
  it("without AppArmor the sidecar gets no apparmor= option and is told so; AppArmor isn't read; with it, both are as before", async () => {
    const off = engine();
    await start(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, browserAppArmor: false, exec: withNets(off.exec) }));
    const run = off.calls.find((c) => c[0] === "run" && c.includes("orcie-browser:1") && !c.includes("/app/src/egress.mjs"))!;
    expect(run.some((x) => x.startsWith("apparmor="))).toBe(false);
    expect(run).toEqual(expect.arrayContaining(["--env", "ORCIE_BROWSER_APPARMOR=0", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only"]));
    expect(run).toEqual(expect.arrayContaining(["--security-opt", "seccomp=/opt/x/chromium.json"]));
    expect(off.calls.some((c) => c.at(-1) === "/proc/1/attr/current")).toBe(false);
    const on = engine();
    await start(createDockerRuntime({ workspaceId: "default", browserRetryMs: 0, exec: withNets(on.exec) }));
    const run2 = on.calls.find((c) => c[0] === "run" && c.includes("orcie-browser:1") && !c.includes("/app/src/egress.mjs"))!;
    expect(run2).toEqual(expect.arrayContaining(["--security-opt", "apparmor=orcie-browser"]));
    expect(run2).not.toContain("ORCIE_BROWSER_APPARMOR=0");
    expect(on.calls.some((c) => c.at(-1) === "/proc/1/attr/current")).toBe(true);
  });
});

describe("#176 listCreated", () => {
  it("lists only containers in the Created state, by name and image, with a read-only ps and no --filter", async () => {
    const s = script([() => ({ code: 0, stdout: "wizardly_curie\torcie-agent:1\tcreated\nup_one\torcie-agent:1\trunning\nbold_ox\tpostgres\tcreated\n" })]);
    const rt = createDockerRuntime({ workspaceId: "default", exec: s.exec });
    expect(await rt.listCreated?.()).toEqual([{ name: "wizardly_curie", image: "orcie-agent:1" }, { name: "bold_ox", image: "postgres" }]);
    expect(s.calls[0]).toEqual(["ps", "--all", "--format", "{{.Names}}\t{{.Image}}\t{{.State}}"]);
  });
});
