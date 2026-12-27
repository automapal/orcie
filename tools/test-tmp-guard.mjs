// Leftover temp folders from tests (lead #428). [automapal-orcie-be-4]
// A test that makes a mkdtemp folder (orcie-key-, orcie-entry-, ...) and never removes it, throws before its cleanup or never
// stops the server using it leaves that folder in the temp dir for good. About 1100 of them filled a 256M /tmp and broke runs.
// The guard gives every test file a temp dir of its own: it points TMPDIR (so os.tmpdir(), and every child the file spawns) at a
// fresh folder under the real temp dir before the file runs, and afterwards names each orcie-* folder still in it, then removes
// the whole folder. A leak is reported against the file that made it and no longer piles up.
//   ORCIE_TMP_GUARD=strict   fail the test file instead of warning (to hunt leaks down)
//   ORCIE_TMP_GUARD=off      no guard at all: the file uses the real temp dir as before
// Wired in as a setupFiles entry (tools/test-tmp-guard.setup.mjs) of the server, agent, cloud and relay vitest configs; tested by
// node --test tools/test-tmp-guard.test.mjs.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The real temp dir, kept once per process so a nested guard (or a test that reads TMPDIR) never stacks on its own folder. */
export function baseTmp(env = process.env) {
  env["ORCIE_TEST_TMP_BASE"] ??= (env["TMPDIR"] || tmpdir()).replace(/(.)\/+$/, "$1");
  return env["ORCIE_TEST_TMP_BASE"];
}

/** The orcie-* entries left in dir, sorted (none if dir is gone). */
export function leftovers(dir) {
  try {
    return readdirSync(dir).filter((n) => n.startsWith("orcie-")).sort();
  } catch {
    return [];
  }
}

/** Point TMPDIR at a fresh folder for one test file. The folder's name is short (unix socket paths have a 108-byte limit). */
export function openGuard(env = process.env) {
  const prev = env["TMPDIR"];
  const dir = mkdtempSync(join(baseTmp(env), "tg-"));
  env["TMPDIR"] = dir;
  return { dir, prev };
}

/** Restore TMPDIR, remove the file's folder and return the orcie-* folders the file left in it. */
export function closeGuard(guard, env = process.env) {
  const left = leftovers(guard.dir);
  if (guard.prev === undefined) delete env["TMPDIR"];
  else env["TMPDIR"] = guard.prev;
  try {
    rmSync(guard.dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // A file a child still holds open: the folder is small and under the temp dir; not worth failing the file for.
  }
  return left;
}

/**
 * The guards still open in this process, and a close that takes one off the list. A file whose tests are all skipped
 * (describe.skipIf without the tool it needs) runs no afterAll, so its folder would stay (lead #430). Opening a guard first
 * closes any left open by an earlier file in the process, and the process's end closes the rest. Vitest ends a forks worker
 * with SIGTERM, which skips "exit", so on SIGTERM the folders go first and the signal is then raised again.
 */
export function guardRegistry(store = globalThis, proc = process) {
  const fresh = !store.orcieTmpGuards;
  const open = (store.orcieTmpGuards ??= new Map()); // guard -> the env it was opened in
  const drop = (guard) => {
    const env = open.get(guard);
    return open.delete(guard) ? closeGuard(guard, env) : [];
  };
  const dropAll = () => { for (const g of [...open.keys()]) drop(g); };
  if (fresh) {
    proc.once("exit", dropAll);
    proc.once("SIGTERM", () => { dropAll(); proc.kill(proc.pid, "SIGTERM"); });
  }
  return {
    open(env = process.env) {
      dropAll();
      const guard = openGuard(env);
      open.set(guard, env);
      return guard;
    },
    close: drop,
    get size() { return open.size; },
  };
}

/** The message for a file's leftovers, or "" when there are none. */
export function leftoverMessage(file, left) {
  if (left.length === 0) return "";
  const shown = left.slice(0, 10).join(", ") + (left.length > 10 ? `, ... (${left.length} in all)` : "");
  return `[test-tmp-guard] ${file ?? "a test file"} left ${left.length} orcie-* temp folder(s): ${shown}. ` +
    "Remove them in afterEach/afterAll (rmSync(dir, { recursive: true, force: true })) and stop any server using them first.";
}

/** off, strict or warn (the default). */
export function guardMode(env = process.env) {
  const m = env["ORCIE_TMP_GUARD"];
  return m === "off" || m === "strict" ? m : "warn";
}
