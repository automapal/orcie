// Windows audit N5: the atomic write's rename. On POSIX renaming over a file always works. On Windows it fails with EPERM,
// EBUSY or EACCES while something holds the target open (a virus scanner, an editor, a reader), usually for a few ms. One
// helper for every temp-file-then-rename write, in the server and here (the server's unauth-budget.json is written by
// InstanceLimits); the server takes it from adapters/platform.ts.
import { renameSync } from "node:fs";

const RETRY = new Set(["EPERM", "EBUSY", "EACCES"]);
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * renameSync(from, to), retried on win32 up to 5 tries over about 250 ms when the target is held open; then the last error
 * is thrown. Other errors, and any error on macOS or Linux, are thrown at once.
 */
export function renameWithRetry(from: string, to: string, o: { os?: string; rename?: (a: string, b: string) => void; sleep?: (ms: number) => void } = {}): void {
  const os = o.os ?? process.platform, rename = o.rename ?? renameSync, sleep = o.sleep ?? pause;
  for (let i = 1; ; i++) {
    try { rename(from, to); return; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (os !== "win32" || !code || !RETRY.has(code) || i >= 5) throw e;
      sleep(25 * i); // 25 + 50 + 75 + 100 ms
    }
  }
}
