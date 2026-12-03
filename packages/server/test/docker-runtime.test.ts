import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createDockerRuntime, type Exec } from "../src/adapters/docker-runtime.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import type { ContainerSpec } from "../src/ports.js";

const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: { AGENT_TOKEN: "tok-secret", CLAUDE_CODE_OAUTH_TOKEN: "oauth-secret" }, cpus: 1, memoryMb: 512, servicePort: 7000 };
const inspectJson = (running: boolean, image = "orcie-agent:1") => JSON.stringify({ State: { Running: running }, Config: { Image: image }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } } });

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

describe("docker runtime", () => {
  it("creates a hardened container, loopback-only, secrets only via a private env file", async () => {
    const s = script([() => ({ code: 1 }), () => ({ code: 0 }), () => ({ code: 0, stdout: inspectJson(true) })]);
    const info = await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure(spec);
    expect(info).toEqual({ state: "running", image: "orcie-agent:1", hostPort: 49152 });
    const run = s.calls[1]!;
    expect(run.slice(0, 2)).toEqual(["run", "--detach"]);
    expect(run).toContain("127.0.0.1::7000");
    expect(run).toEqual(expect.arrayContaining(["--cap-drop", "ALL", "no-new-privileges", "--user", "1000:1000"]));
    expect(run.join(" ")).not.toMatch(/tok-secret|oauth-secret/);
    expect(s.envFiles[0]!.mode).toBe(0o600);
    expect(s.envFiles[0]!.body).toContain("AGENT_TOKEN=tok-secret");
    expect(existsSync(run[run.indexOf("--env-file") + 1]!)).toBe(false); // removed after create
  });
  it("keeps a running container built from the same image, recreates a stale one", async () => {
    const same = script([() => ({ code: 0, stdout: inspectJson(true) })]);
    await createDockerRuntime({ workspaceId: "default", exec: same.exec }).ensure(spec);
    expect(same.calls).toHaveLength(1);
    const stale = script([() => ({ code: 0, stdout: inspectJson(true, "orcie-agent:0") }), () => ({ code: 0 }), () => ({ code: 0 }), () => ({ code: 0, stdout: inspectJson(true) })]);
    await createDockerRuntime({ workspaceId: "default", exec: stale.exec }).ensure(spec);
    expect(stale.calls[1]!.slice(0, 2)).toEqual(["rm", "--force"]);
    expect(stale.calls[2]![0]).toBe("run");
  });
  it("rejects ids, env names and limits that could inject arguments", async () => {
    const rt = createDockerRuntime({ workspaceId: "default", exec: script([() => ({ code: 1 })]).exec });
    await expect(rt.ensure({ ...spec, agentId: "a b" })).rejects.toThrow(/agent id/);
    await expect(rt.inspect("a/b")).rejects.toThrow();
    await expect(rt.ensure({ ...spec, env: { "A=B": "x" } })).rejects.toThrow(/environment name/);
    await expect(rt.ensure({ ...spec, env: { A: "x\nB=y" } })).rejects.toThrow(/environment value/);
    await expect(rt.ensure({ ...spec, cpus: 0 })).rejects.toThrow(/cpus/);
    expect(() => createDockerRuntime({ workspaceId: "../x" })).toThrow();
  });
  it("reports missing and stopped, and does not leak secrets in failure messages", async () => {
    const rt = createDockerRuntime({ workspaceId: "w", exec: script([() => ({ code: 1 })]).exec });
    expect(await rt.inspect("alice")).toEqual({ state: "missing" });
    const stopped = createDockerRuntime({ workspaceId: "w", exec: script([() => ({ code: 0, stdout: inspectJson(false) })]).exec });
    expect(await stopped.inspect("alice")).toEqual({ state: "stopped", image: "orcie-agent:1" });
    const failing = createDockerRuntime({ workspaceId: "w", exec: script([() => ({ code: 1 }), () => ({ code: 125, stderr: "boom" })]).exec });
    await expect(failing.ensure(spec)).rejects.toThrow(/boom/);
    await expect(failing.ensure(spec)).rejects.not.toThrow(/tok-secret/);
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
