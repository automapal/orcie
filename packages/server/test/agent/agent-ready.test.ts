// Item B from the commander's step-2 run: the first turn right after `orcie up` failed with "fetch failed" because the agent
// service wasn't listening yet. With `waitReady` (main.ts), ensure returns only once the new container's /health answers 200
// with the run id given to that start. QA's conditions: the service's own answer (not a TCP connect), from the container just
// started (not a leftover on the port); a removal ends the wait at once; one agent's wait never holds up another's.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createDockerRuntime, WORKSPACE_LABEL, type Exec } from "../../src/adapters/docker-runtime.js";
import type { ContainerSpec } from "../../src/ports.js";

const spec = (agentId: string): ContainerSpec => ({ agentId, image: "orcie-agent:1", storageDir: `/srv/${agentId}`, env: { AGENT_TOKEN: "t" }, cpus: 1, memoryMb: 512, servicePort: 7000 });

/** A Docker with no agent container yet; `run` reads the run id from the private env file, as the container would. */
function engine(ports: Record<string, number>) {
  const runIds = new Map<string, string>();
  const made = new Set<string>();
  const exec: Exec = async (a) => {
    const out = (stdout = "", code = 0) => ({ code, stdout, stderr: "" });
    if (a[0] === "container" && a[1] === "inspect") {
      const name = String(a.at(-1));
      const id = Object.keys(ports).find((k) => name.endsWith(`-${k}`));
      if (!id || !made.has(id)) return out("", 1);
      return out(JSON.stringify({ Id: `c-${id}`, State: { Running: true }, Image: "sha256:aaa", Config: { Image: "orcie-agent:1", Labels: { [WORKSPACE_LABEL]: "default" } }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: String(ports[id]) }] } } }));
    }
    if (a[0] === "image") return out("sha256:aaa\n");
    if (a[0] === "run") {
      const envFile = a[a.indexOf("--env-file") + 1]!;
      const run = /^ORCIE_RUN_ID=([a-f0-9]+)$/m.exec(readFileSync(envFile, "utf8"))?.[1];
      const id = Object.keys(ports).find((k) => a.some((x) => x.endsWith(`-${k}`)))!;
      runIds.set(id, run!);
      made.add(id);
    }
    return out();
  };
  return { exec, runIds };
}

/** A fetch for /health by port: `answer(port, attempt)` gives the status and the run id, or throws (not listening). */
function health(answer: (port: number, n: number) => { status: number; run?: string } | "refused") {
  const seen = new Map<number, number>();
  const f = (async (url: string, init?: { signal?: AbortSignal }) => {
    if (init?.signal?.aborted) throw new Error("aborted");
    const port = Number(new URL(url).port);
    const n = (seen.get(port) ?? 0) + 1; seen.set(port, n);
    const a = answer(port, n);
    if (a === "refused") throw new TypeError("fetch failed");
    return new Response(JSON.stringify({ ok: true, ...(a.run ? { run: a.run } : {}) }), { status: a.status });
  }) as unknown as typeof fetch;
  return { f, seen };
}

describe("ensure waits for the agent's service (item B)", () => {
  it("a service that answers late: ensure returns once it answers with this start's run id", async () => {
    const e = engine({ ann: 41001 });
    const h = health((_p, n) => (n < 4 ? "refused" : { status: 200, run: e.runIds.get("ann") }));
    const info = await createDockerRuntime({ workspaceId: "default", exec: e.exec, waitReady: { fetch: h.f, everyMs: 5 } }).ensure(spec("ann"));
    expect(info.state).toBe("running");
    expect(h.seen.get(41001)).toBe(4);
    expect(e.runIds.get("ann")).toMatch(/^[a-f0-9]{32}$/);
  });
  it("a service that never answers: ensure fails clearly, not with fetch failed", async () => {
    const e = engine({ ann: 41002 });
    const h = health(() => "refused");
    await expect(createDockerRuntime({ workspaceId: "default", exec: e.exec, waitReady: { fetch: h.f, everyMs: 5, timeoutMs: 100 } }).ensure(spec("ann")))
      .rejects.toThrow(/didn't come up/);
  });
  it("a port that accepts but answers 503 is not ready: the wait goes on until a 200", async () => {
    const e = engine({ ann: 41003 });
    const h = health((_p, n) => (n < 5 ? { status: 503 } : { status: 200, run: e.runIds.get("ann") }));
    await createDockerRuntime({ workspaceId: "default", exec: e.exec, waitReady: { fetch: h.f, everyMs: 5 } }).ensure(spec("ann"));
    expect(h.seen.get(41003)).toBe(5);
  });
  it("a leftover service answering 200 with another run id never passes", async () => {
    const e = engine({ ann: 41004 });
    const h = health(() => ({ status: 200, run: "0123456789abcdef0123456789abcdef" }));
    await expect(createDockerRuntime({ workspaceId: "default", exec: e.exec, waitReady: { fetch: h.f, everyMs: 5, timeoutMs: 100 } }).ensure(spec("ann")))
      .rejects.toThrow(/didn't come up/);
    const g = health(() => ({ status: 200 })); // an answer with no run id at all
    await expect(createDockerRuntime({ workspaceId: "default", exec: engine({ ann: 41005 }).exec, waitReady: { fetch: g.f, everyMs: 5, timeoutMs: 100 } }).ensure(spec("ann")))
      .rejects.toThrow(/didn't come up/);
  });
  it("removing the agent during the wait ends it at once, not after the time limit", async () => {
    const e = engine({ ann: 41006 });
    const h = health(() => "refused");
    const rt = createDockerRuntime({ workspaceId: "default", exec: e.exec, waitReady: { fetch: h.f, everyMs: 5, timeoutMs: 30_000 } });
    const p = rt.ensure(spec("ann"));
    await new Promise((r) => setTimeout(r, 50));
    await rt.remove("ann");
    // "removed", not the 30 s limit's "didn't come up": the removal ended the wait. No clock check, so a loaded box can't fail it [automapal-orcie-be-2].
    await expect(p).rejects.toThrow(/removed/);
  });
  it("one agent's wait doesn't hold up another's start", async () => {
    const e = engine({ ann: 41007, bob: 41008 });
    const h = health((port) => (port === 41007 ? "refused" : { status: 200, run: e.runIds.get("bob") }));
    const rt = createDockerRuntime({ workspaceId: "default", exec: e.exec, waitReady: { fetch: h.f, everyMs: 5, timeoutMs: 30_000 } });
    let annSettled = false;
    const slow = rt.ensure(spec("ann")).catch((x: Error) => x.message).finally(() => { annSettled = true; });
    await new Promise((r) => setTimeout(r, 30));
    expect((await rt.ensure(spec("bob"))).state).toBe("running");
    // Ann's wait only ends when she is removed below, so bob started while it was still going (an order, not a wall-clock bound
    // that failed at load ~40 with 1277 ms) [automapal-orcie-be-2].
    expect(annSettled, "bob answered while ann was still waiting").toBe(false);
    await rt.remove("ann");
    expect(await slow).toMatch(/removed/);
  });
  it("the run id is never part of the env label, so it doesn't force a container to be recreated", () => {
    const src = readFileSync(new URL("../../src/adapters/docker-runtime.ts", import.meta.url), "utf8");
    expect(src).toMatch(/envLabel\(envKey, wantId, spec\.env\)/);
  });
});
