// D142: on a server install `sudo orcie up` and `restart` wait for the server to answer and print its address (or point at the journal),
// and `orcie lan on` while the unit is still starting waits and applies live. Author: automapal-backend-dev-2.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { awaitServer, buildingMark, imagesBuilding, lanCommand, stoppedMark, waitCommand, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";

const launcher = join(dirname(fileURLToPath(import.meta.url)), "../../../../orcie");
let tmp = "";
afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); tmp = ""; });

/** The launcher's server branch, run for real with fake `id`, `systemctl` and `runuser` that log what they are asked. */
function run(cmd: string, o: { systemctlRc?: number; waitRc?: number } = {}) {
  tmp = mkdtempSync(join(tmpdir(), "d142-"));
  const bin = join(tmp, "bin"); mkdirSync(bin); mkdirSync(join(tmp, "data"));
  const log = join(tmp, "calls.log");
  const fake = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  fake("id", 'case "$1" in -u) echo 0 ;; -un) echo root ;; esac');
  fake("systemctl", `echo "systemctl $*" >> "${log}"; exit ${o.systemctlRc ?? 0}`);
  fake("runuser", `echo "runuser $*" >> "${log}"; exit ${o.waitRc ?? 0}`);
  const env = join(tmp, "orcie.env"); writeFileSync(env, `ORCIE_DATA_DIR=${join(tmp, "data")}\nORCIE_PORT=7777\nORCIE_SERVER_MODE=1\n`);
  writeFileSync(join(tmp, "data", "stopped"), "x\n");
  const r = spawnSync("bash", [launcher, cmd], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: tmp, ORCIE_SERVER_ENV_FILE: env } });
  let calls: string[] = []; try { calls = readFileSync(log, "utf8").trim().split("\n"); } catch { /* none */ }
  return { rc: r.status, calls, stopped: (() => { try { readFileSync(join(tmp, "data", "stopped")); return true; } catch { return false; } })() };
}

describe("D142 the launcher on a server install", () => {
  for (const cmd of ["up", "restart"]) {
    it(`${cmd}: restarts the unit, then asks the service user to wait for the server`, () => {
      const r = run(cmd);
      expect(r.rc).toBe(0);
      expect(r.calls[0]).toBe("systemctl restart orcie.service");
      expect(r.calls[1]).toMatch(/^runuser -u orcie -- env .* wait$/);
      expect(r.calls.length).toBe(2);
    });
    it(`${cmd}: a server that never answers makes it exit non-zero`, () => {
      expect(run(cmd, { waitRc: 1 }).rc).toBe(1);
    });
    it(`${cmd}: a failed systemctl stops there, with its exit code and no waiting`, () => {
      const r = run(cmd, { systemctlRc: 3 });
      expect(r.rc).toBe(3);
      expect(r.calls).toEqual(["systemctl restart orcie.service"]);
    });
  }
  it("up still clears the owner-stopped mark first", () => { expect(run("up").stopped).toBe(false); });
});

function world(answers: Array<number | undefined>, o: { serverMode?: boolean; stopped?: boolean } = {}) {
  tmp = mkdtempSync(join(tmpdir(), "d142w-"));
  const dataDir = join(tmp, "data"); mkdirSync(dataDir);
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8088, mode: "fake", image: "x", model: "sonnet" }));
  writeFileSync(join(dataDir, "service-token"), "tok-1234567890\n");
  if (o.stopped) writeFileSync(join(dataDir, "stopped"), "x\n");
  const logs: string[] = []; const sleeps: number[] = []; const posts: string[] = []; let polls = 0;
  const deps = {
    root: tmp, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), log: (l: string) => logs.push(l),
    get: async (u: string) => { if (!u.endsWith("/api/health")) return undefined; const a = answers[Math.min(polls++, answers.length - 1)]; return a === undefined ? undefined : { status: a, body: {} }; },
    post: async (u: string) => { posts.push(u); return undefined; },
    sleep: async (ms: number) => { sleeps.push(ms); },
    portFree: async () => true,
    ...(o.serverMode === undefined ? {} : { serverMode: o.serverMode }),
  } as unknown as Deps;
  return { deps, logs, sleeps, posts, polls: () => polls };
}

