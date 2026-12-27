// A temp folder that goes away when the test that made it ends (lead #428). [automapal-orcie-be-4]
// Tests made mkdtemp folders inline (`openSqlitePeople(mkdtempSync(...))`) with nothing to remove them, and ~1100 orcie-* folders
// filled /tmp. Call it inside a test (it, or a helper an it calls); tools/test-tmp-guard.mjs names any folder still left after a file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

/** mkdtemp under the temp dir, removed (recursively, best effort: a handle still open on Windows) when the current test ends. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // The guard removes the test file's whole temp folder afterwards.
    }
  });
  return dir;
}
