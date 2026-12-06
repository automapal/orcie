// End-of-turn process sweep (D39 rule 4). Only inside the agent container, where the service runs under `--init`: at the end
// of every turn, every process other than init, the service itself and the CLIs of still-running turns (with their
// descendants) is killed. A `setsid`, `nohup` or double-forked process is reparented to init, so it is not a descendant of
// any CLI and is caught.
//
// D69, at vault_get (before the secret goes to the CLI): everything in the container is killed except init, the service and its
// ancestors, the turn's CLI and exactly the processes it was started with (its MCP servers, the browser relay; recorded before
// any tool of the turn ran), each by pid and start time. A process started from Bash is the CLI's descendant, so here the rule
// is exact pids, not a tree. If anything is still alive after the kill, the get is refused.
import { readdirSync, readFileSync } from "node:fs";

export interface Proc { readonly pid: number; readonly ppid: number; readonly start?: number; readonly state?: string }
/** One process exactly: its pid and its start time (clock ticks since boot), so a reused pid is a different process. */
export interface ProcId { readonly pid: number; readonly start: number }

/** The processes to kill: everything except init (pid 1), `self`, the ancestors of `self`, and `keep` with all its descendants. */
export function pidsToKill(procs: readonly Proc[], self: number, keep: readonly number[]): number[] {
  const parent = new Map(procs.map((p) => [p.pid, p.ppid]));
  const spared = new Set<number>([1, self]);
  for (let p = parent.get(self); p !== undefined && p > 0 && !spared.has(p); p = parent.get(p)) spared.add(p);
  const keepSet = new Set(keep);
  const isKept = (pid: number) => {
    const seen = new Set<number>();
    for (let p: number | undefined = pid; p !== undefined && p > 0 && !seen.has(p); p = parent.get(p)) {
      if (keepSet.has(p)) return true;
      seen.add(p);
    }
    return false;
  };
  return procs.map((p) => p.pid).filter((pid) => !spared.has(pid) && !isKept(pid)).sort((a, b) => a - b);
}

/** Reads (pid, ppid) for every process from /proc. The parent pid is the field after the parenthesised command name. */
export function listProcs(proc = "/proc"): Proc[] {
  const out: Proc[] = [];
  for (const name of readdirSync(proc)) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`${proc}/${name}/stat`, "utf8");
      const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      out.push({ pid: Number(name), ppid: Number(rest[1]), start: Number(rest[19]), state: rest[0] });
    } catch { /* it exited while we looked */ }
  }
  return out;
}

/** True only inside the agent container: pid 1 is Docker's init (tini), so a sweep cannot hit a developer's own processes. */
export function underDockerInit(proc = "/proc"): boolean {
  try { return /^(docker-init|tini)$/.test(readFileSync(`${proc}/1/comm`, "utf8").trim()); } catch { return false; }
}

/** Kills what `pidsToKill` names, with SIGKILL, and returns how many it signalled. */
export function sweep(keep: readonly number[]): number {
  let n = 0;
  for (const pid of pidsToKill(listProcs(), process.pid, keep)) {
    try { process.kill(pid, "SIGKILL"); n++; } catch { /* already gone or not ours */ }
  }
  return n;
}

/** The descendants of `root` now, by pid and start time, `root` itself not included. */
export function descendants(procs: readonly Proc[], root: number): ProcId[] {
  const kids = new Map<number, Proc[]>();
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  const out: ProcId[] = []; const seen = new Set<number>([root]);
  const todo = [...(kids.get(root) ?? [])];
  while (todo.length) {
    const p = todo.shift()!;
    if (seen.has(p.pid)) continue;
    seen.add(p.pid);
    if (p.start !== undefined) out.push({ pid: p.pid, start: p.start });
    todo.push(...(kids.get(p.pid) ?? []));
  }
  return out;
}

/** D69: everything except init, `self`, the ancestors of `self`, and exactly the `keep` processes (pid and start time). */
export function pidsToKillExact(procs: readonly Proc[], self: number, keep: readonly ProcId[]): number[] {
  const parent = new Map(procs.map((p) => [p.pid, p.ppid]));
  const spared = new Set<number>([1, self]);
  for (let p = parent.get(self); p !== undefined && p > 0 && !spared.has(p); p = parent.get(p)) spared.add(p);
  const kept = (p: Proc) => keep.some((k) => k.pid === p.pid && k.start === p.start);
  return procs.filter((p) => !spared.has(p.pid) && !kept(p) && p.state !== "Z" && p.state !== "X").map((p) => p.pid).sort((a, b) => a - b);
}

/**
 * D69: kills everything `pidsToKillExact` names with SIGKILL, again until nothing it names is left (a process forked meanwhile
 * is caught on the next round; a zombie counts as gone, it runs nothing). True only when nothing is left within `waitMs`.
 */
export async function killAllBut(keep: readonly ProcId[], d: { list?: () => Proc[]; kill?: (pid: number) => void; self?: number; waitMs?: number } = {}): Promise<boolean> {
  const list = d.list ?? (() => listProcs()), kill = d.kill ?? ((pid: number) => process.kill(pid, "SIGKILL")), self = d.self ?? process.pid;
  const until = Date.now() + (d.waitMs ?? 3000);
  for (;;) {
    const left = pidsToKillExact(list(), self, keep);
    if (left.length === 0) return true;
    if (Date.now() > until) return false;
    for (const pid of left) { try { kill(pid); } catch { /* gone, or not ours: seen on the next round */ } }
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** D69, inside the container only (main.ts): the CLI and its descendants now, and the kill at a vault_get. */
export const containerVaultKill = {
  snapshot(cliPid: number): ProcId[] {
    const procs = listProcs(); const me = procs.find((p) => p.pid === cliPid);
    return me?.start !== undefined ? [{ pid: cliPid, start: me.start }, ...descendants(procs, cliPid)] : [];
  },
  kill: (keep: ProcId[]) => killAllBut(keep),
};
