// Autostart at login and the watchdog (docs/GAPS.md, Setup rows; the old Orcie's scripts/watchdog.sh, which had to be started
// by hand in tmux). `orcie watch` keeps this install's server up; `orcie autostart on` has macOS run it at login, and again if
// it ever exits (launchd KeepAlive). Side effects go through `Deps` and `AutostartDeps`, so the flows are tested with fakes.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { down, namespaceFor, readPid, readSettings, stoppedMark, up, type Deps } from "./ops.js";

export interface AutostartDeps {
  /** "darwin", "linux", ... */
  readonly platform: string;
  /** The user's home folder; the LaunchAgent goes in ~/Library/LaunchAgents. */
  readonly home: string;
  /** The user id, for launchctl's gui/<uid> domain. */
  readonly uid?: number | undefined;
  /** The command a login should run: the `orcie` launcher as the user calls it (a brew link stays valid across upgrades). */
  readonly launcher: string;
  /** PATH for the LaunchAgent: launchd's own has neither Node nor Docker. */
  readonly path: string;
  /** The user's login name (Linux: `loginctl enable-linger <user>`). */
  readonly user?: string;
  /** Whether a person can answer a sudo password prompt; without one, sudo runs with -n and fails at once (QA). */
  readonly tty?: boolean;
  /** Windows (audit B5): this user's SID for the task's logon trigger, Node, the release root and a temp folder for the XML. */
  readonly win?: { readonly sid: string; readonly node: string; readonly root: string; readonly tmp: string };
}

/** One LaunchAgent per install (its Docker namespace), so a second stack on the machine gets its own. */
export const labelFor = (d: Deps): string => `com.automapal.orcie.${readSettings(d)?.dockerNamespace ?? namespaceFor(d.dataDir)}`;
const plistFor = (a: AutostartDeps, label: string) => join(a.home, "Library/LaunchAgents", `${label}.plist`);
export const watchLog = (d: Deps) => join(d.dataDir, "watch.log");

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The LaunchAgent: runs `orcie watch` at login and again whenever it exits; only this install's settings are passed. */
export function plist(d: Deps, a: AutostartDeps, label: string): string {
  const env: Record<string, string> = { ORCIE_DATA_DIR: d.dataDir, ORCIE_WORKSPACE: d.workspaceId, PATH: a.path, HOME: a.home };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(a.launcher)}</string><string>watch</string></array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${k}</key><string>${xml(v)}</string>`).join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(watchLog(d))}</string>
  <key>StandardErrorPath</key><string>${xml(watchLog(d))}</string>
</dict>
</plist>
`;
}

