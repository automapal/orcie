// BYO slice 1 (docs/design/byo-agents.md §5): tools/orcie-external.mjs runs Codex (`codex exec`, resumed per conversation) or any
// CLI described by an adapter file. The adapter is data, never a shell string; the prompt goes on stdin; the turn never holds the
// token; and what the runner posts stays tainted (D43). Written before the code.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
// @ts-expect-error a plain .mjs tool with no types
import { validateAdapter, shippedAdapter, shippedAdapters, defaultAdapterName, buildCommand, parseAgentOutput } from "@orcie/tools/orcie-external";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const TOOL = createRequire(import.meta.url).resolve("@orcie/tools/orcie-external"); // the runner users copy stays at tools/orcie-external.mjs
const ok = { cmd: "mycli", args: ["run", "{extra}"], output: "text" };

describe("adapter validation", () => {
  it("accepts a plain description and fills the defaults", () => {
    const a = validateAdapter({ ...ok });
    expect(a).toMatchObject({ cmd: "mycli", args: ["run", "{extra}"], output: "text", system: "prompt" });
    expect(a.resumeArgs).toBeUndefined();
  });
  it("refuses a command that is a shell string, has a space, or is empty", () => {
    for (const cmd of ["mycli --flag", "a; rm -rf ~", "$(id)", "a|b", "`id`", "", "a\nb", 5]) expect(() => validateAdapter({ ...ok, cmd }), String(cmd)).toThrow(/cmd/);
  });
  it("refuses unknown keys, bad output kinds and non-string arguments", () => {
    expect(() => validateAdapter({ ...ok, shell: true })).toThrow(/unknown/);
    expect(() => validateAdapter({ ...ok, env: { A: "b" } })).toThrow(/unknown/);
    expect(() => validateAdapter({ ...ok, output: "xml" })).toThrow(/output/);
    expect(() => validateAdapter({ ...ok, args: ["a", 1] })).toThrow(/args/);
    expect(() => validateAdapter({ ...ok, system: "file" })).toThrow(/system/);
    expect(() => validateAdapter(null)).toThrow();
    expect(() => validateAdapter([])).toThrow();
  });
  it("allows {session} only in resumeArgs, and {prompt} nowhere (the prompt is on stdin)", () => {
    expect(() => validateAdapter({ ...ok, args: ["--resume", "{session}"] })).toThrow(/session/);
    expect(() => validateAdapter({ ...ok, args: ["{prompt}"] })).toThrow(/prompt/);
    expect(validateAdapter({ ...ok, resumeArgs: ["--resume", "{session}"] }).resumeArgs).toEqual(["--resume", "{session}"]);
    expect(() => validateAdapter({ ...ok, resumeArgs: ["resume"] })).toThrow(/session/); // a resume with no session placeholder is a mistake
  });
  it("limits sizes", () => {
    expect(() => validateAdapter({ ...ok, args: Array.from({ length: 65 }, () => "x") })).toThrow(/args/);
    expect(() => validateAdapter({ ...ok, args: ["x".repeat(2001)] })).toThrow(/args/);
  });
  it("--cli <name> loads the shipped tools/adapters/<name>.json, which passes its own validation (byo-agents §9.8)", () => {
    expect(shippedAdapters()).toEqual(["claude", "codex", "deepseek"]);
    expect(defaultAdapterName()).toBe("claude");
    for (const n of shippedAdapters()) expect(() => validateAdapter(shippedAdapter(n)), n).not.toThrow();
    expect(() => shippedAdapter("other")).toThrow(/--cli must be one of claude, codex, deepseek/);
    expect(() => shippedAdapter("index")).toThrow(/--cli/); // the index names the default; it is not an adapter
    expect(() => shippedAdapter("../package")).toThrow(/--cli/);
    expect(shippedAdapter("codex").cmd).toBe("codex");
    expect(shippedAdapter("codex").output).toBe("jsonl-events");
    expect(shippedAdapter("claude").output).toBe("json-result");
  });
  it("the old output names are refused with the new list", () => {
    for (const output of ["claude-json", "codex-jsonl"]) expect(() => validateAdapter({ ...ok, output }), output).toThrow("adapter output must be one of json-result, jsonl-events, text");
  });
});

