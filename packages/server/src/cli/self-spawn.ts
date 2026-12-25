// #643 step 2 [automapal-orcie-be-4]: how Orcie starts one of its own scripts again (the server from `orcie up`, the daily update
// check, the hidden watchdog). From a checkout or a package that is `node --no-warnings <script> ...`. In the single executable
// (tools/build-sea.sh) process.execPath is the binary itself, which runs no script file: it carries each script as a bundle and
// takes `__entry <name> ...` instead (tools/sea-launcher.cjs), the name being the script's path under packages/server/dist
// without .js ("main", "cli/orcie", "cli/update-check").
import { createRequire } from "node:module";
import { basename, dirname } from "node:path";

/** True in the single executable (Node's SEA): process.execPath is Orcie itself, not a Node that runs scripts. */
export function runningAsBinary(): boolean {
  try { return (createRequire(import.meta.url)("node:sea") as { isSea(): boolean }).isSea(); } catch { return false; }
}

/** #643 step 5 [automapal-orcie-be-4]: a single executable built for tests (tools/release-binaries.sh with ORCIE_TEST_BUILD=1,
 *  which only tools/linux-install-e2e.sh sets) carries a `test-build` asset, as a test package carries a TEST-BUILD file. It is
 *  read from the binary itself, never from the environment, so nothing at run time can make a release binary a test build. */
export function binaryIsTestBuild(getAsset?: (name: string) => unknown): boolean {
  try {
    const get = getAsset ?? (runningAsBinary() ? (createRequire(import.meta.url)("node:sea") as { getAsset(n: string): unknown }).getAsset : null);
    if (!get) return false;
    get("test-build");
    return true;
  } catch { return false; }
}

/** The bundle name of a script in packages/server/dist: dist/main.js is "main", dist/cli/orcie.js is "cli/orcie". */
export function entryName(script: string): string {
  const name = basename(script.replace(/\\/g, "/"), ".js");
  return basename(dirname(script.replace(/\\/g, "/"))) === "cli" ? `cli/${name}` : name;
}

/** The arguments to give process.execPath to run `script` with `args`, from Node or from the single executable. */
export function selfArgs(script: string, args: readonly string[] = [], binary = runningAsBinary()): string[] {
  return binary ? ["__entry", entryName(script), ...args] : ["--no-warnings", script, ...args];
}