describe("D142 waiting for the server", () => {
  it("awaitServer polls once a second and returns as soon as /api/health answers 200", async () => {
    const w = world([undefined, undefined, 200]);
    expect(await awaitServer(w.deps, 60_000)).toBe(true);
    expect(w.polls()).toBe(3);
    expect(w.sleeps).toEqual([1000, 1000]);
  });
  it("gives up after the time it was given", async () => {
    const w = world([undefined]);
    expect(await awaitServer(w.deps, 3000)).toBe(false);
    expect(w.sleeps.length).toBe(3);
  });
  it("keeps waiting while the unit rebuilds the images of a new build, and says why once", async () => {
    const w = world([...Array(10).fill(undefined), 200]);
    writeFileSync(buildingMark(w.deps), `${new Date().toISOString()}\n`);
    expect(await awaitServer(w.deps, 3000)).toBe(true); // 3 s asked for, the build took longer
    expect(w.logs.filter((l) => l.includes("building its agent images"))).toHaveLength(1);
    expect(w.polls()).toBe(11);
  });
  it("a build mark older than 30 minutes (a crashed build) is not waited for", async () => {
    const w = world([undefined]);
    writeFileSync(buildingMark(w.deps), `${new Date(Date.now() - 31 * 60_000).toISOString()}\n`);
    expect(imagesBuilding(w.deps)).toBe(false);
    expect(await awaitServer(w.deps, 2000)).toBe(false);
    expect(w.sleeps.length).toBe(2);
  });
  it("the wait is capped at 30 minutes even with a fresh mark", async () => {
    const w = world([undefined]);
    writeFileSync(buildingMark(w.deps), `${new Date().toISOString()}\n`);
    expect(await awaitServer(w.deps, 1000)).toBe(false);
    expect(w.sleeps.length).toBe(1800);
  });
  it("`wait` prints the address, or the journal command when the server never answers, and refuses a bad --timeout", async () => {
    const ok = world([200]);
    expect(await waitCommand(ok.deps, [])).toBe(0);
    expect(ok.logs.join("\n")).toContain("Orcie is running: http://127.0.0.1:8088");
    const no = world([undefined]);
    expect(await waitCommand(no.deps, ["--timeout=2"])).toBe(1);
    expect(no.logs.join("\n")).toContain("journalctl -u orcie.service");
    const bad = world([200]);
    expect(await waitCommand(bad.deps, ["--timeout=0"])).toBe(1);
    expect(await waitCommand(bad.deps, ["--timeout=601"])).toBe(1);
  });
});

describe("D142 `lan on` while the unit is starting", () => {
  it("on a server install it waits for the server and applies live, with no 'next start'", async () => {
    const w = world([undefined, undefined, 200], { serverMode: true });
    // The first post finds nothing listening; once /api/health answers the retry is accepted.
    let n = 0;
    (w.deps as { post: unknown }).post = async () => (n++ === 0 ? undefined : { status: 200, body: {} });
    expect(await lanCommand(w.deps, ["on", "--port=7790"])).toBe(0);
    const out = w.logs.join("\n");
    expect(out).toContain("Applied now");
    expect(out).not.toContain("next start");
  });
  it("off a server install it does not wait: it says it applies at the next start", async () => {
    const w = world([undefined]);
    (w.deps as { post: unknown }).post = async () => undefined;
    expect(await lanCommand(w.deps, ["on", "--port=7790"])).toBe(0);
    expect(w.sleeps).toEqual([]);
    expect(w.logs.join("\n")).toContain("next start");
  });
  it("an owner-stopped server install is not waited for either", async () => {
    const w = world([undefined], { serverMode: true, stopped: true });
    (w.deps as { post: unknown }).post = async () => undefined;
    expect(await lanCommand(w.deps, ["on", "--port=7790"])).toBe(0);
    expect(w.sleeps).toEqual([]);
    expect(w.logs.join("\n")).toContain("next start");
    void stoppedMark;
  });
  it("a server that never answers still saves the setting and says so", async () => {
    const w = world([undefined], { serverMode: true });
    (w.deps as { post: unknown }).post = async () => undefined;
    expect(await lanCommand(w.deps, ["on", "--port=7790"])).toBe(0);
    expect(w.logs.join("\n")).toContain("next start");
    expect(w.sleeps.length).toBe(60);
  });
});