describe("building a turn's command", () => {
  it("codex: first turn has no resume; later turns resume the session; the prompt is never an argument", () => {
    const a = validateAdapter(shippedAdapter("codex"));
    const first = buildCommand(a, { system: "SYS", prompt: "hello", session: undefined, extra: [] });
    expect(first.cmd).toBe("codex");
    expect(first.args).toContain("exec"); expect(first.args).toContain("--json"); expect(first.args).not.toContain("resume");
    expect(first.args.join(" ")).not.toContain("hello");
    expect(first.stdin).toContain("hello");
    expect(first.stdin).toContain("SYS"); // codex has no append-system flag here: the rules lead the prompt
    const again = buildCommand(a, { system: "SYS", prompt: "hello", session: "019a-bc12", extra: [] });
    expect(again.args).toContain("resume"); expect(again.args).toContain("019a-bc12");
    expect(again.args.indexOf("resume") + 1).toBe(again.args.indexOf("019a-bc12"));
  });
  it("claude keeps today's arguments: the system text as its own argument, --resume <id>", () => {
    const a = validateAdapter(shippedAdapter("claude"));
    const t = buildCommand(a, { system: "SYS", prompt: "p", session: "sess-1", extra: ["--allowedTools", "X"] });
    expect(t.args.slice(0, 3)).toEqual(["-p", "--output-format", "json"]);
    expect(t.args[t.args.indexOf("--append-system-prompt") + 1]).toBe("SYS");
    expect(t.args[t.args.indexOf("--resume") + 1]).toBe("sess-1");
    expect(t.args.slice(-2)).toEqual(["--allowedTools", "X"]);
    expect(t.stdin).toBe("p");
  });
  it("extra arguments land where {extra} is, or at the end when the adapter has no marker", () => {
    expect(buildCommand(validateAdapter({ cmd: "c", args: ["a", "{extra}", "z"], output: "text" }), { system: "S", prompt: "p", extra: ["X", "Y"] }).args).toEqual(["a", "X", "Y", "z"]);
    expect(buildCommand(validateAdapter({ cmd: "c", args: ["a"], output: "text" }), { system: "S", prompt: "p", extra: ["X"] }).args).toEqual(["a", "X"]);
  });
  it("refuses a session id that could be read as an option or carry a path", () => {
    const a = validateAdapter(shippedAdapter("codex"));
    for (const s of ["--dangerously-bypass-approvals-and-sandbox", "-c", "../x", "a b", "a;b", "", "x".repeat(65)]) expect(() => buildCommand(a, { system: "S", prompt: "p", session: s, extra: [] }), s).toThrow(/session/);
  });
  it("{system} is one argument however many lines it has, and no argument carries the token", () => {
    const a = validateAdapter({ cmd: "c", args: ["--sys", "{system}"], output: "text", system: "arg" });
    const t = buildCommand(a, { system: "line1\nline2 $(id) `x`", prompt: "p", extra: [] });
    expect(t.args).toEqual(["--sys", "line1\nline2 $(id) `x`"]);
    expect(t.stdin).toBe("p");
  });
});

