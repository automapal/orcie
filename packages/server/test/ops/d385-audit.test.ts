// #385 acceptance audit (slim first-run setup, owner #419): one test per criterion in the issue. A met criterion is a plain
// `it`; a gap is `it.fails` with the reason, so it turns red (and must become a plain `it`) once the gap is closed. Test only.
// [automapal-orcie-be]
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createImageBuilder } from "../../src/provider-image-builder.js";
import { createProviderSetup } from "../../src/domain/provider-setup.js";
import type { ProviderSetupStatus } from "@orcie/contract";

const repo = new URL("../../../../", import.meta.url).pathname;
const PROVIDER_IMAGE = /Dockerfile\.(codex|gemini)\b/;
let root = ""; let dataDir = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "d385-")); dataDir = join(root, ".data"); mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), ""); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** A fresh docker-mode machine: every command answers 0, nothing is set up yet. `events` records questions and commands in order. */
function fresh() {
  const logs: string[] = []; const ran: string[] = []; const events: string[] = []; const alive = new Set<number>(); let healthy = false; let spawns = 0;
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v24.22.3", interactive: true,
    log: (l) => logs.push(l),
    ask: async (q, f) => { events.push(`ask ${q}`); return f; },
    confirm: async (q, f) => { events.push(`confirm ${q}`); return f; },
    run: async (cmd, args) => { const c = [cmd, ...args].join(" "); ran.push(c); events.push(`run ${c}`); return { code: 0, stdout: "1.0.0\n", stderr: "" }; },
    portFree: async () => true,
    get: async (u) => (u.endsWith("/api/health") ? (healthy ? { status: 200, body: { ok: true } } : undefined) : u.endsWith("/api/status") ? { status: 200, body: { version: "0.0.1", build: "abc" } } : undefined),
    post: async () => ({ status: 200, body: { link: "http://127.0.0.1:8088/api/local-signin?t=x" } }),
    spawnServer: () => { mkdirSync(dataDir, { recursive: true }); writeFileSync(join(dataDir, "service-token"), "tok-1234567890\n"); const pid = 4000 + ++spawns; alive.add(pid); healthy = true; return pid; },
    alive: (pid) => alive.has(pid), signal: (pid, sig) => { if (sig === "SIGTERM" || sig === "SIGKILL") { alive.delete(pid); healthy = false; } },
    sleep: async () => {}, signInClaude: async () => {},
  };
  return { deps, logs, ran, events };
}

const e2eSpecs = () => { const dir = join(repo, "packages/e2e/tests"); return readdirSync(dir).filter((f) => f.endsWith(".spec.ts")).map((f) => ({ f, text: readFileSync(join(dir, f), "utf8") })); };

describe("#385 item 1: interactive start", () => {
  // Gap: setup asks nothing up front. The port is asked only when it is taken, there is no name question, and the cloud link
  // is a closing hint (`orcie connect`), never a yes/no question.
  it.fails("asks its questions up front (cloud link yes/no, name, port), then runs without asking", async () => {
    const w = fresh();
    expect(await setup(w.deps)).toBe(0);
    const firstRun = w.events.findIndex((e) => e.startsWith("run docker build") || e.startsWith("run npm"));
    const upFront = w.events.slice(0, firstRun < 0 ? w.events.length : firstRun).filter((e) => !e.startsWith("run "));
    for (const q of [/cloud|automapal account|connect/i, /name/i, /port/i]) expect(upFront.some((e) => q.test(e)), String(q)).toBe(true);
    expect(w.events.slice(firstRun).some((e) => !e.startsWith("run "))).toBe(false);
  });
});

