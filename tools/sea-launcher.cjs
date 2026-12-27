"use strict";
// #643 [automapal-orcie-be-4]: the single executable's main (tools/build-sea.sh copies this file into the binary). The binary is
// a whole orcie: it carries the server and the CLI scripts of packages/server/dist as ES module bundles (its assets) and runs one
// of them, chosen by its arguments as the `orcie` wrapper chooses a script:
//   (none), serve                 the server (dist/main.js), as step 1's binary did
//   --version, -v, version        the version, from the version.txt asset
//   --release                     the RELEASE asset ("<version>\n<commit>"), which install.sh writes beside the binary
//   help, -h, --help              the CLI's usage
//   setup, up, status, ...        the CLI (dist/cli/orcie.js; signin, connect, 2fa and 2fa-reset have their own scripts)
//   __entry <name> [args]         one bundle by name, how Orcie starts its own scripts again (packages/server/src/cli/self-spawn.ts)
//   __hook <file> [args]          a CommonJS script from disk, as `node <file>` (host agents' Claude Code hooks, #643 step 3)
// How a bundle is loaded depends on the Node the binary is made from (tools/build-sea.sh). Node 24's SEA runs only a CommonJS main
// and the scripts have top-level awaits, so each bundle is an asset imported as a data: URL. Node 26's SEA main imports only
// builtins, so there the main is one ES module bundle of this file and every script, which sets globalThis.__orcieSeaLoad before
// it loads this file. Either way a bundle's import.meta.url is globalThis.__orcieSeaUrl (an esbuild define): <the binary's
// folder>/packages/server/dist/<name>.js, so the binary's folder is the release root, as a checkout is for its scripts.
// Step 3 also brings the wrapper's server-install part (serverPlan: a box set up with `sudo orcie setup --headless --server` runs
// as the service user, down/up/restart go through systemd, upgrade runs the installer carried in the binary) and the web UI, which
// the binary carries and writes once to a cache folder (webCacheDir, extractWeb). Out of the binary (a test) this only exports.

/** The wrapper's commands (the `orcie` script and bin/orcie.cjs; a test checks the three lists agree). */
const COMMANDS = ["setup", "up", "wait", "down", "update", "upgrade", "restart", "status", "logs", "doctor", "recreate", "autostart", "watch",
  "signin", "connect", "disconnect", "2fa-reset", "2fa", "provider", "public", "lan", "owner-password", "images", "browser-profile", "disk-cleanup", "plugin", "uninstall", "reset"];
/** The bundles in the binary: the scripts of packages/server/dist that are run, not imported. */
const ENTRIES = ["main", "cli/orcie", "cli/update-check", "cli/login-start", "cli/signin", "cli/connect", "cli/twofa-enroll", "cli/twofa-setup-code", "cli/twofa-reset"];

/**
 * What the binary does with its arguments, without doing it: print and exit, or run a bundle with arguments (`cli`: a command the
 * owner typed, run from the binary's folder as the wrapper runs from its own).
 * @returns {{ exit: number, version?: true, release?: true, err?: string } | { entry: string, args: string[], cli: boolean } | { hook: string, args: string[] }}
 */
function plan(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === undefined || cmd === "serve") {
    return rest.length ? { exit: 2, err: "orcie serve: the server takes no arguments (its settings are ORCIE_* variables)\n" } : { entry: "main", args: [], cli: false };
  }
  if (argv.length === 1 && ["--version", "-v", "version"].includes(cmd)) return { exit: 0, version: true };
  if (argv.length === 1 && cmd === "--release") return { exit: 0, release: true };
  if (cmd === "__hook") {
    return rest[0] && require("node:path").isAbsolute(rest[0]) ? { hook: rest[0], args: rest.slice(1) } : { exit: 2, err: "orcie: __hook needs a script's absolute path\n" };
  }
  if (cmd === "__entry") {
    return ENTRIES.includes(rest[0]) ? { entry: rest[0], args: rest.slice(1), cli: false } : { exit: 2, err: `orcie: no bundle '${rest[0] ?? ""}' in this binary\n` };
  }
  if (cmd === "help" || cmd === "-h" || cmd === "--help") return { entry: "cli/orcie", args: ["help"], cli: true };
  if (!COMMANDS.includes(cmd)) return { exit: 2, err: `orcie: unknown command '${cmd}'; run 'orcie help' for the commands\n` };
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

