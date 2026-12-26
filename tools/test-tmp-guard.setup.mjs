// vitest setupFiles entry for tools/test-tmp-guard.mjs (lead #428). [automapal-orcie-be-4]
// Runs before each test file: the file's temp folders go to a folder of its own, and after the file the orcie-* ones it left are
// named (or fail the file with ORCIE_TMP_GUARD=strict) and the folder is removed. Vitest runs afterAll hooks in reverse order,
// so this one runs after the file's own afterAll cleanups.
import { afterAll, expect } from "vitest";
import { closeGuard, guardMode, leftoverMessage, openGuard } from "./test-tmp-guard.mjs";

const mode = guardMode();
if (mode !== "off") {
  // Opened at import, not in beforeAll: a test file's top-level code (mkdtempSync at module scope) runs before any hook.
  const guard = openGuard();
  afterAll(() => {
    const msg = leftoverMessage(expect.getState().testPath, closeGuard(guard));
    if (!msg) return;
    if (mode === "strict") throw new Error(msg);
    // console.warn from a file-level afterAll is not shown by the default reporter; the worker's stderr is.
    process.stderr.write(`${msg}\n`);
  });
}
