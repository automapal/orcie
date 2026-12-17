// D75: reading the server's answers about the Docker VM. Every field is checked; anything unexpected is dropped, never shown.
import type { VmAlsoStops, VmDetail, VmResizeAccepted, VmSize, VmStatus, VmWarning } from "./contract";
import { t } from "./i18n";

const RUNTIMES = ["colima", "docker-desktop", "linux"] as const;
const STATES = ["ok", "restarting", "failed"] as const;
const WARNINGS: readonly VmWarning[] = ["low_disk", "mem_near_vm", "overcommit"];

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e7 ? v : undefined);
const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | undefined => (all as readonly unknown[]).includes(v) ? v as T : undefined;
const text = (v: unknown, max = 300): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.slice(0, max) : undefined);

function size(v: unknown): VmSize | undefined {
  const o = obj(v); if (!o) return undefined;
  const cpus = num(o.cpus), memGiB = num(o.memGiB), diskGiB = num(o.diskGiB);
  return cpus === undefined || memGiB === undefined || diskGiB === undefined ? undefined : { cpus, memGiB, diskGiB };
}

export function normalizeAlsoStops(v: unknown): VmAlsoStops[] {
  if (!Array.isArray(v)) return [];
  const out: VmAlsoStops[] = [];
  for (const x of v.slice(0, 100)) {
    const o = obj(x); const kind = oneOf(o?.kind, ["orcie-stack", "container"] as const); const name = text(o?.name, 128);
    if (!kind || !name) continue;
    const count = num(o?.count);
    out.push({ kind, name, ...(count !== undefined ? { count: Math.floor(count) } : {}) });
  }
  return out;
}

function detail(v: unknown): VmDetail | undefined {
  const o = obj(v); if (!o) return undefined;
  const host = obj(o.host), vmO = obj(o.vm), ceil = obj(o.agentsCeiling);
  const vm = size(o.vm), defaults = size(o.defaults), recommendedMax = size(o.recommendedMax);
  const hostCpus = num(host?.cpus), hostMem = num(host?.memGiB), memUsed = num(vmO?.memUsedGiB), diskUsed = num(vmO?.diskUsedGiB);
  const ceilCpus = num(ceil?.cpus), ceilMem = num(ceil?.memGiB);
  if (!vm || !defaults || !recommendedMax || hostCpus === undefined || hostMem === undefined || memUsed === undefined || diskUsed === undefined
    || ceilCpus === undefined || ceilMem === undefined) return undefined;
  return { host: { cpus: hostCpus, memGiB: hostMem }, vm: { ...vm, memUsedGiB: memUsed, diskUsedGiB: diskUsed }, defaults, recommendedMax,
    agentsCeiling: { cpus: ceilCpus, memGiB: ceilMem }, alsoStops: normalizeAlsoStops(o.alsoStops) };
}

export function normalizeVmStatus(v: unknown): VmStatus | undefined {
  const o = obj(v); if (!o) return undefined;
  const runtime = oneOf(o.runtime, RUNTIMES), state = oneOf(o.state, STATES), diskFreeGiB = num(o.diskFreeGiB);
  if (!runtime || !state || diskFreeGiB === undefined) return undefined;
  const warnings = Array.isArray(o.warnings) ? WARNINGS.filter((w) => (o.warnings as unknown[]).includes(w)) : [];
  const reason = state === "failed" ? text(o.reason) : undefined;
  const d = detail(o.detail);
  return { runtime, state, warnings, diskFreeGiB, ...(reason ? { reason } : {}), ...(d ? { detail: d } : {}) };
}

export function normalizeVmAccepted(v: unknown): VmResizeAccepted {
  const o = obj(v);
  return { restartAt: text(o?.restartAt, 40) ?? "", alsoStops: normalizeAlsoStops(o?.alsoStops) };
}

/** One line per thing a resize also stops, e.g. "Orcie stack acceptance (3 containers)". */
export function alsoStopsText(s: VmAlsoStops): string {
  if (s.kind === "container") return t("settings.vm.stops.container", { name: s.name });
  return s.count !== undefined ? t("settings.vm.stops.stackCount", { name: s.name, count: s.count }) : t("settings.vm.stops.stack", { name: s.name });
}
