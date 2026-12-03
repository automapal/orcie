// Role and resources of an agent, from the typed AgentView fields. Values are still checked,
// so an odd server value never breaks the page or makes an agent look like HR. Only the server's
// role field decides that, never a name.
import type { AgentResources, AgentView } from "./contract";

export type Resources = AgentResources;
type AgentFields = Partial<Pick<AgentView, "role" | "resources">>;

export function agentRole(a: AgentFields): "hr" | "worker" {
  return a.role === "hr" ? "hr" : "worker";
}

export function resourcesOf(a: AgentFields): Resources | undefined {
  const r = a.resources;
  if (!r || typeof r !== "object") return undefined;
  const { cpus, memoryMb } = r;
  if (typeof cpus !== "number" || typeof memoryMb !== "number") return undefined;
  if (!Number.isFinite(cpus) || !Number.isFinite(memoryMb) || cpus <= 0 || memoryMb <= 0) return undefined;
  return { cpus, memoryMb };
}

export function formatResources(r: Resources): string {
  const cpu = `${r.cpus} ${r.cpus === 1 ? "CPU" : "CPUs"}`;
  const mem = r.memoryMb >= 1024 ? `${Number((r.memoryMb / 1024).toFixed(1))} GB` : `${r.memoryMb} MB`;
  return `${cpu}, ${mem} memory`;
}
