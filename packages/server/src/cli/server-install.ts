// D117: a team Orcie on a Linux box with no desktop, as a system service. `sudo orcie setup` (root on Linux is server mode; `--server` still works; #231: it implies --headless) makes the system
// user `orcie`, its data folder and env file, and a hardened systemd unit; `sudo orcie uninstall --server` takes them away again.
// Every side effect goes through `ServerIo`, so the steps and the unit text are tested with fakes. Later commands (`sudo orcie
// <cmd>`) re-run as `orcie` in the launcher script (`orcie`), which reads the same env file.
// Author: automapal-backend-dev-2.
import { createHash } from "node:crypto";
import { BROWSER_PROFILE_FILE, BROWSER_PROFILE_SHA256 } from "./vm-harden.js";
import { dirname } from "node:path";

export const SERVER_USER = "orcie";
/** The service user's home and state root (0700). The data folder and the config folder (the server key) are siblings in it:
 *  the server refuses a key file inside the data folder, so a backup of the data never carries the key. */
export const SERVER_HOME = "/var/lib/orcie";
export const SERVER_DATA = `${SERVER_HOME}/data`;
export const SERVER_CONFIG = `${SERVER_HOME}/config`;
export const SERVER_ENV_FILE = "/etc/orcie/orcie.env";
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
  readonly read: (p: string) => string | undefined;
  readonly write: (p: string, content: string, mode: number) => void;
  readonly mkdir: (p: string, mode: number) => void;
  readonly remove: (p: string, recursive?: boolean) => void;
  readonly run: (cmd: string, args: readonly string[], opts?: { inherit?: boolean }) => Promise<{ code: number; stdout: string; stderr: string }>;
  readonly ask: (question: string) => Promise<string>;
  readonly log: (line: string) => void;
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

/** The env file: only where the data is, which workspace and the port. Never a secret (the token and keys stay in the data folder). */
export function serverEnvFile(port: number, workspace = "default"): string {
  return `ORCIE_DATA_DIR=${SERVER_DATA}\nORCIE_WORKSPACE=${workspace}\nORCIE_PORT=${port}\nORCIE_SERVER_MODE=1\n`;
}

/** The system unit: `orcie watch` as the service user from boot, restarted whenever it exits, logging to journald. */
/** Where the browser's AppArmor profile lives on a Linux server (Ubuntu loads /etc/apparmor.d at boot). */
export const APPARMOR_FILE = "/etc/apparmor.d/orcie-browser";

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

