import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { disconnect, doctor, DOCKER_DESKTOP_ISOLATION_NOTE, logs, recreate, restart, WINDOWS_ISOLATION_NOTE } from "../../src/cli/fleet.js";
import type { Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { lanHttpsCheck, vmCheck } from "../../src/domain/doctor.js";
import { doctorReport, fileTail, JOURNAL_LINES, journalTail, knownSecrets, lastTurnError, macLogs, redactReport, REPORT_END, REPORT_HIDDEN, REPORT_START } from "../../src/cli/doctor-report.js";

let root: string; let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-fleet-")); dataDir = join(root, ".data");
  mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), "");
  mkdirSync(dataDir, { recursive: true });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const settings = (mode: "fake" | "docker" = "fake") => writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8090, mode, image: "orcie-agent:1", model: "m", dockerNamespace: "ns" }));

/** A running server (pid 7) whose /api/fleet answers from `statuses`, one list per call (the last repeats). */
function world(o: { running?: boolean; serverBlock?: boolean; statuses?: string[][]; run?: Deps["run"]; buildId?: string; build?: string; recreateAnswer?: { status: number; body: unknown }; lanHttps?: unknown; vm?: unknown; reach?: unknown } = {}) {
  const posts: Array<{ url: string; json: unknown; timeoutMs?: number; auth?: string }> = [];
  const out: string[] = []; const ran: string[] = []; const signals: string[] = []; let fleetCalls = 0; let slept = 0;
  const alive = new Set<number>(o.running === false ? [] : [7]);
  if (o.running !== false) { writeFileSync(join(dataDir, "server.pid"), "7\n"); writeFileSync(join(dataDir, "service-token"), "tok\n"); }
  let healthy = o.running !== false; let spawned = 0;
  const statuses = o.statuses ?? [[]];
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
    ...(o.buildId ? { buildId: o.buildId } : {}),
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
    run: o.run ?? (async (cmd, args) => { ran.push([cmd, ...args].join(" ")); return { code: 0, stdout: cmd === "df" ? "Filesystem 1024-blocks Used Available\n/dev/x 1 1 52428800\n" : "1.0\n", stderr: "" }; }),
    portFree: async () => true,
    get: async (u, h) => {
      if (u.endsWith("/api/health")) return healthy ? { status: 200, body: {} } : undefined;
      if (u.endsWith("/api/status")) return { status: 200, body: { version: "0.0.1", build: o.build ?? o.buildId ?? "dev" } };
      if (u.endsWith("/api/fleet") || u.includes("/api/fleet?")) {
        const vm = u.includes("vm=1") && o.vm !== undefined ? { vm: o.vm } : {};
        const reach = u.includes("reach=1") && o.reach !== undefined ? { reach: o.reach } : {};
        if (h?.["authorization"] !== "Bearer tok") return { status: 401, body: {} };
        const list = statuses[Math.min(fleetCalls++, statuses.length - 1)]!;
        // "idle/waiting": status idle, hostBlock waiting (D121 head 4)
        return { status: 200, body: { ...(o.serverBlock !== undefined ? { hostBlock: o.serverBlock } : {}), ...(o.lanHttps !== undefined ? { lanHttps: o.lanHttps } : {}), ...vm, ...reach, agents: list.map((s, i) => { const [st, hb] = s.split("/"); return { id: `a${i}`, name: `Agent${i}`, status: st, ...(hb ? { hostBlock: hb } : {}) }; }) } };
      }
      return undefined;
    },
    post: async (u, h, x) => { posts.push({ url: u, json: x?.json, ...(x?.timeoutMs !== undefined ? { timeoutMs: x.timeoutMs } : {}), ...(h?.["authorization"] ? { auth: h["authorization"] } : {}) }); return o.recreateAnswer ?? { status: 200, body: { recreated: ["Agent0"], failed: [] } }; },
    spawnServer: () => { spawned++; alive.add(8); healthy = true; return 8; },
    alive: (pid) => alive.has(pid),
    signal: (pid, sig) => { signals.push(`${sig} ${pid}`); alive.delete(pid); healthy = false; },
    sleep: async (ms) => { slept += ms; },
    signInClaude: async () => {},
  };
  return { deps, out, ran, signals, posts, get spawned() { return spawned; }, get slept() { return slept; }, get fleetCalls() { return fleetCalls; } };
}

