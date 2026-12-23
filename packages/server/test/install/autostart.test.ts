import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { autostart, labelFor, unitNameFor, watch, type AutostartDeps } from "../../src/cli/autostart.js";
import { down, stoppedMark, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";

let root: string; let dataDir: string; let home: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-auto-")); dataDir = join(root, "data dir & <x>"); home = join(root, "home");
  mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), "");
  mkdirSync(dataDir, { recursive: true }); mkdirSync(home);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
const settings = () => writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8090, mode: "fake", image: "orcie-agent:1", model: "m", dockerNamespace: "abc123" }));

/** A server that answers health per `health` (one value per call, the last repeats), and launchctl that records its calls. */
function world(o: { health?: boolean[]; launchctl?: (args: readonly string[]) => number } = {}) {
  const out: string[] = []; const ran: string[] = []; let healthCalls = 0; let spawned = 0; const signals: string[] = [];
  const health = o.health ?? [true]; const alive = new Set<number>();
  let forced: boolean | undefined; // after a spawn the server answers
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
    run: async (cmd, args) => { ran.push([cmd, ...args].join(" ")); return { code: cmd === "launchctl" ? (o.launchctl?.(args) ?? 0) : 0, stdout: "", stderr: "" }; },
    portFree: async () => true,
    get: async (u) => {
      if (u.endsWith("/api/health")) { const h = forced ?? health[Math.min(healthCalls++, health.length - 1)]!; return h ? { status: 200, body: {} } : undefined; }
      if (u.endsWith("/api/status")) return { status: 200, body: { version: "0.0.1", build: "dev" } };
      return undefined;
    },
    post: async () => undefined,
    spawnServer: () => { spawned++; alive.add(100 + spawned); forced = true; return 100 + spawned; },
    alive: (pid) => alive.has(pid), signal: (pid, sig) => { signals.push(`${sig} ${pid}`); alive.delete(pid); forced = false; },
    sleep: async () => {},
    signInClaude: async () => {},
  };
  const a: AutostartDeps = { platform: "darwin", home, uid: 501, launcher: "/opt/homebrew/bin/orcie", path: "/opt/homebrew/bin:/usr/bin:/bin" };
  return { deps, a, out, ran, signals, get spawned() { return spawned; } };
}

describe("orcie autostart (macOS LaunchAgent)", () => {
  it("on: writes this install's LaunchAgent (escaped, KeepAlive, its own label and log) and bootstraps it", async () => {
    settings();
    const w = world({ launchctl: (args) => (args[0] === "print" ? 113 : 0) });
    expect(await autostart(w.deps, w.a, ["on"])).toBe(0);
    const file = join(home, "Library/LaunchAgents/com.automapal.orcie.abc123.plist");
    const p = readFileSync(file, "utf8");
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(p).toContain("<key>Label</key><string>com.automapal.orcie.abc123</string>");
    expect(p).toContain("<array><string>/opt/homebrew/bin/orcie</string><string>watch</string></array>");
    expect(p).toContain(`<key>ORCIE_DATA_DIR</key><string>${join(root, "data dir &amp; &lt;x&gt;")}</string>`);
    expect(p).toContain("<key>KeepAlive</key><true/>");
    expect(p).toContain(`<key>StandardOutPath</key><string>${join(root, "data dir &amp; &lt;x&gt;", "watch.log")}</string>`);
    expect(p).not.toMatch(/TOKEN|SECRET|KEY<\/key><string>sk-/);
    expect(w.ran).toEqual(["launchctl print gui/501/com.automapal.orcie.abc123", `launchctl bootstrap gui/501 ${file}`]);
    expect(labelFor(w.deps)).toBe("com.automapal.orcie.abc123");
  });
  it("on again replaces the loaded one; off unloads and removes it and leaves Orcie running; status says which", async () => {
    settings();
    const w = world();
    await autostart(w.deps, w.a, ["on"]);
    expect(w.ran.slice(0, 2)).toEqual(["launchctl print gui/501/com.automapal.orcie.abc123", "launchctl bootout gui/501/com.automapal.orcie.abc123"]);
    await autostart(w.deps, w.a, ["status"]);
    expect(w.out.at(-1)).toBe("Autostart: on, watchdog running.");
    expect(await autostart(w.deps, w.a, ["off"])).toBe(0);
    expect(existsSync(join(home, "Library/LaunchAgents/com.automapal.orcie.abc123.plist"))).toBe(false);
    expect(w.out.at(-1)).toMatch(/Autostart is off\. Orcie keeps running/);
    expect(w.signals).toEqual([]);
  });
  it("refuses off macOS, before setup, and a refused bootstrap says so", async () => {
    let w = world();
    expect(await autostart(w.deps, { ...w.a, platform: "freebsd" }, ["on"])).toBe(1); // Windows has its own task now (win-autostart.test.ts)
    expect(w.out[0]).toBe("Autostart works on macOS, Linux and Windows.");
    expect(await autostart(w.deps, w.a, ["on"])).toBe(1);
    expect(w.out.at(-1)).toMatch(/Not set up yet/);
    settings();
    w = world({ launchctl: (args) => (args[0] === "bootstrap" ? 5 : 113) });
    expect(await autostart(w.deps, w.a, ["on"])).toBe(1);
    expect(w.out.at(-1)).toMatch(/macOS refused the login item \(launchctl exit 5\)/);
    expect(await autostart(w.deps, w.a, ["sideways"])).toBe(1);
  });
});

