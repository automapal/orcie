// Q181: #180 acceptance audit: `setup --server` with the device code run out (or the cloud link skipped) says the two-step line at most
// once and never forces it, prints the `sudo orcie connect` hint exactly once, right after the link, and ends on the Next line.
// d117/d143/d144 check the pieces; this file runs the whole commands: serverSetup, runConnect under fromSetup, and the first-run setup
// in server mode. Since #187 two-step is optional, so the old "Two-step sign-in is needed" line prints zero times (within "at most once").
// Author: [automapal-orcie-be].
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serverSetup, SERVER_DATA, type ServerIo } from "../../src/cli/server-install.js";
import { runConnect, type ConnectIo } from "../../src/cli/connect-core.js";
import { setup, type Deps } from "../../src/cli/ops.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";

const UBUNTU = 'NAME="Ubuntu"\nID=ubuntu\nVERSION_ID="24.04"\n';
const HINT = "Not linked to the cloud, so the link is plain http: run `sudo orcie connect` to get the https link.";
const LINE = "Open this on any device on your network: ";
const TWO_STEP = /two-step sign-in is needed|2fa enroll first/i;

/** A box for `setup --server`: `runuser … connect` exits 1 when `expired` (connect-core's "The code ran out" path). */
function box(o: { expired?: boolean; interactive?: boolean } = {}) {
  const files = new Map(Object.entries({ "/etc/os-release": UBUNTU, "/run/systemd/system": "", "/dev/loop-control": "", "/usr/bin/docker": "" }));
  const out: string[] = [], ran: string[] = [], users = new Set<string>(), groups = new Set<string>();
  const io = {
    platform: "linux", arch: "x64", uid: 0, interactive: o.interactive ?? true, launcher: "/opt/orcie/orcie", root: "/opt/orcie", path: "/usr/local/bin:/usr/bin:/bin",
    exists: (p: string) => files.has(p), stat: () => ({ uid: 0, mode: 0o755 }), read: (p: string) => files.get(p),
    write: (p: string, c: string) => { files.set(p, c); }, mkdir: (p: string) => { files.set(p, ""); },
    remove: (p: string) => { for (const k of [...files.keys()]) if (k === p || k.startsWith(`${p}/`)) files.delete(k); },
    run: async (cmd: string, args: readonly string[]) => {
      ran.push([cmd, ...args].join(" "));
      const ok = { code: 0, stdout: "", stderr: "" };
      if (cmd === "runuser" && args.includes("connect")) return o.expired ? { ...ok, code: 1 } : ok;
      if (cmd === "id" && args[0] === "-u") return { ...ok, code: users.has(args[1]!) ? 0 : 1 };
      if (cmd === "id" && args[0] === "-nG") return { ...ok, stdout: groups.has("docker") ? "orcie docker" : "orcie" };
      if (cmd === "getent") return { ...ok, stdout: "docker:x:1" };
      if (cmd === "runuser" && args.at(-1) === "down") files.set(`${SERVER_DATA}/stopped`, "");
      if (cmd === "runuser" && args.slice(-3).join(" ") === "lan link --url") return { ...ok, stdout: "http://192.168.1.20:7787/api/local-signin?token=abc\n" };
      if (cmd === "useradd") users.add(args.at(-1)!);
      if (cmd === "usermod") groups.add("docker");
      return ok;
    },
    ask: async () => "", log: (l: string) => out.push(l),
  } as unknown as ServerIo;
  return { io, out, ran };
}

/** The ending every #180 case must have: at most one two-step line, nothing forced, one hint right after the link, then Next. */
function expectCleanEnding(w: ReturnType<typeof box>) {
  const text = w.out.join("\n");
  expect(w.out.filter((l) => TWO_STEP.test(l)).length).toBeLessThanOrEqual(1);
  expect(w.ran.some((c) => /\b2fa\b/.test(c))).toBe(false); // no two-step enroll is run for the owner
  expect(text.split("sudo orcie connect").length - 1).toBe(1);
  expect(text).not.toMatch(/Run `orcie connect` again/);
  const link = w.out.findIndex((l) => l.includes(LINE));
  expect(link).toBeGreaterThan(-1);
  expect(w.out.indexOf(HINT)).toBeGreaterThan(link);
  expect(w.out.at(-2)).toBe(HINT);
  expect(w.out.at(-1)).toMatch(/^Next: sign in to an AI provider/);
}

