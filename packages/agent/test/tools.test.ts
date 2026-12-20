import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, afterAll, describe, expect, it } from "vitest";
import { ALLOWED_TOOLS, BROWSER_HELP_TOOL, claudeArgs, toolAllowed, type TurnFn, withDecide } from "../src/claude.js";
import { createAgentService } from "../src/service.js";
import { TOOLS } from "../src/tools.js";

const TOKEN = "t".repeat(32);
const auth = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };

describe("tool catalogue", () => {
  it("every tool is on the allowlist under the orcie server name", () => {
    // request_browser_help is the one exception: allowed only with the browser on (BROWSER_HELP_TOOL, B4).
    for (const t of TOOLS) expect([...ALLOWED_TOOLS, BROWSER_HELP_TOOL]).toContain(`mcp__orcie__${t.name}`);
    expect(ALLOWED_TOOLS).not.toContain(BROWSER_HELP_TOOL);
  });
  it("allowlists no tool that does not exist yet: every mcp__orcie__ entry is in the catalogue (default deny)", () => {
    const entries = ALLOWED_TOOLS.filter((t) => t.startsWith("mcp__orcie__")).map((t) => t.slice("mcp__orcie__".length));
    expect(entries.sort()).toEqual(TOOLS.map((t) => t.name).filter((n) => n !== "request_browser_help").sort());
    expect(ALLOWED_TOOLS).not.toContain("mcp__orcie__dm_agent");
  });
  it("hire_agent's profile takes every profile field, with the server's limits (skills, starting memory)", () => {
    const hire = TOOLS.find((t) => t.name === "hire_agent")!;
    const profile = (hire.inputSchema as { properties: { profile: { properties: Record<string, { maxLength: number }> } } }).properties.profile.properties;
    expect(Object.fromEntries(Object.entries(profile).map(([k, v]) => [k, v.maxLength])))
      .toEqual({ role: 60, description: 200, instructions: 4000, skills: 300, startingMemory: 4000 });
  });
  it("is passed to the CLI as an mcp config with the per-turn token", () => {
    const args = claudeArgs({ prompt: "p", model: "m", tools: { url: "http://127.0.0.1:7000/tool", token: "turn-tok" } });
    const cfg = JSON.parse(args[args.indexOf("--mcp-config") + 1]!);
    expect(cfg.mcpServers.orcie.env).toEqual({ ORCIE_TOOL_URL: "http://127.0.0.1:7000/tool", ORCIE_TURN_TOKEN: "turn-tok", ORCIE_TOOL_ALLOW: "vault_list,vault_get,vault_request" });
    expect(claudeArgs({ prompt: "p", model: "m" })).not.toContain("--mcp-config");
  });
});