const SERVICE_KEYS = ["ORCIE_DATA_DIR", "ORCIE_WORKSPACE", "ORCIE_PORT", "ORCIE_SERVER_MODE"];
/** The KEY=value lines of an env file, in order (as the wrapper's `IFS='=' read -r k v`). */
function envLines(text) {
  return text.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]);
}

/**
 * The `orcie` wrapper's server-install part (D117, D142, D147) and its release data folder, for a command the owner typed, without
 * doing it. `f` is the facts it depends on: env, uid, user (the login name), platform, home, exe (process.execPath) and envFile
 * (the server env file's text, ORCIE_SERVER_ENV_FILE or /etc/orcie/orcie.env, or null when there is none), and unitFile (the unit's
 * text, ORCIE_SERVER_UNIT_FILE or /etc/systemd/system/orcie.service, or null), and optionally isExe(path). The result is one of:
 *   { exit, err }      refuse
 *   { exec: argv }     run this instead (root re-running itself as the service user) and exit with its code
 *   { steps }          run these in order, stopping at the first that fails: { argv, env?, okIfOutput? } (a command; okIfOutput: its
 *                      output containing this counts as success), { rm: path }, or { install: args, env } (the installer the binary
 *                      carries, run with sh)
 *   { env, mkdir? }    go on to the CLI with these variables added (and make this data folder first)
 */
