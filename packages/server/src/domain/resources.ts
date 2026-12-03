// Pure bounds for a container's CPU and memory (D33). No I/O: the host's size is passed in.
import type { AgentResources } from "@orcie/contract";

export const DEFAULT_RESOURCES: AgentResources = { cpus: 1, memoryMb: 2048 };
export const MIN_CPUS = 0.25;
export const MIN_MEMORY_MB = 256;
/** One agent may take at most this share of the host's memory, so a hire cannot starve the machine. */
export const MAX_MEMORY_SHARE = 0.75;

export interface HostResources { readonly cpus: number; readonly memoryMb: number }
export type Checked = { ok: true; value: AgentResources } | { ok: false; error: string };

export function checkResources(raw: unknown, host: HostResources): Checked {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "resources must be an object" };
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== "cpus" && k !== "memoryMb") return { ok: false, error: `unknown field: ${k}` };
  const { cpus, memoryMb } = o;
  if (typeof cpus !== "number" || !Number.isFinite(cpus) || cpus < MIN_CPUS) return { ok: false, error: `cpus must be a number of at least ${MIN_CPUS}` };
  if (cpus > host.cpus) return { ok: false, error: `cpus is more than this machine has (${host.cpus})` };
  if (typeof memoryMb !== "number" || !Number.isInteger(memoryMb) || memoryMb < MIN_MEMORY_MB) return { ok: false, error: `memoryMb must be a whole number of at least ${MIN_MEMORY_MB}` };
  if (memoryMb > Math.floor(host.memoryMb * MAX_MEMORY_SHARE)) return { ok: false, error: "memoryMb is more than this machine can give one agent" };
  return { ok: true, value: { cpus, memoryMb } };
}
