// D69, the part that ships alone (lead's order; QA's gate test): at a vault_get, before the secret goes to the CLI, everything in
// the container is killed except the CLI and exactly the processes it was started with. A process started from Bash (the CLI's
// own descendant) or with setsid is dead after the call; if the kill fails, nothing is handed out.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { withDecide, toolAllowed, type TurnFn, type HookAccess } from "../src/claude.js";
import { createAgentService, type VaultKill } from "../src/service.js";
import { containerVaultKill, descendants, killAllBut, listProcs, pidsToKillExact, type Proc, type ProcId } from "../src/sweep.js";

const TOKEN = "t".repeat(32);
const SECRET = "hunter2-SECRET-value";

describe("D69 kill at vault_get: which processes go", () => {
  // 1 init, 7 service, 20 the CLI (21 its MCP server, 22 the browser relay, 23 a Bash it ran, 24 that Bash's child),
  // 30 another turn's CLI, 40 a setsid process reparented to init, 50 a zombie.
  const procs: Proc[] = [
    { pid: 1, ppid: 0, start: 1 }, { pid: 7, ppid: 1, start: 2 }, { pid: 20, ppid: 7, start: 10 }, { pid: 21, ppid: 20, start: 11 },
    { pid: 22, ppid: 20, start: 11 }, { pid: 23, ppid: 20, start: 50 }, { pid: 24, ppid: 23, start: 51 }, { pid: 30, ppid: 7, start: 60 },
    { pid: 40, ppid: 1, start: 70 }, { pid: 50, ppid: 20, start: 80, state: "Z" },
  ];
  const startup: ProcId[] = [{ pid: 20, start: 10 }, { pid: 21, start: 11 }, { pid: 22, start: 11 }];
  it("keeps init, the service, the CLI and what it was started with; kills the CLI's later children too", () => {
    expect(pidsToKillExact(procs, 7, startup)).toEqual([23, 24, 30, 40]); // the zombie runs nothing
  });
  it("a reused pid is another process: a kept pid with a different start time goes", () => {
    expect(pidsToKillExact([{ pid: 1, ppid: 0, start: 1 }, { pid: 7, ppid: 1, start: 2 }, { pid: 21, ppid: 7, start: 99 }], 7, startup)).toEqual([21]);
  });
  it("records the CLI's descendants by pid and start time", () => {
    expect(descendants(procs.filter((p) => p.pid <= 22), 20)).toEqual([{ pid: 21, start: 11 }, { pid: 22, start: 11 }]);
  });
  it("kills again until nothing is left, a process forked meanwhile included; false if one survives", async () => {
    let live: Proc[] = [{ pid: 1, ppid: 0, start: 1 }, { pid: 7, ppid: 1, start: 2 }, { pid: 9, ppid: 1, start: 3 }];
    let forked = false;
    const ok = await killAllBut([], { self: 7, list: () => live, kill: (pid) => {
      live = live.filter((p) => p.pid !== pid);
      if (!forked) { forked = true; live.push({ pid: 10, ppid: 1, start: 4 }); }
    } });
    expect(ok).toBe(true);
    expect(live.map((p) => p.pid)).toEqual([1, 7]);
    const stuck: Proc[] = [{ pid: 1, ppid: 0, start: 1 }, { pid: 7, ppid: 1, start: 2 }, { pid: 9, ppid: 1, start: 3 }];
    expect(await killAllBut([], { self: 7, list: () => stuck, kill: () => { throw new Error("EPERM"); }, waitMs: 100 })).toBe(false);
  });
});

