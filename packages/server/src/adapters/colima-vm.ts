// D75/D79: Orcie's own Colima profile ("orcie"), the VM all agents share on a Mac when setup started Colima. The server reads and
// resizes that profile only, never Colima's "default" or anyone else's. The commands are resolved once from Homebrew's folders
// (not the PATH) and run with execFile and fixed arguments, never a shell string on this machine.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { VmOther, VmRuntime, VmSize } from "@orcie/contract";

export const COLIMA_PROFILE = "orcie";
/** Colima names a profile's Docker context `colima-<profile>`. */
export const COLIMA_CONTEXT = `colima-${COLIMA_PROFILE}`;
const BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"] as const;
const GiB = 1024 ** 3;

/** `env` is added to the server's own environment for that one command (only LIMA_HOME today). */
export type Exec = (bin: string, args: readonly string[], timeoutMs: number, env?: Readonly<Record<string, string>>) => Promise<{ code: number; stdout: string }>;

export interface VmReading {
  readonly size: VmSize;
  /** Undefined when the VM didn't say. */
  readonly memUsedGiB?: number;
  readonly diskUsedGiB?: number;
}

export interface VmEngine {
  /** Which engine Docker uses now: "colima" only when it is Orcie's own profile. */
  runtime(): Promise<VmRuntime>;
  /** The profile's size and use; undefined when it can't be read. */
  read(): Promise<VmReading | undefined>;
  /** Stops and starts the profile at `size`. Only the "orcie" profile, never another. */
  resize(size: VmSize): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Names of the containers running in Docker now. */
  containers(): Promise<readonly string[]>;
  /** #641: the other Lima/Colima VMs running on this Mac (never Orcie's own); empty when limactl isn't there. Read only. */
  others(): Promise<readonly VmOther[]>;
}

/** Colima's Lima instances live here (LIMA_HOME), not in Lima's default ~/.lima. */
export const COLIMA_LIMA_HOME = join(".colima", "_lima");
/** Lima's own instance name for Orcie's profile. */
const OWN_INSTANCE = `colima-${COLIMA_PROFILE}`;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** #641: the command that stops a Lima instance: Colima's default profile is `colima`, profile p is `colima-p`, others are plain Lima. */
export function stopCommand(instance: string): string {
  if (instance === "colima") return "colima stop";
  if (instance.startsWith("colima-")) return `colima stop ${instance.slice("colima-".length)}`;
  return `limactl stop ${instance}`;
}

/**
 * #641: the running instances in `limactl list --json` output (one JSON object per line), without Orcie's own. A name that isn't
 * a plain instance name is skipped, so nothing odd ends up in a command shown to the owner.
 */
export function parseLimaList(stdout: string): VmOther[] {
  const out: VmOther[] = [];
  for (const line of stdout.split("\n")) {
    let p: { name?: unknown; status?: unknown; cpus?: unknown; memory?: unknown };
    try { p = JSON.parse(line) as typeof p; } catch { continue; }
    if (!p || typeof p.name !== "string" || !SAFE_NAME.test(p.name) || p.name === OWN_INSTANCE || p.status !== "Running") continue;
    if (typeof p.memory !== "number" || !Number.isFinite(p.memory) || p.memory <= 0) continue;
    out.push({ name: p.name, memGiB: Math.round(p.memory / GiB * 10) / 10, ...(typeof p.cpus === "number" && Number.isFinite(p.cpus) ? { cpus: p.cpus } : {}), stop: stopCommand(p.name) });
  }
  return out;
}

const realExec: Exec = (bin, args, timeoutMs, env) => new Promise((res) => {
  execFile(bin, [...args], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) }, (err, stdout) => {
    const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
    res({ code, stdout: String(stdout) });
  });
});

export interface ColimaVmOptions {
  readonly platform?: string;
  readonly exec?: Exec;
  readonly exists?: (p: string) => boolean;
  /** How long a stop or a start may take before the resize counts as failed. */
  readonly restartMs?: number;
  /** The owner's home folder, for Colima's LIMA_HOME. */
  readonly home?: string;
}

const kib = (text: string, key: string): number | undefined => {
  const m = text.match(new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, "m"));
  return m ? Number(m[1]) : undefined;
};
const round1 = (n: number) => Math.round(n * 10) / 10;