function serverPlan(argv, f) {
  const { join, dirname } = require("node:path");
  const [cmd, ...rest] = argv;
  const env = f.env;
  const svc = env.ORCIE_SERVER_USER || "orcie";
  const launcher = env.ORCIE_LAUNCHER || f.exe;
  // D147: `sudo orcie setup` on Linux is the server setup with or without --server.
  // #1538 [automapal-orcie-be-2]: `orcie plugin` touches no Orcie data or service: it runs as whoever typed it, with no data folder.
  if (cmd === "plugin") return { env: {} };
  const serverFlag = argv.includes("--server") || (cmd === "setup" && f.uid === 0 && f.platform === "linux");
  if (cmd === "upgrade" && f.envFile === null) {
    return { exit: 1, err: "orcie upgrade is for a server install (sudo orcie setup --headless --server); run the install command again to upgrade this one.\n" };
  }
  // #213: the re-run gets the unit's PATH, so it finds the same docker and node as the service (sudo's PATH adds /snap/bin, whose
  // programs the unit cannot start); with no unit yet, this PATH.
  const unitPath = [...(f.unitFile ?? "").matchAll(/^Environment="PATH=(.*)"\r?$/gm)].pop()?.[1];
  const path = unitPath || env.PATH;
  // #213 gap 3 [automapal-orcie-be-2]: runuser lives in /usr/sbin or /sbin, which a bare root PATH lacks: it is looked up on this
  // PATH, then the unit's, then those two (f.isExe, when given, says whether a path is an executable); else the bare name.
  const runuser = (f.isExe && [...(env.PATH ?? "").split(":"), ...(unitPath ?? "").split(":"), "/usr/sbin", "/sbin"]
    .filter((d) => d.startsWith("/")).map((d) => `${d}/runuser`).find((p) => f.isExe(p))) || "runuser";
  const asService = (args) => [runuser, "-u", svc, "--", "env", "-u", "ORCIE_IMAGE_CONTEXT", "-u", "ORCIE_WEB_DIR", "-u", "XDG_CACHE_HOME", "-u", "XDG_DATA_HOME", "HOME=/var/lib/orcie", "XDG_CONFIG_HOME=/var/lib/orcie/config", ...(path ? [`PATH=${path}`] : []), `ORCIE_LAUNCHER=${launcher}`, launcher, ...args];
  const refuse = { exit: 1, err: `This Orcie runs as a system service; use sudo orcie ${cmd}.\n` };
  if (f.envFile !== null && ["down", "up", "restart", "upgrade"].includes(cmd) && (f.user !== svc || cmd === "upgrade")) {
    if (f.uid !== 0) return refuse;
    const restart = { argv: ["systemctl", "restart", "orcie.service"] };
    const wait = { argv: asService(["wait"]) };
    if (cmd === "down") return { steps: [{ argv: ["systemctl", "stop", "orcie.service"] }, { argv: asService(["down"]), okIfOutput: "Nothing was running" }] };
    if (cmd === "restart") return { steps: [restart, wait] };
    if (cmd === "up") {
      const data = envLines(f.envFile).find(([k]) => k === "ORCIE_DATA_DIR")?.[1];
      return { steps: [...(data ? [{ rm: join(data, "stopped") }] : []), restart, wait] };
    }
    // upgrade: the binary is DIR/releases/X.Y.Z/orcie and the installer lays the new one out beside it, as root (the program folder
    // is root's, never writable by the service user), then the unit restarts on it.
    return { steps: [{ install: ["--yes", "--dir", dirname(dirname(dirname(f.exe))), ...rest], env: { ORCIE_BIN_DIR: dirname(launcher) } }, restart, wait] };
  }
  const add = {};
  if (f.envFile !== null && (!serverFlag || (cmd !== "setup" && cmd !== "uninstall"))) {
    if (f.user !== svc) return f.uid === 0 ? { exec: asService(argv) } : refuse;
    for (const [k, v] of envLines(f.envFile)) if (SERVICE_KEYS.includes(k) && !env[k] && !(k in add)) add[k] = v;
  }
  // The binary is a release (nothing to build, and its folder is replaced on upgrade): data lives outside it.
  if (!env.ORCIE_DATA_DIR && !add.ORCIE_DATA_DIR) {
    add.ORCIE_DATA_DIR = f.platform === "darwin"
      ? join(f.home, "Library/Application Support/automapal-orcie/default")
      : join(env.XDG_DATA_HOME || join(f.home, ".local/share"), "automapal-orcie/default");
  }
  // uninstall must not make the folder it may be asked to delete
  const mkdir = cmd === "uninstall" || cmd === "reset" ? undefined : env.ORCIE_DATA_DIR || add.ORCIE_DATA_DIR;
  return { env: add, ...(mkdir ? { mkdir } : {}) };
}

/**
 * Where the binary writes what it carries: one folder per build (its hash), in the owner's cache folder. kind: "web" (the web
 * UI) or "image" (the image build context, #643 [automapal-orcie-be-4]).
 */
function cacheDir(kind, env, platform, home, hash) {
  const { join } = require("node:path");
  const base = platform === "darwin" ? join(home, "Library/Caches") : env.XDG_CACHE_HOME || join(home, ".cache");
  return join(base, "automapal-orcie", kind, hash);
}
function webCacheDir(env, platform, home, hash) { return cacheDir("web", env, platform, home, hash); }

/** [automapal-orcie-be-3] #191 QA-1 part 2: whether a folder belongs to a user other than this one and root (never without uids). */
function ownedByOther(st, uid) { return uid !== -1 && st.uid !== uid && st.uid !== 0; }

/**
 * [automapal-orcie-be-3] #191 QA-1 part 2: why extractWeb refuses dir, given the folder p on its path that openToOthers flagged (its
 * stat st), and what to do. chmod can't fix another user's folder (sudo on macOS keeps the user's HOME): run as that user, or point
 * the cache elsewhere, XDG_CACHE_HOME on Linux, sudo -H on macOS (whose cache folder is always under HOME).
 */
function unsafeFolder(p, dir, st, uid, platform) {
  if (!ownedByOther(st, uid)) return `${p} is writable by other users, so ${dir} can't be trusted; run chmod go-w ${p}`;
  const elsewhere = platform === "darwin" ? "with sudo -H" : "with XDG_CACHE_HOME set to a folder of your own";
  return `${p} belongs to another user, so ${dir} can't be trusted; run Orcie as that user, or ${elsewhere}`;
}