describe("#385 done-when 1: a fresh setup does the minimum", () => {
  // Met [automapal-orcie-be-3]: setup builds a provider image only once that provider is signed in (or settings record it);
  // a fresh setup builds the agent, browser and connectors images alone. OpenAI and Gemini are built when added on the page.
  it("a fresh `orcie setup` builds no provider image", async () => {
    const w = fresh();
    expect(await setup(w.deps)).toBe(0);
    expect(w.ran.filter((c) => c.startsWith("docker build")).length).toBeGreaterThan(0); // it did build the base images
    expect(w.ran.filter((c) => PROVIDER_IMAGE.test(c))).toEqual([]);
  });
  // Gap: no before/after timing of a fresh setup is recorded anywhere in the repo (docs/ names no #385 setup time).
  it.fails("the time of a fresh setup is measured before and after the change", () => {
    const docs = readdirSync(join(repo, "docs"), { recursive: true }).map(String).filter((f) => f.endsWith(".md"));
    const timed = docs.filter((f) => { const t = readFileSync(join(repo, "docs", f), "utf8"); return /#385/.test(t) && /setup[^\n]{0,120}\b\d+(\.\d+)?\s?(s|sec|seconds|min|minutes)\b[^\n]{0,120}\b(before|after)\b/i.test(t); });
    expect(timed).not.toEqual([]);
  });
});

describe("#385 item 5: a clear progress bar in setup", () => {
  // Gap: setup prints one "Building (this can take a few minutes the first time)..." line; no n/N step list and no estimate.
  it.fails("setup shows its steps as n/N (engine … done), the current one, and an estimate for long steps", async () => {
    const w = fresh();
    expect(await setup(w.deps)).toBe(0);
    const steps = w.logs.map((l) => /^\s*(\d+)\/(\d+)\b/.exec(l)).filter((m): m is RegExpExecArray => m !== null);
    expect(steps.length).toBeGreaterThanOrEqual(4);
    const total = Number(steps[0]![2]);
    expect(steps.every((m) => Number(m[2]) === total)).toBe(true);
    expect(steps.map((m) => Number(m[1]))).toEqual([...steps.map((m) => Number(m[1]))].sort((a, b) => a - b));
    expect(Number(steps.at(-1)![1])).toBe(total);
    expect(w.logs.some((l) => /\babout \d+|~\s?\d+\s?(s|min)|\d+\s?(s|min|minutes) (left|remaining)/i.test(l))).toBe(true);
  });
});

describe("#385 done-when 2: adding the first provider in the UI builds only that provider's image and shows its progress", () => {
  let dir = ""; const oldPath = process.env["PATH"];
  afterEach(() => { process.env["PATH"] = oldPath; if (dir) rmSync(dir, { recursive: true, force: true }); });
  it("Add on one provider builds that image alone, through pull/build/bootstrap/verify, forward only; the other stays idle", async () => {
    dir = mkdtempSync(join(process.env["TMPDIR_EXEC"] ?? tmpdir(), "d385-bld-"));
    const log = join(dir, "docker.log");
    writeFileSync(join(dir, "docker"), `#!/bin/sh\necho "$@" >> "${log}"\nexit 0\n`); chmodSync(join(dir, "docker"), 0o755);
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 1 }));
    process.env["PATH"] = `${dir}:${oldPath}`;
    const events: ProviderSetupStatus[] = []; const built: string[] = [];
    const s = createProviderSetup({
      buildable: () => ["openai", "gemini"], ready: () => false,
      build: createImageBuilder({ root: dir, dataDir: dir, buildId: "b1", onBuilt: (id) => built.push(id) }),
      publish: (id, st) => { if (id === "gemini") events.push(st); }, audit: () => {},
    });
    expect(s.status("gemini")).toMatchObject({ state: "idle", steps: ["pull", "build", "bootstrap", "verify"] });
    expect(s.start("gemini")!.state).toBe("building");
    await s.settled("gemini");
    const builds = readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("build"));
    expect(builds).toHaveLength(1);
    expect(builds[0]).toMatch(/Dockerfile\.gemini/);
    expect(builds[0]).not.toMatch(/Dockerfile\.codex/);
    expect(built).toEqual(["gemini"]);
    expect(s.status("openai")!.state).toBe("idle");
    const building = events.filter((e) => e.state === "building");
    expect(new Set(building.map((e) => e.step)).size).toBeGreaterThan(1);
    expect(building.map((e) => e.percent)).toEqual([...building.map((e) => e.percent)].sort((a, b) => a - b));
    expect(events.at(-1)).toMatchObject({ state: "ready", percent: 100 });
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toMatchObject({ geminiImage: expect.any(String) });
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).codexImage).toBeUndefined();
  });
});

describe("#385 done-when 3: e2e covers both", () => {
  it("e2e covers the UI provider build and its progress, including the server's real setup routes", () => {
    const f = join(repo, "packages/e2e/tests/provider-setup-ui.spec.ts");
    expect(existsSync(f)).toBe(true);
    const t = readFileSync(f, "utf8");
    for (const id of ["provider-add-", "provider-setup-bar-", "provider-setup-current-", "provider-setup-step-", "provider-setup-retry-"]) expect(t, id).toContain(id);
    expect(t).toMatch(/real setup routes/);
  });
  // Met [automapal-orcie-be-3]: d385-fresh-setup.spec.ts runs the real `./orcie setup --docker` and `up` with a logging docker.
  it("e2e covers a fresh setup building no provider image", () => {
    const covering = e2eSpecs().filter(({ text }) => /\bsetup\b/.test(text) && /Dockerfile\.(codex|gemini)|codexImage|geminiImage|orcie-agent-(codex|gemini)/.test(text));
    expect(covering.map((c) => c.f)).not.toEqual([]);
  });
});