/** Linux (D86): a systemd user unit per install, never a system one. */
export const unitNameFor = (d: Deps): string => `orcie-${readSettings(d)?.dockerNamespace ?? namespaceFor(d.dataDir)}.service`;
const unitFileFor = (a: AutostartDeps, name: string) => join(a.home, ".config/systemd/user", name);
/** A value systemd would read differently than written (quotes, escapes, specifiers, variables, white space, line breaks). */
const unsafeForUnit = (v: string) => /["\\$%`\s]/.test(v);

/** The user unit: `orcie watch` from boot (with linger) and again whenever it exits; only this install's settings are passed. */
export function unit(d: Deps, a: AutostartDeps): string {
  const env: Record<string, string> = { ORCIE_DATA_DIR: d.dataDir, ORCIE_WORKSPACE: d.workspaceId, PATH: a.path, HOME: a.home };
  return `[Unit]
Description=Orcie (${d.dataDir})
After=network-online.target

[Service]
ExecStart="${a.launcher}" watch
${Object.entries(env).map(([k, v]) => `Environment="${k}=${v}"`).join("\n")}
Restart=always
RestartSec=30
UMask=0077
StandardOutput=append:${watchLog(d)}
StandardError=append:${watchLog(d)}

[Install]
WantedBy=default.target
`;
}

async function autostartLinux(d: Deps, a: AutostartDeps, sub: string): Promise<number> {
  const name = unitNameFor(d), file = unitFileFor(a, name);
  const sc = (...args: string[]) => d.run("systemctl", ["--user", ...args]);
  switch (sub) {
    case "on": {
      const bad = [d.dataDir, d.workspaceId, a.path, a.home, a.launcher, watchLog(d)].find(unsafeForUnit);
      if (bad !== undefined) { d.log(`Not turning autostart on: a path has a character a systemd unit can't hold safely (${JSON.stringify(bad)}). Nothing changed.`); return 1; }
      // Only this user can read the data (service token, keys, the vault): the folder 0700, the token 0600 (lead).
      chmodSync(d.dataDir, 0o700);
      if (existsSync(join(d.dataDir, "service-token"))) chmodSync(join(d.dataDir, "service-token"), 0o600);
      mkdirSync(join(a.home, ".config/systemd/user"), { recursive: true });
      writeFileSync(file, unit(d, a), { mode: 0o644 });
      await sc("daemon-reload");
      const r = await sc("enable", "--now", name);
      if (r.code !== 0) { rmSync(file, { force: true }); await sc("daemon-reload"); d.log(`systemd refused the user service (${r.stderr.trim() || `systemctl exit ${r.code}`}). Nothing else changed.`); return 1; }
      d.log(`Autostart is on: the watchdog runs as your user (${name}) and restarts Orcie if it stops answering. Its log: ${watchLog(d)}`);
      // A user service starts at boot only for a lingering user; otherwise a headless box that reboots stays down until someone
      // logs in (QA). Linger is asked for without sudo first; sudo only after saying so and printing the command.
      const user = a.user ?? "";
      const linger = user ? (await d.run("loginctl", ["show-user", user, "--property=Linger"])).stdout.trim() : "";
      if (user && linger !== "Linger=yes") {
        d.log(`So it also starts after a reboot with nobody logged in, ${user} needs "linger": loginctl enable-linger ${user}`);
        let ok = (await d.run("loginctl", ["enable-linger", user])).code === 0;
        if (!ok) {
          d.log(`That needs an administrator. Running: sudo${a.tty ? "" : " -n"} loginctl enable-linger ${user}`);
          ok = (await d.run("sudo", [...(a.tty ? [] : ["-n"]), "loginctl", "enable-linger", user])).code === 0;
        }
        d.log(ok ? "Linger is on: Orcie starts at boot." : `Linger is still off: Orcie starts when ${user} logs in. Run sudo loginctl enable-linger ${user} to start it at boot.`);
      }
      d.log("Turn it off with `orcie autostart off` (Orcie keeps running).");
      return 0;
    }
    case "off": {
      const had = existsSync(file);
      if (had) await sc("disable", "--now", name);
      rmSync(file, { force: true });
      if (had) await sc("daemon-reload");
      d.log(had ? "Autostart is off. Orcie keeps running until `orcie down`. (Linger, if on, is left as it was.)" : "Autostart was not on.");
      return 0;
    }
    case "status": {
      const on = existsSync(file), live = on && (await sc("is-active", "--quiet", name)).code === 0;
      d.log(on ? `Autostart: on${live ? ", watchdog running" : ", watchdog not running (run `orcie autostart on`)"}.` : "Autostart: off. Run `orcie autostart on` to start Orcie at boot and keep it running.");
      return 0;
    }
    default:
      d.log("Usage: orcie autostart on | off | status");
      return 1;
  }
}

export const taskNameFor = (d: Deps): string => `Orcie-${readSettings(d)?.dockerNamespace ?? namespaceFor(d.dataDir)}`;

/**
 * Windows (audit B5): a Task Scheduler task at this user's logon, least privilege, no admin. A console program started by a
 * task gets a visible window for as long as it runs, so the task runs `login-start.js`, which starts `orcie watch` hidden
 * (windowsHide, detached) and exits.
 */
export function taskXml(d: Deps, w: NonNullable<AutostartDeps["win"]>): string {
  const script = join(w.root, "packages", "server", "dist", "cli", "login-start.js");
  const args = [script, d.dataDir, d.workspaceId].map((v) => `"${v}"`).join(" ");
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>${xml(`Orcie (${d.dataDir})`)}</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${xml(w.sid)}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>${xml(w.sid)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT5M</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xml(w.node)}</Command><Arguments>${xml(args)}</Arguments><WorkingDirectory>${xml(w.root)}</WorkingDirectory></Exec></Actions>
</Task>
`;
}

async function autostartWindows(d: Deps, a: AutostartDeps, sub: string): Promise<number> {
  const w = a.win;
  if (!w) { d.log("Autostart on Windows needs this user's account id; nothing changed."); return 1; }
  const name = taskNameFor(d);
  const exists = async () => (await d.run("schtasks", ["/Query", "/TN", name])).code === 0;
  switch (sub) {
    case "on": {
      // A quote can't be written inside a Windows command-line argument; Windows paths never hold one.
      const bad = [d.dataDir, d.workspaceId, w.node, w.root].find((v) => /["\r\n\0]/.test(v));
      if (bad !== undefined) { d.log(`Not turning autostart on: a path has a character a Windows task can't hold (${JSON.stringify(bad)}). Nothing changed.`); return 1; }
      const file = join(w.tmp, `${name}.xml`);
      writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml(d, w), "utf16le")]), { mode: 0o600 }); // schtasks reads UTF-16
      try {
        const r = await d.run("schtasks", ["/Create", "/TN", name, "/XML", file, "/F"]);
        if (r.code !== 0) { d.log(`Windows refused the logon task (${r.stderr.trim() || `schtasks exit ${r.code}`}). Nothing else changed.`); return 1; }
      } finally { rmSync(file, { force: true }); }
      d.log(`Autostart is on: Orcie starts when you log in, and the watchdog restarts it if it stops answering. Its log: ${watchLog(d)}`);
      d.log("Turn it off with `orcie autostart off` (Orcie keeps running).");
      return 0;
    }
    case "off": {
      if (!(await exists())) { d.log("Autostart was not on."); return 0; }
      const r = await d.run("schtasks", ["/Delete", "/TN", name, "/F"]);
      if (r.code !== 0) { d.log(`Windows didn't remove the logon task (${r.stderr.trim() || `schtasks exit ${r.code}`}).`); return 1; }
      d.log("Autostart is off. Orcie keeps running until `orcie down`.");
      return 0;
    }
    case "status":
      d.log((await exists()) ? "Autostart: on (Orcie starts when you log in)." : "Autostart: off. Run `orcie autostart on` to start Orcie when you log in.");
      return 0;
    default:
      d.log("Usage: orcie autostart on | off | status");
      return 1;
  }
}