describe("D69 gate: through the agent service, with real processes", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  const children: ChildProcess[] = [];
  const tracked = new Set<number>();
  afterEach(() => {
    server?.close(); server = undefined;
    for (const p of tracked) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } }
    for (const c of children.splice(0)) c.kill("SIGKILL");
    tracked.clear();
  });
  const alive = (pid: number) => { const p = listProcs().find((x) => x.pid === pid); return p !== undefined && p.state !== "Z"; };

  // A stand-in CLI: starts its "MCP server" at once, then on "bash\n" starts a child the way the Bash tool would, and on
  // "setsid\n" one in its own session (reparented away from it). It prints each pid on a line.
  const CLI = `
    const { spawn } = require("node:child_process");
    const out = (k, p) => process.stdout.write(k + " " + p + "\\n");
    out("mcp", spawn("sleep", ["60"], { stdio: "ignore" }).pid);
    process.stdin.on("data", (d) => {
      for (const l of String(d).split("\\n")) {
        if (l === "bash") out("bash", spawn("sh", ["-c", "sleep 60 & echo $!; wait"], { stdio: ["ignore", "pipe", "ignore"] }).pid);
        if (l === "setsid") { const c = spawn("setsid", ["sleep", "60"], { stdio: "ignore" }); out("setsid", c.pid); }
      }
    });`;

  async function setup(kill?: VaultKill["kill"]) {
    let hook!: HookAccess; let tools!: { url: string; token: string }; let release!: () => void; let cli!: ChildProcess;
    const pids = new Map<string, number>(); const waiters: Array<() => void> = [];
    let ready!: () => void; const isReady = new Promise<void>((r) => (ready = r));
    const runner: TurnFn = async function* (i) {
      hook = i.hook!; tools = i.tools!;
      cli = spawn(process.execPath, ["-e", CLI], { stdio: ["pipe", "pipe", "ignore"] });
      children.push(cli); tracked.add(cli.pid!);
      let buf = "";
      cli.stdout!.on("data", (d) => {
        buf += String(d);
        for (let n = buf.indexOf("\n"); n >= 0; n = buf.indexOf("\n")) {
          const [k, v] = buf.slice(0, n).split(" "); buf = buf.slice(n + 1);
          pids.set(k!, Number(v)); tracked.add(Number(v)); waiters.splice(0).forEach((w) => w());
        }
      });
      while (!pids.has("mcp")) await new Promise<void>((r) => waiters.push(r));
      hook.onPid?.(cli.pid!);
      ready();
      await new Promise<void>((r) => (release = r));
      yield { type: "text", text: "done" };
    };
    // Only the processes this test started can be listed, so the real kill touches nothing else on this machine.
    const vaultKill: VaultKill = { snapshot: containerVaultKill.snapshot, kill: kill ?? ((keep) => killAllBut(keep, { list: () => listProcs().filter((p) => tracked.has(p.pid) || [...tracked].includes(p.ppid)) })) };
    server = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), port: 1, toolUrl: "http://x/tool", vaultKill });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const auth = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };
    const turn = fetch(`${url}/turn`, { method: "POST", headers: auth, body: JSON.stringify({ prompt: "x", model: "m" }) });
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined; const dec = new TextDecoder(); let sbuf = "";
    await isReady;
    const started = async (k: string, line: string) => {
      pids.delete(k); cli.stdin!.write(`${line}\n`);
      while (!pids.has(k)) await new Promise<void>((r) => waiters.push(r));
      return pids.get(k)!;
    };
    const vaultGet = async () => {
      const p = fetch(`${url}/tool`, { method: "POST", headers: { Authorization: `Bearer ${tools.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: "vault_get", args: { service: "bank" } }) });
      let call: any;
      reader ??= (await turn).body!.getReader(); // the headers go out with the turn's first line (this toolcall)
      while (!call) { sbuf += dec.decode((await reader.read()).value); call = sbuf.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.type === "toolcall"); }
      await fetch(`${url}/toolresult`, { method: "POST", headers: auth, body: JSON.stringify({ id: call.id, ok: true, result: JSON.stringify({ service: "bank", account: "me", secret: SECRET }) }) });
      return (await p).json() as Promise<{ ok: boolean; result?: string; error?: string }>;
    };
    const hookCall = () => fetch(`${url}/decide`, { method: "POST", headers: { Authorization: `Bearer ${hook.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ tool: "Bash", input: {}, id: "toolu_1" }) });
    return { pids, cli: () => cli, started, vaultGet, hookCall, release: () => release() };
  }

  // Reads /proc: Linux only (macOS has none; the Docker CI job runs it there). Commander, Mac CI at c8d76e7.
  it.runIf(process.platform === "linux")("a process started before vault_get is dead after the call (from Bash, and with setsid); the CLI and its MCP server live", async () => {
    const t = await setup();
    expect((await t.hookCall()).status).toBe(200); // the turn's first hook call: the CLI and what it was started with are recorded
    const bash = await t.started("bash", "bash");
    const setsid = await t.started("setsid", "setsid");
    const sleeper = listProcs().filter((p) => p.ppid === bash).map((p) => p.pid);
    sleeper.forEach((p) => tracked.add(p));
    expect([bash, setsid, ...sleeper].every(alive)).toBe(true);
    const r = await t.vaultGet();
    expect(r.ok).toBe(true);
    expect(r.result).toContain(SECRET);
    expect([bash, setsid, ...sleeper].filter(alive)).toEqual([]);
    expect(alive(t.cli().pid!)).toBe(true);
    expect(alive(t.pids.get("mcp")!)).toBe(true);
    t.release();
  });

  it("if the kill fails, nothing is handed out", async () => {
    const t = await setup(async () => false);
    await t.hookCall();
    const r = await t.vaultGet();
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/^refused: /) });
    expect(JSON.stringify(r)).not.toContain(SECRET);
    t.release();
  });

  it("with no record of what the CLI was started with (no hook call yet), nothing is handed out", async () => {
    const t = await setup();
    const r = await t.vaultGet();
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(SECRET);
    t.release();
  });
});
