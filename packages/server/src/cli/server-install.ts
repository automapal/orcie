// D117: a team Orcie on a Linux box with no desktop, as a system service. `sudo orcie setup` (root on Linux is server mode; `--server` still works; #231: it implies --headless) makes the system
// user `orcie`, its data folder and env file, and a hardened systemd unit; `sudo orcie uninstall --server` takes them away again.
// Every side effect goes through `ServerIo`, so the steps and the unit text are tested with fakes. Later commands (`sudo orcie
// <cmd>`) re-run as `orcie` in the launcher script (`orcie`), which reads the same env file.
// Author: automapal-backend-dev-2.
import { IMAGE_BUILD_LABEL } from "../domain/agent-containers.js";
import { shippedProfile } from "./vm-harden.js";
import { dirname } from "node:path";
import { NO_LAN_INTERFACE } from "../domain/lan-net.js";
import { createDockerRuntime, WORKSPACE_LABEL } from "../adapters/docker-runtime.js";

export const SERVER_USER = "orcie";
/** The service user's home and state root (0700). The data folder and the config folder (the server key) are siblings in it:
 *  the server refuses a key file inside the data folder, so a backup of the data never carries the key. */
export const SERVER_HOME = "/var/lib/orcie";
export const SERVER_DATA = `${SERVER_HOME}/data`;
export const SERVER_CONFIG = `${SERVER_HOME}/config`;
export const SERVER_ETC = "/etc/orcie";
export const SERVER_ENV_FILE = `${SERVER_ETC}/orcie.env`;
export const SERVER_UNIT_FILE = "/etc/systemd/system/orcie.service";
const DEFAULT_PORT = 8088;

export interface ServerIo {
  readonly platform: string;
  readonly arch: string;
  /** The effective user id: setup and uninstall need root. */
  readonly uid?: number | undefined; // none on Windows
  /** A person at a terminal; without one `--yes` is required. */
  readonly interactive: boolean;
  /** The `orcie` launcher as an absolute path, and the folder Orcie is installed in. */
  readonly launcher: string;
  readonly root: string;
  /** PATH for the unit: the service's own has neither Node nor Docker. */
  readonly path: string;
  readonly exists: (p: string) => boolean;
  /** Owner id and permission bits of a path (the program folder must be root's and not writable by others). */
  readonly stat: (p: string) => { uid: number; mode: number } | undefined;
  /** The path with every symlink resolved, or undefined (no such file). Optional: without it a link is not followed. */
  readonly realpath?: (p: string) => string | undefined;
  readonly read: (p: string) => string | undefined;
  readonly write: (p: string, content: string, mode: number) => void;
  readonly mkdir: (p: string, mode: number) => void;
  readonly remove: (p: string, recursive?: boolean) => void;
  readonly run: (cmd: string, args: readonly string[], opts?: { inherit?: boolean }) => Promise<{ code: number; stdout: string; stderr: string }>;
  readonly ask: (question: string) => Promise<string>;
  readonly log: (line: string) => void;
  /** [automapal-orcie-be-3] Q189: tests only, a browser profile other than the one this build carries. */
  readonly profileText?: string;
}

/** On a server install only the system unit may start Orcie, so it always runs under the unit's hardening and `systemctl stop` ends it.
 *  systemd gives every process of a unit INVOCATION_ID; setup's own first run is let through by the flag only it sets. */
export function serverStartRefusal(env: NodeJS.ProcessEnv): string | undefined {
  if (env["ORCIE_SERVER_MODE"] !== "1" || env["INVOCATION_ID"] || env["ORCIE_FIRST_RUN"] === "1") return undefined;
  return "This Orcie runs as a system service, and only the service starts it: use `sudo orcie up` (or `sudo orcie restart`). Nothing was started.";
}

export interface ServerFlags { readonly yes?: boolean; readonly name?: string; readonly port?: number; readonly purge?: boolean }

/** The unit's hardening, one per line, so a test fails when any is dropped. */
export const HARDENING = ["NoNewPrivileges=yes", "ProtectSystem=strict", `ReadWritePaths=${SERVER_HOME}`, "ProtectHome=yes", "PrivateTmp=yes"] as const;

