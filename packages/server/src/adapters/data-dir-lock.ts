import { closeSync, linkSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { renameWithRetry } from "./platform.js";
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

/** Errors meaning this file system has no hard links (FAT/exFAT USB disks, some network shares: Windows audit N6). */
const NO_LINKS = new Set(["ENOSYS", "EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EINVAL"]);
const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
/** How long an empty lock counts as "being written" on a file system without hard links. */
const WRITING_MS = 1000;

export interface LockOpts {
  pid?: number; alive?: (pid: number) => boolean; bootMs?: number; betweenReadAndTakeover?: () => void;
  /** Tests: the hard-link call (to stand in for a file system without them) and the pause. */
  link?: (from: string, to: string) => void; sleep?: (ms: number) => void; now?: () => number;
}

export function acquireDataDirLock(dataDir: string, opts: LockOpts = {}): DataDirLock {
  const pid = opts.pid ?? process.pid;
  const alive = opts.alive ?? pidAlive;
  const link = opts.link ?? linkSync, sleep = opts.sleep ?? pause, now = opts.now ?? Date.now;
  const path = lockPath(dataDir);
  let noLinks = false;
  /** Puts `content` at `path` only if nothing is there (EEXIST otherwise): by hard link from `src`, or, without links, by `wx`. */
  const place = (src: string, content: string) => {
    if (!noLinks) {
      try { link(src, path); return; } catch (e) { const c = (e as NodeJS.ErrnoException).code; if (!c || !NO_LINKS.has(c)) throw e; noLinks = true; }
    }
    // N6 fallback: create with wx and write. For a moment the lock exists empty; other starters treat a fresh empty lock as
    // being written (below) instead of stale.
    const fd = openSync(path, "wx", 0o600);
    try { writeSync(fd, content); } finally { closeSync(fd); }
  };
  let waited = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    // Write the pid to a private file and link it into place: the lock never exists without a pid in it, and link fails
    // (EEXIST) if a lock is already there. Creating it empty with wx and writing after would leave a moment a second
    // starter reads as stale.
    const tmp = `${path}.new.${pid}.${Math.random().toString(36).slice(2)}`;
    try {
      const fd = openSync(tmp, "wx", 0o600);
      try { writeSync(fd, `${pid}\n`); } finally { closeSync(fd); }
      place(tmp, `${pid}\n`);
      rmSync(tmp, { force: true });
      return { release: () => { try { if (Number(readFileSync(path, "utf8").trim()) === pid) rmSync(path, { force: true }); } catch { /* already gone */ } } };
    } catch (e) {
      rmSync(tmp, { force: true });
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    let other = NaN; let mtime = 0;
    let text = "";
    try { text = readFileSync(path, "utf8").trim(); other = Number(text); mtime = statSync(path).mtimeMs; } catch { continue; } // vanished between the calls: try again
    // Without hard links a starter's lock is empty until it has written its pid: wait for it (up to a second) before calling it
    // stale. Not only once our own link failed for want of links: with a lock already there, link reports EEXIST before it says
    // the disk has none (QA on efad669a), so we can't know. With links a lock is never empty, so this costs nothing there.
    if (text === "" && now() - mtime < WRITING_MS && waited < WRITING_MS) { sleep(100); waited += 100; attempt--; continue; }
    // A lock written before this machine booted cannot belong to a running server, whatever now holds its pid (pids are reused).
    const bootMs = opts.bootMs ?? Date.now() - uptime() * 1000;
    const live = Number.isInteger(other) && other > 0 && other !== pid && mtime >= bootMs && alive(other);
    if (live) throw new DataDirLockedError(other, dataDir);
    opts.betweenReadAndTakeover?.();
    // Take the stale file away by renaming it to a name of our own, then look at what we got. A plain delete here could remove a
    // lock another starter created a moment ago, leaving two servers. If it is not the stale one, put it back (link fails if
    // someone has made a new lock since) and start over: the next read finds its owner alive.
    const mine = `${path}.stale.${pid}.${Math.random().toString(36).slice(2)}`;
    try { renameWithRetry(path, mine); } catch { continue; }
    let got = "";
    try { got = readFileSync(mine, "utf8").trim(); } catch { /* unreadable: treat as stale */ }
    // Without links, an empty file may be a starter's lock caught before its pid was written (it writes through its open handle): look again.
    if (got === "") { sleep(100); try { got = readFileSync(mine, "utf8").trim(); } catch { /* treat as stale */ } }
    if (got === String(other) || got === "") { rmSync(mine, { force: true }); continue; }
    try { place(mine, `${got}\n`); } catch { /* a newer lock exists: it wins */ }
    rmSync(mine, { force: true });
  }
  throw new Error(`could not take the lock on ${dataDir}`);
}
