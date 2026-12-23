// Windows audit B2: Docker Desktop on Windows mounts C:\... folders, so the storage check takes the drive form there, and only
// there; ":" after the drive, ",", control characters and ".." stay refused on every OS.
import { describe, expect, it } from "vitest";
import { createDockerRuntime, WORKSPACE_LABEL, type Exec } from "../../src/adapters/docker-runtime.js";
import { hostPathOk, type Platform } from "../../src/adapters/platform.js";
import { withNets } from "../../test-support/fake-nets.js";
import type { ContainerSpec } from "../../src/ports.js";

const win: Platform = { os: "win32", env: {}, run: () => "" };
const linux: Platform = { os: "linux", env: {}, run: () => "" };

describe("B2 hostPathOk", () => {
  it("POSIX paths as before, on every OS", () => {
    for (const p of [linux, win]) {
      expect(hostPathOk("/srv/a", p)).toBe(true);
      for (const bad of ["srv/a", "/srv/a:b", "/srv/a,ro", "/srv/../etc", "/srv/a\n", "/srv/\0"]) expect([bad, hostPathOk(bad, p)]).toEqual([bad, false]);
    }
  });
  it("drive-letter paths only on Windows", () => {
    for (const ok of ["C:\\Users\\ann\\AppData\\Local\\Orcie\\data\\agents\\a1", "d:/orcie/data", "C:\\Users\\Ann Lee\\x"]) {
      expect([ok, hostPathOk(ok, win)]).toEqual([ok, true]);
      expect([ok, hostPathOk(ok, linux)]).toEqual([ok, false]);
    }
  });
  it("on Windows still refuses another colon, a comma, '..' by either separator, a relative or UNC path", () => {
    for (const bad of ["C:\\a:b", "C:\\a,ro", "C:\\a\\..\\b", "C:/a/../b", "C:\\a/..\\b", "C:a", "\\\\server\\share\\x", "CC:\\a", "C:\\a\r"]) {
      expect([bad, hostPathOk(bad, win)]).toEqual([bad, false]);
    }
  });
});

describe("B2 the runtime mounts a Windows storage folder", () => {
  const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "C:\\Users\\ann\\AppData\\Local\\Orcie\\data\\agents\\alice", env: { AGENT_TOKEN: "t" }, cpus: 1, memoryMb: 512, servicePort: 7000 };
  const fake = () => {
    const calls: string[][] = []; let created = false;
    const exec: Exec = async (a) => {
      calls.push([...a]);
      if (a[0] === "container" && a[1] === "inspect" && String(a.at(-1)).endsWith("-browser")) return { code: 1, stdout: "", stderr: "" };
      if (a[0] === "container" && a[1] === "inspect") return created ? { code: 0, stdout: JSON.stringify({ Id: "cid", State: { Running: true, StartedAt: "2026-12-05T10:00:00Z" }, Image: "sha256:aaa", Config: { Labels: { [WORKSPACE_LABEL]: "default" } }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } } }), stderr: "" } : { code: 1, stdout: "", stderr: "" };
      if (a[0] === "image") return { code: 0, stdout: "sha256:aaa\n", stderr: "" };
      if (a[0] === "run") { created = true; return { code: 0, stdout: "", stderr: "" }; }
      return { code: 0, stdout: "", stderr: "" };
    };
    return { exec, calls };
  };
  it("on Windows the bind source is the drive path", async () => {
    const f = fake();
    await createDockerRuntime({ workspaceId: "default", exec: withNets(f.exec), platform: win }).ensure(spec);
    const run = f.calls.find((c) => c[0] === "run")!;
    expect(run).toContain(`type=bind,src=${spec.storageDir},dst=/data`);
  });
  it("elsewhere the same path is refused before docker runs", async () => {
    const f = fake();
    await expect(createDockerRuntime({ workspaceId: "default", exec: withNets(f.exec), platform: linux }).ensure(spec)).rejects.toThrow("invalid storage folder");
    expect(f.calls.some((c) => c[0] === "run")).toBe(false);
  });
});
