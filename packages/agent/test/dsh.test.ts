import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DSH_BUILTIN_TOOLS, DSH_COMPACT_RETAIN_RATIO, DSH_COMPACT_THRESHOLD_RATIO, DSH_MAX_TOKENS, createDshRunner, dshBashOutcome, dshBashSummary,
  dshEnv, dshHooksConfig, dshOrcieTools, dshPatch, dshToolAllowed, dshToolDetail, parseDshEvent,
} from "../src/dsh.js";
import type { RunInput, TurnLine } from "../src/claude.js";

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), "dsh-test-")); made.push(d); return d; };

const fake = [
  "import { createInterface } from 'node:readline';",
  "import { appendFileSync, copyFileSync } from 'node:fs';",
  "import { join } from 'node:path';",
  "const mode = (process.argv.find((a) => a.startsWith('--fake-mode=')) ?? '--fake-mode=normal').slice('--fake-mode='.length);",
  "const cwd = process.cwd();",
  "const log = (o) => appendFileSync(join(cwd, 'fake-log.jsonl'), JSON.stringify(o) + '\\n');",
  "const argv = process.argv.slice(2); const pi = argv.indexOf('--patch');",
  "if (pi >= 0) copyFileSync(argv[pi + 1], join(cwd, 'patch-seen.json'));",
  "const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');",
  "createInterface({ input: process.stdin }).on('line', (line) => {",
  "  const m = JSON.parse(line); if (!m.method) return;",
  "  log({ method: m.method, params: m.params ?? null });",
  "  if (m.method === 'initialize') { if (mode === 'noinit') return; send({ jsonrpc: '2.0', id: m.id, result: { serverInfo: { name: 'fake-dsh', version: '0' } } }); return; }",
  "  if (m.method === 'session/resume') {",
  "    if (mode === 'resume-fail' || String(m.params.sessionId).includes('dead')) send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'no such session' } });",
  "    else send({ jsonrpc: '2.0', id: m.id, result: {} });",
  "    return;",
  "  }",
  "  if (m.method === 'session/prompt') {",
  "    const sessionId = m.params.sessionId;",
  "    send({ jsonrpc: '2.0', id: m.id, result: { messageId: 'msg-1' } });",
  "    if (mode === 'hang') return;",
  "    const ev = (type, data) => send({ jsonrpc: '2.0', method: 'session.event', params: { sessionId, event: { type, data } } });",
  "    ev('assistant/message', { message: { content: [{ type: 'text', text: 'hello from fake' }] }, usage: { inputTokens: 5, outputTokens: 2 } });",
  "    if (mode === 'tool') {",
  "      ev('tool/call', { name: 'read', arguments: '{\"file_path\":\"a.ts\"}', callId: 'call_1' });",
  "      ev('tool/result', { message: { toolCallId: 'call_1', isError: false, content: [{ type: 'text', text: 'file body\\n[exit code: 1]' }] } });",
  "    }",
  "    if (mode === 'bash') {",
  "      ev('tool/call', { name: 'bash', arguments: '{\"command\":\"cd /x && false\",\"description\":\"Run a failing check\"}', callId: 'call_b' });",
  "      ev('tool/result', { message: { toolCallId: 'call_b', isError: false, content: [{ type: 'text', text: 'boom\\n[exit code: 2]' }] } });",
  "    }",
  "    if (mode === 'error') ev('turn/end', { reason: { kind: 'error', error: { message: 'boom from fake' } } });",
  "    else ev('turn/end', { reason: { kind: 'completed' } });",
  "    return;",
  "  }",
  "  if (m.method === 'session/wait') { if (mode !== 'hang') send({ jsonrpc: '2.0', id: m.id, result: {} }); return; }",
  "  if (m.method === 'shutdown') { send({ jsonrpc: '2.0', id: m.id, result: {} }); setTimeout(() => process.exit(0), 5); return; }",
  "});",
].join("\n");