describe("tool calls through the service", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  afterEach(() => { server?.close(); server = undefined; });
  async function start(runner: TurnFn, extra: { toolTimeoutMs?: number } = {}) {
    server = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), toolUrl: "http://127.0.0.1:1/tool", ...extra }); server.listen(0, "127.0.0.1"); await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  // A runner that behaves like the MCP process: it calls /tool with the turn token it was given, then reports the answer.
  const toolRunner = (url: () => string): TurnFn => async function* (input) {
    yield { type: "text", text: "calling" };
    const r = await fetch(`${url()}/tool`, { method: "POST", headers: { Authorization: `Bearer ${input.tools!.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: "remember", args: { text: "x" } }) });
    yield { type: "text", text: `answer: ${JSON.stringify(await r.json())}` };
  };

  it("sends the call out on the turn stream and returns the server's answer to the caller", async () => {
    let url = "";
    url = await start(toolRunner(() => url));
    const r = await fetch(`${url}/turn`, { method: "POST", headers: auth, body: JSON.stringify({ prompt: "p", model: "m" }) });
    const reader = r.body!.getReader(); const dec = new TextDecoder(); let buf = ""; let call: any;
    while (!call) { buf += dec.decode((await reader.read()).value); call = buf.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.type === "toolcall"); }
    expect(call).toMatchObject({ type: "toolcall", name: "remember", args: { text: "x" } });
    expect((await fetch(`${url}/toolresult`, { method: "POST", headers: auth, body: JSON.stringify({ id: call.id, ok: true, result: "saved" }) })).status).toBe(200);
    for (;;) { const x = await reader.read(); if (x.done) break; buf += dec.decode(x.value); }
    expect(buf).toContain('answer: {\\"ok\\":true,\\"result\\":\\"saved\\"}');
  });
  it("refuses tool calls without a live turn token and results without the agent token", async () => {
    const url = await start(async function* () { yield { type: "text", text: "x" }; });
    expect((await fetch(`${url}/tool`, { method: "POST", headers: { Authorization: "Bearer nope", "Content-Type": "application/json" }, body: "{}" })).status).toBe(401);
    expect((await fetch(`${url}/tool`, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(`${url}/toolresult`, { method: "POST", body: JSON.stringify({ id: "a", ok: true }) })).status).toBe(401);
    expect((await fetch(`${url}/toolresult`, { method: "POST", headers: auth, body: JSON.stringify({ id: "unknown", ok: true }) })).status).toBe(404);
  });
  it("fails a call that gets no answer, and a turn token stops working when the turn ends", async () => {
    let seen = ""; let url = "";
    url = await start(async function* (input) {
      seen = input.tools!.token;
      const r = await fetch(`${url}/tool`, { method: "POST", headers: { Authorization: `Bearer ${seen}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: "recall", args: {} }) });
      yield { type: "text", text: JSON.stringify(await r.json()) };
    }, { toolTimeoutMs: 100 });
    const r = await fetch(`${url}/turn`, { method: "POST", headers: auth, body: JSON.stringify({ prompt: "p", model: "m" }) });
    expect(await r.text()).toContain("tool timed out");
    expect((await fetch(`${url}/tool`, { method: "POST", headers: { Authorization: `Bearer ${seen}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: "recall", args: {} }) })).status).toBe(401);
  });
});

describe("mcp server process", () => {
  let out: string;
  beforeAll(() => { out = mkdtempSync(join(tmpdir(), "orcie-mcp-")); execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out], { cwd: join(import.meta.dirname, "..") }); }, 60_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("speaks MCP: lists the tools and forwards a call to the service", async () => {
    const seen: any[] = [];
    const { createServer } = await import("node:http");
    const svc = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { seen.push({ auth: req.headers.authorization, body: JSON.parse(b) }); res.end(JSON.stringify({ ok: true, result: "saved" })); }); });
    svc.listen(0, "127.0.0.1"); await once(svc, "listening");
    const child = spawn("node", [join(out, "mcp.js")], { env: { ORCIE_TOOL_URL: `http://127.0.0.1:${(svc.address() as AddressInfo).port}/tool`, ORCIE_TURN_TOKEN: "turn-1", PATH: process.env["PATH"]! } });
    const lines: any[] = []; let buf = "";
    child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    const ask = async (m: object, n: number) => { child.stdin.write(JSON.stringify(m) + "\n"); while (lines.length < n) await new Promise((r) => setTimeout(r, 10)); return lines[n - 1]; };
    expect((await ask({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, 1)).result.serverInfo.name).toBe("orcie");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    expect((await ask({ jsonrpc: "2.0", id: 2, method: "tools/list" }, 2)).result.tools.map((t: any) => t.name)).toEqual(TOOLS.map((t) => t.name));
    const call = await ask({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "remember", arguments: { text: "hi" } } }, 3);
    expect(call.result).toEqual({ content: [{ type: "text", text: "saved" }], isError: false });
    expect(seen[0]).toEqual({ auth: "Bearer turn-1", body: { name: "remember", args: { text: "hi" } } });
    expect((await ask({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "rm_rf", arguments: {} } }, 4)).error.message).toBe("unknown tool");
    child.kill(); svc.close();
  }, 30_000);

  // Lead's ruling on 9f58cc3 (qa-security case): mcp.ts asks /decide itself before it runs exec, and refuses on any error
  // or missing answer, so exec fails closed even with Codex's hook config gone. Here nothing answers /decide (no hook, no
  // reachable service): exec must be refused and its command must never run. it.fails until mcp.ts makes that check.
  it("exec fails closed: with no /decide answer it is refused and the command never runs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-exec-closed-"));
    const marker = join(dir, "ran");
    // A stand-in for exec-reaper (`<timeout> <command>`), so the case doesn't depend on the compiled helper.
    const reaper = join(dir, "reaper"); writeFileSync(reaper, '#!/bin/sh\nexec /bin/sh -c "$2"\n'); chmodSync(reaper, 0o755);
    const env: Record<string, string> = { PATH: process.env["PATH"]!, ORCIE_LOCAL_EXEC: "1", ORCIE_EXEC_REAPER: reaper, ORCIE_EXEC_CWD: dir,
      ORCIE_TOOL_URL: "http://127.0.0.1:9/tool", ORCIE_TURN_TOKEN: "turn-1", AGENT_PORT: "9", ORCIE_HOOK_TOKEN: "hook-1" }; // port 9: nothing listens
    const child = spawn("node", [join(out, "mcp.js")], { env });
    const lines: any[] = []; let buf = "";
    child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    const ask = async (m: object, n: number) => { child.stdin.write(JSON.stringify(m) + "\n"); while (lines.length < n) await new Promise((r) => setTimeout(r, 10)); return lines[n - 1]; };
    try {
      await ask({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, 1);
      const r = await ask({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "exec", arguments: { command: `touch ${marker}` } } }, 2);
      await new Promise((res) => setTimeout(res, 300));
      expect(existsSync(marker)).toBe(false);
      expect(r.result?.isError ?? true).toBe(true);
    } finally { child.kill(); rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
  // The lead's ruling: mcp.ts asks /decide itself before exec runs. A stand-in /decide records what it gets.
  async function execVia(answer: (body: any) => { status: number; body: string }, hookToken = "hook-1") {
    const dir = mkdtempSync(join(tmpdir(), "orcie-exec-decide-"));
    const marker = join(dir, "ran");
    const reaper = join(dir, "reaper"); writeFileSync(reaper, '#!/bin/sh\nexec /bin/sh -c "$2"\n'); chmodSync(reaper, 0o755);
    const seen: Array<{ path: string; auth: string | undefined; body: any }> = [];
    const svc = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
      const body = b ? JSON.parse(b) : undefined; seen.push({ path: req.url ?? "", auth: req.headers.authorization, body });
      const a = req.url === "/decide" ? answer(body) : { status: 200, body: "{\"ok\":true}" };
      res.writeHead(a.status, { "Content-Type": "application/json" }); res.end(a.body); }); });
    svc.listen(0, "127.0.0.1"); await once(svc, "listening");
    const env: Record<string, string> = { PATH: process.env["PATH"]!, ORCIE_LOCAL_EXEC: "1", ORCIE_EXEC_REAPER: reaper, ORCIE_EXEC_CWD: dir,
      ORCIE_TOOL_URL: "http://127.0.0.1:9/tool", ORCIE_TURN_TOKEN: "turn-1", AGENT_PORT: String((svc.address() as AddressInfo).port), ORCIE_HOOK_TOKEN: hookToken };
    if (hookToken === "") delete env["ORCIE_HOOK_TOKEN"];
    const child = spawn("node", [join(out, "mcp.js")], { env });
    const lines: any[] = []; let buf = "";
    child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    const ask = async (m: object, n: number) => { child.stdin.write(JSON.stringify(m) + "\n"); while (lines.length < n) await new Promise((r) => setTimeout(r, 10)); return lines[n - 1]; };
    try {
      await ask({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, 1);
      const r = await ask({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "exec", arguments: { command: `touch ${marker}` } } }, 2);
      await new Promise((res) => setTimeout(res, 300));
      return { r, ran: existsSync(marker), seen, text: r.result?.content?.[0]?.text as string };
    } finally { child.kill(); svc.close(); rmSync(dir, { recursive: true, force: true }); }
  }
  it("exec asks /decide (hook token, its own call id, the tool's full name) and runs only on allow: true; then marks it finished", async () => {
    const x = await execVia(() => ({ status: 200, body: JSON.stringify({ allow: true }) }));
    expect(x.ran).toBe(true);
    expect(x.r.result.isError).toBe(false);
    const d = x.seen.find((s) => s.path === "/decide")!;
    expect(d.auth).toBe("Bearer hook-1");
    expect(d.body).toMatchObject({ tool: "mcp__orcie__exec", input: { command: expect.stringContaining("touch ") } });
    expect(d.body.id).toMatch(/^exec-[0-9a-f]{24}$/);
    expect(x.seen.find((s) => s.path === "/posttool")?.body).toEqual({ id: d.body.id });
  }, 30_000);
  it("exec is refused, and never runs, on a deny (with its reason), an error status, a malformed answer, or no hook token", async () => {
    const deny = await execVia(() => ({ status: 200, body: JSON.stringify({ allow: false, reason: "mcp__orcie__exec is not allowed for this agent" }) }));
    expect(deny.ran).toBe(false); expect(deny.r.result.isError).toBe(true); expect(deny.text).toMatch(/not allowed for this agent/);
    for (const bad of [{ status: 401, body: "{\"error\":\"unauthorized\"}" }, { status: 500, body: "{\"allow\":true}" }, { status: 200, body: "not json" }, { status: 200, body: "{\"allow\":\"true\"}" }, { status: 200, body: "{}" }]) {
      const x = await execVia(() => bad);
      expect(x.ran, JSON.stringify(bad)).toBe(false); expect(x.r.result.isError).toBe(true);
    }
    const none = await execVia(() => ({ status: 200, body: JSON.stringify({ allow: true }) }), "");
    expect(none.ran).toBe(false); expect(none.seen).toHaveLength(0); expect(none.text).toMatch(/no decision service/);
  }, 60_000);
});