/**
 * #191 QA-1 [automapal-orcie-be]: whether a folder (its stat) lets another user rename or remove what is in it: writable by others,
 * or by its group when it isn't this user's own folder and group (a umask 002 home makes ~/.cache 775, which is fine), unless sticky.
 * privateGroup: whether the user's group is theirs alone. Not on a Mac, where it is staff, every user's, so group-write is open (#5279).
 */
function openToOthers(st, uid, gid, privateGroup = true) {
  // [automapal-orcie-be-3] #191 QA-1 part 2: a folder another (non-root) user owns is theirs to rename or chmod, whatever its mode
  // bits, and sticky only guards entries from users other than the folder's owner: neither is safe above this user's cache.
  if (ownedByOther(st, uid)) return true;
  if ((st.mode & 0o1000) !== 0) return false;
  if ((st.mode & 0o002) !== 0) return true;
  return (st.mode & 0o020) !== 0 && !(privateGroup && st.uid === uid && st.gid === gid);
}

/**
 * [automapal-orcie-be-3] #191 QA-1 part 3: whether the group gid is the user's own alone (a user private group, as useradd
 * --user-group makes), from the text of /etc/group and /etc/passwd: every group line with that gid is named after the user and lists
 * no one else, and no other user has it as their primary group. A shared primary group (users, docker on a CI runner, a site's
 * LDAP group) lets its members write a 775 folder; a group not in these files, or files that can't be read, count as shared, so a
 * group-writable folder is refused (chmod g-w fixes it).
 */
function privateGroup(gid, user, groupText, passwdText) {
  if (gid < 0 || !user || typeof groupText !== "string" || typeof passwdText !== "string") return false;
  const lines = (text) => text.split("\n").filter((l) => !l.startsWith("#")).map((l) => l.replace(/\r$/, "").split(":"));
  const groups = lines(groupText).filter((f) => f.length >= 4 && f[2] !== "" && Number(f[2]) === gid);
  if (groups.length === 0 || groups.some((f) => f[0] !== user || f[3].split(",").some((m) => m.trim() !== "" && m.trim() !== user))) return false;
  return !lines(passwdText).some((f) => f.length >= 4 && f[0] !== user && f[3] !== "" && Number(f[3]) === gid);
}

/**
 * Writes the files (relative paths; read(rel) gives a file's bytes) to dir once and returns dir. A folder that is there and
 * complete (its .complete mark) is used as is, if it is this user's; it is written whole in a temporary folder beside it and
 * renamed into place, so a server never serves half a UI, and two servers writing it at once both end with the same folder.
 * exec: the files written runnable (0755), as the image build context's scripts are in the checkout.
 * intact(dir): [automapal-orcie-be-3] #1188 QA note 1: when given, a complete folder is used only if this says it is still what
 * this build writes; otherwise it is written again (the image build files: imageIntact, against image-index.json's hash).
 * platform: process.platform unless given; it picks the advice when a folder above belongs to another user.
 * accounts: { user, group, passwd } (the login name and the text of /etc/group and /etc/passwd, null when unreadable), read from
 * this system unless given; they say whether the user's group is theirs alone (privateGroup).
 */
