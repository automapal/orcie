// Windows audit N5: the atomic write's rename is retried on win32 while the target is held open, and nowhere else.
import { describe, it, expect, onTestFinished } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renameWithRetry } from "../src/rename.js";

const err = (code: string) => Object.assign(new Error(code), { code });
function flaky(fails: string[]) {
  const calls: string[] = [];
  return { calls, rename: (a: string, b: string) => { calls.push(`${a}>${b}`); const c = fails.shift(); if (c) throw err(c); } };
}

describe("renameWithRetry (N5)", () => {
  it("renames a real file", () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-rename-"));
    onTestFinished(() => rmSync(d, { recursive: true, force: true })); // lead #430 [automapal-orcie-be-4]
    writeFileSync(join(d, "a.tmp"), "new"); writeFileSync(join(d, "a"), "old");
    renameWithRetry(join(d, "a.tmp"), join(d, "a"));
    expect(readFileSync(join(d, "a"), "utf8")).toBe("new");
  });
  it("Windows: retries EPERM, EBUSY and EACCES with growing pauses, then succeeds", () => {
    const f = flaky(["EPERM", "EBUSY", "EACCES"]); const slept: number[] = [];
    renameWithRetry("t", "f", { os: "win32", rename: f.rename, sleep: (ms) => slept.push(ms) });
    expect(f.calls).toHaveLength(4);
    expect(slept).toEqual([25, 50, 75]);
  });
  it("Windows: gives up after 5 tries (about 250 ms) and throws the last error", () => {
    const f = flaky(["EBUSY", "EBUSY", "EBUSY", "EBUSY", "EPERM", "EPERM"]); const slept: number[] = [];
    expect(() => renameWithRetry("t", "f", { os: "win32", rename: f.rename, sleep: (ms) => slept.push(ms) })).toThrow("EPERM");
    expect(f.calls).toHaveLength(5);
    expect(slept.reduce((a, b) => a + b, 0)).toBe(250);
  });
  it("throws at once for another error, and for any error on macOS or Linux", () => {
    const a = flaky(["ENOENT"]);
    expect(() => renameWithRetry("t", "f", { os: "win32", rename: a.rename, sleep: () => undefined })).toThrow("ENOENT");
    expect(a.calls).toHaveLength(1);
    const b = flaky(["EBUSY"]);
    expect(() => renameWithRetry("t", "f", { os: "linux", rename: b.rename, sleep: () => undefined })).toThrow("EBUSY");
    expect(b.calls).toHaveLength(1);
  });
  it("the real pause waits", () => {
    const f = flaky(["EBUSY"]); const t = Date.now();
    renameWithRetry("t", "f", { os: "win32", rename: f.rename });
    expect(Date.now() - t).toBeGreaterThanOrEqual(20);
  });
});
