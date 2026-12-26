// A temp folder that goes away when the test (or, made at file level, the test file) that made it ends (lead #428).
// Same as packages/server/test-support/temp-dir.ts; tools/test-tmp-guard.mjs names any folder still left. [automapal-orcie-be]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, onTestFinished } from "vitest";

/** mkdtemp under the temp dir, removed (recursively, best effort) when the current test ends, or after the file at file level. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const rm = () => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // The guard removes the test file's whole temp folder afterwards.
    }
  };
  try {
    onTestFinished(rm);
  } catch {
    afterAll(rm);
  }
  return dir;
}