export async function serverSetup(io: ServerIo, flags: ServerFlags = {}): Promise<number> {
  const say = io.log;
  if (io.platform === "darwin") { say("--server is for a Linux box. On a Mac, run `orcie setup`. Nothing changed."); return 1; }
  if (io.platform === "win32") { say("--server is for a Linux box (Ubuntu, Debian). On Windows, run `orcie setup`. Nothing changed."); return 1; }
  if (io.platform !== "linux") { say("--server works on Ubuntu 22.04/24.04 and Debian 12. Nothing changed."); return 1; }
  if (io.uid !== 0) { say("This installs a system service: run `sudo orcie setup`. Nothing changed."); return 1; }
  if (!supportedOs(io.read("/etc/os-release") ?? "") || !["x64", "arm64"].includes(io.arch)) { say("--server supports Ubuntu 22.04/24.04 and Debian 12 on x86_64 or arm64. Nothing changed."); return 1; }
  if (!io.interactive && flags.yes !== true) { say("There is no terminal to ask on: run it again with --yes to go ahead. Nothing changed."); return 1; }
  if (!io.exists("/run/systemd/system")) { say("This box does not run systemd, which the service needs. Nothing changed."); return 1; }
  if (/^\/(home|root)(\/|$)/.test(io.root) || /^\/(home|root)(\/|$)/.test(io.launcher)) { say(`Orcie is installed under ${io.root}, which the service can't read (it runs with home folders hidden). Install it system-wide and run setup again: sudo sh install.sh, which installs to /opt/orcie and /usr/local/bin as root. Nothing changed.`); return 1; }
  const prog = io.stat(io.root);
  if (prog === undefined || prog.uid !== 0 || (prog.mode & 0o022) !== 0) { say(`The program folder ${io.root} must be owned by root and not writable by anyone else, so the service user can't change the code it runs. Install it as root (sudo sh install.sh, which installs to /opt/orcie and /usr/local/bin as root). Nothing changed.`); return 1; }
  const bad = [io.launcher, io.path].find(unsafeForUnit);
  if (bad !== undefined) { say(`A path has a character a systemd unit can't hold safely (${JSON.stringify(bad)}). Nothing changed.`); return 1; }
  if (flags.port !== undefined && !(Number.isInteger(flags.port) && flags.port >= 1024 && flags.port <= 65535)) { say("--port must be 1024 to 65535. Nothing changed."); return 1; }
  if ((await io.run("docker", ["--version"])).code !== 0) { say("Docker is not installed. Install it from the distro's packages (apt install docker.io) and run setup again. Nothing changed."); return 1; }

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
  const env = serverEnvFile(port);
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
  // file checked against the shipped hash first); the unit reloads it at every start. No AppArmor: nothing to do, doctor says so.
  if (io.exists("/sys/kernel/security/apparmor") && !(await step(`browser AppArmor profile ${APPARMOR_FILE}`, async () => {
    const src = `${io.root}/${BROWSER_PROFILE_FILE}`;
    const bytes = io.read(src);
    if (bytes === undefined) return "missing  (the browser stays off; reinstall Orcie)";
    if (createHash("sha256").update(bytes).digest("hex") !== BROWSER_PROFILE_SHA256) return "refused  (differs from the shipped profile; reinstall Orcie)";
    if (io.read(APPARMOR_FILE) !== bytes) io.write(APPARMOR_FILE, bytes, 0o644);
    return (await sh("apparmor_parser", ["-r", APPARMOR_FILE])) ? "loaded  " : "failed  (the browser stays off; run `sudo apparmor_parser -r " + APPARMOR_FILE + "`)";
  }))) say("The browser profile was not loaded; agents answer with their browser off.");

  // (5) the D86 headless steps, as the service user: AI sign-in, the build check, and the name when given
  const asUser = (args: string[]) => io.run("runuser", ["-u", SERVER_USER, "--", "env", `HOME=${SERVER_HOME}`, `XDG_CONFIG_HOME=${SERVER_CONFIG}`, `ORCIE_DATA_DIR=${SERVER_DATA}`, "ORCIE_WORKSPACE=default", `ORCIE_PORT=${port}`, "ORCIE_SERVER_MODE=1", "ORCIE_FIRST_RUN=1", `PATH=${io.path}`, io.launcher, ...args], { inherit: true });
  await io.run("systemctl", ["stop", "orcie.service"]); // a re-run on a live install: the watchdog must not run beside the first-run steps
  say("\nNow the first-run steps, as the orcie user (AI sign-in, then the name and two-step)...");
  if ((await asUser(["setup", "--docker", `--port=${port}`, ...(flags.yes ? ["--yes"] : [])])).code !== 0) { say("Setup as orcie did not finish. The service is not started; fix the message above and run this command again."); return 1; }
  if (flags.name !== undefined && (await asUser(["public", "on", flags.name])).code !== 0) { say(`Could not set the name ${flags.name}. Run \`sudo orcie public on <name>\` later.`); }
  await asUser(["down"]); // setup started it for the first-run steps; the unit takes over from here
  io.remove(`${SERVER_DATA}/stopped`); // `down` leaves the owner-stopped mark, and the watchdog would then never start the server
  if (!(await step("service enabled and started", async () => (await sh("systemctl", ["enable", "--now", "orcie.service"]))))) return 1;

<<<<<<< HEAD
  // D136 setup question, then D143: who should reach Orcie. Asked only with a terminal and no --yes (nothing but a person's typed
  // answer widens access). Without one: this machine only, and the later commands are named.
  // A refusal or a skip never fails setup.
  if (flags.yes === true || !io.interactive) say("\nOrcie answers on this machine only for now.");
  else {
    say("\nWho should reach Orcie?\n  1  This machine only\n  2  My home network\n  3  Anywhere (link your Automapal account, Google or email)");
    let pick = "";
    for (let tries = 0; tries < 3 && !/^[123]$/.test(pick); tries++) {
      pick = (await io.ask("Choose 1, 2 or 3 [1]")).trim() || "1";
      if (!/^[123]$/.test(pick)) say("Please type 1, 2 or 3.");
    }
    if (!/^[123]$/.test(pick)) pick = "1";
    if (pick === "1") say("Orcie answers on this machine only (127.0.0.1).");
    else {
      await asUser(["wait"]);
      // Both 2 and 3 link the account first (connect asks the two-step y/N and the name, shows the code, and links once it is approved on the page). The home
      // network (2) then goes on: `lan on --wait` waits up to 90 s for the HTTPS name, and `lan link` prints the one https link (no two-step
      // needed there). A failed or skipped link never fails setup; the home-network step then says what is missing.
      const linked = (await asUser(["connect", ...(flags.name !== undefined ? [`--name=${flags.name}`] : [])])).code === 0;
      // #180: option 2 still turns the home network on unlinked, so it doesn't say "this machine only"; it closes with the connect line.
      if (!linked && pick === "3") say("Not linked. The server keeps running and answers on this machine only (127.0.0.1).");
      if (pick === "2") {
        if ((await asUser(["lan", "on", "--wait"])).code !== 0) say("Home network access is not on.");
        else if ((await asUser(["lan", "link"])).code !== 0) say("The home-network sign-in link could not be made. For recovery, run `sudo orcie lan link`."); // setup normally makes this link itself
        if (!linked) say("Not linked yet; run server setup again to retry cloud linking.");
      }
    }
  }
  // #187 walk: the sign-in link comes from the service that now runs (the first-run server's link died with it), once it answers.
  say(`\nOrcie runs as a system service on http://127.0.0.1:${port} only.`);
  say(`On a box with no screen, open it from your own computer through an SSH tunnel (\`ssh -L ${port}:127.0.0.1:${port} <this box>\`, then http://127.0.0.1:${port}).`);
  if ((await asUser(["wait"])).code === 0) await asUser(["signin"]); // prints a fresh one-time link from the service
  else say("The service didn't answer yet: `sudo orcie status` shows it, and `sudo orcie signin` gives a sign-in link once it does.");
  say("Next: `sudo orcie status`, `sudo orcie signin` for a new sign-in link, then sign in to an AI provider on the page (Settings → AI providers).");
  say("Run later commands with `sudo orcie <command>`; they re-run as the orcie user.");
=======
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
    linked = (await asUser(["connect", ...(flags.name !== undefined ? [`--name=${flags.name}`] : [])])).code === 0;
    if (!linked) say("Not linked: the link below is plain http. `sudo orcie connect` adds https later.");
  }
  // The home network is on after setup (owner, #187): that link is how Orcie is opened on a box with no screen.
  const on = (await asUser(["lan", "on", "--wait"])).code === 0;
  const got = on ? await io.run("runuser", ["-u", SERVER_USER, "--", "env", `HOME=${SERVER_HOME}`, `XDG_CONFIG_HOME=${SERVER_CONFIG}`, `ORCIE_DATA_DIR=${SERVER_DATA}`, "ORCIE_WORKSPACE=default", `ORCIE_PORT=${port}`, "ORCIE_SERVER_MODE=1", "ORCIE_FIRST_RUN=1", `PATH=${io.path}`, io.launcher, "lan", "link", "--url"]) : undefined;
  const link = got?.code === 0 ? got.stdout.trim().split("\n").map((l) => l.trim()).filter((l) => /^https?:\/\/\S+$/.test(l)).at(-1) : undefined;
  if (link) {
    say(`\nOpen this on any device on your network: ${link}`);
    say("It works once, within 10 minutes. `sudo orcie lan link` gives a new one." + (linked || link.startsWith("https://") ? "" : " Optional later: `sudo orcie connect` for an https address."));
  } else {
    // No home-network link (no private address, or `lan on` failed): the one link left is this machine's own.
    say(`\nHome network access is not on (see above). Orcie runs on http://127.0.0.1:${port}; from another computer use an SSH tunnel (\`ssh -L ${port}:127.0.0.1:${port} <this box>\`), then open this link there:`);
    await asUser(["signin"]);
  }
  say("Next: sign in to an AI provider on the page (Settings → AI providers). `sudo orcie status` shows the service; run later commands with `sudo orcie <command>`.");
>>>>>>> origin/main
  return 0;
}

export async function serverUninstall(io: ServerIo, flags: ServerFlags = {}): Promise<number> {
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
  if (io.exists(SERVER_ENV_FILE)) { io.remove(SERVER_ENV_FILE); say(`removed ${SERVER_ENV_FILE}`); }
  if (flags.purge === true) {
    io.remove(SERVER_HOME, true); say(`removed ${SERVER_HOME}`);
    if ((await io.run("userdel", [SERVER_USER])).code === 0) say(`removed user ${SERVER_USER}`);
  } else say(`kept ${SERVER_HOME} and the ${SERVER_USER} user (add --purge to remove them).`);
  return 0;
}