function extractWeb(dir, files, read, exec = [], intact, platform = process.platform, accounts) {
  const fs = require("node:fs");
  const { dirname, join, isAbsolute, normalize, sep } = require("node:path");
  const mark = join(dir, ".complete");
  const mine = (p) => typeof process.getuid !== "function" || fs.statSync(p).uid === process.getuid();
  // #191 QA-1 [automapal-orcie-be]: the folder itself must not be a link (to someone else's files), and no folder on its path may
  // be writable by others unless sticky (as /tmp is), or another user could swap the folder for theirs (as #1165 checks above
  // the program folder). Folders not made yet are skipped; this runs again once the folder is in place. A link above it (~/.cache
  // into a shared folder) is followed: the folders its real path goes through are checked too (#5279).
  const uid = typeof process.getuid === "function" ? process.getuid() : -1, gid = typeof process.getgid === "function" ? process.getgid() : -1;
  // [automapal-orcie-be-3] #191 QA-1 part 3: on Linux the user's group is trusted with a folder only when it is theirs alone, as
  // the system's account files say (read once, the first time a group-writable folder of theirs is met).
  let own;
  const ownGroup = () => {
    if (own !== undefined) return own;
    const text = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
    const a = accounts ?? { user: (() => { try { return require("node:os").userInfo().username; } catch { return ""; } })(), group: text("/etc/group"), passwd: text("/etc/passwd") };
    return (own = platform !== "darwin" && privateGroup(gid, a.user, a.group, a.passwd));
  };
  const open = (st) => openToOthers(st, uid, gid, (st.mode & 0o020) !== 0 && st.uid === uid && st.gid === gid ? ownGroup() : false);
  const walk = (from) => {
    for (let p = from; ; p = dirname(p)) {
      const st = fs.statSync(p, { throwIfNoEntry: false });
      if (st && open(st)) throw new Error(unsafeFolder(p, dir, st, uid, platform));
      if (dirname(p) === p) break;
    }
  };
  const safe = () => {
    const own = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (own?.isSymbolicLink()) throw new Error(`${dir} is a link; remove it and start Orcie again`);
    walk(dir);
    let there = dir;
    while (!fs.existsSync(there) && dirname(there) !== there) there = dirname(there);
    const real = fs.realpathSync(there);
    if (real !== there) walk(real);
  };
  safe();
  if (fs.existsSync(mark)) {
    if (!mine(dir)) throw new Error(`${dir} is not this user's`);
    if (!intact || intact(dir)) return dir;
  }
  fs.mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); // an incomplete one (no mark)
  const tmp = fs.mkdtempSync(join(dirname(dir), ".new-"));
  try {
    for (const rel of files) {
      const n = normalize(rel);
      if (isAbsolute(n) || n === ".." || n.startsWith(`..${sep}`)) throw new Error(`bad web file name ${rel}`);
      fs.mkdirSync(dirname(join(tmp, n)), { recursive: true });
      fs.writeFileSync(join(tmp, n), read(rel));
      if (exec.includes(rel)) fs.chmodSync(join(tmp, n), 0o755);
    }
    fs.writeFileSync(join(tmp, ".complete"), "");
    try {
      fs.renameSync(tmp, dir);
    } catch (e) {
      if (!fs.existsSync(mark)) throw e; // another server put it there first
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  safe();
  if (!mine(dir)) throw new Error(`${dir} is not this user's`);
  return dir;
}

/**
 * [automapal-orcie-be-3] #1188 QA note 1: the hash image-index.json carries (tools/build-sea.sh computes it with this): each file's
 * name, whether it is runnable (isExec) and its bytes, under dir. 16 hex digits.
 */
function imageHash(dir, files, isExec) {
  const fs = require("node:fs");
  const { join } = require("node:path");
  const h = require("node:crypto").createHash("sha256");
  for (const f of files) { h.update(f + (isExec(f) ? "\0x\0" : "\0-\0")); h.update(fs.readFileSync(join(dir, f))); h.update("\0"); }
  return h.digest("hex").slice(0, 16);
}

/**
 * [automapal-orcie-be-3] #1188 QA note 1: whether the image build folder dir is still exactly this build's (hash, image-index.json):
 * the files listed and no others (but .complete), none a link, and their bytes and exec bits, as on disk, hashing to hash. A
 * folder edited since it was written is not, so it is written again before an image is built from it with this build's label.
 */
function imageIntact(dir, files, hash) {
  const fs = require("node:fs");
  const { join, relative } = require("node:path");
  try {
    const seen = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile()) seen.push(relative(dir, p));
        else seen.push("\0"); // a link or anything else: never a listed name, so not as written
      }
    };
    walk(dir);
    const want = [...files, ".complete"].sort();
    if (seen.length !== want.length || seen.sort().some((f, i) => f !== want[i])) return false;
    return imageHash(dir, files, (f) => (fs.statSync(join(dir, f)).mode & 0o111) !== 0) === hash;
  } catch {
    return false;
  }
}

