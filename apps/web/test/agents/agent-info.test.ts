import { describe, expect, it } from "vitest";
import { agentRole, formatResources, resourcesOf } from "../../src/agentInfo";

describe("agent info (typed role and resources, values still checked)", () => {
  it("recognises the HR agent only by the server's role field", () => {
    expect(agentRole({ role: "hr" })).toBe("hr");
    expect(agentRole({ role: "worker" })).toBe("worker");
    expect(agentRole({ name: "HR" } as never)).toBe("worker"); // a name never makes an agent HR
    expect(agentRole({ role: "<b>hr</b>" } as never)).toBe("worker");
    expect(agentRole({})).toBe("worker");
  });
  it("reads cpu and memory only when they are sane numbers", () => {
    expect(resourcesOf({ resources: { cpus: 1, memoryMb: 2048 } })).toEqual({ cpus: 1, memoryMb: 2048 });
    expect(resourcesOf({ resources: { cpus: "1", memoryMb: 2048 } } as never)).toBeUndefined();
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
  it("#194 [automapal-orcie-be]: the header says when /data is almost full (90% or more), and not below", () => {
    expect(formatResources({ cpus: 1, memoryMb: 2048, diskGb: 20, diskUsedGb: 19.04 })).toBe("1 CPU, 2 GB memory, 19 of 20 GB disk used, almost full");
    expect(formatResources({ cpus: 1, memoryMb: 2048, diskGb: 20, diskUsedGb: 17.5 })).not.toContain("almost full");
    expect(formatResources({ cpus: 1, memoryMb: 2048, diskGb: 20 })).not.toContain("almost full");
  });
});