/** A fake dsh executable: process.execPath with the script; its mode reaches it on argv (dshEnv drops ambient env). */
function fakeDsh(mode = "normal", extra: Partial<RunInput> = {}) {
  const cwd = dir();
  const script = join(cwd, "fake-dsh.mjs");
  writeFileSync(script, fake);
  const runner = createDshRunner({ bin: process.execPath, binArgs: [script, `--fake-mode=${mode}`], cwd, dshHome: join(cwd, "home") });
  const run = async (input: Partial<RunInput> = {}, signal = new AbortController().signal) => {
    const lines: TurnLine[] = [];
    for await (const l of runner({
      prompt: "hi", model: "deepseek-flash", system: "<agent-profile>\nrole: tester\n</agent-profile>",
      modelAccess: { root: "http://127.0.0.1:9/model", key: "k".repeat(24) }, limited: true, ...input, ...extra,
    }, signal)) lines.push(l);
    const log = readFileSync(join(cwd, "fake-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> });
    return { lines, log, patch: JSON.parse(readFileSync(join(cwd, "patch-seen.json"), "utf8")) as unknown[] };
  };
  return { cwd, run };
}

const byType = (l: TurnLine[], type: string) => l.filter((x) => x.type === type) as unknown as Array<Record<string, unknown>>;

describe("#454 dsh ran model", () => {
  it("emits the model an assistant message names, before its text", () => {
    const ev = { type: "assistant/message", data: { message: { model: "deepseek-v4-pro", content: [{ type: "text", text: "hi" }] } } };
    expect(parseDshEvent(ev)).toEqual([{ type: "ran", model: "deepseek-v4-pro" }, { type: "text", text: "hi" }]);
    expect(parseDshEvent({ type: "assistant/message", data: { message: { model: "<synthetic>", content: [{ type: "text", text: "hi" }] } } })).toEqual([{ type: "text", text: "hi" }]);
  });
});

describe("D150 dsh session event mapping", () => {
  it("maps assistant text and usage, and a reasoning block as a thinking line", () => {
    const event = { type: "assistant/message", data: {
      message: { role: "assistant", content: [{ type: "reasoning", text: "thinking" }, { type: "text", text: "answer" }, { type: "text", text: "" }] },
      usage: { inputTokens: 5, outputTokens: 2, cacheReadTokens: 3 },
    } };
    expect(parseDshEvent(event)).toEqual([{ type: "thinking", text: "thinking" }, { type: "text", text: "answer" }, { type: "usage", inputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 3, outputTokens: 2 }]);
  });

  it("maps a tool call (parsed arguments, safe id) and its result", () => {
    expect(parseDshEvent({ type: "tool/call", data: { name: "read", arguments: JSON.stringify({ file_path: "src/a.ts" }), callId: "call_1" } }))
      .toEqual([{ type: "tool", name: "read", summary: "src/a.ts", id: "call_1", input: JSON.stringify({ file_path: "src/a.ts" }) }]);
    expect(parseDshEvent({ type: "tool/call", data: { name: "bash", arguments: JSON.stringify({ command: "npm test -- foo" }), callId: "call_2" } }))
      .toEqual([{ type: "tool", name: "bash", summary: "npm", id: "call_2", input: JSON.stringify({ command: "npm test -- foo" }) }]);
    expect(parseDshEvent({ type: "tool/result", data: { message: { toolCallId: "call_1", isError: false } } }))
      .toEqual([{ type: "tool_end", id: "call_1", ok: true }]);
    expect(parseDshEvent({ type: "tool/result", data: { message: { toolCallId: "call_1", isError: false, content: [{ type: "text", text: "file body" }, { type: "image" }] } } }))
      .toEqual([{ type: "tool_end", id: "call_1", ok: true, output: "file body" }]);
    expect(parseDshEvent({ type: "tool/result", data: { message: { toolCallId: "call_1", isError: true }, error: { name: "HookError", code: "HOOK_DENIED" } } }))
      .toEqual([{ type: "tool_end", id: "call_1", ok: false, reason: "refused", output: "HookError: HOOK_DENIED" }]);
    expect(parseDshEvent({ type: "tool/result", data: { message: { toolCallId: "call_1", isError: true } } }))
      .toEqual([{ type: "tool_end", id: "call_1", ok: false, reason: "error" }]);
    // D150: a failure's first result line is its errorSummary (never for a refusal, whose row says "refused").
    expect(parseDshEvent({ type: "tool/result", data: { message: { toolCallId: "call_1", isError: true, content: [{ type: "text", text: "\n no such file \nmore" }] } } }))
      .toEqual([{ type: "tool_end", id: "call_1", ok: false, reason: "error", output: "\n no such file \nmore", errorSummary: "no such file" }]);
    expect(parseDshEvent({ type: "tool/result", data: { message: { isError: false } } })).toEqual([]);
    expect(parseDshEvent({ type: "tool/call", data: { name: "--bad name", arguments: "{}", callId: "x" } })).toEqual([]);
  });

  it("reports a failed turn as an error line, and ignores normal endings and junk", () => {
    expect(parseDshEvent({ type: "turn/end", data: { reason: { kind: "error", error: { message: "bad key" } } } }))
      .toEqual([{ type: "error", message: "bad key" }]);
    expect(parseDshEvent({ type: "turn/end", data: { reason: { kind: "completed" } } })).toEqual([]);
    expect(parseDshEvent({ type: "turn/end", data: { reason: { kind: "interrupted" } } }))
      .toEqual([{ type: "error", message: "the turn was interrupted" }]);
    for (const junk of [null, "", 42, {}, { type: "assistant/message" }, { type: "x", data: {} }]) expect(parseDshEvent(junk)).toEqual([]);
  });

  it("never emits a tool from the assistant message's own tool-call blocks (tool/call is the one report)", () => {
    const event = { type: "assistant/message", data: { message: { content: [{ type: "tool-call", id: "c1", name: "read", arguments: "{}" }] } } };
    expect(parseDshEvent(event)).toEqual([]);
  });
});

describe("D150 dsh roster, patch and environment", () => {
  it("allows exactly the dsh built-ins plus the limited Orcie tool set; vault only in relaxed mode", () => {
    for (const n of DSH_BUILTIN_TOOLS) expect(dshToolAllowed(n, false, false, false, true)).toBe(true);
    expect(dshToolAllowed("mcp__orcie__remember", false, false, false, true)).toBe(true);
    expect(dshToolAllowed("mcp__orcie__vault_get", false, false, false, true)).toBe(false);
    expect(dshToolAllowed("mcp__orcie__vault_get", false, false, true, true)).toBe(true);
    expect(dshToolAllowed("WebFetch", true, false, false, true)).toBe(false);
    // Browser: the safe list only, and only with web+browser on a non-held (relaxed) turn; the denied three stay denied.
    expect(dshToolAllowed("mcp__browser__browser_navigate", true, true, true, true)).toBe(true);
    expect(dshToolAllowed("mcp__browser__browser_navigate", true, true, false, true)).toBe(false);
    expect(dshToolAllowed("mcp__browser__browser_run_code_unsafe", true, true, true, true)).toBe(false);
    expect(dshToolAllowed("mcp__orcie__request_browser_help", true, true, true, true)).toBe(true);
    expect(dshToolAllowed("mcp__orcie__request_browser_help", true, false, true, true)).toBe(false);
    expect(dshOrcieTools(true, false)).toContain("mcp__orcie__remember");
    expect(dshOrcieTools(true, false)).not.toContain("mcp__orcie__vault_get");
    expect(dshOrcieTools(true, true)).toContain("mcp__orcie__vault_get");
    expect(dshOrcieTools(true, false).some((n) => !n.startsWith("mcp__orcie__"))).toBe(false);
    expect(dshOrcieTools(true, true, true)).toContain("mcp__orcie__request_browser_help");
    expect(dshToolDetail("read", { file_path: "a/b/c" })).toBe("a/b/c");
    expect(dshToolDetail("apply_patch", { input: "*** Begin Patch" })).toBe("");
    expect(dshToolDetail("apply_patch", { input: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: src/b.ts\n+1\n*** Delete File: src/old.ts\n*** End Patch" })).toBe("src/a.ts, src/b.ts, src/old.ts");
    expect(dshToolDetail("apply_patch", { input: "*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/z.ts\n@@\n*** End Patch" })).toBe("src/a.ts → src/z.ts");
    expect(dshToolDetail("read", null)).toBe("");
    // dsh's own bash row model: the model's description first (it is an argument of dsh's bash tool, so no extra tokens), else
    // the programs the command runs.
    expect(dshToolDetail("bash", { command: "cd /x && false", description: "Run a failing check" })).toBe("Run a failing check");
    expect(dshToolDetail("bash", { command: "cd /x && false", description: "  " })).toBe("false");
  });

  it("reads a bash result's exit markers into ok: false with the code or signal; other tools' text is never read", () => {
    const end = (output: string) => ({ type: "tool_end" as const, id: "c", ok: true, output });
    expect(dshBashOutcome(end("boom\n[exit code: 2]"))).toEqual({ type: "tool_end", id: "c", ok: false, reason: "error", output: "boom\n[exit code: 2]", exitCode: 2 });
    expect(dshBashOutcome(end("stopped\n[killed by signal: SIGKILL]"))).toMatchObject({ ok: false, reason: "error", signal: "SIGKILL" });
    expect(dshBashOutcome(end("ok output"))).toEqual(end("ok output"));
    expect(dshBashOutcome(end("x\n[exit code: 0]"))).toEqual(end("x\n[exit code: 0]"));
    expect(dshBashOutcome(end("[exit code: 1]\ntrailing"))).toEqual(end("[exit code: 1]\ntrailing"));
    expect(dshBashOutcome({ type: "tool_end", id: "c", ok: false, reason: "error", output: "x\n[exit code: 1]" })).toMatchObject({ ok: false, reason: "error" });
  });

  it("a bash summary names the real programs, not the leading cd of a compound command", () => {
    expect(dshBashSummary("cd /data/fe3-wt && grep -rn role apps/web | head -30")).toBe("grep · head");
    expect(dshBashSummary("cd /data/fe3-wt && grep -rn x .; echo ---; grep -rln y . | head -20")).toBe("grep · echo · head");
    expect(dshBashSummary("npm test -- foo")).toBe("npm");
    expect(dshBashSummary("cd /data/fe3-wt")).toBe("cd");
    expect(dshBashSummary("export FOO=1; node probe.mjs")).toBe("export · node");
    expect(dshToolDetail("bash", { command: "cd /data/fe3-wt && timeout 90 node /data/tmp/probe-focus.mjs" })).toBe("timeout");
    expect(dshBashSummary("")).toBe("");
  });

  it("normal patch: file/search tools on, Orcie MCP filtered by the turn, hooks only with a hook, two rows off", () => {
    const tools = { url: "http://127.0.0.1:1/tool", token: "t".repeat(24) };
    const p = dshPatch({ prompt: "p", model: "deepseek-flash", system: undefined, limited: true, tools, hook: { port: 1, token: "h".repeat(24) }, restricted: undefined, modelAccess: undefined, sessionId: undefined, web: undefined, browser: undefined, images: undefined, relaxed: undefined }, { hooksPath: "/tmp/h.json" }) as Array<Record<string, unknown>>;
    const s = JSON.stringify(p);
    expect(p).toContainEqual({ id: "tool-fs", config: { read: true, readImage: true, write: true, edit: true, applyPatch: true } });
    expect(p).toContainEqual({ id: "plugin-package-inventory-deepseek", disabled: true });
    expect(p).toContainEqual({ id: "mcp-resources", disabled: true });
    // deepseek-flash's 1M context: compact from ~262k instead of the shipped ~839k (0.8); keep the newest 8% verbatim.
    expect(p).toContainEqual({ id: "compaction-basic", config: { thresholdRatio: DSH_COMPACT_THRESHOLD_RATIO, retainRatio: DSH_COMPACT_RETAIN_RATIO } });
    expect(DSH_COMPACT_THRESHOLD_RATIO).toBe(0.25);
    expect(s).toContain("@deepseek-ai/dsh-tool-fs-search");
    expect(s).toContain("@deepseek-ai/dsh-mcp-client");
    expect(s).toContain("@deepseek-ai/dsh-hooks-claude-code");
    expect(s).toContain("@deepseek-ai/dsh-bash-local");
    expect(s).not.toContain("vault_get");
    expect(s).toContain('"ORCIE_TOOL_URL":"http://127.0.0.1:1/tool"');
    expect(s).toContain('"ORCIE_TURN_TOKEN"');
    const inserts = (p.find((row) => Array.isArray(row["insert"])) as { insert: Array<{ id?: string; config?: { env?: { ORCIE_TOOL_ALLOW?: string } } }> }).insert;
    const mcp = inserts.find((row) => row.id === "mcp-orcie")!;
    expect(mcp.config!.env!.ORCIE_TOOL_ALLOW!.split(",")).toEqual(dshOrcieTools(true, false).map((n) => n.slice("mcp__orcie__".length)));
    // No hook: no hooks bridge and no shell it needs.
    const p2 = JSON.stringify(dshPatch({ prompt: "p", model: "deepseek-flash", limited: true, tools } as RunInput));
    expect(p2).not.toContain("dsh-hooks-claude-code");
    expect(p2).not.toContain("dsh-bash-local");
    // No tools: no MCP client either.
    expect(JSON.stringify(dshPatch({ prompt: "p", model: "deepseek-flash" } as RunInput))).not.toContain("dsh-mcp-client");
  });

  it("relaxed browser: the browser MCP server is attached (stdio pipe) and request_browser_help joins the Orcie allow list", () => {
    const tools = { url: "http://127.0.0.1:1/tool", token: "t".repeat(24) };
    const relaxed = dshPatch({ prompt: "p", model: "deepseek-flash", limited: true, relaxed: true, web: true, browser: true, tools } as RunInput);
    const rs = JSON.stringify(relaxed);
    expect(rs).toContain('"serverName":"browser"');
    expect(rs).toContain('"mcp-browser"');
    expect(rs).toContain("browser-pipe.js");
    expect(rs).toContain("request_browser_help");
    // A limited (not relaxed) turn never gets the browser attachment even if flags reach the runner.
    const limited = JSON.stringify(dshPatch({ prompt: "p", model: "deepseek-flash", limited: true, web: true, browser: true, tools } as RunInput));
    expect(limited).not.toContain('"serverName":"browser"');
    expect(limited).not.toContain("request_browser_help");
  });

  it("restricted patch: no tool at all — file tools off, shell tools off, no MCP, no hooks", () => {
    const p = dshPatch({ prompt: "p", model: "deepseek-flash", restricted: true, tools: { url: "http://x/tool", token: "t".repeat(24) }, hook: { port: 1, token: "h".repeat(24) } } as RunInput, { hooksPath: "/tmp/h.json" });
    const s = JSON.stringify(p);
    expect(p).toContainEqual({ id: "tool-fs", config: { read: false, readImage: false, write: false, edit: false, applyPatch: false } });
    expect(p).toContainEqual({ id: "persistent-bash", disabled: true });
    expect(p).toContainEqual({ id: "persistent-pwsh", disabled: true });
    expect(s).not.toContain("dsh-mcp-client");
    expect(s).not.toContain("dsh-hooks-claude-code");
    expect(s).not.toContain("dsh-tool-fs-search");
    expect(s).not.toContain("dsh-bash-local");
    expect(s).not.toContain("tool-fs-search");
  });

  it("the hooks file is the same pretool/posttool pair and carries the turn's hook port and token", () => {
    const h = dshHooksConfig({ nodeBin: "/usr/local/bin/node", pretoolPath: "/app/dist/pretool-hook.js", posttoolPath: "/app/dist/posttool-hook.js", hook: { port: 7000, token: "ab".repeat(24) } });
    const s = JSON.stringify(h);
    expect(s).toContain("PreToolUse");
    expect(s).toContain("PostToolUse");
    expect(s).toContain("pretool-hook.js");
    expect(s).toContain("posttool-hook.js");
    expect(s).toContain("AGENT_PORT='7000'");
    expect(s).toContain("ORCIE_HOOK_TOKEN='abab");
    expect(s).toContain("-u NODE_OPTIONS");
    expect(s).toContain("|| exit 2");
    expect(JSON.stringify(dshHooksConfig({ nodeBin: "n", pretoolPath: "a", posttoolPath: "b" }))).not.toContain("AGENT_PORT");
  });

  it("env: the tunnel's model key, the DSH home, system text; no ambient secret or credential survives", () => {
    const env = dshEnv({ PATH: "/usr/bin", HOME: "/data", OPENAI_API_KEY: "sk-should-not-copy", ANTHROPIC_API_KEY: "nope" }, "/data/.dsh",
      { hook: { port: 7000, token: "h".repeat(24) }, modelAccess: { root: "http://127.0.0.1:7000/model", key: "k".repeat(24) }, system: "S" });
    expect(env["DSH_HOME"]).toBe("/data/.dsh");
    expect(env["DSH_SYSTEM_PROMPT"]).toBe("S");
    expect(env["DEEPSEEK_BASE_URL"]).toBe("http://127.0.0.1:7000/model/anthropic");
    expect(env["DEEPSEEK_API_KEY"]).toBe("k".repeat(24));
    expect(env["AGENT_PORT"]).toBe("7000");
    expect(env["ORCIE_HOOK_TOKEN"]).toBe("h".repeat(24));
    expect(env["ORCIE_HOOK_TICKET"]).toBe("h".repeat(24)); // scrub-safe alias for the git credential helper (DSH subprocess scrub)
    expect(env["DSH_TELEMETRY_DISABLED"]).toBe("1");
    // The image's /tmp tmpfs is noexec, so dsh's native-binding cache (a copy dlopened from tmpdir) must be off.
    expect(env["NARB_DISABLE_NATIVE_CACHE"]).toBe("1");
    expect(env["OPENAI_API_KEY"]).toBeUndefined();
    expect(env["ANTHROPIC_API_KEY"]).toBeUndefined();
  });
});

describe("D150 the dsh runner over the SDK stdio protocol (fake dsh)", () => {
  it("a turn: session line, text, usage; and the patch it was started with", async () => {
    const f = fakeDsh("normal");
    const { lines, log, patch } = await f.run();
    const sess = byType(lines, "session");
    expect(sess).toHaveLength(1);
    expect(String(sess[0]!["id"])).toMatch(/^session-[a-f0-9]{32}$/);
    expect(lines).toContainEqual({ type: "text", text: "hello from fake" });
    expect(lines).toContainEqual({ type: "usage", inputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 2 });
    expect(log.map((l) => l.method)).toEqual(["initialize", "session/prompt", "session/wait", "shutdown"]);
    expect(log[0]!.params).toMatchObject({ provider: "deepseek-official", model: "deepseek-flash", maxTokens: DSH_MAX_TOKENS });
    expect(log[1]!.params["sessionId"]).toBe(sess[0]!["id"]);
    expect(Array.isArray(patch)).toBe(true);
  });

  it("a session ref resumes; a refused resume starts a fresh id and says so", async () => {
    const f = fakeDsh("normal");
    const first = await f.run();
    const sid = String(byType(first.lines, "session")[0]!["id"]);
    const second = await f.run({ sessionId: sid });
    expect(first.log.map((l) => l.method)).not.toContain("session/resume");
    expect(second.log.map((l) => l.method)).toContain("session/resume");
    expect(byType(second.lines, "session")[0]!["id"]).toBe(sid);

    // mutate the log for a clean read: same cwd, new fake run writes again; read only the new requests from the point after.
    const start = second.log.length;
    const bad = await f.run({ sessionId: "session-0000000000000000000000000000dead" });
    expect(bad.log.slice(start).map((l) => l.method)).toContain("session/resume");
    expect(byType(bad.lines, "session")[0]!["id"]).not.toBe("session-0000000000000000000000000000dead");
  });

  it("carries a tool call and its result", async () => {
    const f = fakeDsh("tool");
    const { lines } = await f.run();
    expect(lines).toContainEqual({ type: "tool", name: "read", summary: "a.ts", id: "call_1", input: '{"file_path":"a.ts"}' });
    // A read whose file text happens to end in an exit marker stays ok: only bash results are read for markers.
    expect(lines).toContainEqual({ type: "tool_end", id: "call_1", ok: true, output: "file body\n[exit code: 1]" });
  });

  it("a bash call that exited non-zero ends failed with its exit code and output; a read ending in the same text stays ok", async () => {
    const bash = await fakeDsh("bash").run();
    expect(bash.lines).toContainEqual({ type: "tool", name: "bash", summary: "Run a failing check", id: "call_b", input: '{"command":"cd /x && false","description":"Run a failing check"}' });
    expect(bash.lines).toContainEqual({ type: "tool_end", id: "call_b", ok: false, reason: "error", exitCode: 2, output: "boom\n[exit code: 2]" });
  });

  it("a failed turn is an error line, not a throw", async () => {
    const f = fakeDsh("error");
    const { lines } = await f.run();
    expect(lines).toContainEqual({ type: "error", message: "boom from fake" });
  });

  it("a stop aborts the turn: the iterator ends without an error line", async () => {
    const cwd = dir();
    const script = join(cwd, "fake-dsh.mjs"); writeFileSync(script, fake);
    const ac = new AbortController();
    const got: TurnLine[] = [];
    const runner = createDshRunner({ bin: process.execPath, binArgs: [script, "--fake-mode=hang"], cwd, dshHome: join(cwd, "home") });
    const running = (async () => { for await (const l of runner({ prompt: "hi", model: "deepseek-flash", modelAccess: { root: "http://127.0.0.1:9/model", key: "k".repeat(24) }, limited: true }, ac.signal)) got.push(l); })();
    for (let i = 0; i < 100 && got.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(got.some((l) => l.type === "session")).toBe(true);
    ac.abort();
    await running;
    expect(got.some((l) => l.type === "error")).toBe(false);
  }, 20_000);

  it("no initialize answer is an error line before any session", async () => {
    const cwd = dir();
    const script = join(cwd, "fake-dsh.mjs"); writeFileSync(script, fake);
    const runner = createDshRunner({ bin: process.execPath, binArgs: [script, "--fake-mode=noinit"], cwd, dshHome: join(cwd, "home"), initTimeoutMs: 150 });
    const lines: TurnLine[] = [];
    for await (const l of runner({ prompt: "hi", model: "deepseek-flash", modelAccess: { root: "http://127.0.0.1:9/model", key: "k".repeat(24) }, limited: true }, new AbortController().signal)) lines.push(l);
    expect(lines.some((l) => l.type === "error" && l.message.includes("could not start"))).toBe(true);
    expect(lines.some((l) => l.type === "session")).toBe(false);
  }, 20_000);
});
