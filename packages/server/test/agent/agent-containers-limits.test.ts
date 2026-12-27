import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import type { ContainerRuntime, CredentialStore } from "../../src/ports.js";

function runtime(state: "running" | "stopped" | "missing") {
  const setLimits = vi.fn(async () => undefined);
  const rt = { inspect: vi.fn(async () => ({ state })), setLimits } as unknown as ContainerRuntime;
  return { rt, setLimits };
}
const creds = { get: () => undefined, put: () => undefined, remove: () => undefined } as unknown as CredentialStore;

describe("AgentContainers.setLimits (D33)", () => {
  it("updates a running or stopped container at once", async () => {
    for (const st of ["running", "stopped"] as const) {
      const { rt, setLimits } = runtime(st);
      const c = createAgentContainers({ runtime: rt, credentials: creds, image: "x", dataDir: mkdtempSync(join(tmpdir(), "lim-")) });
      await c.setLimits("ada", { cpus: 2, memoryMb: 4096 });
      expect(setLimits).toHaveBeenCalledWith("ada", { cpus: 2, memoryMb: 4096 });
    }
  });
  it("leaves a container not yet made alone: its next start reads the stored limits", async () => {
    const { rt, setLimits } = runtime("missing");
    const c = createAgentContainers({ runtime: rt, credentials: creds, image: "x", dataDir: mkdtempSync(join(tmpdir(), "lim-")) });
    await c.setLimits("ada", { cpus: 2, memoryMb: 4096 });
    expect(setLimits).not.toHaveBeenCalled();
  });
});

import { checkResourceChange, hostView } from "../../src/domain/resources.js";
import { createDockerRuntime } from "../../src/adapters/docker-runtime.js";

describe("R bounds", () => {
  it("#176: a size read as 0 or NaN still gives an answer the page accepts (whole positive numbers, min <= max)", () => {
    for (const e of [{ cpus: 0, memoryMb: 0 }, { cpus: Number.NaN, memoryMb: Number.NaN }, { cpus: 0.5, memoryMb: 100.5 }]) {
      const h = hostView(e);
      for (const k of ["cpus", "memoryMb", "cpusMin", "cpusMax", "memoryMinMb", "memoryMaxMb"] as const) { expect(Number.isInteger(h[k]) && h[k] > 0).toBe(true); }
      expect(h.cpusMin).toBeLessThanOrEqual(h.cpusMax);
      expect(h.memoryMinMb).toBeLessThanOrEqual(h.memoryMaxMb);
    }
  });
  it("whole CPUs and whole GB, three quarters of the engine's memory, presets that fit", () => {
    expect(hostView({ cpus: 4, memoryMb: 7900 })).toEqual({ cpus: 4, memoryMb: 7900, cpusMin: 1, cpusMax: 4, memoryMinMb: 1024, memoryMaxMb: 5120,
      presets: [{ label: "Small", cpus: 1, memoryMb: 2048 }, { label: "Medium", cpus: 2, memoryMb: 4096 }] });
    const e = { cpus: 4, memoryMb: 8192 }, m = ["sonnet", "opus"];
    expect(checkResourceChange({ cpus: 2, memoryMb: 4096, model: "opus" }, e, m)).toEqual({ ok: true, value: { cpus: 2, memoryMb: 4096, model: "opus" } });
    for (const bad of [{}, null, [], { cpus: 5 }, { cpus: 0.5 }, { memoryMb: 6144 + 1024 }, { memoryMb: 2000 }, { model: "OPUS" }, { x: 1 }]) expect(checkResourceChange(bad, e, m).ok, JSON.stringify(bad)).toBe(false);
  });
  it("reads the engine's size from docker info, and nothing from odd output", async () => {
    const rt = (stdout: string, code = 0) => createDockerRuntime({ workspaceId: "w1", exec: async () => ({ code, stdout, stderr: "" }) });
    expect(await rt("8 8232517632\n").engine!()).toEqual({ cpus: 8, memoryMb: 7851 });
    expect(await rt("8 8232517632", 1).engine!()).toBeUndefined();
    expect(await rt("x y").engine!()).toBeUndefined();
  });
});

describe("D152: the per-start ld.so.preload check and idle-only sudo recreation", () => {
  const mk = (sudo: boolean, exec: (argv: readonly string[]) => Promise<{ code: number; stdout: string; stderr: string }>) => {
    const ensure = vi.fn(async (_spec: unknown) => ({ state: "running" as const }));
    const remove = vi.fn(async () => undefined);
    const rt = { ensure, remove, exec } as unknown as ContainerRuntime;
    const credsOk = { get: () => "tok", put: () => undefined, remove: () => undefined } as unknown as CredentialStore;
    const c = createAgentContainers({ runtime: rt, credentials: credsOk, image: "x", dataDir: mkdtempSync(join(tmpdir(), "d152-")) });
    c.useSudo?.(() => sudo); c.useProvider(() => "claude"); // an unset provider is refused (no default to Claude)
    return { c, ensure, remove };
  };
  it("clean preload: not tampered; non-empty or unreadable: tampered, until the next clean start", async () => {
    let code = 0;
    const { c } = mk(true, async () => { if (code === 9) throw new Error("gone"); return { code, stdout: "", stderr: "" }; });
    await c.ensure("ada"); expect(c.tampered?.("ada")).toBe(false);
    code = 1; await c.ensure("ada"); expect(c.tampered?.("ada")).toBe(true);
    code = 9; await c.ensure("ada"); expect(c.tampered?.("ada")).toBe(true);
    code = 0; await c.ensure("ada"); expect(c.tampered?.("ada")).toBe(false);
  });
  it("a container without sudo is never checked", async () => {
    const exec = vi.fn(async () => ({ code: 1, stdout: "", stderr: "" }));
    const { c } = mk(false, exec);
    await c.ensure("ada");
    expect(exec).not.toHaveBeenCalled(); expect(c.tampered?.("ada")).toBe(false);
  });
  it("turning sudo on never removes a container: only ensure (the next start) carries the new spec", async () => {
    const { c, remove, ensure } = mk(true, async () => ({ code: 0, stdout: "", stderr: "" }));
    await c.ensure("ada");
    expect(remove).not.toHaveBeenCalled();
    expect(ensure.mock.calls[0]![0]).toMatchObject({ sudo: true });
  });
});
