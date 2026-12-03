import { describe, expect, it } from "vitest";
import { agentRole, formatResources, resourcesOf } from "../src/agentInfo";

describe("agent info (role and resources arrive from the server as optional fields)", () => {
  it("recognises the HR agent only by the server's role field", () => {
    expect(agentRole({ role: "hr" })).toBe("hr");
    expect(agentRole({ role: "worker" })).toBe("worker");
    expect(agentRole({ name: "HR" })).toBe("worker"); // a name never makes an agent HR
    expect(agentRole({ role: "<b>hr</b>" })).toBe("worker");
    expect(agentRole({})).toBe("worker");
  });
  it("reads cpu and memory only when they are sane numbers", () => {
    expect(resourcesOf({ resources: { cpus: 1, memoryMb: 2048 } })).toEqual({ cpus: 1, memoryMb: 2048 });
    expect(resourcesOf({ resources: { cpus: "1", memoryMb: 2048 } })).toBeUndefined();
    expect(resourcesOf({ resources: { cpus: -1, memoryMb: 2048 } })).toBeUndefined();
    expect(resourcesOf({ resources: { cpus: 1, memoryMb: Number.NaN } })).toBeUndefined();
    expect(resourcesOf({})).toBeUndefined();
  });
  it("formats cpu and memory for people", () => {
    expect(formatResources({ cpus: 1, memoryMb: 2048 })).toBe("1 CPU, 2 GB memory");
    expect(formatResources({ cpus: 2, memoryMb: 4096 })).toBe("2 CPUs, 4 GB memory");
    expect(formatResources({ cpus: 0.5, memoryMb: 512 })).toBe("0.5 CPUs, 512 MB memory");
    expect(formatResources({ cpus: 1, memoryMb: 1536 })).toBe("1 CPU, 1.5 GB memory");
  });
});