describe("queued turns (F6)", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  afterEach(() => { server?.close(); server?.closeAllConnections(); server = undefined; });
  async function start(runner: TurnFn, o: { maxTurns: number; maxQueued?: number }) {
    server = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), ...o }); server.listen(0, "127.0.0.1"); await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const turn = (url: string, prompt: string, signal?: AbortSignal) => fetch(`${url}/turn`, { method: "POST", headers: auth, signal, body: JSON.stringify({ prompt, model: "m" }) });
  const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

  it("runs turns beyond the limit one after another in arrival order instead of refusing them", async () => {
    const started: string[] = []; const gates = new Map<string, () => void>();
    const url = await start(async function* (i) { started.push(i.prompt); await new Promise<void>((r) => gates.set(i.prompt, r)); yield { type: "text", text: `done ${i.prompt}` }; }, { maxTurns: 1 });
    // Each request is sent once the one before it has reached the service, and each step waits for the state it checks:
    // a fixed 30 ms tick was too short for a loaded release run (9ca709a: started was still []).
    const replies: Promise<string>[] = [], send = (p: string) => replies.push(turn(url, p).then((r) => r.text()));
    const until = async (want: string[]) => { for (let i = 0; i < 200 && started.join() !== want.join(); i++) await tick(25); expect(started).toEqual(want); };
    send("a"); await until(["a"]);
    send("b"); await tick(100); send("c"); await tick(100);
    expect(started).toEqual(["a"]);                       // b and c wait; nobody got a 429
    gates.get("a")!(); await until(["a", "b"]);
    gates.get("b")!(); await until(["a", "b", "c"]);
    gates.get("c")!();
    const out = await Promise.all(replies);
    expect(out.map((t) => JSON.parse(t.trim()).text)).toEqual(["done a", "done b", "done c"]);
  });
  it("answers busy only when the queue itself is full", async () => {
    const gates: Array<() => void> = [];
    const url = await start(async function* () { await new Promise<void>((r) => gates.push(r)); yield { type: "text", text: "x" }; }, { maxTurns: 1, maxQueued: 1 });
    const first = turn(url, "1"); await tick(); const second = turn(url, "2"); await tick();
    expect((await turn(url, "3")).status).toBe(429);
    gates.shift()!(); await first; await tick(); gates.shift()!(); await second;
  });
  it("drops a queued turn whose caller went away, without leaking a slot", async () => {
    const started: string[] = []; const gates = new Map<string, () => void>();
    const url = await start(async function* (i) { started.push(i.prompt); await new Promise<void>((r) => gates.set(i.prompt, r)); yield { type: "text", text: i.prompt }; }, { maxTurns: 1 });
    const first = turn(url, "a").then((r) => r.text()); await tick();
    const ac = new AbortController(); const waiting = turn(url, "b", ac.signal).catch(() => "aborted"); await tick();
    ac.abort(); await waiting; await tick();
    gates.get("a")!(); await first; await tick();
    expect(started).toEqual(["a"]);                       // b never ran
    const later = turn(url, "c").then((r) => r.text()); await tick();
    expect(started).toEqual(["a", "c"]);                  // the slot is free again
    gates.get("c")!(); await later;
  });
});