/** Runs serverPlan's steps; returns the exit code. */
function runSteps(steps, sea) {
  const fs = require("node:fs");
  const { join } = require("node:path");
  const { spawnSync } = require("node:child_process");
  for (const s of steps) {
    if (s.rm) { fs.rmSync(s.rm, { force: true }); continue; }
    let argv = s.argv;
    let tmp;
    if (s.install) {
      let script;
      try { script = sea.getAsset("install.sh", "utf8"); } catch { process.stderr.write("orcie upgrade: this binary carries no installer; run the install command again.\n"); return 1; }
      tmp = fs.mkdtempSync(join(require("node:os").tmpdir(), "orcie-upgrade-"));
      fs.writeFileSync(join(tmp, "install.sh"), script, { mode: 0o600 });
      argv = ["sh", join(tmp, "install.sh"), ...s.install];
    }
    const r = spawnSync(argv[0], argv.slice(1), { stdio: s.okIfOutput ? ["inherit", "pipe", "pipe"] : "inherit", env: { ...process.env, ...(s.env ?? {}) }, encoding: "utf8" });
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    if (r.error) { process.stderr.write(`orcie: ${argv[0]}: ${r.error.message}\n`); return 127; }
    let rc = r.status ?? 1;
    if (s.okIfOutput) {
      const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
      process.stdout.write(out.endsWith("\n") || !out ? out : `${out}\n`);
      if (out.includes(s.okIfOutput)) rc = 0;
    }
    if (rc !== 0) return rc;
  }
  return 0;
}

/** The facts serverPlan depends on, from this process. */
function hostFacts() {
  const fs = require("node:fs");
  const os = require("node:os");
  let user = "";
  try { user = os.userInfo().username; } catch { /* no passwd entry */ }
  let envFile = null;
  try { envFile = fs.readFileSync(process.env.ORCIE_SERVER_ENV_FILE || "/etc/orcie/orcie.env", "utf8"); } catch { /* not a server install */ }
  let unitFile = null;
  try { unitFile = fs.readFileSync(process.env.ORCIE_SERVER_UNIT_FILE || "/etc/systemd/system/orcie.service", "utf8"); } catch { /* no unit yet */ }
  const isExe = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };
  return { isExe, env: process.env, uid: typeof process.getuid === "function" ? process.getuid() : -1, user, platform: process.platform, home: os.homedir(), exe: process.execPath, envFile, unitFile };
}

/** Gives the server the web UI the binary carries, unless ORCIE_WEB_DIR names one that is there. */
function provideWeb(sea) {
  const fs = require("node:fs");
  const os = require("node:os");
  if (process.env.ORCIE_WEB_DIR && fs.existsSync(process.env.ORCIE_WEB_DIR)) return;
  let index;
  try { index = JSON.parse(sea.getAsset("web-index.json", "utf8")); } catch { return; } // built without the web UI
  try {
    const dir = webCacheDir(process.env, process.platform, os.homedir(), index.hash);
    process.env.ORCIE_WEB_DIR = extractWeb(dir, index.files, (rel) => Buffer.from(sea.getAsset(`web/${rel}`)));
  } catch (e) {
    process.stderr.write(`orcie: the web UI could not be written (${e && e.message ? e.message : e}); the server runs without it\n`);
  }
}

/**
 * #643 [automapal-orcie-be-4]: gives `orcie setup` and the server the image build context the binary carries (the Dockerfiles and
 * what they COPY; tools/sea-image-context.cjs), as ORCIE_IMAGE_CONTEXT, unless that names a folder that is there. A binary
 * install has no checkout to build the agent images from.
 */