// byo-agents §9.6 test 3 [automapal-orcie-be-2]: a turn in a room shared by another Orcie (grant "discuss") runs with tools off; an
// adapter that has no tools-off form cannot take it.
describe("a discuss turn runs with tools off", () => {
  it("both presets carry a noTools form, and it replaces the owner's extra arguments", () => {
    const claude = validateAdapter(shippedAdapter("claude"));
    const t = buildCommand(claude, { system: "S", prompt: "p", session: "sess-1", extra: ["--allowedTools", "Bash"], noTools: true });
    expect(t.args.slice(-3)).toEqual(["--tools", "", "--strict-mcp-config"]);
    expect(t.args).not.toContain("Bash");
    const codex = validateAdapter(shippedAdapter("codex"));
    const c = buildCommand(codex, { system: "S", prompt: "p", session: "019a-bc12", extra: ["--dangerously-bypass-approvals-and-sandbox"], noTools: true });
    expect(c.args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(c.args.indexOf("--sandbox") + 1).toBe(c.args.indexOf("read-only"));
    expect(c.args.indexOf("read-only")).toBeLessThan(c.args.indexOf("resume")); // an exec option, before the subcommand
  });
  it("an execute turn (or a direct chat) keeps today's arguments", () => {
    const t = buildCommand(validateAdapter(shippedAdapter("claude")), { system: "S", prompt: "p", extra: ["--allowedTools", "X"] });
    expect(t.args).not.toContain("--tools");
    expect(t.args.slice(-2)).toEqual(["--allowedTools", "X"]);
  });
  it("an adapter with no noTools form refuses the discuss turn", () => {
    expect(() => buildCommand(validateAdapter({ ...ok }), { system: "S", prompt: "p", extra: [], noTools: true })).toThrow(/noTools/);
  });
  it("validates noTools like the other argument lists, with no placeholders", () => {
    expect(validateAdapter({ ...ok, noTools: ["--no-tools"] }).noTools).toEqual(["--no-tools"]);
    expect(() => validateAdapter({ ...ok, noTools: "--no-tools" })).toThrow(/noTools/);
    expect(() => validateAdapter({ ...ok, noTools: [1] })).toThrow(/noTools/);
    for (const p of ["{system}", "{session}", "{extra}", "{prompt}"]) expect(() => validateAdapter({ ...ok, noTools: [p] }), p).toThrow();
  });
});

describe("reading a CLI's output", () => {
  const codex = [
    { type: "thread.started", thread_id: "019a-bc12" },
    { type: "turn.started" },
    { type: "item.completed", item: { id: "i0", type: "agent_message", text: "working on it" } },
    { type: "item.completed", item: { id: "i1", type: "command_execution", command: "ls", aggregated_output: "SECRET" } },
    { type: "item.completed", item: { id: "i2", type: "agent_message", text: "done: 4 files" } },
    { type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } },
  ].map((o) => JSON.stringify(o)).join("\n");
  it("jsonl-events: the session is the thread id and the reply is the last agent message, not tool output", () => {
    expect(parseAgentOutput("jsonl-events", codex, 0, "")).toEqual({ text: "done: 4 files", session: "019a-bc12" });
  });
  it("jsonl-events: a failed turn or an error event is a failure, even with exit 0", () => {
    const failed = JSON.stringify({ type: "turn.failed", error: { message: "rate limited" } });
    expect(() => parseAgentOutput("jsonl-events", `${codex.split("\n")[0]}\n${failed}`, 0, "")).toThrow(/failed/);
    expect(() => parseAgentOutput("jsonl-events", codex, 1, "")).toThrow(/exit 1/);
    expect(() => parseAgentOutput("jsonl-events", "not json", 0, "")).toThrow(/output/);
  });
  it("jsonl-events: a resumed thread that no longer exists is marked sessionMissing, nothing else is", () => {
    let e: any; try { parseAgentOutput("jsonl-events", "", 1, "Error: no rollout found for thread id 019a-bc12"); } catch (x) { e = x; }
    expect(e?.sessionMissing).toBe(true);
    try { parseAgentOutput("jsonl-events", "", 1, "rate limited"); } catch (x) { e = x; }
    expect(e?.sessionMissing).toBe(false);
  });
  it("jsonl-events: an invalid thread id is not kept as the session", () => {
    const bad = JSON.stringify({ type: "thread.started", thread_id: "--evil" }) + "\n" + JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "x" } });
    expect(parseAgentOutput("jsonl-events", bad, 0, "").session).toBeUndefined();
  });
  it("json-result and text keep their meaning", () => {
    expect(parseAgentOutput("json-result", JSON.stringify({ type: "result", is_error: false, result: "hi", session_id: "s-1" }), 0, "")).toEqual({ text: "hi", session: "s-1" });
    expect(parseAgentOutput("text", "plain reply\n", 0, "")).toEqual({ text: "plain reply", session: undefined });
    expect(() => parseAgentOutput("text", "", 2, "boom")).toThrow(/exit 2/);
  });
});