describe("orcie restart", () => {
  it("waits while an agent is working, then stops and starts the server", async () => {
    settings();
    const w = world({ statuses: [["working", "idle"], ["browsing", "idle"], ["idle", "idle"]] });
    expect(await restart(w.deps, { pollMs: 1000 })).toBe(0);
    expect(w.fleetCalls).toBe(3);
    expect(w.out.join("\n")).toMatch(/Waiting for Agent0 to finish/);
    expect(w.signals).toEqual(["SIGTERM 7"]);
    expect(w.spawned).toBe(1);
  });
  // #453 Q118 [automapal-orcie-fe-3]: at the cap it restarts anyway (recover() retries the cut turns), as `orcie up` does.
  it("after the wait, names who is still working and restarts anyway", async () => {
    settings();
    const w = world({ statuses: [["working", "queued"]] });
    expect(await restart(w.deps, { waitMs: 3000, pollMs: 1000 })).toBe(0);
    expect(w.out.join("\n")).toMatch(/Still working after 3 s: Agent0, Agent1\. Restarting anyway; each cut turn is retried once after the restart\./);
    expect(w.signals).toEqual(["SIGTERM 7"]);
    expect(w.spawned).toBe(1);
  });
  it("asks the server to drain first; a server that takes it is waited on through the drain, not the fleet", async () => {
    settings();
    const w = world({ statuses: [["working"]], recreateAnswer: { status: 200, body: { draining: true, running: [] } } });
    expect(await restart(w.deps, { waitMs: 3000, pollMs: 1000 })).toBe(0);
    expect(w.posts[0]).toMatchObject({ url: "http://127.0.0.1:8090/api/local/drain", json: { on: true }, auth: "Bearer tok" });
    expect(w.fleetCalls).toBe(0);
    expect(w.spawned).toBe(1);
  });
  it("--now does not ask or wait", async () => {
    settings();
    const w = world({ statuses: [["working"]] });
    expect(await restart(w.deps, { now: true })).toBe(0);
    expect(w.fleetCalls).toBe(0);
    expect(w.signals).toEqual(["SIGTERM 7"]);
    expect(w.spawned).toBe(1);
  });
  it("a stopped stack is just started", async () => {
    settings();
    const w = world({ running: false });
    expect(await restart(w.deps)).toBe(0);
    expect(w.signals).toEqual([]);
    expect(w.spawned).toBe(1);
  });
  it("not set up: says so", async () => {
    const w = world({ running: false });
    expect(await restart(w.deps)).toBe(1);
    expect(w.out[0]).toMatch(/Not set up yet/);
  });
});

describe("orcie recreate", () => {
  it("one agent, when idle: posts its name with the token and a long timeout", async () => {
    settings();
    const w = world({ statuses: [["idle", "working"]] });
    expect(await recreate(w.deps, { agent: "Agent0" })).toBe(0);
    expect(w.posts).toEqual([{ url: "http://127.0.0.1:8090/api/fleet/recreate", json: { agent: "Agent0" }, timeoutMs: 600_000, auth: "Bearer tok" }]);
    expect(w.out).toEqual(["Recreated on the same storage: Agent0."]);
  });
  it("refuses while the agent works, unless --now; --all checks every agent", async () => {
    settings();
    const w = world({ statuses: [["idle", "working"]] });
    expect(await recreate(w.deps, { agent: "agent1" })).toBe(1);
    expect(w.out.at(-1)).toBe("Agent1 is working. Try again when idle, or add --now to stop the turn.");
    expect(await recreate(w.deps, { all: true })).toBe(1);
    expect(w.posts).toEqual([]);
    expect(await recreate(w.deps, { all: true, now: true })).toBe(0);
    expect(w.posts.map((p) => p.json)).toEqual([{ all: true }]);
  });
  it("needs exactly one of a name or --all, a running server, and names an unknown agent or a failure", async () => {
    settings();
    let w = world();
    expect(await recreate(w.deps, {})).toBe(1);
    expect(await recreate(w.deps, { agent: "A", all: true })).toBe(1);
    expect(w.out).toEqual(["Name one agent, or give --all.", "Name one agent, or give --all."]);
    w = world({ running: false });
    expect(await recreate(w.deps, { all: true })).toBe(1);
    expect(w.out[0]).toMatch(/not running on port 8090/);
    w = world({ recreateAnswer: { status: 404, body: {} } });
    expect(await recreate(w.deps, { agent: "Zed", now: true })).toBe(1);
    expect(w.out).toEqual(['No agent named "Zed" has a container.']);
    w = world({ recreateAnswer: { status: 503, body: { recreated: ["A"], failed: ["B"] } } });
    expect(await recreate(w.deps, { all: true, now: true })).toBe(1);
    expect(w.out).toEqual(["Recreated on the same storage: A.", "Could not recreate: B. See `orcie logs`."]);
  });
});

describe("orcie disconnect (owner, 2026-12-18: the way back from a link to the wrong account)", () => {
  it("posts the local disconnect with the service token and says what changed, for each answer", async () => {
    settings();
    const said = async (answer: { status: number; body: unknown }) => {
      const w = world({ recreateAnswer: answer });
      const code = await disconnect(w.deps);
      return { code, text: w.out.join("\n"), posts: w.posts };
    };
    const ok = await said({ status: 200, body: { disconnected: true, cloud: "deleted" } });
    expect(ok.code).toBe(0);
    expect(ok.posts).toEqual([{ url: "http://127.0.0.1:8090/api/cloud/device/disconnect", json: undefined, auth: "Bearer tok" }]);
    expect(ok.text).toContain("Disconnected");
    expect(ok.text).toContain("sudo orcie connect");
    expect((await said({ status: 200, body: { disconnected: true, cloud: "pending" } })).text).toContain("in the background");
    const none = await said({ status: 409, body: { code: "not_registered" } });
    expect(none).toMatchObject({ code: 0 });
    expect(none.text).toContain("isn't linked");
    expect((await said({ status: 409, body: { code: "public_fixed" } })).code).toBe(1);
    expect((await said({ status: 500, body: {} })).text).toContain("refused (500)");
  });
  it("a stopped server: says how to start it and posts nothing", async () => {
    settings();
    const w = world({ running: false });
    expect(await disconnect(w.deps)).toBe(1);
    expect(w.out.join("\n")).toContain("orcie up");
    expect(w.posts).toEqual([]);
  });
});

