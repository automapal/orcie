// Q41 #233 acceptance audit [automapal-orcie-be-3]: `orcie watch` restarted a live server that was only slow (3 failed health
// checks, about 60 s), and each restart stopped every agent container and lost every running turn. One test per criterion of
// the issue, against watch() as `orcie watch` runs it (cli/orcie.ts passes no interval: the 20 s default is what is measured).
// Gaps: none found. The checks count slow time by checks (sleeps), so a loaded machine waits longer than 10 minutes, never less.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { watch, WATCH_HEALTH_TIMEOUT_MS, WATCH_SLOW_MAX_MS } from "../../src/cli/autostart.js";
import { stoppedMark, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";

const src = (p: string) => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8");
let root: string; let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-d233-")); dataDir = join(root, "data");
  mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), "");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8090, mode: "fake", image: "orcie-agent:1", model: "m", dockerNamespace: "abc123" }));
  writeFileSync(join(dataDir, "server.pid"), "77\n"); // the running server
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/**
 * The server 77 answers `up`'s own check at the watchdog's start, then not once more. `alive77`/`listening` say whether it is
 * still there (asked at each failed check). Records every sleep, every health timeout, the signals (a restart's `down`) and spawns.
 */
function world(o: { alive77: (failed: number) => boolean; listening: (failed: number) => boolean }) {
  const out: string[] = []; const sleeps: number[] = []; const timeouts: Array<number | undefined> = []; const signals: string[] = [];
  let healthCalls = 0; let failed = 0; let spawned = 0; let restartedAt: number | undefined;
  const slept = () => sleeps.filter((ms) => ms !== 200).reduce((a, b) => a + b, 0); // down's own 200 ms waits aside
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    portFree: async () => !o.listening(failed),
    get: async (u, _h, g) => {
      if (u.endsWith("/api/health")) { timeouts.push(g?.timeoutMs); if (healthCalls++ === 0 || spawned > 0) return { status: 200, body: {} }; failed++; return undefined; }
      if (u.endsWith("/api/status")) return { status: 200, body: { version: "0.0.1", build: "dev" } };
      return undefined;
    },
    post: async () => undefined,
    spawnServer: () => { spawned++; return 100 + spawned; },
    alive: (pid) => (pid === 77 ? o.alive77(failed) : pid > 100),
    signal: (pid, sig) => { signals.push(`${sig} ${pid}`); restartedAt ??= slept(); },
    sleep: async (ms) => { sleeps.push(ms); },
    signInClaude: async () => {},
  };
  return { deps, out, timeouts, signals, get spawned() { return spawned; }, get restartedAt() { return restartedAt; } };
}

describe("#233 acceptance audit: the watchdog never restarts a live but slow server", () => {
  it("1. a dead server (its pid not running) is started again at the first check", async () => {
    // It dies once `up`'s own check at the start is done. w2: its port still taken (a socket left behind): the dead pid alone is enough.
    const w = world({ alive77: (f) => f === 0, listening: (f) => f === 0 });
    const w2 = world({ alive77: (f) => f === 0, listening: () => true });
    expect(await watch(w.deps, { maxChecks: 1 })).toBe(0);
    writeFileSync(join(dataDir, "server.pid"), "77\n"); // w's restart wrote its new server's pid
    expect(await watch(w2.deps, { maxChecks: 1 })).toBe(0);
    for (const x of [w, w2]) {
      expect(x.out.some((l) => l.includes("Orcie is not running: starting it again"))).toBe(true);
      expect(x.out.some((l) => l.includes("running but did not answer"))).toBe(false); // no slow wait for a gone server
      expect(x.restartedAt).toBeUndefined(); // its pid was gone: nothing to signal, the start is the restart
      expect(existsMark(x.deps)).toBe(false); // the watchdog's own down doesn't leave the owner's "stopped" mark
    }
    expect(w.spawned).toBe(1); // w2: `up` finds its port taken by something else and says so: it doesn't start a second server
    expect(w2.out.some((l) => l.includes("Port 8090 is in use"))).toBe(true);
  });

  it("2. a live pid with nothing listening on its port is gone too: started again at the first check", async () => {
    const w = world({ alive77: () => true, listening: () => false });
    expect(await watch(w.deps, { maxChecks: 1 })).toBe(0);
    expect(w.out.some((l) => l.includes("Orcie is not running: starting it again"))).toBe(true);
    expect(w.signals).toContain("SIGTERM 77"); // the stuck process is stopped before the new one starts
    expect(w.spawned).toBe(1);
  });

  it("3. a live, listening server that doesn't answer is logged as slow and left alone for 10 minutes (no agent stopped)", async () => {
    expect(WATCH_SLOW_MAX_MS).toBe(10 * 60_000);
    const slowChecks = WATCH_SLOW_MAX_MS / 20_000; // 30 at the default 20 s
    const w = world({ alive77: () => true, listening: () => true });
    expect(await watch(w.deps, { maxChecks: slowChecks - 1 })).toBe(0);
    const slow = w.out.filter((l) => l.includes("running but did not answer"));
    expect(slow).toHaveLength(1); // logged once, not at every check
    expect(slow[0]).toMatch(/slow, not restarted; it is restarted only after 10 minutes/);
    expect(w.signals).toEqual([]); // no down: every agent container and running turn is kept
    expect(w.spawned).toBe(0);
    // Past 10 minutes of it, it is restarted, and not one check before that time has been waited.
    const w2 = world({ alive77: () => true, listening: () => true });
    expect(await watch(w2.deps, { maxChecks: slowChecks + 5 })).toBe(0);
    expect(w2.out.filter((l) => l.includes("has not answered for 10 minutes: restarting it"))).toHaveLength(1);
    expect(w2.restartedAt).toBe(WATCH_SLOW_MAX_MS);
    expect(w2.signals[0]).toBe("SIGTERM 77");
  });

  it("4. the health check is given a longer timeout: 10 s at every check, and the CLI's real GET passes it to fetch", async () => {
    expect(WATCH_HEALTH_TIMEOUT_MS).toBe(10_000);
    const w = world({ alive77: () => true, listening: () => true });
    expect(await watch(w.deps, { maxChecks: 5 })).toBe(0);
    const checks = w.timeouts.slice(1); // the first is `up`'s own status check, not the watchdog's
    expect(checks).toHaveLength(5);
    expect(checks.every((t) => t === WATCH_HEALTH_TIMEOUT_MS)).toBe(true);
    const cli = src("cli/orcie.ts");
    expect(cli).toMatch(/get: \(url, headers, o\) => http\("GET", url, headers, o\)/);
    expect(cli).toMatch(/AbortSignal\.timeout\(o\.timeoutMs \?\? 2000\)/); // the 2 s default, which the watchdog no longer used
    expect(cli).toMatch(/return watch\(deps, \{ stopped: [^}]*ownFile: [^}]*\}\)/); // no intervalMs or slowMaxMs: the defaults run
  });

  it("5. the unit tests the issue asks for are in the watchdog's suite", () => {
    const t = readFileSync(new URL("./autostart.test.ts", import.meta.url), "utf8");
    expect(t).toMatch(/it\("#233: a dead server \(its pid not running\) is started again at the first failed check"/);
    expect(t).toMatch(/it\("#233: a live, listening server that doesn't answer is never restarted within 10 minutes, and is after"/);
    expect(t).toMatch(/\[\[29, false\], \[30, true\]\]/);
  });
});

function existsMark(d: Deps) { try { readFileSync(stoppedMark(d)); return true; } catch { return false; } }