function provideImageContext(sea) {
  const fs = require("node:fs");
  const os = require("node:os");
  if (process.env.ORCIE_IMAGE_CONTEXT && fs.existsSync(process.env.ORCIE_IMAGE_CONTEXT)) return;
  let index;
  try { index = JSON.parse(sea.getAsset("image-index.json", "utf8")); } catch { return; } // built without it
  try {
    const dir = cacheDir("image", process.env, process.platform, os.homedir(), index.hash);
    process.env.ORCIE_IMAGE_CONTEXT = extractWeb(dir, index.files, (rel) => Buffer.from(sea.getAsset(`image/${rel}`)), index.exec ?? [], (d) => imageIntact(d, index.files, index.hash));
  } catch (e) {
    process.stderr.write(`orcie: the image build files could not be written (${e && e.message ? e.message : e}); images can't be built\n`);
  }
}

function main() {
  const sea = require("node:sea");
  const fs = require("node:fs");
  const { dirname, join } = require("node:path");
  const { pathToFileURL } = require("node:url");
  const argv = process.argv.slice(2);
  const p = plan(argv);
  if ("exit" in p) {
    if (p.version) process.stdout.write(sea.getAsset("version.txt", "utf8"));
    if (p.release) {
      let rel;
      try { rel = sea.getAsset("RELEASE", "utf8"); } catch { process.stderr.write("orcie: this binary carries no RELEASE (not a release build)\n"); process.exit(1); }
      process.stdout.write(rel);
    }
    if (p.err) process.stderr.write(p.err);
    process.exit(p.exit);
  }
  if ("hook" in p) {
    process.argv = [process.argv[0], p.hook, ...p.args];
    require("node:module").createRequire(p.hook)(p.hook);
    return;
  }
  if (p.cli && COMMANDS.includes(argv[0])) {
    const s = serverPlan(argv, hostFacts());
    if ("exit" in s) { process.stderr.write(s.err); process.exit(s.exit); }
    if ("steps" in s) process.exit(runSteps(s.steps, sea));
    if ("exec" in s) {
      const r = require("node:child_process").spawnSync(s.exec[0], s.exec.slice(1), { stdio: "inherit" });
      if (r.error) { process.stderr.write(`orcie: ${s.exec[0]}: ${r.error.message}\n`); process.exit(127); }
      process.exit(r.status ?? 1);
    }
    Object.assign(process.env, s.env);
    if (s.mkdir) fs.mkdirSync(s.mkdir, { recursive: true });
  }
  if (p.entry === "main") provideWeb(sea);
  if (p.entry === "main" || p.entry === "cli/orcie") provideImageContext(sea);
  const home = dirname(process.execPath);
  if (p.cli) { process.env.ORCIE_START_DIR = process.cwd(); process.chdir(home); } // #1538: where the command was typed
  const script = join(home, "packages/server/dist", `${p.entry}.js`);
  globalThis.__orcieSeaUrl = pathToFileURL(script).href;
  // The script reads its arguments from process.argv.slice(2), as under `node script.js ...`.
  process.argv = [process.argv[0], script, ...p.args];
  const load = globalThis.__orcieSeaLoad ?? ((entry) => {
    // The sourceURL names the bundle in stack traces; without it each frame would carry the whole data: URL.
    const src = sea.getAsset(`${entry}.mjs`, "utf8") + `\n//# sourceURL=orcie-${entry.replace("/", "-")}.mjs\n`;
    return import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
  });
  load(p.entry).catch((e) => {
    process.stderr.write(`orcie: ${p.entry === "main" ? "the server did not start" : `${p.entry} failed`}: ${e && e.stack ? e.stack : e}\n`);
    process.exit(1);
  });
}

module.exports = { plan, serverPlan, cacheDir, webCacheDir, extractWeb, openToOthers, unsafeFolder, privateGroup, imageHash, imageIntact, envLines, COMMANDS, ENTRIES };
let inSea = false;
try { inSea = require("node:sea").isSea(); } catch { /* Node without node:sea */ }
if (inSea) main();