describe("orcie logs", () => {
  it("tails the server log, follows with -f, and clamps the line count", async () => {
    settings(); writeFileSync(join(dataDir, "server.log"), "x\n");
    const w = world();
    expect(await logs(w.deps, { lines: 50 })).toBe(0);
    expect(await logs(w.deps, { lines: 10 ** 9, follow: true })).toBe(0);
    expect(w.ran).toEqual([`tail -n 50 ${join(dataDir, "server.log")}`, `tail -F -n 10000 ${join(dataDir, "server.log")}`]);
  });
  it("no log yet: says so", async () => {
    const w = world({ running: false });
    expect(await logs(w.deps)).toBe(1);
    expect(w.out[0]).toMatch(/No server log yet/);
  });
});

describe("orcie doctor", () => {
  it("#213 plainly reports when bundled npm is missing on a Linux release and gives the reinstall fix", async () => {
    settings("docker");
    const w = world();
    const npmBin = "/opt/orcie/node/bin/npm";
    const deps: Deps = { ...w.deps, prebuilt: true, os: "linux", npmBin,
      run: async (cmd, args, opts) => cmd === npmBin
        ? { code: 127, stdout: "", stderr: "not found" }
        : w.deps.run(cmd, args, opts) };
    await doctor(deps);
    const out = w.out.join("\n");
    expect(out).toContain("warn  Bundled npm: Orcie's bundled npm is missing or does not run");
    expect(out).toContain("Reinstall Orcie with its installer to restore its bundled Node.js and npm");
    expect(out).toContain("do not need a system npm or Claude CLI");
  });
  it("#181 prints the server's home-network HTTPS row as GET /api/doctor words it, and none when the server sends none", async () => {
    settings();
    const not = lanHttpsCheck({ linked: false, https: false, state: "none" });
    const w = world({ statuses: [["idle"]], lanHttps: not });
    expect(await doctor(w.deps)).toBe(0); // a warning, not a problem
    const text = w.out.join("\n");
    expect(text).toContain(`warn  Home network HTTPS: ${not.detail}`);
    expect(text).toContain(`      → ${not.fix}`);
    const okRow = lanHttpsCheck({ linked: true, https: true, state: "active", notAfter: new Date(Date.now() + 40 * 86_400_000 + 3_600_000).toISOString() });
    const w2 = world({ statuses: [["idle"]], lanHttps: okRow });
    await doctor(w2.deps);
    // Q174 (#181) [automapal-orcie-be]: the row now names the end date too.
    expect(w2.out.join("\n")).toMatch(/ok    Home network HTTPS: serving, certificate good until \d{4}-\d{2}-\d{2} \(40 more days\)/);
    for (const bad of [undefined, { name: "Home network HTTPS" }, { name: "x", level: "boom", detail: "y" }]) {
      const w3 = world({ statuses: [["idle"]], lanHttps: bad });
      await doctor(w3.deps);
      expect(w3.out.join("\n")).not.toMatch(/Home network HTTPS|boom/);
    }
  });
  it("#193 prints the server's Docker VM row (asked with ?vm=1), and none when the server sends none", async () => {
    settings();
    const row = vmCheck({ state: "ok", reading: { size: { cpus: 4, memGiB: 8, diskGiB: 60 }, memUsedGiB: 3.24, diskFreeGiB: 9, warnings: ["low_disk", "overcommit"] } });
    const w = world({ statuses: [["idle"]], vm: row });
    expect(await doctor(w.deps)).toBe(0); // warnings, not a problem
    const text = w.out.join("\n");
    expect(text).toContain("warn  Docker VM: 4 CPUs, 8 GB memory (3.2 GB in use), 60 GB disk (9.0 GB free); Docker's disk is nearly full; the agents together may use more memory than the VM has");
    expect(text).toContain(`      → ${row.fix}`);
    const failed = vmCheck({ state: "failed", reason: "Orcie's engine didn't start again at the new size" });
    const w2 = world({ statuses: [["idle"]], vm: failed });
    expect(await doctor(w2.deps)).toBe(1);
    expect(w2.out.join("\n")).toContain("FAIL  Docker VM: the last resize didn't finish (Orcie's engine didn't start again at the new size)");
    const w3 = world({ statuses: [["idle"]] });
    await doctor(w3.deps);
    expect(w3.out.join("\n")).not.toContain("Docker VM");
  });
  it("#176 prints the server's agent-reach rows (asked with ?reach=1), and `orcie restart` never asks", async () => {
    settings();
    const w = world({ statuses: [["idle"]], reach: [
      { id: "agents-reach", name: "Agents reachable", level: "fail", detail: "HR shows as running, but the server couldn't connect to it on 127.0.0.1:5000", fix: "Restart the agent." },
      { id: "containers-stray", name: "Stray containers", level: "warn", detail: "3 containers are stuck in Created and no agent owns them: a, b, c" }] });
    expect(await doctor(w.deps)).toBe(1);
    const text = w.out.join("\n");
    expect(text).toContain("FAIL  Agents reachable: HR shows as running, but the server couldn't connect to it on 127.0.0.1:5000");
    expect(text).toContain("warn  Stray containers: 3 containers are stuck in Created");
    const asked: string[] = [];
    const w2 = world({ statuses: [["idle"]] });
    const get = w2.deps.get;
    await restart({ ...w2.deps, get: (u: string, h?: Record<string, string>) => { asked.push(u); return get(u, h); } });
    expect(asked.some((u) => u.includes("reach=1"))).toBe(false);
  });
  it("#193 `orcie restart` polls the fleet without ?vm=1, so it never makes the server run colima", async () => {
    settings();
    const asked: string[] = [];
    const w = world({ statuses: [["idle"]] });
    const get = w.deps.get;
    const deps = { ...w.deps, get: (u: string, h?: Record<string, string>) => { asked.push(u); return get(u, h); } };
    await restart(deps);
    expect(asked.filter((u) => u.includes("/api/fleet"))).not.toHaveLength(0);
    expect(asked.some((u) => u.includes("vm=1"))).toBe(false);
  });
  it("docker mode: the AppArmor probe runs on the browser image, and is skipped when that image is missing", async () => {
    settings("docker");
    const probes: string[] = [];
    const mk = (browserImage: boolean) => world({
      buildId: "0.0.71+bbb", statuses: [["idle"]],
      run: async (cmd, args) => {
        if (cmd === "docker" && args[0] === "image") return args.join(" ").includes("orcie-browser") && !browserImage ? { code: 1, stdout: "", stderr: "No such image" } : { code: 0, stdout: "0.0.71+bbb\n", stderr: "" };
        if (cmd === "docker" && args[0] === "run") { probes.push(args.join(" ")); return { code: 0, stdout: "orcie-browser (enforce)\n", stderr: "" }; }
        if (cmd === "df") return { code: 0, stdout: "F\n/dev/x 1 1 52428800\n", stderr: "" };
        return { code: 0, stdout: "1.0\n", stderr: "" };
      },
    });
    const w = mk(true);
    w.deps.credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
    expect(await doctor(w.deps)).toBe(0);
    expect(w.out.join("\n")).toMatch(/ok {4}Browser sandbox: orcie-browser AppArmor profile in enforce/);
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatch(/^run --rm --name orcie-probe-[a-f0-9]{12} --label orcie\.probe=1 --security-opt apparmor=orcie-browser --entrypoint cat orcie-browser:0\.0\.71-bbb \/proc\/self\/attr\/current$/);
    const w2 = mk(false);
    await doctor(w2.deps);
    expect(probes).toHaveLength(1);
    expect(w2.out.join("\n")).not.toMatch(/Browser sandbox/);
    expect(w2.out.join("\n")).toMatch(/warn {2}Browser image: orcie-browser:0\.0\.71-bbb is missing/);
  });
  it("#176: an AppArmor probe whose start fails is removed by name, so no Created container stays behind [automapal-orcie-be-4]", async () => {
    settings("docker");
    const calls: string[][] = [];
    const w = world({
      buildId: "0.0.71+bbb", statuses: [["idle"]],
      run: async (cmd, args) => {
        if (cmd === "docker") calls.push([...args]);
        if (cmd === "docker" && args[0] === "image") return { code: 0, stdout: "0.0.71+bbb\n", stderr: "" };
        if (cmd === "docker" && args[0] === "run") return { code: 125, stdout: "", stderr: "docker: Error response from daemon: AppArmor enabling failed" };
        if (cmd === "df") return { code: 0, stdout: "F\n/dev/x 1 1 52428800\n", stderr: "" };
        return { code: 0, stdout: "1.0\n", stderr: "" };
      },
    });
    w.deps.credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
    await doctor(w.deps);
    expect(w.out.join("\n")).toMatch(/warn {2}Browser sandbox: the orcie-browser AppArmor profile is not loaded/);
    const run = calls.find((a) => a[0] === "run")!;
    const name = run[run.indexOf("--name") + 1]!;
    expect(name).toMatch(/^orcie-probe-[a-f0-9]{12}$/);
    expect(run.slice(0, 6)).toEqual(["run", "--rm", "--name", name, "--label", "orcie.probe=1"]);
    expect(calls).toContainEqual(["rm", "-f", name]);
  });
  it.each([true, false])("D121 head 4: on Windows doctor doesn't probe AppArmor; it checks a confined container and shows the isolation note (confined %s)", async (confined) => {
    settings("docker");
    const probes: string[] = [];
    const w = world({
      buildId: "0.0.71+bbb", statuses: [["idle"]],
      run: async (cmd, args) => {
        if (cmd === "docker" && args[0] === "image") return { code: 0, stdout: "0.0.71+bbb\n", stderr: "" };
        if (cmd === "docker" && args[0] === "run") { probes.push(args.join(" ")); return { code: 0, stdout: confined ? "Name:\tcat\nNoNewPrivs:\t1\nSeccomp:\t2\nCapEff:\t0000000000000000\n" : "NoNewPrivs:\t0\nSeccomp:\t0\nCapEff:\t000001ffffffffff\n", stderr: "" }; }
        if (cmd === "df") return { code: 0, stdout: "F\n/dev/x 1 1 52428800\n", stderr: "" };
        return { code: 0, stdout: "1.0\n", stderr: "" };
      },
    });
    w.deps = { ...w.deps, os: "win32" };
    w.deps.credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
    await doctor(w.deps);
    expect(probes).toHaveLength(1);
    expect(probes[0]).not.toContain("apparmor"); // no AppArmor on Docker Desktop's WSL 2 engine
    expect(probes[0]).toContain("--cap-drop ALL");
    expect(probes[0]).toContain("no-new-privileges");
    if (confined) {
      expect(w.out.join("\n")).toContain(`ok    Browser sandbox: ${WINDOWS_ISOLATION_NOTE}`);
      expect(w.out.join("\n")).not.toMatch(/isn't available on Windows yet/);
    } else {
      expect(w.out.join("\n")).toMatch(/warn {2}Browser sandbox: Docker didn't confine a test container/);
      expect(w.out.join("\n")).not.toMatch(/ok {4}Browser sandbox/);
    }
  });
  it("D121 head 4: on Windows doctor names agents waiting for the host block, and fails those it couldn't block", async () => {
    settings("docker");
    // serverBlock null: an older server whose /api/fleet doesn't say
    const row = async (statuses: string[], serverBlock: boolean | null = true) => {
      const w = world({ statuses: [statuses], ...(serverBlock === null ? {} : { serverBlock }) });
      w.deps = { ...w.deps, os: "win32" };
      await doctor(w.deps);
      return w.out.join("\n");
    };
    expect(await row(["idle", "idle"])).toMatch(/ok {4}Agents and localhost: every agent is blocked from this computer before it starts/);
    expect(await row(["idle", "stopped/waiting"])).toMatch(/warn {2}Agents and localhost: waiting for host block: Agent1/);
    const bad = await row(["stopped/reachable", "stopped/failed", "stopped/waiting"]);
    expect(bad).toMatch(/FAIL {2}Agents and localhost: could still reach this computer after the host block, so not started: Agent0; the host block couldn't be set, so not started: Agent1; waiting for host block: Agent2/);
    // QA on e4ed0592: the server says its block is off (or is older and doesn't say): fail, whatever the agents carry
    for (const sb of [false, null]) {
      const t = await row(["idle", "idle"], sb);
      expect(t).toMatch(/FAIL {2}Agents and localhost: Docker Desktop is running, but the running Orcie isn't blocking agents from this computer/);
      expect(t).toMatch(/Restart Orcie/);
      expect(t).not.toMatch(/ok {4}Agents and localhost/);
    }
    // not Windows (Linux): no such row
    const w = world({ statuses: [["idle/waiting"]] });
    w.deps = { ...w.deps, os: "linux" };
    await doctor(w.deps);
    expect(w.out.join("\n")).not.toMatch(/host block|Agents and localhost: every/);
  });
  it.each([["Docker Desktop", true, true], ["Docker Desktop", true, false], ["Ubuntu 24.04 LTS", false, false], ["", false, true]] as const)("D121 head 4: on a Mac, engine %j (server block %s/%s): Docker Desktop gets the confined-container probe and the host block row, others the AppArmor probe", async (engine, desktop, serverBlock) => {
    settings("docker");
    const probes: string[] = [];
    const w = world({
      serverBlock,
      buildId: "0.0.71+bbb", statuses: [["idle/waiting"]],
      run: async (cmd, args) => {
        if (cmd === "docker" && args[0] === "info") return engine ? { code: 0, stdout: `${engine}\n`, stderr: "" } : { code: 1, stdout: "", stderr: "no engine" };
        if (cmd === "docker" && args[0] === "image") return { code: 0, stdout: "0.0.71+bbb\n", stderr: "" };
        if (cmd === "docker" && args[0] === "run") { probes.push(args.join(" ")); return { code: 0, stdout: args.includes("apparmor=orcie-browser") ? "orcie-browser (enforce)\n" : "NoNewPrivs:\t1\nSeccomp:\t2\nCapEff:\t0000000000000000\n", stderr: "" }; }
        if (cmd === "df") return { code: 0, stdout: "F\n/dev/x 1 1 52428800\n", stderr: "" };
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    w.deps = { ...w.deps, os: "darwin" };
    w.deps.credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
    await doctor(w.deps);
    const t = w.out.join("\n");
    expect(probes).toHaveLength(1);
    if (desktop) {
      expect(probes[0]).not.toContain("apparmor");
      expect(t).toContain(`ok    Browser sandbox: ${DOCKER_DESKTOP_ISOLATION_NOTE}`);
      // QA on e4ed0592: Docker answered doctor, but the server started without the block (Docker wasn't up yet): fail, restart
      if (serverBlock) expect(t).toMatch(/warn {2}Agents and localhost: waiting for host block: Agent0/);
      else expect(t).toMatch(/FAIL {2}Agents and localhost: Docker Desktop is running, but the running Orcie isn't blocking agents from this computer/);
    } else {
      expect(probes[0]).toContain("apparmor=orcie-browser");
      expect(t).toMatch(/ok {4}Browser sandbox: orcie-browser AppArmor profile in enforce/);
      // the server blocks agents (it couldn't tell the engine at start): the row goes by it
      if (serverBlock) expect(t).toMatch(/warn {2}Agents and localhost: waiting for host block: Agent0/);
      else expect(t).not.toMatch(/host block/);
    }
  });
  it("fake mode, running, nothing stuck: all fine", async () => {
    settings();
    const w = world({ statuses: [["idle", "working"]] });
    expect(await doctor(w.deps)).toBe(0);
    const t = w.out.join("\n");
    expect(t).toMatch(/ok {4}Server: running at http:\/\/127\.0\.0\.1:8090/);
    expect(t).toMatch(/ok {4}Agents: 2 agents, none stuck/);
    expect(t).toMatch(/Everything looks fine\./);
  });
  it("not running: a failure with the fix", async () => {
    settings();
    const w = world({ running: false });
    expect(await doctor(w.deps)).toBe(1);
    expect(w.out.join("\n")).toMatch(/FAIL {2}Server: not running on port 8090\n {6}→ Run `orcie up`\./);
  });
  it("docker mode: no provider, a stale image, a stuck agent, a running build behind the install, and no AppArmor profile", async () => {
    settings("docker");
    const w = world({
      buildId: "0.0.71+bbb", build: "0.0.70+aaa", statuses: [["unhealthy", "provider_signed_out", "idle"]],
      run: async (cmd, args) => {
        if (cmd === "docker" && args[0] === "image") return { code: 0, stdout: args.join(" ").includes("orcie-browser") ? "0.0.70+aaa\n" : "0.0.71+bbb\n", stderr: "" };
        if (cmd === "docker" && args[0] === "run") return { code: 125, stdout: "", stderr: "apparmor profile not found" };
        if (cmd === "df") return { code: 0, stdout: "F\n/dev/x 1 1 1048576\n", stderr: "" };
        return { code: 0, stdout: "1.0\n", stderr: "" };
      },
    });
    expect(await doctor(w.deps)).toBe(1);
    const t = w.out.join("\n");
    expect(t).toMatch(/FAIL {2}Server build: running 0\.0\.70\+aaa, installed 0\.0\.71\+bbb/);
    expect(t).toMatch(/warn {2}Agents: Agent0: not starting; Agent1: its AI provider is not signed in/);
    expect(t).toMatch(/FAIL {2}AI providers: none signed in/);
    expect(t).toMatch(/warn {2}Browser image: orcie-browser:0\.0\.71-bbb is from 0\.0\.70\+aaa/);
    expect(t).toMatch(/warn {2}Browser sandbox: the orcie-browser AppArmor profile is not loaded/); // the browser image exists (stale)
    expect(t).toMatch(/FAIL {2}Disk: 1\.0 GB free/);
    expect(t).toMatch(/3 problems to fix, 3 warnings\./);
  });
  it("a Linux server with no AppArmor profile loaded: the hint names apparmor_parser, not Colima", async () => {
    settings("docker");
    const w = world({
      buildId: "0.0.71+bbb", statuses: [["idle"]],
      run: async (cmd, args) => {
        if (cmd === "docker" && args[0] === "image") return { code: 0, stdout: "0.0.71+bbb\n", stderr: "" };
        if (cmd === "docker" && args[0] === "run") return { code: 125, stdout: "", stderr: "apparmor profile not found" };
        if (cmd === "df") return { code: 0, stdout: "F\n/dev/x 1 1 52428800\n", stderr: "" };
        return { code: 0, stdout: "1.0\n", stderr: "" };
      },
    });
    w.deps = { ...w.deps, os: "linux" };
    await doctor(w.deps);
    const t = w.out.join("\n");
    expect(t).toContain("sudo apparmor_parser -r /etc/apparmor.d/orcie-browser");
    expect(t).toContain("`sudo orcie setup --server` puts the file there"); // #190 [automapal-orcie-be-4]: plain setup never writes it
    expect(t).not.toMatch(/Colima; Docker Desktop and OrbStack/);
  });
});

describe("#176 orcie doctor --report", () => {
  const journal = (o: { code?: number; stdout?: string; stderr?: string; seen?: string[] } = {}): Deps["run"] => async (cmd, args) => {
    if (cmd === "journalctl") { o.seen?.push([cmd, ...args].join(" ")); return { code: o.code ?? 0, stdout: o.stdout ?? "", stderr: o.stderr ?? "" }; }
    return { code: 0, stdout: cmd === "df" ? "Filesystem 1024-blocks Used Available\n/dev/x 1 1 52428800\n" : "1.0\n", stderr: "" };
  };
  it("prints one block: header, doctor rows, the last failed turn and the journal, with doctor's exit code", async () => {
    settings();
    const seen: string[] = [];
    const w = world({ statuses: [["idle"]], buildId: "b123", run: journal({ stdout: "2026-12-24T10:00:00+0000 host orcie[1]: started\n2026-12-24T10:00:01+0000 host orcie[1]: listening\n", seen }) });
    writeFileSync(join(dataDir, "server.log"), "agent turn failed: first\nok\nagent turn failed: Agent0 rate limited\nlater line\n");
    const deps: Deps = { ...w.deps, os: "linux", serverMode: true };
    const plain = world({ statuses: [["idle"]] });
    const rc = await doctor({ ...plain.deps, os: "linux", serverMode: true, run: journal() });
    expect(await doctorReport(deps)).toBe(rc);
    expect(w.out[0]).toBe(REPORT_START);
    expect(w.out.at(-1)).toBe(REPORT_END);
    expect(w.out[1]).toBe("Orcie b123 on linux (system service), Node v22.1.0");
    const text = w.out.join("\n");
    expect(text).toContain("== orcie doctor ==");
    for (const row of plain.out) expect(w.out).toContain(row);
    expect(text).toMatch(/== Last failed agent turn ==\nagent turn failed: Agent0 rate limited\n/);
    expect(text).toContain(`== orcie.service journal (last ${JOURNAL_LINES} lines) ==\n2026-12-24T10:00:00+0000 host orcie[1]: started\n2026-12-24T10:00:01+0000 host orcie[1]: listening\n${REPORT_END}`);
    expect(seen).toEqual([`journalctl -u orcie.service -n ${JOURNAL_LINES} --no-pager -o short-iso`]);
  });
  it("hides stored credentials, the service token and token shapes everywhere in the block, and keeps plain numbers", async () => {
    settings();
    const leak = "agent turn failed: sent Bearer abcdefgh12345678 key sk-ant-api03-SECRETSECRETSECRET sk-proj-ABCDEFGHIJKLMNOPQRSTUV ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 password=hunter2hunter2 my-provider-key-123456 retry_token_count=123456";
    const w = world({ statuses: [["idle"]], run: journal({ stdout: "j: token=abcdef123456 x\nj: Authorization: Basic qwertyuiop123\nj: Cookie: session=zzzzzzzz\nj: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl\n" }) });
    w.deps.credentials.put("provider", "anthropic", "my-provider-key-123456");
    writeFileSync(join(dataDir, "server.log"), leak + "\n");
    await doctorReport({ ...w.deps, os: "linux", serverMode: true });
    const text = w.out.join("\n");
    for (const secret of ["abcdefgh12345678", "SECRETSECRETSECRET", "sk-proj-ABCDEFGHIJKLMNOPQRSTUV", "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123", "hunter2hunter2", "my-provider-key-123456", "abcdef123456", "qwertyuiop123", "session=zzzzzzzz", "eyJhbGciOiJIUzI1NiJ9"]) expect(text).not.toContain(secret);
    expect(text).toContain("retry_token_count=123456");
    expect(text).toContain(REPORT_HIDDEN);
    writeFileSync(join(dataDir, "service-token"), "service-token-value-0001\n");
    expect(knownSecrets(w.deps)).toEqual(expect.arrayContaining(["service-token-value-0001\n", "my-provider-key-123456"]));
    expect(redactReport("t service-token-value-0001 x", knownSecrets(w.deps))).toBe(`t ${REPORT_HIDDEN} x`);
    expect(redactReport("short abc12 kept", ["abc12"])).toBe("short abc12 kept"); // under the 8-character floor
    // A multi-line credential (service-account JSON, PEM) is hidden line by line too, as the report is redacted per line. [automapal-orcie-be-3]
    w.deps.credentials.put("connector", "gcp", '{\n  "private_key_id": "pkid0123456789abcdef",\n  "client_email": "bot@proj.iam.gserviceaccount.com"\n}');
    const pem = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nBKcwggSjAgEAAoIBAQC7\n-----END PRIVATE KEY-----";
    w.deps.credentials.put("signin", "ssh", pem);
    const multi = knownSecrets(w.deps);
    expect(redactReport('err: "private_key_id": "pkid0123456789abcdef",', multi)).not.toContain("pkid0123456789abcdef");
    expect(redactReport('  "client_email": "bot@proj.iam.gserviceaccount.com"', multi)).not.toContain("bot@proj.iam");
    expect(redactReport("j: MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", multi)).toBe(`j: ${REPORT_HIDDEN}`);
    expect(redactReport("j: BKcwggSjAgEAAoIBAQC7 x", multi)).toBe(`j: ${REPORT_HIDDEN} x`);
  });
  it("on macOS carries the server log and the launchd watchdog log instead of the journal, redacted [automapal-orcie-be-3]", async () => {
    settings();
    const seen: string[] = [];
    const w = world({ statuses: [["idle"]], run: journal({ seen }) });
    w.deps.credentials.put("provider", "anthropic", "my-provider-key-123456");
    writeFileSync(join(dataDir, "server.log"), Array.from({ length: 60 }, (_, i) => `s${i}`).join("\n") + "\nagent turn failed: key my-provider-key-123456\n");
    writeFileSync(join(dataDir, "watch.log"), "2026-12-24 10:00 server not answering: restarting\nw: token=abcdef123456\n");
    await doctorReport({ ...w.deps, os: "darwin" });
    const text = w.out.join("\n");
    expect(seen).toEqual([]); // no journalctl on a Mac
    expect(text).not.toContain("orcie.service journal");
    const server = Array.from({ length: 60 }, (_, i) => `s${i}`).slice(-(JOURNAL_LINES - 1)).join("\n");
    expect(text).toContain(`== Server log (last ${JOURNAL_LINES} lines) ==\n${server}\nagent turn failed: key ${REPORT_HIDDEN}\n\n== Watchdog log, launchd (last ${JOURNAL_LINES} lines) ==\n2026-12-24 10:00 server not answering: restarting\nw: token=${REPORT_HIDDEN}\n${REPORT_END}`);
    expect(text).not.toContain("s9\n");
    expect(text).not.toContain("my-provider-key-123456");
  });
  it("says why a Mac log is missing or empty, and drops a line cut by the tail limit", () => {
    const w = world({ running: false });
    expect(macLogs(w.deps)).toEqual([
      `== Server log (last ${JOURNAL_LINES} lines) ==`, `none (no server log in ${dataDir})`, "",
      `== Watchdog log, launchd (last ${JOURNAL_LINES} lines) ==`, "none (no watch.log: autostart is off, see `orcie autostart status`)",
    ]);
    const f = join(dataDir, "watch.log");
    writeFileSync(f, "\n\n");
    expect(fileTail(f, "x")).toEqual(["none (the log is empty)"]);
    writeFileSync(f, "CUT" + "x".repeat(1024 * 1024) + "\nwhole line\n");
    expect(fileTail(f, "x")).toEqual(["whole line"]);
  });
  it("says why there is no failed turn: no log, or no failure in it", () => {
    const w = world({ running: false });
    expect(lastTurnError(w.deps)).toBe(`none (no server log in ${dataDir})`);
    writeFileSync(join(dataDir, "server.log"), "listening on 8090\n");
    expect(lastTurnError(w.deps)).toBe("none in the server log");
  });
  it("reads the journal only for the Linux system service, and points to sudo when it can't", async () => {
    const seen: string[] = [];
    const w = world({ running: false, run: journal({ seen }) });
    expect(await journalTail({ ...w.deps, os: "darwin", serverMode: true })).toEqual(["none (orcie.service runs only on a Linux server install)"]);
    expect(await journalTail({ ...w.deps, os: "linux" })).toEqual(["none (this Orcie isn't the system service; see `orcie logs`)"]);
    expect(seen).toEqual([]);
    const denied = await journalTail({ ...w.deps, os: "linux", serverMode: true, run: journal({ code: 1, stderr: "Hint: You are currently not seeing messages from other users and the system.\nmore" }) });
    expect(denied).toEqual([`unavailable (Hint: You are currently not seeing messages from other users and the system.). Run \`sudo orcie doctor --report\`, or \`sudo journalctl -u orcie.service -n ${JOURNAL_LINES} --no-pager\`.`]);
    expect((await journalTail({ ...w.deps, os: "linux", serverMode: true, run: journal() }))[0]).toMatch(/^unavailable \(no entries\)/);
    // Outside adm/systemd-journal: exit 0, only the marker on stdout, the Hint on stderr. Still points to sudo. [automapal-orcie-be-3]
    const hint = "Hint: You are currently not seeing messages from other users and the system.";
    const noGroup = await journalTail({ ...w.deps, os: "linux", serverMode: true, run: journal({ stdout: "-- No entries --\n", stderr: `${hint}\n      Users in groups 'adm', 'systemd-journal' can see all messages.` }) });
    expect(noGroup).toEqual([`unavailable (${hint}). Run \`sudo orcie doctor --report\`, or \`sudo journalctl -u orcie.service -n ${JOURNAL_LINES} --no-pager\`.`]);
    expect((await journalTail({ ...w.deps, os: "linux", serverMode: true, run: journal({ stdout: "-- No entries --\n" }) }))[0]).toMatch(/^unavailable \(no entries\)\. Run `sudo orcie doctor --report`/);
    // Real lines next to a marker are the journal.
    expect(await journalTail({ ...w.deps, os: "linux", serverMode: true, run: journal({ stdout: "-- Boot 1a2b3c --\nj: started\n" }) })).toEqual(["-- Boot 1a2b3c --", "j: started"]);
    expect((await journalTail({ ...w.deps, os: "linux", serverMode: true, run: async () => { throw new Error("ENOENT"); } }))[0]).toMatch(/^unavailable \(journalctl not found\)/);
  });
});
