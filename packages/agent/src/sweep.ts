// End-of-turn process sweep (D39 rule 4). Only inside the agent container, where the service runs under `--init`: at the end
// of every turn, every process other than init, the service itself and the CLIs of still-running turns (with their
// descendants) is killed. A `setsid`, `nohup` or double-forked process is reparented to init, so it is not a descendant of
// any CLI and is caught. The same sweep runs before a `vault get` returns its secret (with V).
import { readdirSync, readFileSync } from "node:fs";

export interface Proc { readonly pid: number; readonly ppid: number }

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
      out.push({ pid: Number(name), ppid: Number(rest[1]) });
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
