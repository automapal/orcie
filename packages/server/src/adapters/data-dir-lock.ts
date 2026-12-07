import { closeSync, linkSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";

/**
 * One server per data directory (D87). Two servers on one directory would both read the same delivery cursor and both answer
 * the same message. The lock is a file made with `wx` (it fails if it exists) holding the owner's pid. A lock whose pid is
 * dead is taken over; a live one makes the second server refuse to start.
 */
export class DataDirLockedError extends Error {
  constructor(readonly pid: number, readonly dataDir: string) {
    super(`another Orcie server (pid ${pid}) is already using ${dataDir}. Stop it first (orcie down), or point this one at its own data directory.`);
  }
}

export interface DataDirLock { release(): void }

export const lockPath = (dataDir: string) => join(dataDir, "server.lock");

const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};

export function acquireDataDirLock(dataDir: string, opts: { pid?: number; alive?: (pid: number) => boolean; bootMs?: number; betweenReadAndTakeover?: () => void } = {}): DataDirLock {
  const pid = opts.pid ?? process.pid;
  const alive = opts.alive ?? pidAlive;
  const path = lockPath(dataDir);
  for (let attempt = 0; attempt < 3; attempt++) {
    // Write the pid to a private file and link it into place: the lock never exists without a pid in it, and link fails
    // (EEXIST) if a lock is already there. Creating it empty with wx and writing after would leave a moment a second
    // starter reads as stale.
    const tmp = `${path}.new.${pid}.${Math.random().toString(36).slice(2)}`;
    try {
      const fd = openSync(tmp, "wx", 0o600);
      try { writeSync(fd, `${pid}\n`); } finally { closeSync(fd); }
      linkSync(tmp, path);
      rmSync(tmp, { force: true });
      return { release: () => { try { if (Number(readFileSync(path, "utf8").trim()) === pid) rmSync(path, { force: true }); } catch { /* already gone */ } } };
    } catch (e) {
      rmSync(tmp, { force: true });
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    let other = NaN; let mtime = 0;
    try { other = Number(readFileSync(path, "utf8").trim()); mtime = statSync(path).mtimeMs; } catch { continue; } // vanished between the calls: try again
    // A lock written before this machine booted cannot belong to a running server, whatever now holds its pid (pids are reused).
    const bootMs = opts.bootMs ?? Date.now() - uptime() * 1000;
    const live = Number.isInteger(other) && other > 0 && other !== pid && mtime >= bootMs && alive(other);
    if (live) throw new DataDirLockedError(other, dataDir);
    opts.betweenReadAndTakeover?.();
    // Take the stale file away by renaming it to a name of our own, then look at what we got. A plain delete here could remove a
    // lock another starter created a moment ago, leaving two servers. If it is not the stale one, put it back (link fails if
    // someone has made a new lock since) and start over: the next read finds its owner alive.
    const mine = `${path}.stale.${pid}.${Math.random().toString(36).slice(2)}`;
    try { renameSync(path, mine); } catch { continue; }
    let got = "";
    try { got = readFileSync(mine, "utf8").trim(); } catch { /* unreadable: treat as stale */ }
    if (got === String(other) || got === "") { rmSync(mine, { force: true }); continue; }
    try { linkSync(mine, path); } catch { /* a newer lock exists: it wins */ }
    rmSync(mine, { force: true });
  }
  throw new Error(`could not take the lock on ${dataDir}`);
}
