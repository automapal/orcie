// Pure bounds for a container's CPU and memory (D33). No I/O: the host's size is passed in.
import { DISK_SIZES_GB, type AgentResources, type ResourceHostView } from "@orcie/contract";

export const DEFAULT_RESOURCES: AgentResources = { cpus: 1, memoryMb: 2048 };
export const MIN_CPUS = 0.25;
export const MIN_MEMORY_MB = 256;
/** One agent may take at most this share of the host's memory, so a hire cannot starve the machine. */
export const MAX_MEMORY_SHARE = 0.75;

const MIN_ENGINE_MB = 1024;
export interface HostResources { readonly cpus: number; readonly memoryMb: number }
export type Checked = { ok: true; value: AgentResources } | { ok: false; error: string };

const PRESETS = [{ label: "Small", cpus: 1, memoryMb: 2048 }, { label: "Medium", cpus: 2, memoryMb: 4096 }, { label: "Large", cpus: 4, memoryMb: 8192 }] as const;

/** GET /api/resources (R): the engine's totals, what one agent may be given after hire, and the presets that fit. */
export function hostView(engine: HostResources): ResourceHostView {
  // #176: a size that reads as 0 or NaN (os.cpus() is empty on some Linux hosts) must not reach the page, which refuses a
  // whole answer with a field that isn't a positive whole number, and shows "The limits could not be read".
  const cpus = Number.isFinite(engine.cpus) ? Math.max(1, Math.floor(engine.cpus)) : 1;
  const memoryMb = Number.isFinite(engine.memoryMb) ? Math.max(MIN_ENGINE_MB, Math.floor(engine.memoryMb)) : MIN_ENGINE_MB;
  const cpusMax = cpus;
  const memoryMaxMb = Math.max(1024, Math.floor((memoryMb * MAX_MEMORY_SHARE) / 1024) * 1024);
  return {
    cpus, memoryMb, cpusMin: 1, cpusMax, memoryMinMb: 1024, memoryMaxMb,
    presets: PRESETS.filter((p) => p.cpus <= cpusMax && p.memoryMb <= memoryMaxMb),
  };
}

export type CheckedChange = { ok: true; value: { cpus?: number; memoryMb?: number; model?: string; diskGb?: number } } | { ok: false; error: string };

/** PUT /api/agents/:id/resources (R): closed body, at least one field, whole CPUs and whole GB, a model from the allowlist exactly. */
export function checkResourceChange(raw: unknown, engine: HostResources, models: readonly string[]): CheckedChange {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "send {cpus?, memoryMb?, model?}" };
  const o = raw as Record<string, unknown>;
  const keys = Object.keys(o);
  for (const k of keys) if (k !== "cpus" && k !== "memoryMb" && k !== "model" && k !== "diskGb") return { ok: false, error: `unknown field: ${k}` };
  if (keys.length === 0) return { ok: false, error: "send at least one of cpus, memoryMb, model, diskGb" };
  // The disk size goes alone, so a refusal (too small, busy) never leaves the other fields half applied.
  if ("diskGb" in o) {
    if (keys.length > 1) return { ok: false, error: "send diskGb on its own" };
    const g = o["diskGb"];
    if (typeof g !== "number" || !(DISK_SIZES_GB as readonly number[]).includes(g)) return { ok: false, error: `diskGb must be one of ${DISK_SIZES_GB.join(", ")}` };
    return { ok: true, value: { diskGb: g } };
  }
  const h = hostView(engine);
  const out: { cpus?: number; memoryMb?: number; model?: string } = {};
  if ("cpus" in o) {
    const c = o["cpus"];
    if (typeof c !== "number" || !Number.isInteger(c) || c < h.cpusMin || c > h.cpusMax) return { ok: false, error: `cpus must be a whole number from ${h.cpusMin} to ${h.cpusMax}` };
    out.cpus = c;
  }
  if ("memoryMb" in o) {
    const m = o["memoryMb"];
    if (typeof m !== "number" || !Number.isInteger(m) || m % 1024 !== 0 || m < h.memoryMinMb || m > h.memoryMaxMb) return { ok: false, error: `memoryMb must be whole GB (a multiple of 1024) from ${h.memoryMinMb} to ${h.memoryMaxMb}` };
    out.memoryMb = m;
  }
  if ("model" in o) {
    const m = o["model"];
    if (typeof m !== "string" || !models.includes(m)) return { ok: false, error: `model must be one of: ${models.join(", ")}` };
    out.model = m;
  }
  return { ok: true, value: out };
}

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
