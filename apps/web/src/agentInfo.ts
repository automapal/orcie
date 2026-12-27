// Role and resources of an agent, from the typed AgentView fields. Values are still checked,
// so an odd server value never breaks the page or makes an agent look like HR. Only the server's
// role field decides that, never a name.
import { diskAlmostFull, type AgentResources, type AgentView } from "./contract";
import { t } from "./i18n";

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
  // The disk limit (GAPS): optional, shown only when the server sends sane sizes.
  const gb = (v: unknown, min: number) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= 100_000 ? v : undefined);
  const diskGb = gb((r as { diskGb?: unknown }).diskGb, 1);
  const diskUsedGb = diskGb !== undefined ? gb((r as { diskUsedGb?: unknown }).diskUsedGb, 0) : undefined;
  const browserDiskGb = gb((r as { browserDiskGb?: unknown }).browserDiskGb, 1);
  return { cpus, memoryMb, ...(diskGb !== undefined ? { diskGb } : {}), ...(diskUsedGb !== undefined ? { diskUsedGb } : {}), ...(browserDiskGb !== undefined ? { browserDiskGb } : {}) };
}

/** "3.2 of 20 GB disk used" ("…, almost full" at #194's DISK_ALMOST_FULL), or "20 GB disk" while the use isn't known; undefined without a disk limit. */
export function formatDisk(r: Resources): string | undefined {
  if (r.diskGb === undefined) return undefined;
  if (diskAlmostFull(r)) return t("resLine.diskAlmostFull", { used: Number(r.diskUsedGb!.toFixed(1)), gb: r.diskGb });
  return r.diskUsedGb !== undefined ? t("resLine.diskUsed", { used: Number(r.diskUsedGb.toFixed(1)), gb: r.diskGb }) : t("resLine.disk", { gb: r.diskGb });
}

export function formatResources(r: Resources): string {
  const cpu = t("resLine.cpus", { count: r.cpus });
  const memory = t("resLine.memory", { size: r.memoryMb >= 1024 ? `${Number((r.memoryMb / 1024).toFixed(1))} GB` : `${r.memoryMb} MB` });
  const disk = formatDisk(r);
  return disk ? t("resLine.lineDisk", { cpu, memory, disk }) : t("resLine.line", { cpu, memory });
}