/** `orcie autostart on | off | status`: a LaunchAgent on macOS, a systemd user service on Linux, a logon task on Windows. */
export async function autostart(d: Deps, a: AutostartDeps, args: readonly string[]): Promise<number> {
  const sub = args[0] ?? "status";
  if (a.platform === "win32") {
    if (!readSettings(d)) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
    return autostartWindows(d, a, sub);
  }
  if (a.platform === "linux") {
    if (!readSettings(d)) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
    return autostartLinux(d, a, sub);
  }
  if (a.platform !== "darwin") { d.log("Autostart works on macOS, Linux and Windows."); return 1; }
  if (a.uid === undefined) { d.log("Autostart on a Mac needs the user id, and this system gives none. Nothing changed."); return 1; }
  if (!readSettings(d)) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  const label = labelFor(d), file = plistFor(a, label), domain = `gui/${a.uid}`;
  const loaded = async () => (await d.run("launchctl", ["print", `${domain}/${label}`])).code === 0;
  switch (sub) {
    case "on": {
      if (await loaded()) await d.run("launchctl", ["bootout", `${domain}/${label}`]); // pick up a new launcher or PATH
      mkdirSync(join(a.home, "Library/LaunchAgents"), { recursive: true });
      writeFileSync(file, plist(d, a, label), { mode: 0o644 });
      const r = await d.run("launchctl", ["bootstrap", domain, file]);
      if (r.code !== 0) { d.log(`macOS refused the login item (${r.stderr.trim() || `launchctl exit ${r.code}`}). Nothing else changed.`); return 1; }
      d.log(`Autostart is on: Orcie starts when you log in, and the watchdog restarts it if it stops answering. Its log: ${watchLog(d)}`);
      d.log("Turn it off with `orcie autostart off` (Orcie keeps running).");
      return 0;
    }
    case "off": {
      const was = await loaded();
      if (was) await d.run("launchctl", ["bootout", `${domain}/${label}`]);
      const had = existsSync(file);
      rmSync(file, { force: true });
      d.log(was || had ? "Autostart is off. Orcie keeps running until `orcie down`." : "Autostart was not on.");
      return 0;
    }
    case "status": {
      const on = existsSync(file), live = await loaded();
      d.log(on ? `Autostart: on${live ? ", watchdog running" : ", watchdog not running (it starts at the next login, or run `orcie autostart on`)"}.` : "Autostart: off. Run `orcie autostart on` to start Orcie when you log in.");
      return 0;
    }
    default:
      d.log("Usage: orcie autostart on | off | status");
      return 1;
  }
}

export interface WatchOptions {
  readonly intervalMs?: number;
  /** Failed health checks in a row before a restart, when the server is gone (its pid not running, or its port not listening). */
  readonly failLimit?: number;
  /** #233: how long a live but slow server (pid running, port listening, health not answering) is waited for before a restart. */
  readonly slowLimitMs?: number;
  /** Tests: stop after this many checks. */
  readonly maxChecks?: number;
  /** Stops the loop (SIGTERM from launchd). */
  readonly stopped?: () => boolean;
  /** This install's own files: when an upgrade removes them, the watchdog exits so launchd starts the new one. */
  readonly ownFile?: string;
}

