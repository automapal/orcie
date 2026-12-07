import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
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

export function acquireDataDirLock(dataDir: string, opts: { pid?: number; alive?: (pid: number) => boolean } = {}): DataDirLock {
  const pid = opts.pid ?? process.pid;
  const alive = opts.alive ?? pidAlive;
  const path = lockPath(dataDir);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      try { writeSync(fd, `${pid}\n`); } finally { closeSync(fd); }
      return { release: () => { try { if (Number(readFileSync(path, "utf8").trim()) === pid) rmSync(path, { force: true }); } catch { /* already gone */ } } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    let other = NaN;
    try { other = Number(readFileSync(path, "utf8").trim()); } catch { continue; } // vanished between the two calls: try again
    if (Number.isInteger(other) && other > 0 && other !== pid && alive(other)) throw new DataDirLockedError(other, dataDir);
    rmSync(path, { force: true }); // dead owner, our own stale pid, or an empty or garbled file
  }
  throw new Error(`could not take the lock on ${dataDir}`);
}
