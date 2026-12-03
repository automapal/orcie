// Role and resources of an agent. The server sends them as optional fields on an agent view; this
// reads them defensively, so a missing or odd value never breaks the page or makes an agent look
// like HR. Only the server's `role` field decides that, never a name.
export interface Resources { readonly cpus: number; readonly memoryMb: number }

export function agentRole(a: object): "hr" | "worker" {
  return (a as { role?: unknown }).role === "hr" ? "hr" : "worker";
}

export function resourcesOf(a: object): Resources | undefined {
  const r = (a as { resources?: unknown }).resources as { cpus?: unknown; memoryMb?: unknown } | undefined;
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
