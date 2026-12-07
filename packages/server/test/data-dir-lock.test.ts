import { mkdtempSync, writeFileSync, existsSync, utimesSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acquireDataDirLock, DataDirLockedError, lockPath } from "../src/adapters/data-dir-lock.js";

const dir = () => mkdtempSync(join(tmpdir(), "orcie-lock-"));

describe("data directory lock (D87)", () => {
  it("a second server on the same directory refuses and names the first", () => {
    const d = dir();
    acquireDataDirLock(d, { pid: 111, alive: () => true });
    expect(() => acquireDataDirLock(d, { pid: 222, alive: () => true })).toThrow(DataDirLockedError);
    try { acquireDataDirLock(d, { pid: 222, alive: () => true }); } catch (e) { expect((e as Error).message).toContain("pid 111"); }
  });
  it("a lock left by a dead pid is taken over", () => {
    const d = dir();
    writeFileSync(lockPath(d), "999999\n");
    const l = acquireDataDirLock(d, { pid: 222, alive: () => false });
    expect(readFileSync(lockPath(d), "utf8").trim()).toBe("222");
    l.release();
  });
  it("a garbled lock file is taken over", () => {
    const d = dir();
    writeFileSync(lockPath(d), "");
    acquireDataDirLock(d, { pid: 222, alive: () => true });
    expect(readFileSync(lockPath(d), "utf8").trim()).toBe("222");
  });
  it("a clean stop releases it, and only its own", () => {
    const d = dir();
    const l = acquireDataDirLock(d, { pid: 111, alive: () => true });
    l.release();
    expect(existsSync(lockPath(d))).toBe(false);
    const a = acquireDataDirLock(d, { pid: 111, alive: () => true });
    writeFileSync(lockPath(d), "333\n"); // someone else took over; releasing must not delete theirs
    a.release();
    expect(existsSync(lockPath(d))).toBe(true);
  });
  it("different directories do not conflict", () => {
    acquireDataDirLock(dir(), { pid: 1, alive: () => true });
    expect(() => acquireDataDirLock(dir(), { pid: 2, alive: () => true })).not.toThrow();
  });
  it("real processes: the live pid blocks, a dead one does not", () => {
    const d = dir();
    acquireDataDirLock(d); // this process
    expect(() => acquireDataDirLock(d, { pid: process.pid + 1 })).toThrow(DataDirLockedError);
    writeFileSync(lockPath(d), "2147483646\n");
    expect(() => acquireDataDirLock(d, { pid: process.pid + 1 })).not.toThrow();
  });
});

describe("data directory lock: reused pids and takeover races (QA, 2026-12-07)", () => {
  it("a lock from before boot is taken over even if its pid is alive now", () => {
    const d = dir();
    writeFileSync(lockPath(d), "777\n");
    const old = new Date(Date.now() - 3 * 86_400_000);
    utimesSync(lockPath(d), old, old);
    acquireDataDirLock(d, { pid: 222, alive: () => true, bootMs: Date.now() - 86_400_000 });
    expect(readFileSync(lockPath(d), "utf8").trim()).toBe("222");
  });
  it("a lock from after boot with a live pid still blocks", () => {
    const d = dir();
    writeFileSync(lockPath(d), "777\n");
    expect(() => acquireDataDirLock(d, { pid: 222, alive: () => true, bootMs: Date.now() - 86_400_000 })).toThrow(DataDirLockedError);
  });
  it("two starters on one stale lock: the second does not delete the first's new lock", () => {
    const d = dir();
    writeFileSync(lockPath(d), "999\n"); // dead owner
    const alive = (p: number) => p === 111;
    let a: { release(): void } | undefined;
    // B has read the stale lock; before B takes it over, A runs a whole start and takes the lock.
    expect(() => acquireDataDirLock(d, { pid: 222, alive, betweenReadAndTakeover: () => { a = acquireDataDirLock(d, { pid: 111, alive }); } })).toThrow(DataDirLockedError);
    expect(a).toBeDefined();
    expect(readFileSync(lockPath(d), "utf8").trim()).toBe("111");
  });
});

describe("data directory lock: written whole, then linked into place", () => {
  it("leaves no temporary files behind", () => {
    const d = dir();
    acquireDataDirLock(d, { pid: 111, alive: () => true }).release();
    expect(readdirSync(d)).toEqual([]);
  });
  it("a start that loses the link race leaves no temporary files", () => {
    const d = dir();
    acquireDataDirLock(d, { pid: 111, alive: () => true });
    expect(() => acquireDataDirLock(d, { pid: 222, alive: () => true })).toThrow(DataDirLockedError);
    expect(readdirSync(d)).toEqual(["server.lock"]);
  });
});