describe("orcie autostart (Linux: a systemd user service, D86)", () => {
  /** Linux deps: systemctl answers per `systemctl`, loginctl per `linger` ("yes" or "no") and whether enable-linger works with/without sudo. */
  function lw(o: { systemctl?: (args: readonly string[]) => number; linger?: "yes" | "no"; lingerSelf?: boolean; lingerSudo?: boolean } = {}) {
    const w = world();
    // A Linux data folder has no spaces (~/.local/share/automapal-orcie/...); the unit refuses white space.
    const ldir = join(root, "linux-data"); mkdirSync(ldir, { recursive: true });
    writeFileSync(join(ldir, "settings.json"), readFileSync(join(dataDir, "settings.json")));
    const deps: Deps = { ...w.deps, dataDir: ldir, run: async (cmd, args) => {
      w.ran.push([cmd, ...args].join(" "));
      if (cmd === "systemctl") return { code: o.systemctl?.(args) ?? 0, stdout: "", stderr: "" };
      if (cmd === "loginctl" && args[0] === "show-user") return { code: 0, stdout: `Linger=${o.linger ?? "yes"}\n`, stderr: "" };
      if (cmd === "loginctl" && args[0] === "enable-linger") return { code: o.lingerSelf ? 0 : 1, stdout: "", stderr: "" };
      if (cmd === "sudo") return { code: o.lingerSudo ? 0 : 1, stdout: "", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    } };
    const a: AutostartDeps = { platform: "linux", home, uid: 1000, user: "tester", tty: true, launcher: "/home/tester/.local/bin/orcie", path: "/home/tester/.local/bin:/usr/bin:/bin" };
    return { ...w, deps, a };
  }
  const unitFile = () => join(home, ".config/systemd/user/orcie-abc123.service");
  it("on: a user unit (never root) running orcie watch with this install's settings, Restart=always; data folder 0700, token 0600", async () => {
    settings();
    const w = lw();
    const ld = w.deps.dataDir; writeFileSync(join(ld, "service-token"), "t"); chmodSync(ld, 0o755); chmodSync(join(ld, "service-token"), 0o644);
    expect(await autostart(w.deps, w.a, ["on"])).toBe(0);
    const u = readFileSync(unitFile(), "utf8");
    expect(u).toContain('ExecStart="/home/tester/.local/bin/orcie" watch');
    expect(u).toContain(`Environment="ORCIE_DATA_DIR=${ld}"`);
    expect(u).toContain("Restart=always"); expect(u).toContain("WantedBy=default.target"); expect(u).toContain("UMask=0077");
    expect(u).not.toMatch(/^User=|TOKEN|SECRET/m);
    expect(statSync(ld).mode & 0o777).toBe(0o700);
    expect(statSync(join(ld, "service-token")).mode & 0o777).toBe(0o600);
    expect(w.ran).toEqual(["systemctl --user daemon-reload", "systemctl --user enable --now orcie-abc123.service", "loginctl show-user tester --property=Linger"]);
    expect(w.ran.some((r) => r.startsWith("sudo"))).toBe(false);
    expect(unitNameFor(w.deps)).toBe("orcie-abc123.service");
  });
  it("linger off: asks loginctl itself first; sudo only after saying so and printing the command", async () => {
    settings();
    const self = lw({ linger: "no", lingerSelf: true });
    expect(await autostart(self.deps, self.a, ["on"])).toBe(0);
    expect(self.ran.at(-1)).toBe("loginctl enable-linger tester");
    expect(self.out.join("\n")).toContain("Linger is on");
    const viaSudo = lw({ linger: "no", lingerSudo: true });
    expect(await autostart(viaSudo.deps, viaSudo.a, ["on"])).toBe(0);
    const i = viaSudo.out.findIndex((l) => l.includes("Running: sudo loginctl enable-linger tester"));
    expect(i).toBeGreaterThan(-1);
    expect(viaSudo.ran.at(-1)).toBe("sudo loginctl enable-linger tester");
    const script = lw({ linger: "no", lingerSudo: true });
    expect(await autostart(script.deps, { ...script.a, tty: false }, ["on"])).toBe(0);
    expect(script.ran.at(-1)).toBe("sudo -n loginctl enable-linger tester"); // no terminal: never waits at a password prompt
    const no = lw({ linger: "no" });
    expect(await autostart(no.deps, no.a, ["on"])).toBe(0);
    expect(no.out.join("\n")).toContain("Linger is still off");
  });
  it("refuses a path a unit can't hold safely, and a systemd refusal leaves no unit behind", async () => {
    settings();
    const w = lw();
    expect(await autostart(w.deps, { ...w.a, launcher: "/home/$USER/orcie" }, ["on"])).toBe(1);
    expect(await autostart(w.deps, { ...w.a, launcher: "/home/my files/orcie" }, ["on"])).toBe(1); // white space (QA)
    expect(existsSync(unitFile())).toBe(false); expect(w.ran).toEqual([]);
    const r = lw({ systemctl: (args) => (args[1] === "enable" ? 1 : 0) });
    expect(await autostart(r.deps, r.a, ["on"])).toBe(1);
    expect(existsSync(unitFile())).toBe(false);
  });
  it("off disables and removes the unit; status reads systemd", async () => {
    settings();
    const w = lw({ systemctl: (args) => (args[1] === "is-active" ? 0 : 0) });
    await autostart(w.deps, w.a, ["on"]);
    expect(await autostart(w.deps, w.a, ["status"])).toBe(0);
    expect(w.out.at(-1)).toContain("watchdog running");
    expect(await autostart(w.deps, w.a, ["off"])).toBe(0);
    expect(existsSync(unitFile())).toBe(false);
    expect(w.ran).toContain("systemctl --user disable --now orcie-abc123.service");
  });
});

describe("orcie watch (the watchdog)", () => {
  it("starts a server that isn't running, then leaves a healthy one alone", async () => {
    settings();
    const w = world({ health: [false] });
    expect(await watch(w.deps, { maxChecks: 5 })).toBe(0);
    expect(w.spawned).toBe(1);
    expect(w.out.join("\n")).toMatch(/making sure Orcie is running on this build/);
  });
  // #233: a restart stops every agent container and loses every running turn, so only a server that is really gone gets one.
  const restarts = (w: ReturnType<typeof world>) => w.signals.length;
  it("#233: a dead server (its pid not running) is started again at the first failed check", async () => {
    settings();
    writeFileSync(join(dataDir, "server.pid"), "77\n");
    const w = world({ health: [true, false, true] }); // up's own check answers; then the server is gone
    let crashed = false; const get = w.deps.get;
    (w.deps as { get: Deps["get"] }).get = async (u, h, o) => { const r = await get(u, h, o); if (u.endsWith("/api/health") && !r) crashed = true; return r; };
    (w.deps as { alive: Deps["alive"] }).alive = (pid) => (pid === 77 && !crashed) || pid > 100; // 77 dies after up's check
    (w.deps as { portFree: Deps["portFree"] }).portFree = async () => crashed; // its port is free once it died
    expect(await watch(w.deps, { maxChecks: 1 })).toBe(0);
    expect(w.out.some((l) => l.includes("Orcie is not running: starting it again"))).toBe(true);
    expect(w.spawned).toBe(1);
    expect(existsSync(stoppedMark(w.deps))).toBe(false); // its own down does not leave the owner's mark
  });
  it("#233: a live server that nothing listens for (port free) is gone too, and restarted at once", async () => {
    settings();
    writeFileSync(join(dataDir, "server.pid"), "77\n");
    const w = world({ health: [true, false, true] });
    (w.deps as { alive: Deps["alive"] }).alive = (pid) => pid === 77 || pid > 100;
    expect(await watch(w.deps, { maxChecks: 1 })).toBe(0);
    expect(w.spawned).toBe(1);
  });
  it("#233: a live, listening server that doesn't answer is never restarted within 10 minutes, and is after", async () => {
    for (const [checks, restarted] of [[29, false], [30, true]] as const) { // 20 s apart: 30 checks are 10 minutes
      settings();
      writeFileSync(join(dataDir, "server.pid"), "77\n");
      const w = world({ health: [true, false] }); // up's own check answers; then it never does
      (w.deps as { alive: Deps["alive"] }).alive = (pid) => pid === 77 || pid > 100;
      (w.deps as { portFree: Deps["portFree"] }).portFree = async () => false; // it still listens
      expect(await watch(w.deps, { maxChecks: checks })).toBe(0);
      expect(w.out.filter((l) => l.includes("running but did not answer"))).toHaveLength(1); // said once, not every check
      expect(w.out.some((l) => l.includes("has not answered for 10 minutes: restarting it")), String(checks)).toBe(restarted);
      expect(restarts(w) > 0, String(checks)).toBe(restarted);
    }
  });
  it("#233: a slow spell that ends resets the wait; the health check is given 10 s", async () => {
    settings();
    writeFileSync(join(dataDir, "server.pid"), "77\n");
    const health = [true, ...Array(20).fill(false), true, ...Array(20).fill(false)]; // two 20-check spells, 40 in all
    const w = world({ health });
    const timeouts: Array<number | undefined> = [];
    const get = w.deps.get;
    (w.deps as { get: Deps["get"] }).get = async (u, h, o) => { if (u.endsWith("/api/health")) timeouts.push(o?.timeoutMs); return get(u, h, o); };
    (w.deps as { alive: Deps["alive"] }).alive = (pid) => pid === 77;
    (w.deps as { portFree: Deps["portFree"] }).portFree = async () => false;
    expect(await watch(w.deps, { maxChecks: 41 })).toBe(0);
    expect(restarts(w)).toBe(0);
    expect(w.out.some((l) => l.includes("Orcie answers again"))).toBe(true);
    expect(timeouts.slice(1).every((t) => t === 10_000)).toBe(true); // every watchdog check (the first is up's own)
  });
  it("#233: while `up` builds the images (the server not listening yet) it is never restarted", async () => {
    settings();
    writeFileSync(join(dataDir, "server.pid"), "77\n");
    const w = world({ health: [true, false] });
    (w.deps as { alive: Deps["alive"] }).alive = (pid) => pid === 77;
    writeFileSync(join(dataDir, "images-building"), `${new Date().toISOString()}\n`);
    expect(await watch(w.deps, { maxChecks: 40 })).toBe(0);
    rmSync(join(dataDir, "images-building"), { force: true });
    expect(restarts(w)).toBe(0);
    expect(w.spawned).toBe(0);
  });
  it("never starts a server the owner stopped with `orcie down`, and `up` clears that", async () => {
    settings();
    writeFileSync(join(dataDir, "server.pid"), "77\n");
    const w = world({ health: [false] });
    (w.deps as { alive: Deps["alive"] }).alive = (pid) => pid === 77;
    expect(await down(w.deps)).toBe(0);
    expect(existsSync(stoppedMark(w.deps))).toBe(true);
    expect(await watch(w.deps, { maxChecks: 6 })).toBe(0);
    expect(w.spawned).toBe(0);
    expect(w.out.join("\n")).toMatch(/stopped with `orcie down`: not starting it/);
  });
  it("after a brew upgrade, its first run restarts the old server on the new build, so the owner needn't run `orcie up`", async () => {
    settings();
    writeFileSync(join(dataDir, "server.pid"), "77\n");
    const w = world(); // the old server answers, reporting build "dev"
    (w.deps as { alive: Deps["alive"] }).alive = (pid) => pid === 77 || pid > 100;
    (w.deps as { buildId?: string }).buildId = "0.0.76+abc";
    expect(await watch(w.deps, { maxChecks: 2 })).toBe(0);
    expect(w.out.join("\n")).toMatch(/Restarting Orcie because this is a new build/);
    expect(w.signals.some((x) => x.endsWith(" 77"))).toBe(true); // the old server was stopped
    expect(w.spawned).toBe(1); // and the new one started
    expect(existsSync(stoppedMark(w.deps))).toBe(false); // not left looking stopped by the owner
  });
  it("on the same build its first run changes nothing", async () => {
    settings();
    writeFileSync(join(dataDir, "server.pid"), "77\n");
    const w = world();
    (w.deps as { alive: Deps["alive"] }).alive = (pid) => pid === 77;
    (w.deps as { buildId?: string }).buildId = "dev";
    expect(await watch(w.deps, { maxChecks: 2 })).toBe(0);
    expect(w.signals).toEqual([]);
    expect(w.spawned).toBe(0);
  });
  it("exits when an upgrade removed its own files, so launchd starts the new one; and stops on a signal", async () => {
    settings();
    let w = world();
    expect(await watch(w.deps, { maxChecks: 5, ownFile: join(root, "gone.js") })).toBe(0);
    expect(w.out.join("\n")).toMatch(/upgraded or removed: the watchdog exits/);
    w = world();
    let n = 0;
    expect(await watch(w.deps, { stopped: () => ++n > 3 })).toBe(0);
    expect(w.out.at(-1)).toMatch(/watchdog stopped/);
  });
});