export function openColimaVm(o: ColimaVmOptions = {}): VmEngine {
  const platform = o.platform ?? process.platform;
  const exec = o.exec ?? realExec;
  const exists = o.exists ?? existsSync;
  const restartMs = o.restartMs ?? 10 * 60_000;
  const colima = BIN_DIRS.map((d) => join(d, "colima")).find((p) => exists(p));
  const docker = BIN_DIRS.map((d) => join(d, "docker")).find((p) => exists(p)) ?? "docker";
  const limactl = BIN_DIRS.map((d) => join(d, "limactl")).find((p) => exists(p));
  const home = o.home ?? homedir();

  const profile = async (): Promise<{ status?: string; cpus?: number; memory?: number; disk?: number } | undefined> => {
    if (!colima) return undefined;
    const r = await exec(colima, ["list", "--json"], 15_000);
    if (r.code !== 0) return undefined;
    for (const line of r.stdout.split("\n")) {
      try {
        const p = JSON.parse(line) as { name?: unknown; status?: unknown; cpus?: unknown; memory?: unknown; disk?: unknown };
        if (p.name !== COLIMA_PROFILE) continue;
        const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
        return { ...(typeof p.status === "string" ? { status: p.status } : {}), ...pick("cpus", num(p.cpus)), ...pick("memory", num(p.memory)), ...pick("disk", num(p.disk)) };
      } catch { /* not a profile line */ }
    }
    return undefined;
  };

  return {
    async runtime() {
      if (platform === "linux") return "linux";
      if (platform !== "darwin" || !colima) return "docker-desktop";
      const ctx = await exec(docker, ["context", "show"], 10_000);
      if (ctx.code !== 0 || ctx.stdout.trim() !== COLIMA_CONTEXT) return "docker-desktop";
      return (await profile()) ? "colima" : "docker-desktop";
    },
    async read() {
      const p = await profile();
      if (!p || p.cpus === undefined || p.memory === undefined || p.disk === undefined) return undefined;
      const size: VmSize = { cpus: p.cpus, memGiB: Math.round(p.memory / GiB), diskGiB: Math.round(p.disk / GiB) };
      let memUsedGiB: number | undefined, diskUsedGiB: number | undefined;
      if (colima && p.status === "Running") {
        const mem = await exec(colima, ["ssh", "--profile", COLIMA_PROFILE, "--", "cat", "/proc/meminfo"], 15_000);
        const total = kib(mem.stdout, "MemTotal"), avail = kib(mem.stdout, "MemAvailable");
        if (mem.code === 0 && total !== undefined && avail !== undefined) memUsedGiB = round1((total - avail) / (1024 * 1024));
        const df = await exec(colima, ["ssh", "--profile", COLIMA_PROFILE, "--", "df", "-Pk", "/var/lib/docker"], 15_000);
        const row = df.stdout.trim().split("\n")[1]?.trim().split(/\s+/);
        if (df.code === 0 && row && /^\d+$/.test(row[2] ?? "")) diskUsedGiB = round1(Number(row[2]) / (1024 * 1024));
      }
      return { size, ...pick("memUsedGiB", memUsedGiB), ...pick("diskUsedGiB", diskUsedGiB) };
    },
    async resize(size) {
      if (!colima) return { ok: false, reason: "Colima isn't installed" };
      const stop = await exec(colima, ["stop", COLIMA_PROFILE], restartMs);
      if (stop.code !== 0) return { ok: false, reason: "Orcie's engine didn't stop" };
      const start = await exec(colima, ["start", COLIMA_PROFILE, "--cpu", String(size.cpus), "--memory", String(size.memGiB), "--disk", String(size.diskGiB)], restartMs);
      if (start.code !== 0) return { ok: false, reason: "Orcie's engine didn't start again at the new size" };
      return { ok: true };
    },
    async containers() {
      const r = await exec(docker, ["ps", "--format", "{{.Names}}"], 15_000);
      return r.code === 0 ? r.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : [];
    },
    async others() {
      if (platform !== "darwin" || !limactl) return [];
      // Plain Lima (~/.lima) and Colima's own LIMA_HOME: Colima's profiles only show in the second.
      const lists = await Promise.all([exec(limactl, ["list", "--json"], 15_000), exec(limactl, ["list", "--json"], 15_000, { LIMA_HOME: join(home, COLIMA_LIMA_HOME) })]);
      const seen = new Map<string, VmOther>();
      for (const r of lists) if (r.code === 0) for (const v of parseLimaList(r.stdout)) if (!seen.has(v.name)) seen.set(v.name, v);
      return [...seen.values()];
    },
  };
}

function pick<K extends string, V>(k: K, v: V | undefined): { [P in K]?: V } {
  return (v === undefined ? {} : { [k]: v }) as { [P in K]?: V };
}