// An end-to-end run against a real server with stand-ins for `codex` and for an adapter CLI.
let dir: string; let srv: RunningServer; let child: ChildProcess | undefined;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-xa-"));
  srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 } });
});
afterEach(async () => { child?.kill(); child = undefined; await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
async function login() {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "data", "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
type S = { cookie: string; csrf: string };
const post = (s: S, path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify(body) });
const msgs = async (s: S, conv: string) => (await j(await fetch(`${srv.url}/api/conversations/${conv}/messages`, { headers: { cookie: s.cookie } }))).messages as any[];
const until = async (f: () => Promise<boolean>, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out"); };

function fakeCodex() {
  // Speaks codex exec --json: thread.started, tool output that must not be posted, then the final message. Records its calls.
  const f = join(dir, "codex");
  writeFileSync(f, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
let s = ""; for await (const c of process.stdin) s += c;
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(dir, "calls.log"))}, JSON.stringify({ args: a, token: !!process.env.ORCIE_TOKEN, socket: !!process.env.ORCIE_EXTERNAL_SOCKET, stdin: s }) + "\\n");
const last = s.trim().split("\\n").at(-1).replace(/^\\[[^\\]]*\\] /, "");
const i = a.indexOf("resume"); const thread = i >= 0 ? a[i + 1] : "thread-1";
const ev = (o) => console.log(JSON.stringify(o));
ev({ type: "thread.started", thread_id: thread });
ev({ type: "item.completed", item: { id: "t", type: "command_execution", command: "cat secret", aggregated_output: "TOOLSECRET" } });
ev({ type: "item.completed", item: { id: "m", type: "agent_message", text: last === "quiet" ? "NO_REPLY" : "codex: " + last } });
ev({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
`);
  chmodSync(f, 0o755);
  return f;
}
const env = (token: string, extra: Record<string, string>) => ({ ...process.env, ORCIE_URL: srv.externalUrl!, ORCIE_TOKEN: token, ORCIE_EXTERNAL_STATE: join(dir, "state"), ...extra });
const calls = () => readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; token: boolean; socket: boolean; stdin: string });

describe("orcie-external run with codex and with an adapter file", () => {
  it("codex: answers, resumes the thread per conversation, posts only the final message, and the post stays tainted (D43)", async () => {
    const s = await login();
    const c = await j(await post(s, "/api/agents/external", { name: "cx" }));
    const dm = c.agent.dmId as string;
    child = spawn(process.execPath, [TOOL, "run", "--cli", "codex"], { env: env(c.token, { ORCIE_AGENT_CMD: fakeCodex() }), stdio: "ignore" });
    await post(s, `/api/conversations/${dm}/messages`, { text: "hello there", clientMessageId: "b1" });
    await until(async () => (await msgs(s, dm)).some((m) => m.text === "codex: hello there"));
    await post(s, `/api/conversations/${dm}/messages`, { text: "again", clientMessageId: "b2" });
    await until(async () => (await msgs(s, dm)).some((m) => m.text === "codex: again"));
    const all = await msgs(s, dm);
    expect(all.some((m) => String(m.text).includes("TOOLSECRET"))).toBe(false);
    expect(all.filter((m) => m.senderId === c.agent.id).every((m) => m.tainted === true)).toBe(true);
    const cs = calls();
    expect(cs[0]!.args).not.toContain("resume");
    expect(cs[1]!.args[cs[1]!.args.indexOf("resume") + 1]).toBe("thread-1");
    expect(cs.every((x) => !x.token && x.socket)).toBe(true);
    expect(cs.every((x) => !x.args.some((a) => a.includes("hello there")))).toBe(true); // the prompt is on stdin, not in `ps`
    expect(cs[0]!.stdin).toContain("hello there");
  });
  it("an adapter file drives any CLI; a bad adapter stops the runner before it connects", async () => {
    const s = await login();
    const c = await j(await post(s, "/api/agents/external", { name: "ad" }));
    const dm = c.agent.dmId as string;
    const bad = join(dir, "bad.json"); writeFileSync(bad, JSON.stringify({ cmd: "x y", args: [], output: "text" }));
    const r = await new Promise<{ code: number; err: string }>((done) => {
      const p = spawn(process.execPath, [TOOL, "run", "--adapter", bad], { env: env(c.token, {}) }); let err = "";
      p.stderr.on("data", (d) => { err += d; }); p.on("close", (code) => done({ code: code ?? 1, err }));
    });
    expect(r.code).toBe(2); expect(r.err).toMatch(/adapter/);
    const cli = join(dir, "echo-cli.mjs");
    writeFileSync(cli, `#!/usr/bin/env node\nlet s=""; for await (const c of process.stdin) s+=c;\nconsole.log("adapter: " + s.trim().split("\\n").at(-1).replace(/^\\[[^\\]]*\\] /, ""));\n`); chmodSync(cli, 0o755);
    const good = join(dir, "good.json"); writeFileSync(good, JSON.stringify({ cmd: cli, args: [], output: "text" }));
    child = spawn(process.execPath, [TOOL, "run", "--adapter", good], { env: env(c.token, {}), stdio: "ignore" });
    await post(s, `/api/conversations/${dm}/messages`, { text: "ping", clientMessageId: "c1" });
    await until(async () => (await msgs(s, dm)).some((m) => m.text === "adapter: ping" && m.tainted === true));
  });
  it("--cli and --adapter together, or an unknown --cli, are refused", async () => {
    for (const args of [["run", "--cli", "gemini"], ["run", "--cli", "codex", "--adapter", "x.json"]]) {
      const r = await new Promise<number>((done) => { const p = spawn(process.execPath, [TOOL, ...args], { env: env("orx_" + "x".repeat(40), {}), stdio: "ignore" }); p.on("close", (c) => done(c ?? 1)); });
      expect(r, args.join(" ")).toBe(2);
    }
  });
});