/** A value systemd would read differently than written (quotes, escapes, specifiers, variables, white space, line breaks). */
const unsafeForUnit = (v: string) => /["\\$%`\s]/.test(v);

/** #213 [automapal-orcie-be-2]: the unit's PATH (and setup's own lookups): the system folders, then Orcie's own Node. No
 *  /snap/bin: a snap program starts through the setuid snap-confine, which the unit's NoNewPrivileges blocks (see unitDocker). */
export function unitPath(nodeDir: string): string {
  return [...new Set(["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin", nodeDir])].join(":");
}

/** #213 [automapal-orcie-be-2]: a resolved path that is a snap program: snapd's launcher (/snap/bin/* links to /usr/bin/snap) or
 *  a file inside a mounted snap. */
export function isSnap(real: string | undefined): boolean {
  return real !== undefined && (real.startsWith("/snap/") || /(^|\/)snap$/.test(real));
}

/** #213 [automapal-orcie-be-2]: the docker the service will run: the first one in a folder of the unit's PATH (io.path), or
 *  undefined. Setup checks this exact binary, not whatever sudo's PATH finds (the snap's /snap/bin, /opt/bin, ...), which
 *  the service could not find or, for the snap, not start under NoNewPrivileges. */
export function unitDocker(io: Pick<ServerIo, "exists" | "path">): string | undefined {
  const docker = systemBin("docker", io.path, io.exists);
  return docker.startsWith("/") ? docker : undefined;
}

/** The env file: only where the data is, which workspace and the port. Never a secret (the token and keys stay in the data folder). */
export function serverEnvFile(port: number, workspace = "default", diskLimit = true): string {
  return `ORCIE_DATA_DIR=${SERVER_DATA}\nORCIE_WORKSPACE=${workspace}\nORCIE_PORT=${port}\nORCIE_SERVER_MODE=1\n${diskLimit ? "" : "ORCIE_DISK_LIMIT=0\n"}`;
}

/** Where the browser's AppArmor profile lives on a Linux server (Ubuntu loads /etc/apparmor.d at boot). */
export const APPARMOR_FILE = "/etc/apparmor.d/orcie-browser";

/** The system unit: `orcie watch` as the service user from boot, restarted whenever it exits, logging to journald. */
export function serverUnit(launcher: string, path: string): string {
  return `[Unit]
Description=Orcie (team server)
After=network-online.target docker.service
Wants=network-online.target docker.service

[Service]
Type=simple
User=${SERVER_USER}
Group=${SERVER_USER}
EnvironmentFile=${SERVER_ENV_FILE}
Environment="HOME=${SERVER_HOME}"
Environment="XDG_CONFIG_HOME=${SERVER_CONFIG}"
Environment="PATH=${path}"
ExecStartPre=-+/usr/sbin/apparmor_parser -r ${APPARMOR_FILE}
ExecStart="${launcher}" watch
Restart=always
RestartSec=10
TimeoutStopSec=45
UMask=0077
${HARDENING.join("\n")}
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
`;
}

/** What this box is, from /etc/os-release: only Ubuntu 22.04/24.04 and Debian 12 are supported. */
export function supportedOs(osRelease: string): boolean {
  const f = (k: string) => new RegExp(`^${k}="?([^"\\n]*)"?$`, "m").exec(osRelease)?.[1];
  const id = f("ID"), v = f("VERSION_ID");
  return (id === "ubuntu" && (v === "22.04" || v === "24.04")) || (id === "debian" && v === "12");
}

/**
 * `sudo orcie setup` on Linux is the server setup; `--server` is no longer needed (owner, 2026-12-18: "why not just default to
 * `sudo orcie setup --server`?? why do we have `orcie setup`?"). Was #231: root on Linux without `--server` stopped with a hint.
 * The desktop setup (Mac, or a Linux user without sudo) is unchanged; `--server` still works.
 */
export function rootMeansServer(platform: string, uid: number | undefined): boolean {
  return platform === "linux" && uid === 0;
}

/** #194: why this box can't give each agent a size-limited disk (a loop-mounted ext4 file), or undefined when it can. */
export async function diskLimitUnsupported(io: ServerIo): Promise<string | undefined> {
  const info = await io.run("docker", ["info", "--format", "{{json .SecurityOptions}}"]);
  if (info.code === 0 && /rootless/.test(info.stdout)) return "Docker runs rootless here, so it can't attach a loop device.";
  if (!io.exists("/dev/loop-control")) await io.run("modprobe", ["loop"]);
  if (!io.exists("/dev/loop-control")) return "this kernel has no loop device support (/dev/loop-control).";
  return undefined;
}

/** #213: run as root with a bare PATH (`env -i PATH=/usr/bin:/bin`), useradd, usermod, runuser, modprobe, apparmor_parser and
 *  userdel (all in /usr/sbin or /sbin) are not found by name. So each system command runs by its absolute path in `path`, the
 *  unit's full list; a name found in none of its folders is left as it is (the PATH lookup then reports it missing). */
export function systemBin(cmd: string, path: string, exists: (p: string) => boolean): string {
  if (cmd.includes("/")) return cmd;
  for (const d of path.split(":")) if (d.startsWith("/") && exists(`${d}/${cmd}`)) return `${d}/${cmd}`;
  return cmd;
}
const onSystemPath = (io: ServerIo): ServerIo => ({ ...io, run: (cmd, args, opts) => io.run(systemBin(cmd, io.path, io.exists), args, opts) });

/** #231: the exact system-wide reinstall, as the docs give it (a `curl | sh` install leaves no install.sh to run with sudo). */
export const REINSTALL = "curl -fsSL https://orcie.automapal.com/releases/install.sh | sudo sh";

/** #191 QA-1 [automapal-orcie-be]: the folders the root binary unpacked for itself (root's cache) aren't the service user's: runuser
 * drops them, so the orcie user's launcher unpacks its own. [automapal-orcie-be-3] part 2: and root's XDG cache and data folders
 * (runuser keeps them; `sudo -E` or a root shell has them), or the orcie user's launcher unpacks into root's cache and can't. */
const DROP_ENV = ["-u", "ORCIE_IMAGE_CONTEXT", "-u", "ORCIE_WEB_DIR", "-u", "XDG_CACHE_HOME", "-u", "XDG_DATA_HOME"];

/** The first folder above `root`, from `/` down, that isn't root's or that group or others can write (or that can't be read), else undefined. */
export function unsafeParent(root: string, stat: ServerIo["stat"]): string | undefined {
  const above: string[] = [];
  for (let d = dirname(root); ; d = dirname(d)) { above.unshift(d); if (dirname(d) === d) break; }
  return above.find((d) => { const st = stat(d); return st === undefined || st.uid !== 0 || (st.mode & 0o022) !== 0; });
}

export async function serverSetup(given: ServerIo, flags: ServerFlags = {}): Promise<number> {
  const io = onSystemPath(given);
  const say = io.log;
  if (io.platform === "darwin") { say("--server is for a Linux box. On a Mac, run `orcie setup`. Nothing changed."); return 1; }
  if (io.platform === "win32") { say("--server is for a Linux box (Ubuntu, Debian). On Windows, run `orcie setup`. Nothing changed."); return 1; }
  if (io.platform !== "linux") { say("--server works on Ubuntu 22.04/24.04 and Debian 12. Nothing changed."); return 1; }
  if (io.uid !== 0) { say("This installs a system service: run `sudo orcie setup`. Nothing changed."); return 1; }
  if (!supportedOs(io.read("/etc/os-release") ?? "") || !["x64", "arm64"].includes(io.arch)) { say("--server supports Ubuntu 22.04/24.04 and Debian 12 on x86_64 or arm64. Nothing changed."); return 1; }
  if (!io.interactive && flags.yes !== true) { say("There is no terminal to ask on: run it again with --yes to go ahead. Nothing changed."); return 1; }
  if (!io.exists("/run/systemd/system")) { say("This box does not run systemd, which the service needs. Nothing changed."); return 1; }
  if (/^\/(home|root)(\/|$)/.test(io.root) || /^\/(home|root)(\/|$)/.test(io.launcher)) { say(`Orcie is installed under ${io.root}, which the service can't read (it runs with home folders hidden). Install it system-wide with ${REINSTALL} (it installs to /opt/orcie and /usr/local/bin as root), then run sudo orcie setup. Nothing changed.`); return 1; }
  const prog = io.stat(io.root);
  if (prog === undefined || prog.uid !== 0 || (prog.mode & 0o022) !== 0) { say(`The program folder ${io.root} must be owned by root and not writable by anyone else, so the service user can't change the code it runs. Install it as root (${REINSTALL}, which installs to /opt/orcie and /usr/local/bin as root). Nothing changed.`); return 1; }
  // #1106 QA (be-3): whoever can write a folder above it (/opt/orcie, /opt/orcie/releases) can rename the program folder away and put their own in its place.
  const parent = unsafeParent(io.root, io.stat);
  if (parent !== undefined) { say(`The folder ${parent}, above the program folder ${io.root}, must be owned by root and not writable by anyone else, or another user could swap in their own code. Make it root's (sudo chown root:root ${parent}; sudo chmod go-w ${parent}) or reinstall as root (${REINSTALL}). Nothing changed.`); return 1; }
  const bad = [io.launcher, io.path].find(unsafeForUnit);
  if (bad !== undefined) { say(`A path has a character a systemd unit can't hold safely (${JSON.stringify(bad)}). Nothing changed.`); return 1; }
  if (flags.port !== undefined && !(Number.isInteger(flags.port) && flags.port >= 1024 && flags.port <= 65535)) { say("--port must be 1024 to 65535. Nothing changed."); return 1; }
  const docker = unitDocker(io);
  // QA nit on #1080 (be #4727, be-3 #4744): a link on the unit's PATH to the snap (/usr/local/bin/docker -> /snap/bin/docker) passed.
  const real = docker === undefined ? undefined : io.realpath?.(docker);
  if (docker !== undefined && real !== docker && isSnap(real)) { say(`Docker here is the snap (${docker} is a link to ${real}). The service runs with NoNewPrivileges, which stops snap programs from starting, so Orcie could not use it. Remove the link and the snap (snap remove docker), install Docker from the distro's packages (apt install docker.io) or Docker's own (docker-ce), and run setup again. Nothing changed.`); return 1; }
  if (docker === undefined && io.exists("/snap/bin/docker")) { say("Docker here is the snap (/snap/bin/docker). The service runs with NoNewPrivileges, which stops snap programs from starting, so Orcie could not use it. Remove it (snap remove docker), install Docker from the distro's packages (apt install docker.io) or Docker's own (docker-ce), and run setup again. Nothing changed."); return 1; }
  if (docker === undefined || (await io.run(docker, ["--version"])).code !== 0) { say(`Docker is not installed where the service looks (${io.path}). Install it from the distro's packages (apt install docker.io) and run setup again. Nothing changed.`); return 1; }

  const step = async (label: string, work: () => Promise<boolean | string>): Promise<boolean> => {
    const r = await work();
    if (r === false) { say(`FAILED ${label}`); return false; }
    say(`${typeof r === "string" ? r : "done  "} ${label}`);
    return true;
  };
  const sh = async (cmd: string, args: string[]) => (await io.run(cmd, args)).code === 0;

  // (1) the service user, in the docker group
  if (!(await step(`system user ${SERVER_USER}`, async () => {
    if ((await io.run("id", ["-u", SERVER_USER])).code === 0) return "kept  ";
    return sh("useradd", ["--system", "--user-group", "--home-dir", SERVER_HOME, "--no-create-home", "--shell", "/usr/sbin/nologin", SERVER_USER]);
  }))) return 1;
  if (!(await step(`${SERVER_USER} in the docker group`, async () => {
    if ((await io.run("getent", ["group", "docker"])).code !== 0) return false;
    const groups = (await io.run("id", ["-nG", SERVER_USER])).stdout.split(/\s+/);
    if (groups.includes("docker")) return "kept  ";
    return sh("usermod", ["-aG", "docker", SERVER_USER]);
  }))) return 1;
  say(`Note: the docker group is root-equivalent on this box, so ${SERVER_USER} can do anything root can through Docker. That is accepted for v1; rootless Docker is a later option.`);

  // (2) the data folder and the env file
  const port = flags.port ?? Number(/^ORCIE_PORT=(\d+)$/m.exec(io.read(SERVER_ENV_FILE) ?? "")?.[1] ?? DEFAULT_PORT);
  if (!(await step(`data folder ${SERVER_DATA} and config folder ${SERVER_CONFIG} (0700, ${SERVER_USER})`, async () => {
    for (const d of [SERVER_HOME, SERVER_DATA, SERVER_CONFIG]) {
      io.mkdir(d, 0o700);
      if (!(await sh("chown", [`${SERVER_USER}:${SERVER_USER}`, d])) || !(await sh("chmod", ["700", d]))) return false;
    }
    return true;
  }))) return 1;
  // #194: the per-agent disk limit is on by default, as on Colima. It needs the engine to attach a loop device; where it can't
  // (rootless Docker, no loop module) every agent start would fail, so say so and leave the limit off, in the env file.
  const noDisk = await diskLimitUnsupported(io);
  if (noDisk !== undefined) say(`Note: per-agent disk limits are off: ${noDisk} Agents share the data folder's space. Fix it and run setup again to turn them on.`);
  const env = serverEnvFile(port, "default", noDisk === undefined);
  if (!(await step(`env file ${SERVER_ENV_FILE} (0600, ${SERVER_USER})`, async () => {
    if (io.read(SERVER_ENV_FILE) === env) return "kept  ";
    io.mkdir(dirname(SERVER_ENV_FILE), 0o755);
    io.write(SERVER_ENV_FILE, env, 0o600);
    return (await sh("chown", [`${SERVER_USER}:${SERVER_USER}`, SERVER_ENV_FILE])) && (await sh("chmod", ["600", SERVER_ENV_FILE]));
  }))) return 1;

  // (3) the unit, written now and started after the first sign-in below so the watchdog never loops on an unset-up install
  const unitText = serverUnit(io.launcher, io.path);
  const unitChanged = io.read(SERVER_UNIT_FILE) !== unitText;
  if (!(await step(`unit ${SERVER_UNIT_FILE}`, async () => {
    if (!unitChanged) return "kept  ";
    io.write(SERVER_UNIT_FILE, unitText, 0o644);
    return sh("systemctl", ["daemon-reload"]);
  }))) return 1;

  // The agent's browser runs only under the orcie-browser AppArmor profile (D58). On a Linux host with AppArmor, load it now (root, the
  // profile checked against the shipped hash first); the unit reloads it at every start. No AppArmor: nothing to do, doctor says so.
  // QA-2 [automapal-orcie-be]: every outcome is a line of its own, so the closing note goes by whether it loaded (step() is true for all).
  let loaded = false;
  if (io.exists("/sys/kernel/security/apparmor") && (await step(`browser AppArmor profile ${APPARMOR_FILE}`, async () => {
    // Q189 [automapal-orcie-be-3]: the profile this build carries, not a file under io.root: a release is one binary and RELEASE.
    const shipped = shippedProfile(io.profileText);
    if (shipped === undefined) return "refused  (differs from the shipped profile; reinstall Orcie)";
    const bytes = shipped.toString("utf8");
    // #190 [automapal-orcie-be]: a kernel with AppArmor but no apparmor package (Debian minimal, some cloud images) has neither
    // apparmor_parser nor /etc/apparmor.d. Say so instead of writing into a missing folder (setup crashed there, the unit written
    // but the service never started).
    if (!systemBin("apparmor_parser", io.path, io.exists).includes("/")) return "skipped  (apparmor_parser is not installed: install the apparmor package, then run this command again)";
    io.mkdir(dirname(APPARMOR_FILE), 0o755);
    if (io.read(APPARMOR_FILE) !== bytes) io.write(APPARMOR_FILE, bytes, 0o644);
    loaded = await sh("apparmor_parser", ["-r", APPARMOR_FILE]);
    return loaded ? "loaded  " : "failed  (the browser stays off; run `sudo apparmor_parser -r " + APPARMOR_FILE + "`)";
  })) && !loaded) say("The browser profile was not loaded; agents answer with their browser off.");

  // (5) the D86 headless steps, as the service user: AI sign-in, the build check, and the name when given
  // #194: the first-run server (`setup` ends with `up`) runs with the env file's disk switch, not with limits the box can't hold.
  const asUser = (args: string[]) => io.run("runuser", ["-u", SERVER_USER, "--", "env", ...DROP_ENV, `HOME=${SERVER_HOME}`, `XDG_CONFIG_HOME=${SERVER_CONFIG}`, `ORCIE_DATA_DIR=${SERVER_DATA}`, "ORCIE_WORKSPACE=default", `ORCIE_PORT=${port}`, "ORCIE_SERVER_MODE=1", "ORCIE_FIRST_RUN=1", ...(noDisk === undefined ? [] : ["ORCIE_DISK_LIMIT=0"]), `PATH=${io.path}`, io.launcher, ...args], { inherit: true });
  await io.run("systemctl", ["stop", "orcie.service"]); // a re-run on a live install: the watchdog must not run beside the first-run steps
  say("\nNow the first-run steps, as the orcie user (AI sign-in, then the name and two-step)...");
  if ((await asUser(["setup", "--docker", `--port=${port}`, ...(flags.yes ? ["--yes"] : [])])).code !== 0) { say("Setup as orcie did not finish. The service is not started; fix the message above and run this command again."); return 1; }
  if (flags.name !== undefined && (await asUser(["public", "on", flags.name])).code !== 0) { say(`Could not set the name ${flags.name}. Run \`sudo orcie public on <name>\` later.`); }
  await asUser(["down"]); // setup started it for the first-run steps; the unit takes over from here
  io.remove(`${SERVER_DATA}/stopped`); // `down` leaves the owner-stopped mark, and the watchdog would then never start the server
  if (!(await step("service enabled and started", async () => (await sh("systemctl", ["enable", "--now", "orcie.service"]))))) return 1;

  // #187 walk, the owner's acceptance rule (2026-12-18): one `sudo orcie setup --server` ends with the service answering and one link
  // that opens Orcie from any device on the home network. Everything below waits for the service first: setup stopped its own
  // first-run server, so a link or a cloud link made before the unit answers is dead ("Could not reach the server", a 401 link).
  say("\nWaiting for the Orcie service to answer (up to 60 s)...");
  if ((await asUser(["wait", "--timeout=60"])).code !== 0) {
    say("The Orcie service didn't answer within 60 s. See why with `sudo journalctl -u orcie.service -n 50 --no-pager`, then run `sudo orcie restart` and `sudo orcie lan link`.");
    return 1;
  }
  // The cloud link (https on the home network, and the account) is optional and needs a person's typed answer: never under --yes or
  // without a terminal. A failed or skipped link never stops setup: the link below is then plain http.
  let linked = false;
  if (flags.yes !== true && io.interactive) {
    say("\nOptional: link this server to your Automapal account (Google or email) for an encrypted https address on your home network.");
    linked = (await asUser(["connect", "--from-setup", ...(flags.name !== undefined ? [`--name=${flags.name}`] : [])])).code === 0;
    if (!linked) say("Not linked to the cloud; setup goes on with a plain-http link.");
  }
  // The home network is on after setup (owner, #187): that link is how Orcie is opened on a box with no screen.
  const on = (await asUser(["lan", "on", "--wait"])).code === 0;
  const got = on ? await io.run("runuser", ["-u", SERVER_USER, "--", "env", ...DROP_ENV, `HOME=${SERVER_HOME}`, `XDG_CONFIG_HOME=${SERVER_CONFIG}`, `ORCIE_DATA_DIR=${SERVER_DATA}`, "ORCIE_WORKSPACE=default", `ORCIE_PORT=${port}`, "ORCIE_SERVER_MODE=1", "ORCIE_FIRST_RUN=1", `PATH=${io.path}`, io.launcher, "lan", "link", "--url"]) : undefined;
  const urls = (got?.stdout ?? "").trim().split("\n").map((l) => l.trim()).filter((l) => /^https?:\/\/\S+$/.test(l));
  // #187 re-walk: a cloud VM (point-to-point interfaces only) has no home-network link; `lan link --url` exits 2 with the cloud address
  // when the box is linked, 1 with the reason when it isn't.
  const noLan = got !== undefined && got.code !== 0 && got.stdout.includes(NO_LAN_INTERFACE);
  const link = got?.code === 0 ? got.stdout.trim().split("\n").map((l) => l.trim()).filter((l) => /^https?:\/\/\S+$/.test(l)).at(-1) : undefined;
  if (noLan && got?.code === 2 && urls.length) {
    say(`\n${NO_LAN_INTERFACE}`);
    say(`Open Orcie from anywhere: ${urls.at(-1)} (you sign in with your Automapal account).`);
  } else if (noLan) {
    say(`\n${NO_LAN_INTERFACE} Orcie runs on http://127.0.0.1:${port}; from another computer use an SSH tunnel (\`ssh -L ${port}:127.0.0.1:${port} <this box>\`), then open this link there:`);
    await asUser(["signin"]);
  } else if (link) {
    say(`\nOpen this on any device on your network: ${link}`);
    say("It works once, within 10 minutes. `sudo orcie lan link` gives a new one.");
  } else {
    // No home-network link (no private address, or `lan on` failed): the one link left is this machine's own.
    say(`\nHome network access is not on (see above). Orcie runs on http://127.0.0.1:${port}; from another computer use an SSH tunnel (\`ssh -L ${port}:127.0.0.1:${port} <this box>\`), then open this link there:`);
    await asUser(["signin"]);
  }
  // #180: a failed, skipped or --yes cloud link says it once, here at the end (a cloud VM's cloud address means it is linked).
  if (!linked && !link?.startsWith("https://") && !(noLan && got?.code === 2 && urls.length)) say("Not linked to the cloud, so the link is plain http: run `sudo orcie connect` to get the https link.");
  say("Next: sign in to an AI provider on the page (Settings → AI providers). `sudo orcie status` shows the service; run later commands with `sudo orcie <command>`.");
  return 0;
}

/** The server's Docker namespace (D48) from its settings, or undefined when it never ran in Docker mode (no containers to find). */
function serverNamespace(io: ServerIo): string | undefined {
  try { const n = (JSON.parse(io.read(`${SERVER_DATA}/settings.json`) ?? "") as { dockerNamespace?: unknown }).dockerNamespace; return typeof n === "string" && /^[a-z0-9]{1,40}$/.test(n) ? n : undefined; } catch { return undefined; }
}

export async function serverUninstall(given: ServerIo, flags: ServerFlags = {}): Promise<number> {
  const io = onSystemPath(given);
  const say = io.log;
  if (io.platform !== "linux") { say(io.platform === "win32" ? "--server is for a Linux box; there is no server install on Windows. Nothing changed." : "--server is for a Linux box. Nothing changed."); return 1; }
  if (io.uid !== 0) { say("Run `sudo orcie uninstall --server`. Nothing changed."); return 1; }
  if (!io.exists(SERVER_ENV_FILE) && !io.exists(SERVER_UNIT_FILE)) { say("There is no server install here. Nothing changed."); return 1; }
  if (flags.purge === true) {
    if (!io.interactive) { say("--purge asks you to type the user name, and there is no terminal. Nothing changed."); return 1; }
    if ((await io.ask(`This deletes ${SERVER_HOME} (every agent, memory and key) and the ${SERVER_USER} user. Type ${SERVER_USER} to go on`)).trim() !== SERVER_USER) { say("Not confirmed. Nothing changed."); return 1; }
  }
  if (io.exists(SERVER_UNIT_FILE)) {
    await io.run("systemctl", ["disable", "--now", "orcie.service"]);
    io.remove(SERVER_UNIT_FILE); say(`removed ${SERVER_UNIT_FILE}`);
    await io.run("systemctl", ["daemon-reload"]);
  }
  // #190 [automapal-orcie-be-4]: the agents' containers and networks go here (the server stops them as it stops; Docker
  // would still start an `unless-stopped` one that was running when the server was killed), as `orcie uninstall` step 1 does:
  // by this install's namespace (D48, which `up` writes into the settings) and its label only, after the unit has stopped.
  // Their volumes hold agent data, so they go only with --purge.
  const ns = serverNamespace(io);
  if (ns !== undefined) {
    const r = await createDockerRuntime({ workspaceId: ns, exec: (argv) => io.run("docker", argv) }).removeWorkspace?.({ volumes: flags.purge === true }).catch(() => undefined);
    // 1290 follow-up [automapal-orcie-be-4]: an rm, inspect or list that failed is named, with the commands that remove the rest
    // (the namespace is [a-z0-9] only, so the hint needs no quoting).
    const f = `--filter label=${WORKSPACE_LABEL}=${ns}`;
    const hint = `docker rm --force $(docker ps --all --quiet ${f}); docker network rm $(docker network ls --quiet ${f})${flags.purge ? `; docker volume rm $(docker volume ls --quiet ${f})` : ""}`;
    say(r ? `removed ${r.containers} agent container(s), ${r.networks} network(s)${flags.purge ? `, ${r.volumes} volume(s)` : "; their volumes are kept with the data"}` : `Docker didn't answer, so the agents' containers are left as they are. Once it runs, remove them with: ${hint}`);
    if (r?.left) say(`Docker didn't remove everything: ${r.left.join(", ")} left. Check that Docker is running, then remove them with: ${hint}`);
  }
  if (io.exists(SERVER_ENV_FILE)) { io.remove(SERVER_ENV_FILE); say(`removed ${SERVER_ENV_FILE}`); }
  // #190 [automapal-orcie-be-4]: setup put the browser's profile in /etc/apparmor.d, which loads it at every boot: unload it and take
  // the file away too (a later setup writes and loads it again).
  if (io.exists(APPARMOR_FILE)) {
    await io.run("apparmor_parser", ["-R", APPARMOR_FILE]); // not loaded (or no AppArmor any more): the file still goes
    io.remove(APPARMOR_FILE); say(`removed ${APPARMOR_FILE}`);
  }
  if (flags.purge === true) {
    io.remove(SERVER_HOME, true); say(`removed ${SERVER_HOME}`);
    if ((await io.run("userdel", [SERVER_USER])).code === 0) say(`removed user ${SERVER_USER}`);
  } else say(`kept ${SERVER_HOME} and the ${SERVER_USER} user (add --purge to remove them).`);
  // #190 [automapal-orcie-be-4]: the env file's folder goes too, but only when nothing else is in it (rmdir refuses a non-empty one).
  if (io.exists(SERVER_ETC)) say((await io.run("rmdir", [SERVER_ETC])).code === 0 ? `removed ${SERVER_ETC}` : `kept ${SERVER_ETC} (it has other files in it)`);
  if (flags.purge === true) {
    const img = await removeOrcieImages(io);
    say(img === undefined ? "Docker didn't answer, so Orcie's images are left as they are." : img.kept ? `removed ${img.removed} Orcie image(s); kept ${img.kept} a container still uses` : `removed ${img.removed} Orcie image(s)`);
  }
  return 0;
}

/** The names Orcie gives the images it pulls or builds (D48: `orcie-agent:<build tag>` and the like). */
export const ORCIE_IMAGE_NAME = /^orcie-(agent|agent-codex|agent-gemini|browser|connectors):[A-Za-z0-9_.-]+$/;

/**
 * #190 [automapal-orcie-be-4]: `uninstall --server --purge` removes the images Orcie pulled or built: an image goes only when
 * its name is one of Orcie's AND it carries Orcie's build label (D47), so another product's `orcie-agent` image is never touched.
 * Never --force: Docker keeps an image a container still uses, and that is counted. Undefined when Docker doesn't answer.
 */
async function removeOrcieImages(io: ServerIo): Promise<{ removed: number; kept: number } | undefined> {
  const ls = await io.run("docker", ["image", "ls", "--format", "{{.Repository}}:{{.Tag}}"]).catch(() => undefined);
  if (ls?.code !== 0) return undefined;
  let removed = 0; let kept = 0;
  for (const n of ls.stdout.split("\n").map((x) => x.trim()).filter((x) => ORCIE_IMAGE_NAME.test(x))) {
    const b = await io.run("docker", ["image", "inspect", "--format", `{{ index .Config.Labels "${IMAGE_BUILD_LABEL}" }}`, n]);
    const build = b.code === 0 ? b.stdout.trim() : "";
    if (!build || build === "<no value>") continue; // not built or pulled by Orcie
    if ((await io.run("docker", ["image", "rm", n])).code === 0) removed++; else kept++;
  }
  return { removed, kept };
}