describe("Q181 #180: setup --server when the cloud link does not happen", () => {
  it("option 2 at a terminal, the device code runs out: setup still succeeds and ends cleanly", async () => {
    const w = box({ expired: true });
    expect(await serverSetup(w.io, { name: "alice" })).toBe(0);
    expect(w.ran.some((c) => c.startsWith("runuser") && c.includes(" connect --from-setup"))).toBe(true); // connect really ran, and under fromSetup
    expect(w.out.join("\n")).toMatch(/Not linked to the cloud; setup goes on with a plain-http link\./);
    expectCleanEnding(w);
  });
  it("the link skipped (--yes, or no terminal): no connect run and the same clean ending", async () => {
    for (const w of [box(), box({ interactive: false })]) {
      expect(await serverSetup(w.io, { yes: true })).toBe(0);
      expect(w.ran.some((c) => c.includes(" connect"))).toBe(false);
      expectCleanEnding(w);
    }
  });
});

describe("Q181 #180: connect as run by setup, the code running out", () => {
  let dir = "", srv: RunningServer | undefined, nowMs = 0;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d180c-")); nowMs = Date.now(); });
  afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

  it("two-step is offered, not forced (Enter skips it, nothing enrolls), and the expiry line has no retry clause", async () => {
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) } });
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const calls: string[] = [], out: string[] = [], answers: Array<string | undefined> = ["", "alice"];
    const io: ConnectIo = {
      qr: () => "QR",
      post: async (path, body) => {
        calls.push(path);
        if (path === "/api/2fa/local-status") return { status: 200, json: { enrolled: false } };
        const res = await fetch(`${srv!.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
        return { status: res.status, json: await res.json().catch(() => undefined) };
      },
      ask: async () => answers.shift(), log: (l) => out.push(l),
      sleep: async () => { nowMs += 5000; }, // nobody approves: the code runs out
      now: () => nowMs, tty: true,
      enroll: async () => { calls.push("enroll"); return 0; },
    };
    expect(await runConnect(io, { fromSetup: true })).toBe(1);
    expect(calls).not.toContain("enroll");
    expect(out.filter((l) => /^Skipped:/.test(l))).toHaveLength(1); // the one two-step line, and it says it is optional
    expect(out.filter((l) => TWO_STEP.test(l))).toEqual([]);
    expect(out.at(-1)).toMatch(/^The code ran out\b[^`]*\.$/); // the cloud's expiry or the local one, either way no retry clause
    expect(out.join("\n")).not.toMatch(/orcie connect/); // setup says `sudo orcie connect` once, itself
  });
});

describe("Q181 #180: the first-run setup under server mode", () => {
  let root = "";
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "orcie-d180r-")); mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), ""); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("at a terminal without --yes it asks nothing (no cloud question) and says nothing about connect or two-step: serverSetup says it once", async () => {
    const dataDir = join(root, ".data"), logs: string[] = [], asked: string[] = [];
    let healthy = false; const alive = new Set<number>();
    const deps: Deps = {
      root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v24.22.3",
      interactive: true, serverMode: true,
      log: (l) => logs.push(l), ask: async (q, f) => { asked.push(q); return f; }, confirm: async (q, f) => { asked.push(q); return f; },
      run: async () => ({ code: 0, stdout: "1.0.0\n", stderr: "" }), portFree: async () => true,
      get: async (u) => (u.endsWith("/api/health") ? (healthy ? { status: 200, body: { ok: true } } : undefined) : u.endsWith("/api/status") ? { status: 200, body: { version: "0.0.1", build: "abc" } } : undefined),
      post: async () => ({ status: 200, body: {} }),
      spawnServer: () => { mkdirSync(dataDir, { recursive: true }); writeFileSync(join(dataDir, "service-token"), "tok-1234567890\n"); alive.add(4001); healthy = true; return 4001; },
      alive: (p) => alive.has(p), signal: (p, s) => { if (s === "SIGTERM" || s === "SIGKILL") { alive.delete(p); healthy = false; } },
      sleep: async () => {}, signInClaude: async () => {},
    } as Deps;
    expect(await setup(deps, { fake: true })).toBe(0);
    expect(asked).toEqual([]); // no cloud link, name or port question: `setup --server` gives those and links the server itself
    const text = logs.join("\n");
    expect(text).not.toMatch(/orcie connect/);
    expect(text).not.toMatch(/two-step|2fa/i);
    expect(logs.at(-1)).toBe("First-run steps done; the system service takes over next.");
  });
});
