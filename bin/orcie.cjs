#!/usr/bin/env node
// orcie's npm entry point (D121). On macOS and Linux it hands over to the bash wrapper `orcie` next to it, unchanged. Windows has
// no bash, so there it does the wrapper's part itself: the Node check, the data folder default (%LOCALAPPDATA%\Orcie\data, audit
// N4; the keys go to %LOCALAPPDATA%\Orcie\config, set by the server), and the command dispatch. A Windows install is always a
// release (npm), so it never installs or builds, and the server-install (systemd) paths don't apply.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const COMMANDS = ["setup", "up", "wait", "down", "update", "upgrade", "restart", "status", "logs", "doctor", "recreate", "autostart", "watch",
  "signin", "connect", "disconnect", "2fa-reset", "2fa", "provider", "public", "lan", "owner-password", "images", "browser-profile", "disk-cleanup", "plugin", "uninstall", "reset"];

const nodeOk = (v) => { const [a, b] = v.split(".").map(Number); return a > 22 || (a === 22 && b >= 13); };

/** The usage text, read from the bash wrapper so the two never differ. */
function usage(root) {
  const s = fs.readFileSync(path.join(root, "orcie"), "utf8");
  const m = /<<'USAGE'\n([\s\S]*?)\nUSAGE\n/.exec(s);
  return m ? m[1] + "\n" : "Usage: orcie <command>\n";
}

function version(root) {
  const f = path.join(root, "RELEASE");
  if (!fs.existsSync(f)) return "orcie dev\n";
  const [v, c] = fs.readFileSync(f, "utf8").split(/\r?\n/);
  return `orcie ${v}${c ? ` (built from ${c.slice(0, 7)})` : ""}\n`;
}

/**
 * What to do on Windows, without doing it: print and exit, or run one of the built CLI scripts with an environment.
 * @returns {{ exit: number, out?: string, err?: string } | { script: string, args: string[], env: Record<string, string> }}
 */
function planWindows(argv, env, root, nodeVersion) {
  const cmd = argv[0] || "help";
  if (cmd === "help" || cmd === "-h" || cmd === "--help") return { exit: 0, out: usage(root) };
  if (cmd === "version" || cmd === "-v" || cmd === "--version") return { exit: 0, out: version(root) };
  if (!COMMANDS.includes(cmd)) return { exit: 2, err: `orcie: unknown command '${cmd}'\n` + usage(root) };
  if (!nodeOk(nodeVersion)) return { exit: 1, err: `orcie: Node.js 22.13 or newer is required (found v${nodeVersion}).\n` };
  if (cmd === "upgrade") return { exit: 1, err: "orcie upgrade is for a Linux server install; on Windows run 'orcie update'.\n" };
  const out = { ...env };
  if (!out.ORCIE_LAUNCHER) out.ORCIE_LAUNCHER = path.join(root, "bin", "orcie.cjs");
  if (!out.ORCIE_DATA_DIR) {
    const local = env.LOCALAPPDATA;
    if (!local || !path.win32.isAbsolute(local)) return { exit: 1, err: "orcie: LOCALAPPDATA is not set; set ORCIE_DATA_DIR to the folder for Orcie's data.\n" };
    out.ORCIE_DATA_DIR = path.win32.join(local, "Orcie", "data");
  }
  const dist = path.join(root, "packages", "server", "dist", "cli");
  if (!fs.existsSync(path.join(dist, "orcie.js"))) return { exit: 1, err: "orcie: this package has no built server; reinstall it with 'npm i -g @automapal/orcie'.\n" };
  if (cmd === "signin") return { script: path.join(dist, "signin.js"), args: [], env: out, mkdir: true };
  if (cmd === "2fa") {
    if (argv[1] === "enroll") return { script: path.join(dist, "twofa-enroll.js"), args: [], env: out, mkdir: true };
    if (argv[1] !== "setup-code") return { exit: 2, err: "orcie 2fa: use 'orcie 2fa enroll' or 'orcie 2fa setup-code' (or 'orcie 2fa-reset')\n" };
    return { script: path.join(dist, "twofa-setup-code.js"), args: [], env: out, mkdir: true };
  }
  if (cmd === "connect") return { script: path.join(dist, "connect.js"), args: argv.slice(1), env: out, mkdir: true };
  if (cmd === "2fa-reset") return { script: path.join(dist, "twofa-reset.js"), args: [], env: out, mkdir: true };
  // uninstall and reset must not make the folder they may be asked to delete; plugin (#1538) has no use for it
  return { script: path.join(dist, "orcie.js"), args: argv, env: out, mkdir: cmd !== "uninstall" && cmd !== "reset" && cmd !== "plugin" };
}

function main() {
  const argv = process.argv.slice(2);
  if (process.platform !== "win32") {
    const r = spawnSync(path.join(ROOT, "orcie"), argv, { stdio: "inherit" });
    if (r.error) { process.stderr.write(`orcie: ${r.error.message}\n`); process.exit(1); }
    process.exit(r.status ?? 1);
  }
  const p = planWindows(argv, process.env, ROOT, process.versions.node);
  if ("exit" in p) { if (p.out) process.stdout.write(p.out); if (p.err) process.stderr.write(p.err); process.exit(p.exit); }
  if (p.mkdir) fs.mkdirSync(p.env.ORCIE_DATA_DIR, { recursive: true });
  p.env.ORCIE_START_DIR = process.cwd(); // #1538: this spawn keeps the cwd, but an inherited value must not stand in for it
  const r = spawnSync(process.execPath, ["--no-warnings", p.script, ...p.args], { stdio: "inherit", env: p.env, windowsHide: false });
  if (r.error) { process.stderr.write(`orcie: ${r.error.message}\n`); process.exit(1); }
  process.exit(r.status ?? 1);
}

module.exports = { planWindows, nodeOk, usage, version };
if (require.main === module) main();
