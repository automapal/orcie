import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { orcieCmd, buildingMark, checkPrerequisites, down, drainServer, imagesCommand, imagesFor, imageRegistryOf, reinstallLine, imageTag, namespaceFor, providerCommand, readSettings, setup, setupCloudNext, status, uninstall, reset, dataFolderRefusal, type ResetDeps, up, validPort, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { mirrorsFromEnv, NODE_IMAGE_DIGEST } from "../../src/cli/mirrors.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";

let root: string; let dataDir: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "orcie-root-")); dataDir = join(root, ".data"); mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), ""); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

interface World { deps: Deps; logs: string[]; ran: string[]; spawned: Array<Record<string, string>>; runtime: FakeRuntime; busyPorts: Set<number>; alive: Set<number>; healthy: { value: boolean }; answers: string[]; signIns: number; pasted?: boolean; commands: Record<string, number>; signals: string[] }
function world(over: Partial<Deps> = {}, o: { signInWorks?: boolean } = {}): World {
  const logs: string[] = []; const ran: string[] = []; const spawned: Array<Record<string, string>> = []; const busyPorts = new Set<number>(); const alive = new Set<number>();
  const healthy = { value: false }; const answers: string[] = []; const commands: Record<string, number> = {}; const signals: string[] = [];
  const credentials = openFileCredentials(dataDir, "default"); const runtime = new FakeRuntime();
  const w: World = { logs, ran, spawned, runtime, busyPorts, alive, healthy, answers, commands, signals, signIns: 0, deps: undefined as unknown as Deps };
  w.deps = {
    root, dataDir, workspaceId: "default", credentials, runtime, nodeVersion: "v24.22.3",
    log: (l) => logs.push(l), ask: async (_q, f) => answers.shift() ?? f, confirm: async (_q, f) => f,
    run: async (cmd, args) => { ran.push([cmd, ...args].join(" ")); return { code: commands[cmd] ?? 0, stdout: "1.0.0\n", stderr: "" }; },
    portFree: async (p) => !busyPorts.has(p),
    get: async (u) => (u.endsWith("/api/health") ? (healthy.value ? { status: 200, body: { ok: true } } : undefined) : u.endsWith("/api/status") ? { status: 200, body: { version: "0.0.1", build: "abc" } } : undefined),
    post: async () => ({ status: 200, body: { link: "http://127.0.0.1:8088/api/local-signin?t=x" } }),
    spawnServer: (env) => { spawned.push(env); mkdirSync(dataDir, { recursive: true }); writeFileSync(join(dataDir, "service-token"), "tok-1234567890\n"); /* the real server writes it at start */ const pid = 4000 + spawned.length; alive.add(pid); healthy.value = true; return pid; },
    alive: (pid) => alive.has(pid), signal: (pid, sig) => { signals.push(`${sig} ${pid}`); if (sig === "SIGTERM" || sig === "SIGKILL") { alive.delete(pid); healthy.value = false; } },
    sleep: async () => {},
    signInClaude: async (paste) => { w.signIns++; if (paste) w.pasted = true; if (o.signInWorks !== false) credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz"); },
    ...over,
  };
  writeFileSync(join(root, "ignore"), "");
  return w;
}
/** #385 [automapal-orcie-be-3]: setup and up build a provider's image only once it is signed in (or settings record it). */
function signIn<T extends { deps: Deps }>(w: T, ...ids: string[]): T { for (const id of ids) w.deps.credentials.put("provider", id, "x"); return w; }

describe("prerequisites", () => {
  it("reports each missing tool with a fix, and never installs anything; Docker is the engine step's, not a check (D79)", async () => {
    const w = world({ run: async (cmd) => ({ code: cmd === "docker" ? 1 : 0, stdout: "x", stderr: "" }) });
    const checks = await checkPrerequisites(w.deps, "docker");
    expect(checks.map((c) => c.name)).toEqual(["Node.js 22 or newer", "git"]); // #234: no Claude CLI probe
    expect(checks.find((c) => c.name === "git")!.ok).toBe(true);
    expect(w.ran.some((c) => c.startsWith("claude"))).toBe(false);
  });
  it("#213 gives Linux release installs an Orcie installer fix for an old bundled Node", async () => {
    const w = world({ nodeVersion: "v20.1.0", prebuilt: true, os: "linux", serverMode: true });
    const node = (await checkPrerequisites(w.deps, "docker")).find((c) => c.name === "Node.js 22 or newer")!;
    expect(node).toMatchObject({ ok: false, required: true });
    expect(node.fix).toMatch(/bundled Node\.js.*Reinstall Orcie with its installer/);
    expect(node.fix).not.toContain("nodejs.org");
  });
  it("fake mode needs neither Docker nor the Claude tool, and an old Node is refused", async () => {
    const w = world({ nodeVersion: "v20.1.0" });
    const c = await checkPrerequisites(w.deps, "fake");
    expect(c.map((x) => x.name)).toEqual(["Node.js 22 or newer", "git"]);
    expect(c[0]!.ok).toBe(false);
  });
});

describe("setup never signs in to an AI provider (#234, owner 2026-12-18)", () => {
  const PROVIDER = /claude|deepseek|openai|chatgpt|codex|gemini|openrouter|sign in to|signin|api key|token/i;
  it("docker mode: no provider question, no sign-in call, no Claude in its output; it ends with the one line pointing to the page", async () => {
    const asked: string[] = []; const calls: string[] = [];
    const w = world({
      interactive: true,
      confirm: async (q, f) => { asked.push(q); return f; }, ask: async (q, f) => { asked.push(q); return f; },
      signInClaude: async () => { calls.push("claude"); }, signInDeepSeek: async () => { calls.push("deepseek"); },
      signInOpenAI: async () => { calls.push("openai"); }, signInGemini: async () => { calls.push("gemini"); }, signInOpenRouter: async () => { calls.push("openrouter"); },
    });
    expect(await setup(w.deps, { fake: false })).toBe(0);
    expect(calls).toEqual([]);
    expect(asked.filter((q) => PROVIDER.test(q))).toEqual([]);
    expect(w.ran.some((c) => c.startsWith("claude") || c.includes("@anthropic-ai/claude-code"))).toBe(false);
    expect(w.logs.join("\n")).not.toMatch(/claude/i);
    expect(w.logs.at(-1)).toBe("Next: sign in to an AI provider on the page (Settings → AI providers).");
    expect(w.spawned).toHaveLength(1); // and it still builds and starts Orcie
  });
  it("#192: on a named stack the closing hints carry --stack=<name>; on the main one they don't", async () => {
    const st = world({ stack: { name: "trial", port: 18226, peerPort: 18227 } });
    expect(await setup(st.deps, { yes: true })).toBe(0);
    const later = st.logs.find((l) => l.startsWith("Later:"))!;
    for (const c of ["status", "down", "up", "signin"]) expect(later).toContain(`\`./orcie ${c} --stack=trial\``);
    const main = world({});
    expect(await setup(main.deps, { yes: true })).toBe(0);
    expect(main.logs.find((l) => l.startsWith("Later:"))).toBe("Later: `./orcie status`, `./orcie down`, `./orcie up`, `./orcie signin`.");
  });
  it("lead #200: an installed release (RELEASE) prints plain `orcie …` hints; only a repo checkout prints ./orcie", async () => {
    const inst = world({ prebuilt: true, testBuild: true, buildId: "0.1.247+abc1234" });
    expect(await setup(inst.deps, { yes: true, fake: true })).toBe(0);
    expect(inst.logs.find((l) => l.startsWith("Later:"))).toBe("Later: `orcie status`, `orcie down`, `orcie up`, `orcie signin`.");
    expect(inst.logs.join("\n")).not.toContain("./orcie");
  });
  it("#643 item 3: setup offers the optional cloud link (never runs it); a linked Orcie names its cloud; a named stack gets none", async () => {
    const co = world({});
    expect(await setup(co.deps, { yes: true })).toBe(0);
    expect(co.logs).toContain(setupCloudNext({}));
    expect(setupCloudNext({})).toContain("`./orcie connect`");
    expect(co.ran.filter((c) => /\bconnect\b/.test(c))).toEqual([]); // offered only: setup never runs `orcie connect`
    const inst = world({ prebuilt: true, testBuild: true, buildId: "0.1.247+abc1234" });
    expect(await setup(inst.deps, { yes: true, fake: true })).toBe(0);
    expect(inst.logs).toContain(setupCloudNext({ prebuilt: true }));
    expect(setupCloudNext({ prebuilt: true })).toContain("`orcie connect`");
    const st = world({ stack: { name: "trial", port: 18226, peerPort: 18227 } });
    expect(await setup(st.deps, { yes: true })).toBe(0);
    expect(st.logs.join("\n")).not.toMatch(/connect`/);
    const linked = world({ cloudName: () => "ann.orcie.example" });
    expect(await setup(linked.deps, { yes: true })).toBe(0);
    expect(linked.logs).toContain("Cloud: linked as ann.orcie.example (`./orcie status` shows it).");
    expect(linked.logs.join("\n")).not.toMatch(/connect`/);
    const broken = world({ cloudName: () => { throw new Error("settings unreadable"); } });
    expect(await setup(broken.deps, { yes: true })).toBe(0);
    expect(broken.logs).toContain(setupCloudNext({}));
  });
  it("lead #200: an installed release's `up` before setup points to plain `orcie setup`", async () => {
    const notSetUp = world({ prebuilt: true });
    expect(await up(notSetUp.deps)).toBe(1);
    expect(notSetUp.logs.join("\n")).toContain("Run `orcie setup`");
    expect(notSetUp.logs.join("\n")).not.toContain("./orcie");
  });
  it("lead #200: the single binary (ownNode) has no Node.js check line; the package and a checkout keep it", async () => {
    const bin = world({ prebuilt: true, ownNode: true, nodeVersion: "v20.1.0" });
    expect((await checkPrerequisites(bin.deps, "docker")).map((c) => c.name)).toEqual(["git"]);
    expect((await checkPrerequisites(world({ prebuilt: true }).deps, "docker")).map((c) => c.name)).toEqual(["Node.js 22 or newer", "git"]);
    const inst = world({ prebuilt: true, ownNode: true, testBuild: true, buildId: "0.1.247+abc1234" });
    expect(await setup(inst.deps, { yes: true, fake: true })).toBe(0);
    expect(inst.logs.join("\n")).not.toContain("Node.js 22");
  });
  it("#192: every hint that names an orcie command carries --stack=<name> on a stack, and none does on the main install", async () => {
    const st = world({ stack: { name: "trial", port: 18226, peerPort: 18227 } });
    expect(await up(st.deps)).toBe(1); // not set up yet
    expect(st.logs.join("\n")).toContain("`./orcie setup --stack=trial`");
    const main = world({});
    expect(await up(main.deps)).toBe(1);
    expect(main.logs.join("\n")).toContain("`./orcie setup`");
    expect(main.logs.join("\n")).not.toContain("--stack");
    expect(orcieCmd({ stack: { name: "t" } }, "doctor")).toBe("orcie doctor --stack=t");
    expect(orcieCmd({}, "doctor")).toBe("orcie doctor");
  });
  it("a clone missing the Claude CLI is not offered npm for it", async () => {
    const asked: string[] = [];
    const w = world({ interactive: true, run: async (cmd, args) => { w.ran.push([cmd, ...args].join(" ")); return { code: cmd === "claude" ? 127 : 0, stdout: "1.0.0\n", stderr: "" }; }, confirm: async (q, f) => { asked.push(q); return f; } });
    expect(await setup(w.deps)).toBe(0);
    expect(asked.filter((q) => /claude/i.test(q))).toEqual([]);
    expect(w.ran.some((c) => c.startsWith("npm install"))).toBe(false);
  });
});

describe("#187: setup's ending on a server install", () => {
  it("as the service user (server mode) it makes no sign-in link (that server is stopped next) and names no ./orcie command", async () => {
    const posts: string[] = [];
    const w = world({ serverMode: true });
    w.deps = { ...w.deps, post: async (u) => { posts.push(u); return { status: 200, body: { link: "http://127.0.0.1:8088/api/local-signin?t=dead" } }; } };
    expect(await setup(w.deps, { yes: true })).toBe(0);
    const out = w.logs.join("\n");
    expect(posts.filter((u) => u.endsWith("/api/local-signin/new"))).toEqual([]);
    expect(out).not.toMatch(/one-time link|local-signin/);
    expect(out).not.toMatch(/\.\/orcie /);
    expect(w.logs.at(-1)).toMatch(/system service takes over next/);
  });
  it("on a desktop it still prints the link and the ./orcie commands", async () => {
    const w = world();
    expect(await setup(w.deps, { yes: true })).toBe(0);
    expect(w.logs.join("\n")).toMatch(/one-time link[\s\S]*local-signin\?t=x[\s\S]*`\.\/orcie status`/);
  });
});

describe("setup", () => {
  it("fake mode: builds, writes settings (mode 600), starts the server on loopback and prints the address and a sign-in link", async () => {
    const w = world();
    expect(await setup(w.deps, { fake: true })).toBe(0);
    const s = readSettings(w.deps)!;
    expect(s).toMatchObject({ mode: "fake", port: 8088 });
    expect(statSync(join(dataDir, "settings.json")).mode & 0o777).toBe(0o600);
    expect(w.ran.filter((c) => c.startsWith("npm run build"))).toEqual(["npm run build -w @orcie/contract", "npm run build -w @orcie/relay", "npm run build -w @orcie/web", "npm run build -w @orcie/server"]);
    expect(w.ran.some((c) => c.startsWith("docker"))).toBe(false);
    expect(w.spawned[0]).toMatchObject({ ORCIE_HOST: "127.0.0.1", ORCIE_PORT: "8088" });
    expect(w.spawned[0]!["ORCIE_AGENT_IMAGE"]).toBeUndefined();
    expect(w.spawned[0]!["ORCIE_HR"]).toBe("1"); // the platform starts with its HR agent (D33)
    expect(w.logs.join("\n")).toContain("http://127.0.0.1:8088");
    expect(w.logs.join("\n")).toContain("one-time link");
  });
  it("a release install refuses fake mode and starts nothing; a test-build package allows it (D86, QA)", async () => {
    const rel = world({ prebuilt: true, buildId: "0.0.38+abc1234" });
    expect(await setup(rel.deps, { fake: true })).toBe(1);
    expect(rel.spawned).toEqual([]);
    expect(rel.ran).toEqual([]);
    expect(readSettings(rel.deps)).toBeUndefined();
    expect(rel.logs.join("\n")).toContain("isn't available");
    const test = world({ prebuilt: true, testBuild: true, buildId: "0.0.38+abc1234" });
    expect(await setup(test.deps, { fake: true })).toBe(0);
    expect(test.spawned.length).toBe(1);
  });
  it("an installed release package is already built: setup runs no npm, and still builds the agent image", async () => {
    const w = world({ prebuilt: true, buildId: "0.0.38+abc1234" });
    expect(await setup(w.deps)).toBe(0);
    expect(w.ran.some((c) => c.startsWith("npm"))).toBe(false);
    expect(w.ran).toContain("docker build -f packages/agent/Dockerfile -t orcie-agent:0.0.38-abc1234 --label com.automapal.orcie.version=0.0.38+abc1234 .");
    expect(w.ran).toContain("docker build -f packages/browser/Dockerfile -t orcie-browser:0.0.38-abc1234 --label com.automapal.orcie.version=0.0.38+abc1234 .");
    expect(w.ran).toContain("docker build -f packages/connectors/Dockerfile -t orcie-connectors:0.0.38-abc1234 --label com.automapal.orcie.version=0.0.38+abc1234 ."); // #642 slice 3
  });
  it("docker mode: builds the agent image and starts with the image set, signed in to nothing (D59, #234)", async () => {
    const w = world();
    expect(await setup(w.deps)).toBe(0);
    expect(w.signIns).toBe(0);
    expect(w.ran).toContain("docker build -f packages/agent/Dockerfile -t orcie-agent:1 .");
    expect(w.spawned[0]!["ORCIE_AGENT_IMAGE"]).toBe("orcie-agent:1");
    expect(w.spawned[0]!["ORCIE_HR"]).toBe("1");
  });
  it("D79: a brew install on a Mac with Docker stopped starts Orcie's engine itself, and asks nothing (#234)", async () => {
    let dockerUp = false; const asked: string[] = []; const ran: string[][] = [];
    const w = world({
      prebuilt: true, buildId: "0.0.103+abc1234", interactive: true,
      engineEnv: { platform: "darwin", darwinMajor: 23, host: { cpus: 10, memGiB: 16 }, home: root, path: "/usr/bin", exists: (p) => p === "/opt/homebrew/bin/docker" || p === "/opt/homebrew/bin/colima" },
      run: async (cmd, args) => {
        ran.push([cmd, ...args]);
        if (cmd.endsWith("colima") && args[0] === "start") dockerUp = true;
        if (cmd.endsWith("docker") && args[0] === "version") return { code: dockerUp ? 0 : 1, stdout: "", stderr: "" };
        if (cmd.endsWith("docker") && args[0] === "image") return { code: 0, stdout: "0.0.103+abc1234\n", stderr: "" };
        return { code: 0, stdout: "1.0.0\n", stderr: "" };
      },
      confirm: async (q, f) => { asked.push(q); return f; },
      ask: async (q, f) => { asked.push(q); return f; },
    });
    expect(await setup(w.deps)).toBe(0);
    // #385 item 1 [automapal-orcie-fe-3]: only the up-front questions (cloud link, name, port); the engine is started without one.
    expect(asked.map((q) => /automapal account/i.test(q) ? "cloud" : /^Name for this Orcie/.test(q) ? "name" : /^Local web port/.test(q) ? "port" : q)).toEqual(["cloud", "name", "port"]);
    expect(ran).toContainEqual(["/opt/homebrew/bin/colima", "start", "orcie", "--cpu", "4", "--memory", "8", "--disk", "60", "--vm-type", "vz"]);
    expect(ran.flat().join(" ")).not.toMatch(/\bsudo\b/);
    expect(w.logs.join("\n")).toMatch(/Orcie's engine is running/);
    // #193: the closing summary says the size the new VM got, after the address.
    const running = w.logs.findIndex((l) => l.includes("Orcie is running:"));
    expect(w.logs.findIndex((l) => l === "Docker VM: 4 CPUs, 8 GB memory, 60 GB disk (change it in Settings → Docker VM).")).toBeGreaterThan(running);
  });
  it("#193: no Docker VM line when setup made no VM (Docker already running)", async () => {
    const w = world();
    expect(await setup(w.deps)).toBe(0);
    expect(w.logs.join("\n")).toMatch(/Orcie is running:/);
    expect(w.logs.join("\n")).not.toMatch(/Docker VM:/);
  });
  it("stops with the fixes when a required tool is missing, before asking or building anything", async () => {
    const w = world({ run: async (cmd, args) => { w.ran.push([cmd, ...args].join(" ")); return { code: cmd === "docker" ? 1 : 0, stdout: "", stderr: "" }; } });
    expect(await setup(w.deps)).toBe(1);
    expect(w.logs.join("\n")).toMatch(/Install Docker and start it/);
    expect(w.ran.some((c) => c.startsWith("npm") || c.startsWith("docker build"))).toBe(false);
    expect(w.signIns).toBe(0);
  });
  it("refuses a busy port and asks again, and refuses ports outside 1024-65535", async () => {
    const w = world(); w.busyPorts.add(8088); w.answers.push("8088", "80", "9100");
    expect(await setup(w.deps, { fake: true })).toBe(0);
    expect(readSettings(w.deps)!.port).toBe(9100);
    expect(w.logs.join("\n")).toMatch(/Port 8088 is already in use/);
    expect(w.logs.join("\n")).toMatch(/1024 to 65535/);
    expect([0, 80, 70000, 1.5, NaN].map(validPort)).toEqual([false, false, false, false, false]);
  });
  it("--yes takes the earlier or default port without asking, and stops (instead of asking) when that port is busy", async () => {
    let asked = 0;
    const w = world({ ask: async (_q, f) => { asked++; return f; } });
    expect(await setup(w.deps, { fake: true, yes: true })).toBe(0);
    expect(asked).toBe(0);
    expect(readSettings(w.deps)?.port).toBe(8088);
    const busy = world({ ask: async (_q, f) => { asked++; return f; } });
    rmSync(join(dataDir, "settings.json")); busy.busyPorts.add(8088);
    expect(await setup(busy.deps, { fake: true, yes: true })).toBe(1);
    expect(asked).toBe(0);
    expect(busy.logs.join("\n")).toMatch(/--port=N/);
  });
  it("gives up after repeated bad ports", async () => {
    const w = world(); w.busyPorts.add(8088); w.answers.push("1", "2", "3", "4", "5", "6");
    expect(await setup(w.deps, { fake: true })).toBe(1);
  });
  it("is safe to re-run: an already running stack on its own port is not 'busy', and nothing is deleted", async () => {
    const w = world();
    expect(await setup(w.deps, { fake: true })).toBe(0);
    w.busyPorts.add(8088); // the running server itself holds the port
    const before = readFileSync(join(dataDir, "settings.json"), "utf8");
    expect(await setup(w.deps, { fake: true })).toBe(0);
    expect(readFileSync(join(dataDir, "settings.json"), "utf8")).toBe(before);
    expect(w.spawned).toHaveLength(1); // not started twice
  });
  it("reports a failing build and does not start anything", async () => {
    const w = world(); w.commands["npm"] = 1;
    expect(await setup(w.deps, { fake: true })).toBe(1);
    expect(w.logs.join("\n")).toMatch(/Build failed/);
    expect(w.spawned).toHaveLength(0);
  });
});

describe("up, down, status", () => {
  it("up refuses before setup, starts once, is idempotent, and passes only allow-listed settings", async () => {
    const w = world();
    expect(await up(w.deps)).toBe(1); expect(w.logs.at(-1)).toMatch(/\.\/orcie setup/);
    await setup(w.deps, { fake: true });
    w.logs.length = 0;
    expect(await up(w.deps)).toBe(0); expect(w.logs.at(-1)).toMatch(/Already running/);
    expect(w.spawned).toHaveLength(1);
    expect(Object.keys(w.spawned[0]!).sort()).toEqual(["ORCIE_DATA_DIR", "ORCIE_HOST", "ORCIE_HR", "ORCIE_MODEL", "ORCIE_PORT", "ORCIE_WEB_DIR", "ORCIE_WORKSPACE"]);
  });
  it("down stops the server and the agent containers, keeps storage and settings, and is safe twice; up brings it back", async () => {
    const w = world(); await setup(w.deps, { fake: true });
    expect((await status(w.deps)).running).toBe(true);
    expect(await down(w.deps)).toBe(0);
    expect(w.signals).toEqual(["SIGTERM 4001"]);
    expect((await status(w.deps)).running).toBe(false);
    expect(existsSync(join(dataDir, "settings.json"))).toBe(true);
    expect(w.logs.at(-1)).toBe(`Stopped (${dataDir}, port 8088).`);
    expect(await down(w.deps)).toBe(1); // again: nothing running here, and it says so (D34)
    expect(w.logs.at(-1)).toBe(`Nothing was running for ${dataDir}, port 8088.`);
    expect(await up(w.deps)).toBe(0);
    expect((await status(w.deps)).running).toBe(true);
    expect(w.spawned).toHaveLength(2);
  });
  it("down in docker mode stops every agent container; and kills a server that ignores SIGTERM after the grace period", async () => {
    const w = world(); await setup(w.deps);
    await w.runtime.ensure({ agentId: "ada", image: "i", storageDir: "/s", env: {}, cpus: 1, memoryMb: 1, servicePort: 7000 });
    w.deps = { ...w.deps, signal: (pid, sig) => { w.signals.push(`${sig} ${pid}`); if (sig === "SIGKILL") w.alive.delete(pid); } };
    await down(w.deps, 400);
    expect(w.signals).toEqual(["SIGTERM 4001", "SIGKILL 4001"]);
    expect((await w.runtime.inspect("ada")).state).toBe("stopped");
    expect(w.logs.join("\n")).toMatch(/1 agent container stopped/);
  });
  // Windows audit B3: the server is asked to stop first, on every OS; on Windows no SIGTERM, which would end it at once.
  it("down asks the server to stop with the service token; when it does, no signal is sent", async () => {
    const w = world(); await setup(w.deps, { fake: true });
    const asks: Array<{ url: string; auth?: string }> = [];
    w.deps = { ...w.deps, post: async (u, h) => { asks.push({ url: u, ...(h?.authorization ? { auth: h.authorization } : {}) }); if (u.endsWith("/api/local/stop")) { for (const p of [...w.alive]) w.alive.delete(p); w.healthy.value = false; return { status: 202, body: undefined }; } return undefined; } };
    expect(await down(w.deps)).toBe(0);
    expect(asks).toEqual([{ url: "http://127.0.0.1:8088/api/local/stop", auth: "Bearer tok-1234567890" }]);
    expect(w.signals).toEqual([]);
  });
  // #453: drain first, so running turns finish before the restart.
  it("drainServer waits while turns run, then returns 0 cut; on Windows it only uses the control route, never a signal", async () => {
    const w = world(); await setup(w.deps, { fake: true });
    let polls = 0; const calls: string[] = [];
    w.deps = { ...w.deps, os: "win32",
      post: async (u, _h, o) => { calls.push(`POST ${u.split("/api")[1]} ${JSON.stringify(o?.json)}`); return { status: 200, body: { draining: true, running: [{ name: "Ada" }] } }; },
      get: async (u) => { calls.push(`GET ${u.split("/api")[1]}`); polls++; return { status: 200, body: { draining: true, running: polls < 3 ? [{ name: "Ada" }] : [] } }; } };
    expect(await drainServer(w.deps, 60_000)).toBe(0);
    expect(calls).toEqual(['POST /local/drain {"on":true,"ttlMs":120000}', "GET /local/drain", "GET /local/drain", "GET /local/drain"]);
    expect(w.logs.join("\n")).toMatch(/waiting for 1 running turn to finish \(Ada\)/);
    expect(w.signals).toEqual([]);
  });
  it("drainServer: when the cap expires it says so, reports the cut turns to the server and returns their count", async () => {
    const w = world(); await setup(w.deps, { fake: true });
    const posts: unknown[] = [];
    w.deps = { ...w.deps,
      post: async (_u, _h, o) => { posts.push(o?.json); return { status: 200, body: { draining: true, running: [{ name: "Ada" }, { name: "Bo" }] } }; },
      get: async () => ({ status: 200, body: { draining: true, running: [{ name: "Ada" }, { name: "Bo" }] } }) };
    expect(await drainServer(w.deps, 3000)).toBe(2);
    expect(posts).toEqual([{ on: true, ttlMs: 63_000 }, { on: true, cut: 2, ttlMs: 63_000 }]); // the server ends the drain itself 60 s after the cap
    expect(w.logs.join("\n")).toMatch(/2 turns were still running after 3 s; restarting anyway\. Each is retried once/);
  });
  it("drainServer: when the owner skips the wait (skip:true) it restarts at once and reports the cut turns", async () => {
    const w = world(); await setup(w.deps, { fake: true });
    let polls = 0; const posts: unknown[] = [];
    w.deps = { ...w.deps,
      post: async (_u, _h, o) => { posts.push(o?.json); return { status: 200, body: { draining: true, running: [{ name: "Ada" }] } }; },
      get: async () => { polls++; return { status: 200, body: { draining: true, skip: polls >= 2, running: [{ name: "Ada" }] } }; } };
    expect(await drainServer(w.deps, 600_000)).toBe(1);
    expect(polls).toBe(2);
    expect(posts).toEqual([{ on: true, ttlMs: 660_000 }, { on: true, cut: 1, ttlMs: 660_000 }]);
    expect(w.logs.join("\n")).toMatch(/Update now: restarting with 1 turn still running/);
  });
  it("drainServer: an old server (no drain route) is not waited for", async () => {
    const w = world(); await setup(w.deps, { fake: true });
    w.deps = { ...w.deps, post: async () => ({ status: 401, body: undefined }) };
    expect(await drainServer(w.deps, 60_000)).toBe(0);
  });
  it("on Windows, a server that doesn't take the request gets no SIGTERM, only the forced end after the grace period", async () => {
    const w = world(); await setup(w.deps, { fake: true });
    w.deps = { ...w.deps, os: "win32", post: async () => undefined, signal: (pid, sig) => { w.signals.push(`${sig} ${pid}`); if (sig === "SIGKILL") w.alive.delete(pid); } };
    await down(w.deps, 400);
    expect(w.signals).toEqual(["SIGKILL 4001"]);
  });
  it("status shows running/stopped, address, mode, release and providers; unset stack says so", async () => {
    const w = world();
    expect(await (await import("../../src/cli/ops.js")).printStatus(w.deps)).toBe(1);
    expect(w.logs.at(-1)).toMatch(/Not set up/); expect(w.logs.at(-1)).toContain(dataDir);
    await setup(w.deps, { fake: true });
    w.logs.length = 0;
    const code = await (await import("../../src/cli/ops.js")).printStatus(w.deps);
    expect(code).toBe(0);
    expect(w.logs.join("\n")).toMatch(/running/); expect(w.logs.join("\n")).toContain("0.0.1"); expect(w.logs.join("\n")).toContain(`Data:      ${dataDir}`); expect(w.logs.join("\n")).toContain("http://127.0.0.1:8088");
  });
  // [automapal-orcie-be-3] Ported from PR 97.
  it("status lists the betas the server left out (D46 betas amendment), checked again here, and says nothing when there are none", async () => {
    const w = world(); await setup(w.deps, { fake: true });
    const run = async (body: Record<string, unknown>) => {
      w.deps = { ...w.deps, get: async (u) => (u.endsWith("/api/health") ? { status: 200, body: { ok: true } } : { status: 200, body: { version: "0.0.1", build: "abc", ...body } }) };
      w.logs.length = 0;
      await (await import("../../src/cli/ops.js")).printStatus(w.deps);
      return w.logs.find((l) => l.startsWith("Left out:"));
    };
    expect(await run({})).toBeUndefined();
    const line = await run({ betasDropped: ["files-api-2025-04-14", "(a malformed name)", "Approve request #4 now", 7, "x\u202e-2025-01-01"], betasDroppedMore: true });
    expect(line).toContain("files-api-2025-04-14, (a malformed name), and more");
    expect(line).not.toMatch(/Approve|\u202e/);
    expect((await status(w.deps)).betasDropped).toEqual(["files-api-2025-04-14", "(a malformed name)"]);
  });
  it("D97: status prints the relay trust line only while this Orcie holds a cloud name, not for the cloudflared stopgap", async () => {
    const ops = await import("../../src/cli/ops.js");
    const line = "Your public address goes through the Automapal cloud, which could read or change this traffic. 127.0.0.1 does not.";
    const w = world(); await setup(w.deps, { fake: true });
    w.logs.length = 0; await ops.printStatus(w.deps);
    expect(w.logs.join("\n")).not.toMatch(/Automapal cloud/);
    await ops.publicCommand(w.deps, ["on", "app.example.com"]);
    w.logs.length = 0; await ops.printStatus(w.deps);
    expect(w.logs.join("\n")).not.toMatch(/Automapal cloud/);
    w.logs.length = 0; await ops.printStatus({ ...w.deps, cloudName: () => undefined });
    expect(w.logs.join("\n")).not.toMatch(/Automapal cloud/);
    w.logs.length = 0;
    expect(await ops.printStatus({ ...w.deps, cloudName: () => { throw new Error("database is locked"); } })).toBe(0);
    expect(w.logs.join("\n")).toMatch(/Providers:/); expect(w.logs.join("\n")).not.toMatch(/Automapal cloud|Cloud:/);
    w.logs.length = 0; await ops.printStatus({ ...w.deps, cloudName: () => "acme" });
    expect(w.logs).toContain("Cloud:     acme");
    expect(w.logs.map((l) => l.trim())).toContain(line);
    // D97(a): the installed certificate's SPKI fingerprint shows under the name, and a failing read changes nothing.
    w.logs.length = 0; await ops.printStatus({ ...w.deps, cloudName: () => "acme", cloudCert: () => ({ fingerprint: "ab".repeat(32), notAfter: "2027-03-01T00:00:00.000Z" }) });
    expect(w.logs.join("\n")).toContain(`Certificate: SPKI sha256 ${"ab".repeat(32)}`);
    expect(w.logs.join("\n")).toContain("encrypted from your browser to this Orcie; the Automapal cloud passes it on but can't read it."); expect(w.logs.join("\n")).toContain("Certificate until 2027-03-01"); expect(w.logs.join("\n")).not.toContain("could read or change");
    w.logs.length = 0; await ops.printStatus({ ...w.deps, cloudName: () => "acme", cloudCert: () => ({ fingerprint: "ab".repeat(32), notAfter: "2020-03-01T00:00:00.000Z" }) });
    expect(w.logs.join("\n")).toContain("could read or change"); expect(w.logs.join("\n")).not.toContain("encrypted from your browser"); // an expired cert doesn't count
    w.logs.length = 0; expect(await ops.printStatus({ ...w.deps, cloudName: () => "acme", cloudCert: () => { throw new Error("x"); } })).toBe(0);
    expect(w.logs.join("\n")).not.toMatch(/Certificate:/);
  });
  it("status writes nothing: a bare data dir gains no new path (commander: it made credentials/default/provider/)", async () => {
    const ops = await import("../../src/cli/ops.js");
    const tree = (dir: string): string[] => !existsSync(dir) ? [] : readdirSync(dir, { recursive: true, withFileTypes: true }).map((e) => `${join(e.parentPath, e.name)}${e.isDirectory() ? "/" : ""}`).sort();
    const w = world();
    expect(await ops.printStatus(w.deps)).toBe(1);
    expect(existsSync(dataDir)).toBe(false);
    await setup(w.deps, { fake: true }); await down(w.deps);
    rmSync(join(dataDir, "credentials"), { recursive: true, force: true });
    const before = tree(root);
    w.logs.length = 0; await ops.printStatus(w.deps);
    expect(w.logs.join("\n")).toMatch(/Providers: none signed in/);
    expect(tree(root)).toEqual(before);
    expect(existsSync(join(dataDir, "credentials"))).toBe(false);
  });
  it("up refuses when the port is taken by something else and when the server is not built; Claude signed out still starts (D59)", async () => {
    const w = world(); await setup(w.deps, { fake: true }); await down(w.deps);
    w.busyPorts.add(8088); expect(await up(w.deps)).toBe(1); expect(w.logs.at(-1)).toMatch(/in use/); w.busyPorts.clear();
    rmSync(join(root, "packages/server/dist/main.js")); expect(await up(w.deps)).toBe(1); expect(w.logs.at(-1)).toMatch(/not built/);
    writeFileSync(join(root, "packages/server/dist/main.js"), "");
    const d = world(); await setup(d.deps, { fake: false }); await down(d.deps); d.deps.credentials.remove("provider", "claude");
    expect(await up(d.deps)).toBe(0); expect(d.logs.join("\n")).toMatch(/No AI provider is signed in: agents wait until you sign in .*provider signin <name>/);
    expect(d.logs.join("\n")).not.toMatch(/Claude/);
  });
  it("#643 step 2 [automapal-orcie-be-4]: the single binary carries the server, so setup builds nothing and up needs no dist on disk", async () => {
    const w = world({ bundled: true });
    rmSync(join(root, "packages/server/dist/main.js"));
    expect(await setup(w.deps, { fake: true })).toBe(0);
    expect(w.ran.some((c) => c.startsWith("npm"))).toBe(false);
    await down(w.deps);
    expect(await up(w.deps)).toBe(0); expect(w.logs.join("\n")).not.toMatch(/not built/);
    await down(w.deps);
    writeFileSync(join(root, "packages/server/dist/main.js"), "");
  });
  it("a re-run keeps the earlier mode unless told otherwise", async () => {
    const w = world(); await setup(w.deps, { fake: true });
    await setup(w.deps, {}); expect(readSettings(w.deps)!.mode).toBe("fake");
    await setup(w.deps, { fake: false }); expect(readSettings(w.deps)!.mode).toBe("docker");
  });
  it("#192: on a named stack the 'already using' refusal says to bring down that stack, not the main Orcie", async () => {
    const w = world({ stack: { name: "trial", port: 18226, peerPort: 18227 } }); await setup(w.deps, { fake: true }); await down(w.deps);
    writeFileSync(join(dataDir, "server.pid"), "4242\n"); writeFileSync(join(dataDir, "server.lock"), "4242\n"); w.alive.add(4242);
    expect(await up(w.deps)).toBe(1);
    expect(w.logs.at(-1)).toContain('Run "orcie down --stack=trial" first.');
  });
  it("up refuses when a live server holds the data directory, and leaves its pid file alone (D87)", async () => {
    const w = world(); await setup(w.deps, { fake: true }); await down(w.deps);
    writeFileSync(join(dataDir, "server.pid"), "4242\n"); writeFileSync(join(dataDir, "server.lock"), "4242\n"); w.alive.add(4242);
    w.spawned.length = 0;
    expect(await up(w.deps)).toBe(1);
    expect(w.logs.at(-1)).toMatch(/pid 4242.*already using/);
    expect(w.spawned).toHaveLength(0);
    expect(readFileSync(join(dataDir, "server.pid"), "utf8").trim()).toBe("4242");
  });
  it("up ignores a lock written before this boot even if its pid is alive now (D87)", async () => {
    const w = world(); await setup(w.deps, { fake: true }); await down(w.deps);
    writeFileSync(join(dataDir, "server.lock"), "4242\n"); w.alive.add(4242);
    const old = new Date(Date.now() - 400 * 86_400_000); utimesSync(join(dataDir, "server.lock"), old, old);
    w.spawned.length = 0;
    expect(await up(w.deps)).toBe(0); expect(w.spawned).toHaveLength(1);
  });
  it("up starts when the lock belongs to a dead server (D87)", async () => {
    const w = world(); await setup(w.deps, { fake: true }); await down(w.deps);
    writeFileSync(join(dataDir, "server.lock"), "4242\n"); // 4242 is not alive
    w.spawned.length = 0;
    expect(await up(w.deps)).toBe(0); expect(w.spawned).toHaveLength(1);
  });
  it("up reports a server that dies on start, with the log path", async () => {
    const w = world(); await setup(w.deps, { fake: true }); await down(w.deps);
    w.deps = { ...w.deps, spawnServer: () => 4999, get: async () => undefined };
    expect(await up(w.deps)).toBe(1); expect(w.logs.at(-1)).toMatch(/server\.log/);
  });
});

describe("provider command", () => {
  it("lists, signs in, and removes only after asking", async () => {
    const w = world();
    await providerCommand(w.deps, ["list"]); expect(w.logs.at(-1)).toMatch(/No provider/);
    expect(await providerCommand(w.deps, ["signin", "claude"])).toBe(0);
    await providerCommand(w.deps, ["list"]); expect(w.logs.at(-1)).toBe("Signed in: claude");
    expect(await providerCommand(w.deps, ["remove", "claude"])).toBe(0); // confirm defaults to "no"
    expect(w.deps.credentials.list("provider")).toEqual(["claude"]);
    w.deps = { ...w.deps, confirm: async () => true };
    await providerCommand(w.deps, ["remove", "claude"]); expect(w.deps.credentials.list("provider")).toEqual([]);
    expect(await providerCommand(w.deps, ["signin", "nope"])).toBe(1);
    expect(w.pasted).toBeUndefined();
    expect(await providerCommand(w.deps, ["signin", "claude", "--paste"])).toBe(0);
    expect(w.pasted).toBe(true);
    expect(await providerCommand(w.deps, ["--paste", "signin", "claude"])).toBe(0);
  });
});

describe("setup and Gemini (D103)", () => {
  it("builds the Gemini image, records it and starts the server with ORCIE_GEMINI_IMAGE; a failed build leaves Gemini unoffered and setup done", async () => {
    const w = signIn(world({ confirm: async () => false }), "gemini");
    expect(await setup(w.deps)).toBe(0);
    expect(w.ran).toContain("docker build -f packages/agent/Dockerfile.gemini -t orcie-agent-gemini:1 .");
    expect(readSettings(w.deps)).toMatchObject({ geminiImage: "orcie-agent-gemini:1" });
    expect(w.spawned[0]!["ORCIE_GEMINI_IMAGE"]).toBe("orcie-agent-gemini:1");
    rmSync(join(dataDir, "settings.json")); // a fresh install again (Gemini still signed in)
    const bad = world({ run: async (cmd, args) => ({ code: cmd === "docker" && args.includes("packages/agent/Dockerfile.gemini") ? 1 : 0, stdout: "1.0.0\n", stderr: "" }), confirm: async () => false });
    expect(await setup(bad.deps)).toBe(0);
    expect(bad.logs.join("\n")).toMatch(/Gemini agent image failed/);
    expect(readSettings(bad.deps)?.geminiImage).toBeUndefined();
    expect(bad.spawned[0]!["ORCIE_GEMINI_IMAGE"]).toBeUndefined();
  });
  it("`provider signin gemini` runs the Google sign-in and reports it; a refused sign-in says so and stores nothing; `remove` signs out after a yes", async () => {
    const w = world({ signInGemini: async () => { w.deps.credentials.put("provider", "gemini", "x"); } });
    expect(await providerCommand(w.deps, ["signin", "gemini"])).toBe(0);
    expect(w.logs.at(-1)).toMatch(/Gemini is signed in with your Google account/);
    w.deps = { ...w.deps, confirm: async () => true };
    expect(await providerCommand(w.deps, ["remove", "gemini"])).toBe(0);
    expect(w.deps.credentials.get("provider", "gemini")).toBeUndefined();
    const bad = world({ signInGemini: async () => { throw new Error("Google did not accept the code; nothing was saved"); } });
    expect(await providerCommand(bad.deps, ["signin", "gemini"])).toBe(1);
    expect(bad.logs.at(-1)).toMatch(/Sign-in failed: Google did not accept the code/);
    expect(bad.deps.credentials.get("provider", "gemini")).toBeUndefined();
  });
  it("D112: `provider signin openrouter` asks for the key through the dependency (never argv) and reports it; a refused key says so; `remove` signs out after a yes", async () => {
    const w = world({ signInOpenRouter: async () => { w.deps.credentials.put("provider", "openrouter", "k"); } });
    expect(await providerCommand(w.deps, ["signin", "openrouter"])).toBe(0);
    expect(w.logs.at(-1)).toMatch(/OpenRouter is signed in/);
    w.deps = { ...w.deps, confirm: async () => true };
    expect(await providerCommand(w.deps, ["remove", "openrouter"])).toBe(0);
    expect(w.deps.credentials.get("provider", "openrouter")).toBeUndefined();
    const bad = world({ signInOpenRouter: async () => { throw new Error("that is not an OpenRouter key; nothing was saved"); } });
    expect(await providerCommand(bad.deps, ["signin", "openrouter"])).toBe(1);
    expect(bad.logs.at(-1)).toMatch(/Sign-in failed: that is not an OpenRouter key/);
    expect(bad.deps.credentials.get("provider", "openrouter")).toBeUndefined();
    expect(await providerCommand(world().deps, ["signin", "openrouter"])).toBe(1);
    const keep = world({ signInOpenRouter: async () => undefined }); keep.deps.credentials.put("provider", "openrouter", "k");
    keep.deps = { ...keep.deps, confirm: async () => false };
    expect(await providerCommand(keep.deps, ["remove", "openrouter"])).toBe(0);
    expect(keep.logs.at(-1)).toBe("Nothing changed.");
    expect(keep.deps.credentials.get("provider", "openrouter")).toBe("k"); // declined: still signed in
  });
});

describe("setup and OpenAI (P1)", () => {
  const KEY = JSON.stringify({ kind: "chatgpt", accessToken: "eyJchatgpt-access-0123456789", accountId: "acct_1" });
  it("builds the Codex image and starts with ORCIE_CODEX_IMAGE; never asks for an OpenAI sign-in (#234)", async () => {
    let asked = 0;
    const w = world({ confirm: async () => true, signInOpenAI: async () => { asked++; w.deps.credentials.put("provider", "openai", KEY); } });
    w.deps.credentials.put("provider", "openai", KEY); // #385: signed in already, so setup builds its image
    expect(await setup(w.deps)).toBe(0);
    expect(w.ran).toContain("docker build -f packages/agent/Dockerfile.codex -t orcie-agent-codex:1 .");
    expect(asked).toBe(0);
    expect(readSettings(w.deps)).toMatchObject({ codexImage: "orcie-agent-codex:1" });
    expect(w.spawned[0]!["ORCIE_CODEX_IMAGE"]).toBe("orcie-agent-codex:1");
  });
  it("a failed Codex image build: setup still finishes, OpenAI isn't offered, no ORCIE_CODEX_IMAGE, no key asked", async () => {
    let asked = 0;
    const w = world({ run: async (cmd, args) => ({ code: cmd === "docker" && args.includes("packages/agent/Dockerfile.codex") ? 1 : 0, stdout: "1.0.0\n", stderr: "" }), confirm: async () => true, signInOpenAI: async () => { asked++; } });
    w.deps.credentials.put("provider", "openai", KEY);
    expect(await setup(w.deps)).toBe(0);
    expect(w.logs.join("\n")).toMatch(/Codex \(OpenAI\) agent image failed/);
    expect(asked).toBe(0);
    expect(readSettings(w.deps)?.codexImage).toBeUndefined();
    expect(w.spawned[0]!["ORCIE_CODEX_IMAGE"]).toBeUndefined();
  });
  it("#1001 [automapal-orcie-be-4]: an OpenAI-only install is never asked for Claude by up; a missing Codex image is named instead", async () => {
    const w = world({ confirm: async () => false }); w.deps.credentials.put("provider", "openai", KEY);
    expect(await setup(w.deps)).toBe(0); await down(w.deps);
    w.deps.credentials.remove("provider", "claude"); w.deps.credentials.put("provider", "openai", KEY);
    w.logs.length = 0; expect(await up(w.deps)).toBe(0);
    expect(w.logs.join("\n")).not.toMatch(/Claude|No AI provider is signed in|OpenAI is signed in but/);
    await down(w.deps);
    const failing = world({ run: async (cmd, args) => ({ code: cmd === "docker" && args.includes("packages/agent/Dockerfile.codex") ? 1 : 0, stdout: "1.0.0\n", stderr: "" }), confirm: async () => false });
    expect(await setup(failing.deps)).toBe(0); await down(failing.deps);
    failing.deps.credentials.remove("provider", "claude"); failing.deps.credentials.put("provider", "openai", KEY);
    failing.logs.length = 0; expect(await up(failing.deps)).toBe(0);
    expect(failing.logs.join("\n")).toMatch(/OpenAI is signed in but its agent image isn't set up/);
    expect(failing.logs.join("\n")).not.toMatch(/Claude/);
  });
  it("a re-run on a running stack restarts it when the settings changed, so the server picks up ORCIE_CODEX_IMAGE; unchanged, it doesn't", async () => {
    const failing = world({ run: async (cmd, args) => ({ code: cmd === "docker" && args.includes("packages/agent/Dockerfile.codex") ? 1 : 0, stdout: "1.0.0\n", stderr: "" }), confirm: async () => false });
    failing.deps.credentials.put("provider", "openai", KEY);
    expect(await setup(failing.deps)).toBe(0);
    expect(failing.spawned.at(-1)!["ORCIE_CODEX_IMAGE"]).toBeUndefined();
    // Same data folder, server still running; this time the image builds.
    const ok = world({ confirm: async () => false });
    for (const p of failing.alive) ok.alive.add(p); ok.healthy.value = true;
    expect(await setup(ok.deps)).toBe(0);
    expect(ok.logs.join("\n")).toMatch(/Restarting Orcie because OpenAI \(Codex\) agents are now available\. Any agent turn running now is stopped/);
    expect(ok.signals.some((x) => x.startsWith("SIGTERM"))).toBe(true);
    expect(ok.spawned.at(-1)!["ORCIE_CODEX_IMAGE"]).toBe("orcie-agent-codex:1");
    const again = world({ confirm: async () => false });
    for (const p of ok.alive) again.alive.add(p); again.healthy.value = true;
    expect(await setup(again.deps)).toBe(0);
    expect(again.signals).toEqual([]);
    expect(again.spawned).toHaveLength(0);
  });
  it("a failed rebuild drops an image recorded earlier: OpenAI isn't offered on the old image (lead on aa2d987)", async () => {
    const ok = world({ confirm: async () => false }); ok.deps.credentials.put("provider", "openai", KEY);
    expect(await setup(ok.deps)).toBe(0);
    expect(readSettings(ok.deps)?.codexImage).toBe("orcie-agent-codex:1");
    ok.deps.credentials.remove("provider", "openai"); // a recorded image is rebuilt by a re-run even when signed out
    await down(ok.deps);
    const failing = world({ run: async (cmd, args) => ({ code: cmd === "docker" && args.includes("packages/agent/Dockerfile.codex") ? 1 : 0, stdout: "1.0.0\n", stderr: "" }), confirm: async () => false });
    expect(await setup(failing.deps)).toBe(0);
    expect(failing.logs.join("\n")).toMatch(/OpenAI agents are no longer offered until it is built again/);
    expect(readSettings(failing.deps)?.codexImage).toBeUndefined();
    expect(failing.spawned.at(-1)!["ORCIE_CODEX_IMAGE"]).toBeUndefined();
  });
  it("fake mode builds no Codex image and sets nothing for it", async () => {
    const w = world({ signInOpenAI: async () => { throw new Error("not asked"); } });
    expect(await setup(w.deps, { fake: true })).toBe(0);
    expect(w.ran.some((c) => c.includes("Dockerfile.codex"))).toBe(false);
    expect(w.spawned[0]!["ORCIE_CODEX_IMAGE"]).toBeUndefined();
  });
  it("provider signin/remove openai", async () => {
    const w = world({ signInOpenAI: async () => { w.deps.credentials.put("provider", "openai", KEY); }, confirm: async () => true });
    expect(await providerCommand(w.deps, ["signin", "openai"])).toBe(0);
    expect(w.deps.credentials.get("provider", "openai")).toBe(KEY);
    expect(await providerCommand(w.deps, ["remove", "openai"])).toBe(0);
    expect(w.deps.credentials.get("provider", "openai")).toBeUndefined();
    expect(await providerCommand(w.deps, ["signin", "grok"])).toBe(1);
  });
});

describe("up and images from another build (lead on 0.0.37)", () => {
  const BUILD = "0.0.38+abc1234";
  const T = imagesFor(BUILD);
  /** A world whose docker keeps image labels: `build --label` sets one, `image inspect` reads it, and builds can be made to fail. */
  function labelled(labels: Record<string, string>, failing: string[] = []) {
    const builds: string[] = [];
    const w = world({
      buildId: BUILD, confirm: async () => false,
      run: async (cmd, args) => {
        w.ran.push([cmd, ...args].join(" "));
        if (cmd === "docker" && args[0] === "image" && args[1] === "inspect") { const v = labels[args.at(-1)!]; return { code: v ? 0 : 1, stdout: `${v ?? ""}\n`, stderr: "" }; }
        if (cmd === "docker" && args[0] === "build") {
          const file = args[args.indexOf("-f") + 1]!, tag = args[args.indexOf("-t") + 1]!;
          builds.push(file);
          if (failing.includes(file)) return { code: 1, stdout: "", stderr: "" };
          const l = args[args.indexOf("--label") + 1]!; labels[tag] = l.split("=")[1]!;
        }
        return { code: 0, stdout: "1.0.0\n", stderr: "" };
      },
    });
    signIn(w, "openai", "gemini"); // #385 [automapal-orcie-be-3]: so setup and up want both provider images
    return { w, builds };
  }
  const prepared = async (labels: Record<string, string>, failing: string[] = []) => {
    const first = labelled({});
    expect(await setup(first.w.deps)).toBe(0); // records the Codex image
    await down(first.w.deps);
    return labelled(labels, failing);
  };
  it("setup labels every image it builds with this build, and up passes ORCIE_BUILD and ORCIE_VERSION", async () => {
    const { w } = labelled({});
    expect(await setup(w.deps)).toBe(0);
    for (const f of ["packages/agent/Dockerfile ", "packages/browser/Dockerfile ", "packages/connectors/Dockerfile ", "packages/agent/Dockerfile.codex ", "packages/agent/Dockerfile.gemini "])
      expect(w.ran.find((c) => c.includes(`-f ${f}`))).toContain(`--label com.automapal.orcie.version=${BUILD}`);
    expect(w.spawned.at(-1)).toMatchObject({ ORCIE_BUILD: BUILD, ORCIE_VERSION: "0.0.38" });
  });
  it("images from this build: up builds nothing", async () => {
    const { w, builds } = await prepared({ [T.agent]: BUILD, [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD, [T.gemini]: BUILD });
    expect(await up(w.deps)).toBe(0);
    expect(builds).toEqual([]);
  });
  it("#579: setup keeps images already labelled with this build and builds only the others", async () => {
    const { w, builds } = labelled({ [T.agent]: BUILD, [T.codex]: BUILD });
    expect(await setup(w.deps)).toBe(0);
    expect(builds).toEqual(["packages/browser/Dockerfile", "packages/connectors/Dockerfile", "packages/agent/Dockerfile.gemini"]);
  });
  /** A registry: `pull` of a name in `published` succeeds and gives it that label. */
  function withRegistry(w: ReturnType<typeof labelled>, labels: Record<string, string>, published: Record<string, string>) {
    const run = w.w.deps.run;
    w.w.deps = { ...w.w.deps, imageRegistry: "ghcr.io/automapal", run: async (cmd, args, o) => {
      if (cmd === "docker" && args[0] === "pull") { w.w.ran.push(`docker ${args.join(" ")}`); const l = published[args[1]!]; if (l) labels[args[1]!] = l; return { code: l ? 0 : 1, stdout: "", stderr: "" }; }
      if (cmd === "docker" && args[0] === "tag") { w.w.ran.push(`docker ${args.join(" ")}`); labels[args[2]!] = labels[args[1]!]!; return { code: 0, stdout: "", stderr: "" }; }
      return run(cmd, args, o);
    } };
    return w;
  }
  it("#581: a release pulls its prebuilt images, keeps one only when its label is this build, and builds the rest", async () => {
    const labels: Record<string, string> = {};
    const r = withRegistry(labelled(labels), labels, {
      [`ghcr.io/automapal/${T.agent}`]: BUILD, [`ghcr.io/automapal/${T.browser}`]: BUILD, [`ghcr.io/automapal/${T.connectors}`]: BUILD,
      [`ghcr.io/automapal/${T.codex}`]: "0.0.37+55f1450", // published, but another build: never used
    });
    expect(await setup(r.w.deps)).toBe(0);
    expect(r.builds).toEqual(["packages/agent/Dockerfile.codex", "packages/agent/Dockerfile.gemini"]);
    expect(r.w.ran).toContain(`docker tag ghcr.io/automapal/${T.agent} ${T.agent}`);
    expect(r.w.ran).not.toContain(`docker tag ghcr.io/automapal/${T.codex} ${T.codex}`);
    expect(labels[T.agent]).toBe(BUILD);
    expect(readSettings(r.w.deps)?.codexImage).toBeDefined();
  });
  it("#581: no registry (a clone, mirrors, ORCIE_IMAGE_REGISTRY=off): nothing is pulled", async () => {
    const { w } = labelled({});
    expect(await setup(w.deps)).toBe(0);
    expect(w.ran.some((c) => c.startsWith("docker pull"))).toBe(false);
  });
  // Lead #370 [automapal-orcie-be-4]: the single binary has no packages/ to build from; a `docker build` there only fails with
  // Docker's lstat error. It pulls what it can and says plainly which prebuilt image it couldn't, never building.
  it("#643: the single binary never builds: an image it can't pull fails with a plain reason, and the pulled ones are kept", async () => {
    const labels: Record<string, string> = {};
    const r = withRegistry(labelled(labels), labels, {
      [`ghcr.io/automapal/${T.agent}`]: BUILD, [`ghcr.io/automapal/${T.browser}`]: BUILD, [`ghcr.io/automapal/${T.connectors}`]: BUILD, [`ghcr.io/automapal/${T.gemini}`]: BUILD,
    });
    r.w.deps = { ...r.w.deps, bundled: true };
    expect(await setup(r.w.deps)).toBe(0); // the agent image was pulled; only Codex is missing
    expect(r.builds).toEqual([]);
    expect(r.w.ran.some((c) => c.startsWith("docker build"))).toBe(false);
    const log = r.w.logs.join("\n");
    expect(log).toContain(`Couldn't pull the prebuilt ${T.codex} from ghcr.io/automapal, and this install (the single binary) can't build images itself.`);
    expect(log).not.toMatch(/building it here instead/);
    expect(readSettings(r.w.deps)?.codexImage).toBeUndefined();
    expect(labels[T.agent]).toBe(BUILD);
  });
  it("#643: the single binary whose agent image can't be pulled stops setup with that reason, and without a registry says none is set", async () => {
    const labels: Record<string, string> = {};
    const r = withRegistry(labelled(labels), labels, {});
    r.w.deps = { ...r.w.deps, bundled: true };
    expect(await setup(r.w.deps)).toBe(1);
    expect(r.builds).toEqual([]);
    expect(r.w.logs.join("\n")).toContain(`Couldn't pull the prebuilt ${T.agent} from ghcr.io/automapal`);
    const none = labelled({});
    none.w.deps = { ...none.w.deps, bundled: true };
    expect(await setup(none.w.deps)).toBe(1);
    expect(none.builds).toEqual([]);
    expect(none.w.ran.some((c) => c.startsWith("docker pull"))).toBe(false);
    expect(none.w.logs.join("\n")).toContain(`Couldn't pull the prebuilt ${T.agent}: no image registry is set (ORCIE_IMAGE_REGISTRY)`);
    const unreleased = withRegistry(labelled({}), {}, {}); // lead #372: a registry but no build id names that, not the registry
    unreleased.w.deps = { ...unreleased.w.deps, bundled: true, buildId: undefined };
    expect(await setup(unreleased.w.deps)).toBe(1);
    expect(unreleased.w.ran.some((c) => c.startsWith("docker pull") || c.startsWith("docker build"))).toBe(false);
    const said = unreleased.w.logs.join("\n");
    expect(said).toMatch(/There's no prebuilt orcie-agent:\S+ for this package \(it has no release build id\)/); expect(said).not.toMatch(/no image registry is set/);
  });
  it("lead #375 [automapal-orcie-be-4]: the single binary with an image context (ORCIE_IMAGE_CONTEXT) still builds what it couldn't pull, in that folder", async () => {
    const context = mkdtempSync(join(tmpdir(), "orcie-imgctx-"));
    for (const f of ["packages/agent/Dockerfile", "packages/agent/Dockerfile.codex", "packages/agent/Dockerfile.gemini", "packages/browser/Dockerfile", "packages/connectors/Dockerfile"]) {
      mkdirSync(join(context, f, ".."), { recursive: true }); writeFileSync(join(context, f), "FROM scratch\n");
    }
    try {
      const labels: Record<string, string> = {};
      const r = withRegistry(labelled(labels), labels, {}); // nothing published: every image is built
      const cwds: Array<string | undefined> = []; const run = r.w.deps.run;
      r.w.deps = { ...r.w.deps, bundled: true, imageContext: context, run: async (cmd, args, o) => { if (cmd === "docker" && args[0] === "build") cwds.push(o?.cwd); return run(cmd, args, o); } };
      expect(await setup(r.w.deps)).toBe(0);
      expect(r.builds).toContain("packages/agent/Dockerfile");
      expect(r.builds).toContain("packages/agent/Dockerfile.codex");
      expect(cwds.length).toBe(r.builds.length);
      expect(cwds.every((c) => c === context)).toBe(true);
      const log = r.w.logs.join("\n");
      expect(log).toContain(`The prebuilt ${T.agent} isn't available; building it here instead`);
      expect(log).not.toMatch(/can't build images itself/);
      expect(labels[T.agent]).toBe(BUILD);
    } finally { rmSync(context, { recursive: true, force: true }); }
  });
  // [automapal-orcie-be-2] Lead #319: without a registry the single binary names the actual cause, not "no image registry is set".
  it("#643: the single binary without a registry names why: ORCIE_IMAGE_REGISTRY=off, a bad value, a test build, or a mirror setting", async () => {
    const reason = async (env: NodeJS.ProcessEnv, testBuild = false) => {
      const w = labelled({});
      w.w.deps = { ...w.w.deps, bundled: true, ...imageRegistryOf(env, true, testBuild) };
      expect(await setup(w.w.deps)).toBe(1);
      expect(w.builds).toEqual([]);
      expect(w.w.ran.some((c) => c.startsWith("docker pull"))).toBe(false);
      const log = w.w.logs.join("\n");
      expect(log).not.toMatch(/no image registry is set/);
      return log;
    };
    expect(await reason({ ORCIE_IMAGE_REGISTRY: "off" })).toContain(`Couldn't pull the prebuilt ${T.agent}: ORCIE_IMAGE_REGISTRY=off turns pulling off`);
    expect(await reason({ ORCIE_IMAGE_REGISTRY: "Not A Registry" })).toContain(`ORCIE_IMAGE_REGISTRY ("Not A Registry") isn't a registry address`);
    expect(await reason({}, true)).toContain(`Couldn't pull the prebuilt ${T.agent}: this is a test build (TEST-BUILD), which has no published images`);
    expect(await reason({ ORCIE_NPM_REGISTRY: "https://npm.example", ORCIE_APT_MIRROR: "http://apt.example" })).toContain("a mirror setting (ORCIE_NPM_REGISTRY, ORCIE_APT_MIRROR) means build here instead of pulling");
  });
  it("#581: imageRegistryOf: a release pulls from ghcr.io/automapal unless off, a test build or mirrored; a clone has neither field", () => {
    expect(imageRegistryOf({}, true, false)).toEqual({ imageRegistry: "ghcr.io/automapal" });
    expect(imageRegistryOf({ ORCIE_IMAGE_REGISTRY: "registry.example:5000/orcie" }, false, true)).toEqual({ imageRegistry: "registry.example:5000/orcie" });
    expect(imageRegistryOf({ ORCIE_IMAGE_REGISTRY: " off " }, true, false)).toEqual({ noRegistry: { why: "off" } });
    expect(imageRegistryOf({}, true, true)).toEqual({ noRegistry: { why: "test-build" } });
    expect(imageRegistryOf({ ORCIE_WHISPER_BASE: "x", ORCIE_NODE_IMAGE: "" }, true, false)).toEqual({ noRegistry: { why: "mirrors", vars: ["ORCIE_WHISPER_BASE"] } });
    expect(imageRegistryOf({ ORCIE_NPM_REGISTRY: "x" }, false, false)).toEqual({});
    expect(imageRegistryOf({}, false, false)).toEqual({});
  });
  it("an older image: up rebuilds the images, says why, and starts on them", async () => {
    const { w, builds } = await prepared({ [T.agent]: "0.0.37+55f1450", [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD, [T.gemini]: BUILD });
    expect(await up(w.deps)).toBe(0);
    expect(w.logs.join("\n")).toMatch(/not from this Orcie \(0\.0\.38\+abc1234\): orcie-agent:0\.0\.38-abc1234\. Rebuilding/);
    expect(builds).toContain("packages/agent/Dockerfile");
    expect(w.spawned.at(-1)!["ORCIE_CODEX_IMAGE"]).toBe(T.codex);
  });
  it("D142: while up rebuilds the images it marks the build (so `wait` and `status` can say so), and the mark is gone after, built or failed", async () => {
    const mark = (w: { deps: Deps }) => existsSync(buildingMark(w.deps));
    const ok = await prepared({ [T.agent]: "0.0.37+55f1450", [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD, [T.gemini]: BUILD });
    const seen: boolean[] = []; const run = ok.w.deps.run.bind(ok.w.deps);
    (ok.w.deps as { run: unknown }).run = (async (...a: Parameters<typeof run>) => { if (a[0] === "docker" && a[1][0] === "build") { seen.push(mark(ok.w)); if (ok.w.spawned.length === 0) throw new Error("the server must be started before the images are rebuilt (#179)"); } return run(...a); }) as typeof run;
    expect(await up(ok.w.deps)).toBe(0);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
    expect(mark(ok.w)).toBe(false);
    const bad = await prepared({ [T.agent]: "0.0.37+55f1450" }, ["packages/agent/Dockerfile"]);
    expect(await up(bad.w.deps)).toBe(1);
    expect(mark(bad.w)).toBe(false);
  });
  it("fails closed: a failed agent rebuild starts nothing; a failed Codex rebuild drops OpenAI", async () => {
    const agent = await prepared({ [T.agent]: "0.0.37+55f1450" }, ["packages/agent/Dockerfile"]);
    expect(await up(agent.w.deps)).toBe(1); // #179: the server listens first, so the page is up; up still fails and says what to do
    expect(agent.w.logs.join("\n")).toMatch(/Run `\.\/orcie setup`/);
    expect(agent.w.spawned).toHaveLength(1);
    const codex = await prepared({ [T.agent]: BUILD, [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: "0.0.37+55f1450" }, ["packages/agent/Dockerfile.codex"]);
    expect(await up(codex.w.deps)).toBe(0);
    expect(readSettings(codex.w.deps)?.codexImage).toBeUndefined();
    expect(codex.builds.filter((b) => b === "packages/agent/Dockerfile.codex")).toHaveLength(1); // not tried again in the same up
  });
  it("D139(c): mirrors reach every image build as build args, including an image up adds later; a malformed one builds nothing", async () => {
    const mirrors = mirrorsFromEnv({ ORCIE_NODE_IMAGE: "registry.example.org/library/node:24.22.3-slim", ORCIE_NPM_REGISTRY: "https://npm.example.org/", ORCIE_APT_MIRROR: "http://apt.example.org", ORCIE_PROTOC_BASE: "https://files.example.org/protobuf" });
    const args = `--build-arg NODE_IMAGE=registry.example.org/library/node:24.22.3-slim@${NODE_IMAGE_DIGEST} --build-arg NPM_REGISTRY=https://npm.example.org --build-arg APT_MIRROR=http://apt.example.org --build-arg PROTOC_BASE=https://files.example.org/protobuf`;
    const { w } = labelled({});
    w.deps = { ...w.deps, mirrors };
    expect(await setup(w.deps)).toBe(0);
    for (const f of ["packages/agent/Dockerfile ", "packages/browser/Dockerfile ", "packages/connectors/Dockerfile ", "packages/agent/Dockerfile.codex ", "packages/agent/Dockerfile.gemini "])
      expect(w.ran.find((c) => c.includes(`-f ${f}`))).toContain(`--label com.automapal.orcie.version=${BUILD} ${args} .`);
    // up adding a missing image uses them too.
    await down(w.deps);
    const later = labelled({ [T.agent]: BUILD, [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD });
    later.w.deps = { ...later.w.deps, mirrors };
    withoutGemini();
    expect(await up(later.w.deps)).toBe(0);
    expect(later.w.ran.find((c) => c.includes("-f packages/agent/Dockerfile.gemini "))).toContain(args);
    // A malformed setting: no image is built, and the log names the setting.
    const bad = labelled({});
    bad.w.deps = { ...bad.w.deps, mirrors: mirrorsFromEnv({ ORCIE_NPM_REGISTRY: "https://npm.example.org/?x=1" }) };
    expect(await setup(bad.w.deps)).not.toBe(0);
    expect(bad.builds).toEqual([]);
    expect(bad.w.logs.join("\n")).toContain("ORCIE_NPM_REGISTRY must be a plain http(s) address");
    const badUp = labelled({ [T.agent]: BUILD, [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD });
    badUp.w.deps = { ...badUp.w.deps, mirrors: mirrorsFromEnv({ ORCIE_APT_MIRROR: "ftp://apt.example.org" }) };
    withoutGemini();
    await up(badUp.w.deps);
    expect(badUp.builds).toEqual([]);
  });
  // An install set up before Gemini existed (owner's 0.1.19 had no Gemini card): settings never recorded its image.
  const withoutGemini = () => { const f = join(dataDir, "settings.json"); const j = JSON.parse(readFileSync(f, "utf8")); delete j.geminiImage; writeFileSync(f, JSON.stringify(j)); };
  const GEM = "packages/agent/Dockerfile.gemini";
  it("an install that never had Gemini: up builds its image once, records it, and starts the server offering it", async () => {
    const { w, builds } = await prepared({ [T.agent]: BUILD, [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD });
    withoutGemini();
    expect(await up(w.deps)).toBe(0);
    expect(builds).toEqual([GEM]);
    expect(w.logs.join("\n")).toMatch(/Gemini agents aren't set up on this Orcie yet[\s\S]*Gemini agents are now available/);
    expect(readSettings(w.deps)?.geminiImage).toBe("orcie-agent-gemini:1");
    expect(w.logs.join("\n")).toContain("appear after the next restart"); // the server was already started without it (#179)
    await down(w.deps);
    expect(await up(w.deps)).toBe(0);
    expect(w.spawned.at(-1)!["ORCIE_GEMINI_IMAGE"]).toBe(T.gemini);
    expect(builds).toEqual([GEM]); // recorded: not built again
  });
  it("a stale rebuild that builds an image settings never recorded records it, so it isn't built a second time", async () => {
    const { w, builds } = await prepared({ [T.agent]: "0.0.37+55f1450", [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD });
    withoutGemini();
    expect(await up(w.deps)).toBe(0);
    expect(builds.filter((b) => b === GEM)).toHaveLength(1);
    expect(readSettings(w.deps)?.geminiImage).toBe("orcie-agent-gemini:1");
  });
  it("a Gemini build that fails is tried once per build: up starts without it, does not retry, and setup tries again", async () => {
    const { w, builds } = await prepared({ [T.agent]: BUILD, [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD }, [GEM]);
    withoutGemini();
    expect(await up(w.deps)).toBe(0);
    expect(w.logs.join("\n")).toMatch(/Building the Gemini agent image failed.*run `\.\/orcie setup` to try again/);
    expect(w.spawned.at(-1)!["ORCIE_GEMINI_IMAGE"]).toBeUndefined();
    expect(readSettings(w.deps)?.triedImages).toEqual({ gemini: BUILD });
    await down(w.deps);
    expect(await up(w.deps)).toBe(0);
    expect(builds.filter((b) => b === GEM)).toHaveLength(1);
    await down(w.deps);
    await setup(w.deps);
    expect(builds.filter((b) => b === GEM).length).toBeGreaterThan(1); // setup builds every image again, whatever was tried
  });
  it("already running this build without Gemini: up adds it and restarts, so the page offers it", async () => {
    const first = await prepared({ [T.agent]: BUILD, [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD, [T.gemini]: BUILD });
    expect(await up(first.w.deps)).toBe(0);
    withoutGemini();
    const { w, builds } = labelled({ [T.agent]: BUILD, [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD });
    // the same server is still running, on this build
    for (const pid of first.w.alive) w.alive.add(pid);
    w.healthy.value = true;
    const base = w.deps.get;
    (w.deps as { get: Deps["get"] }).get = async (u) => (u.endsWith("/api/status") ? { status: 200, body: { version: "0.0.38", build: BUILD } } : base(u));
    expect(await up(w.deps)).toBe(0);
    expect(builds).toEqual([GEM]);
    expect(w.logs.join("\n")).toMatch(/Restarting Orcie so it offers Gemini agents/);
    expect(w.spawned.at(-1)!["ORCIE_GEMINI_IMAGE"]).toBe(T.gemini);
  });
  // #385 [automapal-orcie-be-3]: a provider image is built by setup or up only once that provider is signed in (or recorded).
  it("#385: a fresh setup with only Claude signed in builds no provider image; up doesn't add one until the provider signs in", async () => {
    const { w, builds } = labelled({});
    w.deps.credentials.remove("provider", "openai"); w.deps.credentials.remove("provider", "gemini");
    expect(await setup(w.deps)).toBe(0);
    expect(builds).toEqual(["packages/agent/Dockerfile", "packages/browser/Dockerfile", "packages/connectors/Dockerfile"]);
    expect(readSettings(w.deps)?.codexImage).toBeUndefined();
    expect(readSettings(w.deps)?.geminiImage).toBeUndefined();
    expect(w.spawned.at(-1)!["ORCIE_CODEX_IMAGE"]).toBeUndefined();
    expect(w.spawned.at(-1)!["ORCIE_GEMINI_IMAGE"]).toBeUndefined();
    await down(w.deps);
    expect(await up(w.deps)).toBe(0);
    expect(builds).toHaveLength(3); // up adds nothing for a provider nobody signed in
    expect(readSettings(w.deps)?.triedImages).toBeUndefined();
    await down(w.deps);
    w.deps.credentials.put("provider", "gemini", "x");
    expect(await up(w.deps)).toBe(0);
    expect(builds.slice(3)).toEqual([GEM]); // signed in now: up builds that image alone
    expect(readSettings(w.deps)?.geminiImage).toMatch(/^orcie-agent-gemini:/);
    expect(readSettings(w.deps)?.codexImage).toBeUndefined();
  });
  it("#385: a stale rebuild rebuilds only the recorded or signed-in provider images", async () => {
    const { w, builds } = await prepared({ [T.agent]: "0.0.37+55f1450", [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD });
    withoutGemini(); w.deps.credentials.remove("provider", "gemini");
    expect(await up(w.deps)).toBe(0);
    expect(builds).toContain("packages/agent/Dockerfile");
    expect(builds).not.toContain(GEM);
    expect(readSettings(w.deps)?.geminiImage).toBeUndefined();
    expect(readSettings(w.deps)?.codexImage).toMatch(/^orcie-agent-codex:/);
  });
  // #385 review (#9220 b) [automapal-orcie-be-3]: a recorded image is kept up to date even when its provider isn't signed in now.
  it("#385: a recorded provider image is rebuilt by setup and by a stale up, even with that provider signed out", async () => {
    const { w, builds } = await prepared({ [T.agent]: "0.0.37+55f1450", [T.browser]: BUILD, [T.connectors]: BUILD, [T.codex]: BUILD, [T.gemini]: "0.0.37+55f1450" });
    w.deps.credentials.remove("provider", "gemini");
    expect(readSettings(w.deps)?.geminiImage).toMatch(/^orcie-agent-gemini:/);
    expect(await up(w.deps)).toBe(0);
    expect(builds).toContain(GEM);
    expect(readSettings(w.deps)?.geminiImage).toMatch(/^orcie-agent-gemini:/);
    await down(w.deps);
    builds.length = 0;
    expect(await setup(w.deps)).toBe(0); // a re-run of setup keeps (and checks) it too
    expect(readSettings(w.deps)?.geminiImage).toMatch(/^orcie-agent-gemini:/);
    expect(w.spawned.at(-1)!["ORCIE_GEMINI_IMAGE"]).toBe(T.gemini);
  });
  // #385 review (#9222 a) [automapal-orcie-be-3]: a provider signed in only on a second account (#474) still wants its image.
  it("#385: a provider signed in only on a second account gets its image from setup", async () => {
    const { w, builds } = labelled({});
    w.deps.credentials.remove("provider", "openai"); w.deps.credentials.remove("provider", "gemini");
    w.deps.credentials.put("provider", "openai--a1", "x");
    expect(await setup(w.deps)).toBe(0);
    expect(builds).toContain("packages/agent/Dockerfile.codex");
    expect(builds).not.toContain(GEM);
    expect(readSettings(w.deps)?.codexImage).toMatch(/^orcie-agent-codex:/);
    expect(readSettings(w.deps)?.geminiImage).toBeUndefined();
  });
  // #385 review (#9220 c) [automapal-orcie-be-3]: an image the rebuild didn't want wasn't tried, so it isn't marked tried.
  it("#385: a stale rebuild marks only a failed image as tried, not an unwanted one; up builds it once the provider signs in", async () => {
    const { w, builds } = await prepared({ [T.agent]: "0.0.37+55f1450", [T.browser]: BUILD, [T.connectors]: BUILD, [T.gemini]: BUILD });
    const f = join(dataDir, "settings.json"); const j = JSON.parse(readFileSync(f, "utf8")); delete j.codexImage; writeFileSync(f, JSON.stringify(j));
    w.deps.credentials.remove("provider", "openai");
    expect(await up(w.deps)).toBe(0);
    expect(builds).toContain("packages/agent/Dockerfile");
    expect(builds).not.toContain("packages/agent/Dockerfile.codex");
    expect(readSettings(w.deps)?.triedImages?.codex).toBeUndefined();
    await down(w.deps);
    w.deps.credentials.put("provider", "openai", "x");
    expect(await up(w.deps)).toBe(0);
    expect(builds.filter((b) => b === "packages/agent/Dockerfile.codex")).toHaveLength(1);
    expect(readSettings(w.deps)?.codexImage).toMatch(/^orcie-agent-codex:/);
  });
  it("no build id (QA on 6c26b10): a release refuses to start or set up; a clone warns and goes on", async () => {
    const rel = world({ prebuilt: true });
    expect(await setup(rel.deps)).toBe(1);
    expect(rel.logs.join("\n")).toMatch(/install is damaged.*Reinstall Orcie/);
    const clone = world({ confirm: async () => false });
    expect(await setup(clone.deps)).toBe(0);
    await down(clone.deps);
    const rel2 = world({ prebuilt: true });
    expect(await up(rel2.deps)).toBe(1);
    expect(rel2.logs.join("\n")).toMatch(/install is damaged/);
    expect(rel2.spawned).toHaveLength(0);
    const clone2 = world();
    expect(await up(clone2.deps)).toBe(0);
    expect(clone2.logs.join("\n")).toMatch(/Warning: can't tell which build/);
  });
  it("#643 [automapal-orcie-be-4]: the damaged-install line names brew only on a Mac, install.sh on Linux (sudo for the service)", async () => {
    const env = (platform: string) => ({ platform, host: { cpus: 4, memGiB: 16 }, home: "/nonexistent", path: "", exists: () => false });
    expect(reinstallLine({ engineEnv: env("darwin") })).toBe("Reinstall Orcie (brew reinstall --cask automapal/tap/orcie).");
    expect(reinstallLine({ engineEnv: env("linux") })).toBe("Reinstall Orcie (curl -fsSL https://orcie.automapal.com/releases/install.sh | sh).");
    expect(reinstallLine({ engineEnv: env("linux"), serverMode: true })).toBe("Reinstall Orcie (curl -fsSL https://orcie.automapal.com/releases/install.sh | sudo sh).");
    const rel = world({ prebuilt: true, engineEnv: env("linux") });
    expect(await setup(rel.deps)).toBe(1);
    expect(rel.logs.join("\n")).toMatch(/install is damaged.*install\.sh \| sh\)/);
    expect(rel.logs.join("\n")).not.toMatch(/brew/);
  });
  it("#453: when the restart fails after the drain (down can't stop the server), up ends the drain again", async () => {
    const { w } = labelled({});
    expect(await setup(w.deps)).toBe(0);
    const again = labelled({ [T.agent]: "0.0.37+55f1450", [T.browser]: "0.0.37+55f1450", [T.codex]: "0.0.37+55f1450" });
    for (const p of w.alive) again.w.alive.add(p); again.w.healthy.value = true;
    const posts: string[] = []; let gone = false;
    again.w.deps = { ...again.w.deps, alive: (pid) => !gone && again.w.alive.has(pid), // the server dies during the drain, so down finds nothing to stop, so down finds nothing to stop (returns 1)
      post: async (u, _h, o) => { posts.push(`${u.split("/api")[1]} ${JSON.stringify(o?.json)}`); if (posts.length === 1) gone = true; return u.endsWith("/drain") ? { status: 200, body: { draining: true, running: [] } } : undefined; } };
    expect(await up(again.w.deps)).not.toBe(0);
    expect(posts[0]).toMatch(/^\/local\/drain \{"on":true,"ttlMs":660000\}$/);
    expect(posts.at(-1)).toBe('/local/drain {"on":false}');
  });
  it("a server still running another build: up restarts it, says why, and checks the images first (lead on f40d6cb)", async () => {
    const { w } = labelled({});
    expect(await setup(w.deps)).toBe(0); // the fake server reports build "abc"
    const old = { [T.agent]: "0.0.37+55f1450", [T.browser]: "0.0.37+55f1450", [T.codex]: "0.0.37+55f1450" };
    const again = labelled(old);
    for (const p of w.alive) again.w.alive.add(p); again.w.healthy.value = true;
    expect(await up(again.w.deps)).toBe(0);
    const log = again.w.logs.join("\n");
    expect(log).toMatch(/Restarting Orcie because this is a new build \(0\.0\.38\+abc1234; running abc\)/);
    expect(again.w.signals.some((x) => x.startsWith("SIGTERM"))).toBe(true);
    expect(log.indexOf("Restarting")).toBeLessThan(log.indexOf("not from this Orcie"));
    expect(again.builds).toContain("packages/agent/Dockerfile");
    expect(again.w.spawned).toHaveLength(1);
    expect(again.w.spawned[0]).toMatchObject({ ORCIE_BUILD: BUILD });
    // Same build running: nothing restarts.
    const same = labelled({ [T.agent]: BUILD });
    for (const p of again.w.alive) same.w.alive.add(p); same.w.healthy.value = true;
    same.w.deps = { ...same.w.deps, get: async (u) => (u.endsWith("/api/health") ? { status: 200, body: {} } : { status: 200, body: { version: "0.0.38", build: BUILD } }) };
    expect(await up(same.w.deps)).toBe(0);
    expect(same.w.logs.join("\n")).toMatch(/Already running/);
    expect(same.w.signals).toEqual([]);
  });
  it("a running server that reports build \"dev\" (0.0.37 and earlier) or no build at all is restarted, never taken as current (QA, lead)", async () => {
    for (const [what, body] of [["dev", { version: "0.0.0", build: "dev" }], ["none", { version: "0.0.37" }], ["failed", undefined]] as const) {
      const { w } = labelled({});
      expect(await setup(w.deps)).toBe(0);
      const again = labelled({ [T.agent]: BUILD, [T.browser]: BUILD, [T.codex]: BUILD, [T.gemini]: BUILD });
      for (const p of w.alive) again.w.alive.add(p); again.w.healthy.value = true;
      const healthy = again.w.healthy;
      again.w.deps = { ...again.w.deps, get: async (u) => (u.endsWith("/api/health") ? (healthy.value ? { status: 200, body: {} } : undefined) : body ? { status: 200, body } : undefined) };
      expect(await up(again.w.deps), what).toBe(0);
      expect(again.w.logs.join("\n"), what).toMatch(what === "dev" ? /new build \(0\.0\.38\+abc1234; running dev\)/ : /new build \(0\.0\.38\+abc1234; running an unknown build\)/);
      expect(again.w.signals.some((x) => x.startsWith("SIGTERM")), what).toBe(true);
      expect(again.w.spawned, what).toHaveLength(1);
    }
  });
  it("setup also restarts a server running another build, and says why", async () => {
    const { w } = labelled({});
    expect(await setup(w.deps)).toBe(0);
    const again = labelled({});
    for (const p of w.alive) again.w.alive.add(p); again.w.healthy.value = true;
    expect(await setup(again.w.deps)).toBe(0);
    expect(again.w.logs.join("\n")).toMatch(/Restarting Orcie because this is a new build \(0\.0\.38\+abc1234; running abc\)/);
    expect(again.w.spawned).toHaveLength(1);
  });
});

describe("D48: two installs on one machine never touch each other", () => {
  it("image tags are by build: + becomes -, the full id stays in the label; no build id keeps :1", () => {
    expect(imageTag("0.0.40+a2c0442e5f")).toBe("0.0.40-a2c0442e5f");
    expect(imagesFor("dev+" + "a".repeat(40))).toEqual({ agent: `orcie-agent:dev-${"a".repeat(40)}`, browser: `orcie-browser:dev-${"a".repeat(40)}`, codex: `orcie-agent-codex:dev-${"a".repeat(40)}`, gemini: `orcie-agent-gemini:dev-${"a".repeat(40)}`, connectors: `orcie-connectors:dev-${"a".repeat(40)}` });
    expect(imagesFor(undefined).agent).toBe("orcie-agent:1");
    expect(imageTag("0.0.40+x".repeat(40)).length).toBeLessThanOrEqual(128);
  });
  it("each data folder gets its own namespace, the same one every time", () => {
    const a = namespaceFor("/x/one"), b = namespaceFor("/x/two");
    expect(a).toMatch(/^[0-9a-f]{12}$/); expect(a).not.toBe(b); expect(namespaceFor("/x/one")).toBe(a);
  });
  it("a data folder behind a symlink gets the same namespace before and after it exists (macOS: /var -> /private/var)", () => {
    const real = mkdtempSync(join(tmpdir(), "orcie-ns-real-")), links = mkdtempSync(join(tmpdir(), "orcie-ns-link-"));
    try {
      const link = join(links, "home");
      symlinkSync(real, link);
      const data = join(link, "orcie", "data");
      const before = namespaceFor(data);
      mkdirSync(data, { recursive: true });
      expect(namespaceFor(data)).toBe(before);
      expect(before).toBe(namespaceFor(join(real, "orcie", "data")));
    } finally { rmSync(real, { recursive: true, force: true }); rmSync(links, { recursive: true, force: true }); }
  });
  it("setup on a data folder behind a symlink records the namespace a later read computes (main's red on the Mac)", async () => {
    const links = mkdtempSync(join(tmpdir(), "orcie-ns-link-"));
    try {
      symlinkSync(root, join(links, "root"));
      dataDir = join(links, "root", ".data"); // not made yet: setup makes it
      const w = world({ buildId: "0.0.41+abc1234", confirm: async () => false });
      expect(await setup(w.deps)).toBe(0);
      const ns = readSettings(w.deps)!.dockerNamespace;
      expect(ns).toBe(namespaceFor(dataDir));
      expect(ns).toBe(namespaceFor(join(root, ".data")));
    } finally { rmSync(links, { recursive: true, force: true }); }
  });
  it("setup records the namespace; up passes it, the build-tagged images and the browser image to the server", async () => {
    const w = signIn(world({ buildId: "0.0.41+abc1234", confirm: async () => false }), "openai");
    expect(await setup(w.deps)).toBe(0);
    const ns = readSettings(w.deps)!.dockerNamespace;
    expect(ns).toBe(namespaceFor(dataDir));
    expect(w.spawned.at(-1)).toMatchObject({ ORCIE_DOCKER_NAMESPACE: ns, ORCIE_AGENT_IMAGE: "orcie-agent:0.0.41-abc1234", ORCIE_BROWSER_IMAGE: "orcie-browser:0.0.41-abc1234", ORCIE_CONNECTORS_IMAGE: "orcie-connectors:0.0.41-abc1234", ORCIE_CODEX_IMAGE: "orcie-agent-codex:0.0.41-abc1234" });
    expect(w.spawned.at(-1)!["ORCIE_WORKSPACE"]).toBe("default"); // the data key is unchanged
  });
  it("an install from before D48 (no namespace in its settings) gets one at its next up, keeping everything else", async () => {
    const w = world({ confirm: async () => false });
    expect(await setup(w.deps)).toBe(0);
    await down(w.deps);
    const { dockerNamespace: _gone, ...old } = readSettings(w.deps)!;
    writeFileSync(join(dataDir, "settings.json"), JSON.stringify(old));
    const again = world();
    expect(await up(again.deps)).toBe(0);
    expect(readSettings(again.deps)).toMatchObject({ ...old, dockerNamespace: namespaceFor(dataDir) });
    expect(again.spawned.at(-1)!["ORCIE_DOCKER_NAMESPACE"]).toBe(namespaceFor(dataDir));
  });
  it("an owner's own agent image (not orcie-agent:…) is passed as is", async () => {
    const w = world({ buildId: "0.0.41+abc1234", confirm: async () => false });
    expect(await setup(w.deps)).toBe(0);
    await down(w.deps);
    writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ ...readSettings(w.deps)!, image: "registry.example/my-agent:7" }));
    const again = world({ buildId: "0.0.41+abc1234" });
    expect(await up(again.deps)).toBe(0);
    expect(again.spawned.at(-1)!["ORCIE_AGENT_IMAGE"]).toBe("registry.example/my-agent:7");
  });
  it("images prune: keeps this build's, asks first, never forces, and reports what Docker refused", async () => {
    const ran: string[] = [];
    const tags = ["orcie-agent:0.0.41-abc1234", "orcie-browser:0.0.41-abc1234", "orcie-agent:1", "orcie-agent:0.0.40-a2c0442", "orcie-browser:1", "postgres:16", "orcie-agentx:1"];
    const w = world({
      buildId: "0.0.41+abc1234", confirm: async () => true,
      run: async (cmd, args) => {
        ran.push([cmd, ...args].join(" "));
        if (args[0] === "image" && args[1] === "ls") return { code: 0, stdout: tags.join("\n") + "\n", stderr: "" };
        if (args[0] === "image" && args[1] === "rm") return { code: args[2] === "orcie-agent:1" ? 1 : 0, stdout: "", stderr: "image is being used" };
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    expect(await imagesCommand(w.deps, ["prune"])).toBe(0);
    const rms = ran.filter((c) => c.includes("image rm"));
    expect(rms.sort()).toEqual(["docker image rm orcie-agent:0.0.40-a2c0442", "docker image rm orcie-agent:1", "docker image rm orcie-browser:1"]);
    expect(rms.some((c) => c.includes("--force") || c.includes("-f"))).toBe(false);
    expect(w.logs.join("\n")).toMatch(/kept     orcie-agent:1 \(in use/);
    expect(w.logs.join("\n")).toMatch(/2 removed, 1 kept/);
    const no = world({ buildId: "0.0.41+abc1234", confirm: async () => false, run: async (_c, a) => ({ code: 0, stdout: a[1] === "ls" ? tags.join("\n") : "", stderr: "" }) });
    expect(await imagesCommand(no.deps, ["prune"])).toBe(0);
    expect(no.logs.join("\n")).toMatch(/Nothing changed/);
  });
});

describe("uninstall (owner's request)", () => {
  const IMAGES = "orcie-agent:0.0.41-29662b5\t946MB\norcie-browser:1\t1.6GB\nnode:22\t200MB\n";
  function uw(o: { yes?: boolean; typed?: string; interactive?: boolean } = {}) {
    const asked: string[] = [];
    const w = world({
      interactive: o.interactive ?? true, home: join(root, "fakehome"),
      confirm: async (q) => { asked.push(q); return o.yes === true; },
      ask: async (q) => { asked.push(q); return o.typed ?? ""; },
      run: async (cmd, args) => { w.ran.push([cmd, ...args].join(" ")); return { code: 0, stdout: args[1] === "ls" ? IMAGES : "", stderr: "" }; },
    });
    mkdirSync(dataDir, { recursive: true }); writeFileSync(join(dataDir, "orcie.db"), "x");
    const keyPath = join(root, "cfg", "server.key"); mkdirSync(join(root, "cfg")); writeFileSync(keyPath, "k");
    return { w, asked, keyPath };
  }
  it("refuses without a terminal and changes nothing", async () => {
    const { w, keyPath } = uw({ yes: true, typed: ".data", interactive: false });
    expect(await uninstall(w.deps, { keyPath })).toBe(1);
    expect(existsSync(dataDir)).toBe(true); expect(existsSync(keyPath)).toBe(true);
    expect(w.ran.filter((r) => r.includes(" rm "))).toEqual([]);
  });
  it("answering no (the default) to everything removes nothing", async () => {
    const { w, asked, keyPath } = uw();
    expect(await uninstall(w.deps, { keyPath })).toBe(0);
    expect(asked.filter((q) => /^[1-3]\/4|To delete it/.test(q.trim())).length).toBe(3); // every step was asked; 4 only informs
    expect(existsSync(dataDir)).toBe(true); expect(existsSync(keyPath)).toBe(true);
    expect(w.ran.some((r) => r.startsWith("docker image rm"))).toBe(false);
    expect(w.logs.join("\n")).toContain("Nothing was removed.");
  });
  // 1290 follow-up [automapal-orcie-be-4]: step 1 named only the counts removed, so a failed rm read as done.
  it("step 1 names the containers Docker didn't remove", async () => {
    const { w, keyPath } = uw({ yes: true, typed: "no" });
    w.runtime.removeWorkspace = async () => ({ containers: 0, networks: 1, volumes: 1, left: ["1 container"] });
    expect(await uninstall(w.deps, { keyPath })).toBe(0);
    expect(w.logs.join("\n")).toContain("0 container(s), 1 network(s), 1 volume(s) removed (1 container left: Docker didn't remove them)");
  });
  it("yes to every step: containers, only Orcie's images (never --force), the data folder when its name is typed; never the key", async () => {
    const { w, keyPath } = uw({ yes: true, typed: ".data" });
    await w.runtime.ensure({ agentId: "a1", image: "orcie-agent:1" } as never);
    expect(await uninstall(w.deps, { keyPath })).toBe(0);
    expect(w.runtime.specs.size).toBe(0);
    expect(w.ran.filter((r) => r.startsWith("docker image rm"))).toEqual(["docker image rm orcie-agent:0.0.41-29662b5", "docker image rm orcie-browser:1"]);
    expect(w.ran.some((r) => r.includes("--force") || r.includes("node:22"))).toBe(false);
    expect(existsSync(dataDir)).toBe(false); expect(existsSync(keyPath)).toBe(true);
    expect(w.logs.join("\n")).toContain("Kept the server key");
    expect(w.logs.at(-1)).toContain("delete this folder");
  });
  it("a wrong name keeps the data folder; the key step says every Orcie here shares it", async () => {
    const { w, keyPath } = uw({ yes: false, typed: "yes" });
    await uninstall(w.deps, { keyPath });
    expect(existsSync(dataDir)).toBe(true);
    expect(w.logs.join("\n")).toContain("Every Orcie on this machine shares it");
  });
  it("the image list names each image's build: this install's, another build's, or unknown", async () => {
    const { w, keyPath } = uw();
    const builds: Record<string, string> = { "orcie-agent:0.0.41-29662b5": "0.0.41+29662b5", "orcie-browser:1": "" };
    const deps: Deps = { ...w.deps, buildId: "0.0.42+abc1234", run: async (cmd, args) => {
      if (args[1] === "inspect") return { code: 0, stdout: `${builds[args.at(-1)!] ?? ""}\n`, stderr: "" };
      return { code: 0, stdout: args[1] === "ls" ? IMAGES : "", stderr: "" };
    } };
    await uninstall(deps, { keyPath });
    const out = w.logs.join("\n");
    expect(out).toContain("orcie-agent:0.0.41-29662b5  946MB  other build (0.0.41+29662b5)");
    expect(out).toContain("orcie-browser:1  1.6GB  build unknown");
  });
  it("keeps the data folder while the server still runs (step 1 answered no)", async () => {
    const { w, keyPath } = uw({ typed: ".data" });
    writeFileSync(join(dataDir, "server.pid"), "4242"); w.alive.add(4242);
    await uninstall(w.deps, { keyPath });
    expect(existsSync(join(dataDir, "orcie.db"))).toBe(true);
    expect(w.logs.join("\n")).toContain("Orcie is still running");
  });
  it("the data-folder guard: never /, the home folder or above it, the install or above it, or a folder without Orcie's files", () => {
    const home = join(root, "home", "me"); mkdirSync(home, { recursive: true });
    const inst = join(root, "inst"); mkdirSync(inst);
    const ok = join(root, "data-ok"); mkdirSync(ok); writeFileSync(join(ok, "orcie.db"), "");
    const settingsOnly = join(root, "settings-only"); mkdirSync(settingsOnly); writeFileSync(join(settingsOnly, "settings.json"), "{}");
    const g = (p: string) => dataFolderRefusal(p, { home, root: inst });
    expect(g("/")).toMatch(/root of the disk/);
    expect(g(home)).toMatch(/your home folder/);
    expect(g(join(root, "home"))).toMatch(/holds your home folder/);
    expect(g(root)).toMatch(/holds your home folder/); // root holds both home and the install
    const parentOfInstall = join(root, "p"); mkdirSync(join(parentOfInstall, "inst2"), { recursive: true }); writeFileSync(join(parentOfInstall, "orcie.db"), "");
    expect(dataFolderRefusal(parentOfInstall, { home, root: join(parentOfInstall, "inst2") })).toMatch(/holds this Orcie install/);
    const empty = join(root, "empty"); mkdirSync(empty);
    expect(g(empty)).toMatch(/none of Orcie's files/);
    expect(g(settingsOnly)).toMatch(/none of Orcie's files/); // settings.json alone isn't enough (backend)
    expect(g(ok)).toBeUndefined();
  });
  it("ORCIE_DATA_DIR pointing at the home folder: not offered, kept even when its name is typed", async () => {
    const { w, asked, keyPath } = uw({ yes: true, typed: "fakehome" });
    const home = join(root, "fakehome"); mkdirSync(home); writeFileSync(join(home, "orcie.db"), ""); writeFileSync(join(home, "precious.txt"), "x");
    await uninstall({ ...w.deps, dataDir: home }, { keyPath });
    expect(existsSync(join(home, "precious.txt"))).toBe(true);
    expect(asked.some((q) => q.includes("To delete it"))).toBe(false);
    expect(w.logs.join("\n")).toContain("because it is your home folder");
  });
  it("a folder without Orcie's files is not offered", async () => {
    const { w, keyPath } = uw({ yes: true, typed: "plain" });
    const plain = join(root, "plain"); mkdirSync(plain); writeFileSync(join(plain, "notes.txt"), "x");
    await uninstall({ ...w.deps, dataDir: plain }, { keyPath });
    expect(existsSync(join(plain, "notes.txt"))).toBe(true);
  });
  it("a symlinked data folder: the real folder is deleted (not only the link), and the summary says both", async () => {
    const { w, keyPath } = uw({ yes: true, typed: "realdata" });
    const realDir = join(root, "realdata"); mkdirSync(realDir); writeFileSync(join(realDir, "orcie.db"), "secret");
    const link = join(root, "linkdata"); symlinkSync(realDir, link);
    await uninstall({ ...w.deps, dataDir: link }, { keyPath });
    expect(existsSync(realDir)).toBe(false); expect(existsSync(link)).toBe(false);
    expect(w.logs.join("\n")).toContain(`and the link ${link}`);
  });
  it("step 1 also removes containers from before D48 (by the workspace id, only those mounting this data folder)", async () => {
    const { w, keyPath } = uw({ yes: true });
    const calls: string[][] = [];
    const runtime = Object.assign(Object.create(w.runtime), { removeLegacy: async (ns: string, dir: string) => { calls.push([ns, dir]); return { removed: ["automapal-orcie-default-hr"], left: [{ name: "automapal-orcie-default-x", reason: "a mount outside this data folder" }] }; } });
    await uninstall({ ...w.deps, runtime }, { keyPath });
    expect(calls).toEqual([["default", dataDir]]);
    const out = w.logs.join("\n");
    expect(out).toContain("1 older container(s) removed"); expect(out).toContain("left automapal-orcie-default-x in place");
  });
  it("a server started by hand (no pid file) that answers on the saved port keeps the data folder", async () => {
    const { w, keyPath } = uw({ typed: ".data" });
    writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8123, mode: "fake", image: "orcie-agent:1", model: "m" }));
    w.healthy.value = true;
    await uninstall(w.deps, { keyPath });
    expect(existsSync(join(dataDir, "orcie.db"))).toBe(true);
    expect(w.logs.join("\n")).toContain("something answers on port 8123");
  });
  it("a release points to brew for the command itself", async () => {
    const { w, keyPath } = uw();
    await uninstall({ ...w.deps, prebuilt: true }, { keyPath });
    expect(w.logs.at(-1)).toBe("To remove the orcie command itself: brew uninstall --cask automapal/tap/orcie");
  });
});

describe("reset (owner: remove everything to start over)", () => {
  const IMAGES = "orcie-agent:0.0.41-29662b5\norcie-browser:1\nnode:22\n";
  function rw(o: { typed?: string; interactive?: boolean; cloud?: Awaited<ReturnType<ResetDeps["deregister"]>>; prebuilt?: boolean } = {}) {
    const order: string[] = [];
    const w = world({
      interactive: o.interactive ?? true, home: join(root, "fakehome"), prebuilt: o.prebuilt ?? false,
      ask: async () => o.typed ?? "",
      run: async (cmd, args) => { w.ran.push([cmd, ...args].join(" ")); if (args[1] === "rm") order.push("image"); return { code: 0, stdout: args[1] === "ls" ? IMAGES : "", stderr: "" }; },
    });
    mkdirSync(dataDir, { recursive: true }); writeFileSync(join(dataDir, "orcie.db"), "x");
    const keyPath = join(root, "cfg2", "server.key"); mkdirSync(join(root, "cfg2"), { recursive: true }); writeFileSync(keyPath, "k");
    w.runtime.removeWorkspace = async () => { order.push("workspace"); return { containers: 1, networks: 1, volumes: 1 }; };
    (w.runtime as unknown as { removeLegacy: () => Promise<{ left: never[] }> }).removeLegacy = async () => { order.push("legacy"); return { left: [] }; };
    const r: ResetDeps = {
      deregister: async () => { order.push(`cloud:${existsSync(dataDir)}`); return o.cloud ?? "deleted"; },
      autostartOff: async () => { order.push("autostart"); },
      deleteVm: async () => { order.push("vm"); return "deleted"; },
      keyPath,
    };
    return { w, r, keyPath, order };
  }
  it("needs `reset` typed in a terminal; anything else, or no terminal, changes nothing", async () => {
    for (const c of [{ typed: "yes" }, { typed: "reset", interactive: false }]) {
      const { w, r, keyPath, order } = rw(c);
      expect(await reset(w.deps, r)).toBe(1);
      expect(existsSync(dataDir)).toBe(true); expect(existsSync(keyPath)).toBe(true); expect(order).toEqual([]);
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
  it("typed: login item off, containers gone, the name released while the data is still there, then images, data, key and Orcie's VM", async () => {
    const { w, r, keyPath, order } = rw({ typed: "reset", prebuilt: true });
    expect(await reset(w.deps, r)).toBe(0);
    expect(order).toEqual(["autostart", "cloud:true", "workspace", "legacy", "image", "image", "vm"]);
    expect(w.ran.filter((x) => x.startsWith("docker image rm"))).toEqual(["docker image rm orcie-agent:0.0.41-29662b5", "docker image rm orcie-browser:1"]);
    expect(existsSync(dataDir)).toBe(false); expect(existsSync(keyPath)).toBe(false);
    expect(w.logs.join("\n")).toContain("cloud name released");
    expect(w.logs.at(-1)).toBe("To start again: orcie setup");
  });
  it("a clone never deletes a Docker VM", async () => {
    const { w, r, order } = rw({ typed: "reset" });
    expect(await reset(w.deps, r)).toBe(0);
    expect(order).not.toContain("vm");
  });
  it("the cloud not answering stops before anything it needs is deleted; --offline goes on", async () => {
    const { w, r, keyPath, order } = rw({ typed: "reset", cloud: { retry: "cloud_unreachable" } });
    expect(await reset(w.deps, r)).toBe(1);
    expect(order).toEqual(["autostart", "cloud:true"]); // the login item unloaded; no containers, volumes or legacy containers touched
    expect(existsSync(dataDir)).toBe(true); expect(existsSync(keyPath)).toBe(true);
    expect(w.ran.some((x) => x.startsWith("docker image rm"))).toBe(false);
    expect(w.logs.join("\n")).toContain("--offline");
    expect(await reset(w.deps, r, { offline: true })).toBe(0);
    expect(existsSync(dataDir)).toBe(false);
    expect(w.logs.join("\n")).toContain("the name was NOT released");
  });
  it("a server that still answers after the stop: nothing at all is removed", async () => {
    const { w, r, keyPath, order } = rw({ typed: "reset" });
    writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, mode: "fake", port: 8088, image: "", model: "" }));
    // Something still answers on Orcie's port whatever the stop does.
    const deps: Deps = { ...w.deps, signal: () => undefined, get: async (u) => (u.endsWith("/api/health") ? { status: 200, body: { ok: true } } : undefined) };
    expect(await reset(deps, r)).toBe(1);
    expect(order).toEqual(["autostart"]);
    expect(existsSync(dataDir)).toBe(true); expect(existsSync(keyPath)).toBe(true);
    expect(w.logs.join("\n")).toContain("nothing was removed");
  });
  it("never deletes a data folder it refuses (the home folder itself)", async () => {
    const { w, r } = rw({ typed: "reset" });
    const deps: Deps = { ...w.deps, dataDir: join(root, "fakehome"), home: join(root, "fakehome") };
    mkdirSync(join(root, "fakehome"), { recursive: true });
    expect(await reset(deps, r)).toBe(1);
    expect(existsSync(join(root, "fakehome"))).toBe(true);
  });
});

// #385 item 1 [automapal-orcie-fe-3]: what the up-front answers do: the cloud "yes" links after start with the name given, a bad
// name is asked again (3 tries), and the saved name reaches the server's env.
describe("#385 setup answers", () => {
  /** A fake local server for the link: every cloud route answers as a cloud that approves; `start` can be made to fail. */
  function linking(o: { startStatus?: number } = {}) {
    const posts: Array<{ path: string; body: unknown; spawnedBefore: number }> = [];
    let spawnedNow = 0;
    const post: Deps["post"] = async (u, _h, b) => {
      const path = new URL(u).pathname; const body = b?.json;
      posts.push({ path, body, spawnedBefore: spawnedNow });
      if (path === "/api/2fa/local-status") return { status: 200, body: { enrolled: true } };
      if (path === "/api/cloud/device/name-check") return { status: 200, body: { status: "free" } };
      if (path === "/api/cloud/device/start") return o.startStatus ? { status: o.startStatus, body: {} } : { status: 200, body: { userCode: "ABCD-1234", linkUrl: "https://cloud.example/link", keyPrefix: "k1" } };
      if (path === "/api/cloud/device/poll") return { status: 200, body: { state: "confirm", email: "me@example.com", name: "my-orcie" } };
      if (path === "/api/cloud/device/confirm") return { status: 200, body: { state: "done" } };
      return { status: 200, body: { link: "http://127.0.0.1:8088/api/local-signin?t=x" } };
    };
    return { posts, post, spawned: () => { spawnedNow++; } };
  }
  const answering = (names: string[]) => { const q = [...names]; return async (question: string, f: string) => (/^Name for this Orcie/.test(question) ? q.shift() ?? "" : f); };
  const starts = <T extends { path: string }>(posts: T[]) => posts.filter((p) => p.path === "/api/cloud/device/start");

  it("cloud yes with a name links once, with that name, after the server started; setup returns 0", async () => {
    const l = linking();
    const w = world({ interactive: true, confirm: async (q, f) => (/automapal account/i.test(q) ? true : f), ask: answering(["My-Orcie"]), post: l.post });
    const spawn = w.deps.spawnServer; w.deps = { ...w.deps, spawnServer: (env) => { l.spawned(); return spawn(env); } };
    expect(await setup(w.deps)).toBe(0);
    expect(starts(l.posts)).toHaveLength(1);
    expect(starts(l.posts)[0]).toMatchObject({ body: { name: "my-orcie" } });
    expect(starts(l.posts)[0]!.spawnedBefore).toBeGreaterThan(0);
    expect(w.logs.join("\n")).toMatch(/Linked to me@example\.com as owner of "my-orcie"/);
    expect(w.logs.join("\n")).not.toMatch(/Not linked/);
  });
  it("cloud yes with no name skips the link and says how to link later", async () => {
    const l = linking();
    const w = world({ interactive: true, confirm: async (q, f) => (/automapal account/i.test(q) ? true : f), ask: answering([""]), post: l.post });
    expect(await setup(w.deps)).toBe(0);
    expect(l.posts.filter((p) => p.path.startsWith("/api/cloud/") || p.path === "/api/2fa/local-status")).toEqual([]);
    expect(w.logs.join("\n")).toMatch(/No name: the cloud link is skipped\. Link it later with `.*connect`/);
  });
  it("a failed link prints the retry line and setup still returns 0", async () => {
    const l = linking({ startStatus: 502 });
    const w = world({ interactive: true, confirm: async (q, f) => (/automapal account/i.test(q) ? true : f), ask: answering(["my-orcie"]), post: l.post });
    expect(await setup(w.deps)).toBe(0);
    expect(starts(l.posts)).toHaveLength(1);
    expect(w.logs.join("\n")).toMatch(/Not linked; Orcie runs on this machine as usual\. Link it later with `.*connect`/);
    expect(w.logs.some((l2) => l2.includes("Orcie is running:"))).toBe(true);
  });
  it("a bad name is asked again; the good one is saved and reaches the server's env", async () => {
    const w = world({ interactive: true, ask: answering(["Bad_Name!", "good-name"]) });
    expect(await setup(w.deps)).toBe(0);
    expect(w.logs.filter((l2) => l2 === "Names are 3 to 32 characters: a-z, 0-9 and inner -.")).toHaveLength(1);
    expect(readSettings(w.deps)?.name).toBe("good-name");
    expect(w.spawned.at(-1)?.["ORCIE_INSTANCE_NAME"]).toBe("good-name");
  });
  it("three bad names leave no name: none saved, none in the server's env, no fourth question", async () => {
    let asked = 0; const names = answering(["x", "Bad_Name!", "-no-"]);
    const w = world({ interactive: true, ask: async (q, f) => { if (/^Name for this Orcie/.test(q)) asked++; return names(q, f); } });
    expect(await setup(w.deps)).toBe(0);
    expect(asked).toBe(3);
    expect(w.logs.filter((l2) => l2 === "Names are 3 to 32 characters: a-z, 0-9 and inner -.")).toHaveLength(3);
    expect(readSettings(w.deps)?.name).toBeUndefined();
    expect(w.spawned.at(-1)?.["ORCIE_INSTANCE_NAME"]).toBeUndefined();
  });
});
