"use strict";
// #643 [automapal-orcie-be-4]: the single executable's main (tools/build-sea.sh copies this file into the binary). The binary is
// a whole orcie: it carries the server and the CLI scripts of packages/server/dist as ES module bundles (its assets) and runs one
// of them, chosen by its arguments as the `orcie` wrapper chooses a script:
//   (none), serve                 the server (dist/main.js), as step 1's binary did
//   --version, -v, version        the version, from the version.txt asset
//   help, -h, --help              the CLI's usage
//   setup, up, status, ...        the CLI (dist/cli/orcie.js; signin, connect, 2fa and 2fa-reset have their own scripts)
//   __entry <name> [args]         one bundle by name, how Orcie starts its own scripts again (packages/server/src/cli/self-spawn.ts)
// Node 24's SEA runs only a CommonJS main and the scripts have top-level awaits, so each bundle is imported as a data: URL. Its
// import.meta.url is globalThis.__orcieSeaUrl (an esbuild define): <the binary's folder>/packages/server/dist/<name>.js, so the
// binary's folder is the release root, as a checkout is for its scripts. Out of the binary (a test) this only exports plan().

/** The wrapper's commands (the `orcie` script and bin/orcie.cjs; a test checks the three lists agree). */
const COMMANDS = ["setup", "up", "wait", "down", "update", "upgrade", "restart", "status", "logs", "doctor", "recreate", "autostart", "watch",
  "signin", "connect", "disconnect", "2fa-reset", "2fa", "provider", "public", "lan", "owner-password", "images", "browser-profile", "uninstall", "reset"];
/** The bundles in the binary: the scripts of packages/server/dist that are run, not imported. */
const ENTRIES = ["main", "cli/orcie", "cli/update-check", "cli/login-start", "cli/signin", "cli/connect", "cli/twofa-enroll", "cli/twofa-setup-code", "cli/twofa-reset"];

/**
 * What the binary does with its arguments, without doing it: print and exit, or run a bundle with arguments (`cli`: a command the
 * owner typed, run from the binary's folder as the wrapper runs from its own).
 * @returns {{ exit: number, version?: true, err?: string } | { entry: string, args: string[], cli: boolean }}
 */
function plan(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === undefined || cmd === "serve") {
    return rest.length ? { exit: 2, err: "orcie serve: the server takes no arguments (its settings are ORCIE_* variables)\n" } : { entry: "main", args: [], cli: false };
  }
  if (argv.length === 1 && ["--version", "-v", "version"].includes(cmd)) return { exit: 0, version: true };
  if (cmd === "__entry") {
    return ENTRIES.includes(rest[0]) ? { entry: rest[0], args: rest.slice(1), cli: false } : { exit: 2, err: `orcie: no bundle '${rest[0] ?? ""}' in this binary\n` };
  }
  if (cmd === "help" || cmd === "-h" || cmd === "--help") return { entry: "cli/orcie", args: ["help"], cli: true };
  if (!COMMANDS.includes(cmd)) return { exit: 2, err: `orcie: unknown command '${cmd}'; run 'orcie help' for the commands\n` };
  // The wrapper's systemd part (a server install: upgrade, and up/down/restart through the service) is not in the binary yet.
  if (cmd === "upgrade") return { exit: 1, err: "orcie upgrade is for a server install from the release package; the single binary does not upgrade itself yet.\n" };
  if (cmd === "signin") return { entry: "cli/signin", args: [], cli: true };
  if (cmd === "connect") return { entry: "cli/connect", args: rest, cli: true };
  if (cmd === "2fa-reset") return { entry: "cli/twofa-reset", args: [], cli: true };
  if (cmd === "2fa") {
    if (rest[0] === "enroll") return { entry: "cli/twofa-enroll", args: [], cli: true };
    if (rest[0] === "setup-code") return { entry: "cli/twofa-setup-code", args: [], cli: true };
    return { exit: 2, err: "orcie 2fa: use 'orcie 2fa enroll' or 'orcie 2fa setup-code' (or 'orcie 2fa-reset')\n" };
  }
  return { entry: "cli/orcie", args: argv, cli: true };
}

function main() {
  const sea = require("node:sea");
  const { dirname, join } = require("node:path");
  const { pathToFileURL } = require("node:url");
  const p = plan(process.argv.slice(2));
  if ("exit" in p) {
    if (p.version) process.stdout.write(sea.getAsset("version.txt", "utf8"));
    if (p.err) process.stderr.write(p.err);
    process.exit(p.exit);
  }
  const home = dirname(process.execPath);
  if (p.cli) process.chdir(home);
  const script = join(home, "packages/server/dist", `${p.entry}.js`);
  globalThis.__orcieSeaUrl = pathToFileURL(script).href;
  // The script reads its arguments from process.argv.slice(2), as under `node script.js ...`.
  process.argv = [process.argv[0], script, ...p.args];
  // The sourceURL names the bundle in stack traces; without it each frame would carry the whole data: URL.
  const src = sea.getAsset(`${p.entry}.mjs`, "utf8") + `\n//# sourceURL=orcie-${p.entry.replace("/", "-")}.mjs\n`;
  import("data:text/javascript;base64," + Buffer.from(src).toString("base64")).catch((e) => {
    process.stderr.write(`orcie: ${p.entry === "main" ? "the server did not start" : `${p.entry} failed`}: ${e && e.stack ? e.stack : e}\n`);
    process.exit(1);
  });
}

module.exports = { plan, COMMANDS, ENTRIES };
let inSea = false;
try { inSea = require("node:sea").isSea(); } catch { /* Node without node:sea */ }
if (inSea) main();
