// Autostart at login and the watchdog (docs/GAPS.md, Setup rows; the old Orcie's scripts/watchdog.sh, which had to be started
// by hand in tmux). `orcie watch` keeps this install's server up; `orcie autostart on` has macOS run it at login, and again if
// it ever exits (launchd KeepAlive). Side effects go through `Deps` and `AutostartDeps`, so the flows are tested with fakes.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { down, namespaceFor, readSettings, stoppedMark, up, type Deps } from "./ops.js";

export interface AutostartDeps {
  /** "darwin", "linux", ... */
  readonly platform: string;
  /** The user's home folder; the LaunchAgent goes in ~/Library/LaunchAgents. */
  readonly home: string;
  /** The user id, for launchctl's gui/<uid> domain. */
  readonly uid: number;
  /** The command a login should run: the `orcie` launcher as the user calls it (a brew link stays valid across upgrades). */
  readonly launcher: string;
  /** PATH for the LaunchAgent: launchd's own has neither Node nor Docker. */
  readonly path: string;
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

/** `orcie autostart on | off | status`. macOS only for now. */
export async function autostart(d: Deps, a: AutostartDeps, args: readonly string[]): Promise<number> {
  const sub = args[0] ?? "status";
  if (a.platform !== "darwin") {
    d.log("Autostart is macOS only for now. On Linux, a systemd user service that runs `orcie watch` does the same.");
    return 1;
  }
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
  /** Failed health checks in a row before a restart. */
  readonly failLimit?: number;
  /** Tests: stop after this many checks. */
  readonly maxChecks?: number;
  /** Stops the loop (SIGTERM from launchd). */
  readonly stopped?: () => boolean;
  /** This install's own files: when an upgrade removes them, the watchdog exits so launchd starts the new one. */
  readonly ownFile?: string;
}

/**
 * `orcie watch`: starts the server if it is not running, then checks /api/health every 20 s. After 3 failures in a row it
 * stops and starts it again (as the old watchdog). It never touches another install: it acts only through `up` and `down`.
 */
export async function watch(d: Deps, o: WatchOptions = {}): Promise<number> {
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  const interval = o.intervalMs ?? 20_000, limit = o.failLimit ?? 3;
  const stamp = (l: string) => d.log(`${new Date().toISOString()} ${l}`);
  const healthy = async () => (await d.get(`http://127.0.0.1:${s.port}/api/health`))?.status === 200;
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
    if (await healthy()) { fails = 0; continue; }
    if (ownerStopped()) { fails = 0; continue; } // the owner stopped it: leave it stopped
    fails++;
    if (fails < limit) continue;
    stamp(`Orcie did not answer ${limit} times in a row: restarting it`);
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
export function launcherFrom(env: NodeJS.ProcessEnv, root: string): string {
  const l = env["ORCIE_LAUNCHER"];
  if (l && existsSync(l)) { try { if (readFileSync(l, "utf8").startsWith("#!")) return l; } catch { /* fall through */ } }
  return join(root, "orcie");
}
