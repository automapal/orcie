import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { autostart, labelFor, watch, type AutostartDeps } from "../src/cli/autostart.js";
import { down, stoppedMark, type Deps } from "../src/cli/ops.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";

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
    expect(await autostart(w.deps, { ...w.a, platform: "linux" }, ["on"])).toBe(1);
    expect(w.out[0]).toMatch(/macOS only for now.*systemd user service that runs `orcie watch`/);
    expect(await autostart(w.deps, w.a, ["on"])).toBe(1);
    expect(w.out.at(-1)).toMatch(/Not set up yet/);
    settings();
    w = world({ launchctl: (args) => (args[0] === "bootstrap" ? 5 : 113) });
    expect(await autostart(w.deps, w.a, ["on"])).toBe(1);
    expect(w.out.at(-1)).toMatch(/macOS refused the login item \(launchctl exit 5\)/);
    expect(await autostart(w.deps, w.a, ["sideways"])).toBe(1);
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
  it("restarts after 3 failed checks in a row, not after 2", async () => {
    settings();
    writeFileSync(join(dataDir, "server.pid"), "77\n");
    const w = world({ health: [true, false, false, true, false, false, false, true] });
    (w.deps as { alive: Deps["alive"] }).alive = (pid) => pid === 77 || pid > 100;
    expect(await watch(w.deps, { maxChecks: 7 })).toBe(0);
    expect(w.out.filter((l) => l.includes("did not answer 3 times"))).toHaveLength(1);
    expect(w.spawned).toBe(1);
    expect(existsSync(stoppedMark(w.deps))).toBe(false); // its own down does not leave the owner's mark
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