/** #233: the health check's own time limit; a loaded server (a release build, a busy turn) can take seconds to answer. */
export const WATCH_HEALTH_TIMEOUT_MS = 10_000;
/** #233: a live but slow server is restarted only after this long without an answer. */
export const WATCH_SLOW_LIMIT_MS = 10 * 60_000;

/**
 * `orcie watch`: starts the server if it is not running, then checks /api/health every 20 s (10 s limit each). After 3 failures
 * in a row it stops and starts it again, but only when the server is gone: its pid isn't running or its port isn't listening.
 * A server that is alive and holds its port but is slow is logged and waited for, and restarted only after 10 minutes of it
 * (#233: restarting a loaded server stopped every agent's container and dropped their turns). It never touches another install:
 * it acts only through `up` and `down`.
 */
export async function watch(d: Deps, o: WatchOptions = {}): Promise<number> {
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  const interval = o.intervalMs ?? 20_000, limit = o.failLimit ?? 3;
  const slowChecks = Math.max(limit, Math.ceil((o.slowLimitMs ?? WATCH_SLOW_LIMIT_MS) / interval));
  const stamp = (l: string) => d.log(`${new Date().toISOString()} ${l}`);
  const healthy = async () => (await d.get(`http://127.0.0.1:${s.port}/api/health`, {}, { timeoutMs: WATCH_HEALTH_TIMEOUT_MS }))?.status === 200;
  /** Alive: this install's server process runs and its port is held. Anything else is gone, and a restart can't drop live work. */
  const alive = async () => { const pid = readPid(d); return pid !== undefined && d.alive(pid) && !(await d.portFree(s.port)); };
  stamp(`watchdog started for ${d.dataDir} (port ${s.port})`);
  const ownerStopped = () => existsSync(stoppedMark(d));
  // At every start, `up` (unless the owner stopped Orcie): it starts a stopped server, and after `brew upgrade` it restarts the
  // old one on the new build (the owner's question: an upgrade shouldn't need `orcie up` or leave the page disconnected). On
  // the same build it does nothing. launchd starts this watchdog again when an upgrade removes the old one (ownFile below).
  if (ownerStopped()) {
    if (!(await healthy())) stamp("Orcie was stopped with `orcie down`: not starting it (`orcie up` starts it, and the watchdog keeps it up again)");
  } else {
    stamp("making sure Orcie is running on this build");
    await up(d).catch(() => 1); // it says what it did: "Already running", "Restarting Orcie because this is a new build", or a start
  }
  let fails = 0, checks = 0;
  while (!(o.stopped?.() ?? false) && (o.maxChecks === undefined || checks < o.maxChecks)) {
    await d.sleep(interval);
    if (o.stopped?.()) break;
    if (o.ownFile && !existsSync(o.ownFile)) { stamp("this Orcie was upgraded or removed: the watchdog exits (launchd starts the new one)"); return 0; }
    checks++;
    if (await healthy()) { if (fails >= limit) stamp(`Orcie answers again after ${fails} slow checks`); fails = 0; continue; }
    if (ownerStopped()) { fails = 0; continue; } // the owner stopped it: leave it stopped
    fails++;
    if (fails < limit) continue;
    if (await alive()) {
      if (fails < slowChecks) { if (fails === limit) stamp(`Orcie is slow: it did not answer ${limit} times in a row, but it is running and holds port ${s.port}; waiting (a restart after ${Math.round(slowChecks * interval / 60_000)} minutes of this)`); continue; }
      stamp(`Orcie has been running but not answering for ${Math.round(fails * interval / 60_000)} minutes: restarting it`);
    } else stamp(`Orcie did not answer ${limit} times in a row and is not running: restarting it`);
    await down(d).catch(() => 1);
    rmSync(stoppedMark(d), { force: true }); // our own down, not the owner's
    const r = await up(d).catch(() => 1);
    stamp(r === 0 ? "restarted" : "the restart failed; trying again on the next checks");
    fails = 0;
  }
  stamp("watchdog stopped");
  return 0;
}

/** The launcher's own path as given in ORCIE_LAUNCHER, when it is a file that exists. */
export function launcherFrom(env: NodeJS.ProcessEnv, root: string, os: NodeJS.Platform | string = process.platform): string {
  const l = env["ORCIE_LAUNCHER"];
  if (l && existsSync(l)) { try { if (readFileSync(l, "utf8").startsWith("#!")) return l; } catch { /* fall through */ } }
  // Windows has no bash: its launcher is the Node entry point (D121), run by launcherSpawn.
  return os === "win32" ? join(root, "bin", "orcie.cjs") : join(root, "orcie");
}
