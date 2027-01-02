import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ALLOWED_TOOLS, BROWSER_HELP_MCP_NOTE, BROWSER_HELP_TOOL, CLAUDE_BUILTIN_TOOLS, CLAUDE_MCP_TOOLS, CLI_TOOLS_NOTE, claudeArgs, toolAllowed, claudeEnv, ioDetailTool, parseClaudeLine, programName, TOOL_DETAIL_MAX, toolDetail, validModel, validSession, type TurnFn, withDecide, type TurnLine } from "../src/claude.js";
import { TOOLS, VAULT_FILL_ENABLED } from "../src/tools.js";
import { createAgentService, tokenMatches } from "../src/service.js";

const TOKEN = "t".repeat(32);

describe("claude stream parsing", () => {
  it("maps init, assistant text, tool use and result lines", () => {
    expect(parseClaudeLine(JSON.stringify({ type: "system", subtype: "init", session_id: "abc-123" }))).toEqual([{ type: "session", id: "abc-123" }]);
    expect(parseClaudeLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "hi" }, { type: "tool_use", name: "Read", input: {} }] } })))
      .toEqual([{ type: "text", text: "hi" }, { type: "tool", name: "Read", summary: "", input: "{}" }]);
    expect(parseClaudeLine(JSON.stringify({ type: "result", is_error: false, session_id: "abc-123", usage: { input_tokens: 3, output_tokens: 4 } })))
      .toEqual([{ type: "session", id: "abc-123" }, { type: "usage", inputTokens: 3, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 4 }]);
    // #374: cache writes and reads are reported as their own buckets, not folded into inputTokens.
    expect(parseClaudeLine(JSON.stringify({ type: "result", usage: { input_tokens: 3, cache_creation_input_tokens: 2, cache_read_input_tokens: 10, output_tokens: 4 } })))
      .toEqual([{ type: "usage", inputTokens: 3, cacheWriteTokens: 2, cacheReadTokens: 10, outputTokens: 4 }]);
    expect(parseClaudeLine(JSON.stringify({ type: "result", is_error: true, result: "bad login" }))).toEqual([{ type: "error", message: "bad login" }]);
  });
  it("#454: reads the model that ran from init, assistant lines and the result's modelUsage; refuses an odd id", () => {
    expect(parseClaudeLine(JSON.stringify({ type: "system", subtype: "init", session_id: "abc-123", model: "claude-sonnet-4-5" }))).toEqual([{ type: "session", id: "abc-123" }, { type: "ran", model: "claude-sonnet-4-5" }]);
    expect(parseClaudeLine(JSON.stringify({ type: "assistant", message: { model: "claude-haiku-4-5", content: [{ type: "text", text: "hi" }] } }))).toEqual([{ type: "ran", model: "claude-haiku-4-5" }, { type: "text", text: "hi" }]);
    expect(parseClaudeLine(JSON.stringify({ type: "assistant", message: { model: "bad model\n<x>", content: [] } }))).toEqual([]);
    expect(parseClaudeLine(JSON.stringify({ type: "result", usage: { input_tokens: 5, output_tokens: 6 }, modelUsage: { "claude-sonnet-4-5": { inputTokens: 3, outputTokens: 4, cacheReadInputTokens: 1, cacheCreationInputTokens: 2, costUSD: 0.1 }, "bad id!": { inputTokens: 9 } } })))
      .toEqual([{ type: "usage", inputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 6 }, { type: "models", models: [{ model: "claude-sonnet-4-5", inputTokens: 3, cacheWriteTokens: 2, cacheReadTokens: 1, outputTokens: 4 }] }]);
  });
  it("ignores junk and unsafe session ids", () => {
    for (const l of ["", "not json", "[]", "null", JSON.stringify({ type: "system", subtype: "init", session_id: "--x" })]) expect(parseClaudeLine(l)).toEqual([]);
  });
});

describe("model not found (P0b)", () => {
  it("is read from the CLI's structured error field, never from text", () => {
    // Captured from claude 2.x with a model the API doesn't know (api_error_status 404, terminal_reason api_error).
    const real = '{"type": "assistant", "error": "model_not_found", "message": {"model": "<synthetic>", "role": "assistant", "content": [{"type": "text", "text": "There\'s an issue with the selected model (claude-nonexistent-model-zz9). It may not exist or you may not have access to it. Run --model to pick a different model."}]}}';
    expect(parseClaudeLine(real)).toEqual([{ type: "error", message: "the provider reports that this model doesn't exist", code: "model_not_found" }]);
    // The same words without the field, other error fields, or a failed result: an ordinary error, no code.
    const words = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "There's an issue with the selected model (x). It may not exist" }] } });
    expect(parseClaudeLine(words)).toEqual([{ type: "text", text: "There's an issue with the selected model (x). It may not exist" }]);
    for (const err of ["rate_limit", "server_error", "authentication_failed", "invalid_request"]) {
      expect(parseClaudeLine(JSON.stringify({ type: "assistant", error: err, message: { content: [] } })).some((l) => "code" in l)).toBe(false);
    }
    const failed = parseClaudeLine(JSON.stringify({ type: "result", is_error: true, result: "model not found 404" }));
    expect(failed).toEqual([{ type: "error", message: "model not found 404" }]);
  });
});

describe("claude invocation", () => {
  it("D67 vault_fill is off: in neither the tool list nor the allowlist", () => {
    expect(VAULT_FILL_ENABLED).toBe(false);
    expect(TOOLS.map((t) => t.name)).not.toContain("vault_fill");
    expect(ALLOWED_TOOLS).not.toContain("mcp__orcie__vault_fill");
    expect(TOOLS.map((t) => t.name)).toContain("vault_get");
  });
  it("runs with the fixed tool allowlist and never a bypass or acceptEdits (D29)", () => {
    expect(ALLOWED_TOOLS).toEqual(["Read", "Write", "Edit", "Glob", "Grep", "Bash", "ToolSearch",
      "mcp__orcie__remember", "mcp__orcie__recall", "mcp__orcie__read_room", "mcp__orcie__list_rooms", "mcp__orcie__send_message", "mcp__orcie__room_note",
      "mcp__orcie__remind_me", "mcp__orcie__still_working", "mcp__orcie__task_next", "mcp__orcie__task_add", "mcp__orcie__task_finish",  "mcp__orcie__self_update", "mcp__orcie__runbook_list", "mcp__orcie__runbook_read", "mcp__orcie__runbook_write", "mcp__orcie__runbook_delete", "mcp__orcie__list_reminders", "mcp__orcie__cancel_reminder",
      "mcp__orcie__promise_add", "mcp__orcie__promise_list", "mcp__orcie__promise_done", "mcp__orcie__promise_cancel",
      "mcp__orcie__ask_owner", "mcp__orcie__check_request", "mcp__orcie__use_approval", "mcp__orcie__report_status",
      "mcp__orcie__list_todo_recipients", "mcp__orcie__assign_todo", "mcp__orcie__check_todo", "mcp__orcie__withdraw_todo",
      "mcp__orcie__fetch_file", "mcp__orcie__share_file",
      "mcp__orcie__room_members", "mcp__orcie__manage_room",
      "mcp__orcie__hire_agent", "mcp__orcie__create_room", "mcp__orcie__propose_plan", "mcp__orcie__set_agent_org", "mcp__orcie__vault_list", "mcp__orcie__vault_get", "mcp__orcie__vault_request"]); // vault_fill: off (VAULT_FILL_ENABLED)
    for (const t of ALLOWED_TOOLS) expect(t).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/); // exact names, no patterns or wildcards
    const args = claudeArgs({ prompt: "p", model: "sonnet" });
    // #372: the Claude CLI gets the built-ins plus the vault tools only; every other platform tool is a shell command (orcie-tool).
    expect(args[args.indexOf("--allowedTools") + 1]).toBe([...CLAUDE_BUILTIN_TOOLS, ...CLAUDE_MCP_TOOLS].join(","));
    expect([...CLAUDE_BUILTIN_TOOLS, ...CLAUDE_MCP_TOOLS]).toEqual(ALLOWED_TOOLS.filter((t) => !t.startsWith("mcp__orcie__") || t.includes("vault_")));
    expect(args.join(" ")).not.toMatch(/bypass|skip-permissions|acceptEdits|permission-mode/i);
  });
  it("#634: with the browser on, request_browser_help is also on MCP (allowed, offered and noted), so it works after vault_get refuses Bash", () => {
    const tools = { url: "http://127.0.0.1:7000/tool", token: "t" };
    const parts = (args: string[]) => ({
      allowed: args[args.indexOf("--allowedTools") + 1]!.split(","),
      allow: JSON.parse(args[args.indexOf("--mcp-config") + 1]!).mcpServers.orcie.env.ORCIE_TOOL_ALLOW as string,
      sys: args[args.indexOf("--append-system-prompt") + 1]!,
    });
    const on = parts(claudeArgs({ prompt: "p", model: "sonnet", tools, system: "base", web: true, browser: true }));
    expect(on.allow).toBe("vault_list,vault_get,vault_request,request_browser_help");
    expect(on.allowed).toContain(BROWSER_HELP_TOOL);
    expect(on.sys).toContain(BROWSER_HELP_MCP_NOTE);
    expect(toolAllowed(BROWSER_HELP_TOOL, true, true)).toBe(true);
    for (const off of [claudeArgs({ prompt: "p", model: "sonnet", tools, system: "base", web: true }), claudeArgs({ prompt: "p", model: "sonnet", tools, system: "base", browser: true })]) {
      const p = parts(off);
      expect(p.allow).toBe("vault_list,vault_get,vault_request");
      expect(p.allowed).not.toContain(BROWSER_HELP_TOOL);
      expect(p.sys).not.toContain(BROWSER_HELP_MCP_NOTE);
    }
  });
  it("#372: with platform tools the Claude CLI gets only the vault tools on MCP and a one-line CLI note in its system prompt", () => {
    const tools = { url: "http://127.0.0.1:7000/tool", token: "t" };
    const args = claudeArgs({ prompt: "p", model: "sonnet", tools, system: "base rules" });
    const mcp = JSON.parse(args[args.indexOf("--mcp-config") + 1]!);
    expect(Object.keys(mcp.mcpServers)).toEqual(["orcie"]);
    expect(mcp.mcpServers.orcie.env.ORCIE_TOOL_ALLOW).toBe("vault_list,vault_get,vault_request");
    const sys = args[args.indexOf("--append-system-prompt") + 1]!;
    expect(sys.startsWith("base rules\n\n")).toBe(true);
    expect(sys).toContain(CLI_TOOLS_NOTE);
    for (const c of ["remember", "read_room", "send_message", "request_browser_help", "hire_agent"]) expect(CLI_TOOLS_NOTE).toContain(c);
    expect(CLI_TOOLS_NOTE).toContain("mcp__orcie__vault_get");
    const env = claudeEnv({ PATH: "/bin" }, undefined, undefined, undefined, tools);
    expect(env.ORCIE_TOOL_URL).toBe("http://127.0.0.1:7000/tool");
    expect(env.ORCIE_TURN_TOKEN).toBe("t");
    expect(claudeEnv({ PATH: "/bin" })).not.toHaveProperty("ORCIE_TURN_TOKEN");
    // A limited (held) turn gets no orcie MCP server at all; the vault stays denied.
    const held = claudeArgs({ prompt: "p", model: "openai/gpt-5", tools, limited: true });
    expect(held).not.toContain("--mcp-config");
    expect(held[held.indexOf("--allowedTools") + 1]!.split(",")).not.toContain("mcp__orcie__vault_get");
  });
  it("passes the prompt by stdin and validates model and session against flag injection", () => {
    expect(claudeArgs({ prompt: "p", model: "sonnet" })).not.toContain("p");
    expect(claudeArgs({ prompt: "p", model: "sonnet", sessionId: "s-1" }).slice(-2)).toEqual(["--resume", "s-1"]);
    const withSystem = claudeArgs({ prompt: "p", model: "sonnet", sessionId: "s-1", system: "<agent-profile>\nrole: \"W\"\n</agent-profile>" });
    expect(withSystem.slice(-4)).toEqual(["--resume", "s-1", "--append-system-prompt", "<agent-profile>\nrole: \"W\"\n</agent-profile>"]); // on resume too
    expect(() => claudeArgs({ prompt: "p", model: "sonnet", system: "x".repeat(8001) })).toThrow();
    expect(() => claudeArgs({ prompt: "p", model: "sonnet", system: "a\u0000b" })).toThrow();
    const allowed = (a: string[]) => a[a.indexOf("--allowedTools") + 1]!.split(",");
    expect(allowed(claudeArgs({ prompt: "p", model: "sonnet", web: true }))).toEqual(expect.arrayContaining(["WebSearch", "WebFetch"]));
    const off = claudeArgs({ prompt: "p", model: "sonnet" });
    expect(allowed(off)).not.toContain("WebFetch");
    expect(off[off.indexOf("--disallowedTools") + 1]).toBe("WebSearch,WebFetch,mcp__browser");
    // The browser (B2): allowed and wired to the sidecar's socket only with web and browser both on; denied otherwise.
    const br = claudeArgs({ prompt: "p", model: "sonnet", web: true, browser: true });
    expect(allowed(br)).toContain("mcp__browser__browser_navigate");
    expect(allowed(br)).not.toContain("mcp__browser"); // by name, never the whole server
    expect(allowed(br).filter((t) => t.startsWith("mcp__browser__"))).toHaveLength(22);
    expect(allowed(br)).not.toContain("mcp__browser__browser_run_code_unsafe");
    expect(br[br.indexOf("--disallowedTools") + 1]!.split(",")).toEqual(["mcp__browser__browser_run_code_unsafe", "mcp__browser__browser_file_upload", "mcp__browser__browser_drop"]);
    expect(JSON.parse(br[br.indexOf("--mcp-config") + 1]!).mcpServers.browser).toEqual({ command: process.execPath, args: ["/app/dist/browser-pipe.js"] });
    // B4: asking the owner for help is a CLI command (request_browser_help), listed in the CLI note; #634: with the browser on
    // it is an MCP tool too, the one that still works after vault_get refuses Bash.
    expect(allowed(br)).toContain("mcp__orcie__request_browser_help");
    expect(toolAllowed("mcp__orcie__request_browser_help", true, true)).toBe(true);
    expect(toolAllowed("mcp__orcie__request_browser_help", true, false)).toBe(false);
    expect(toolAllowed("mcp__orcie__request_browser_help", false, true)).toBe(false);
    for (const a of [claudeArgs({ prompt: "p", model: "sonnet", browser: true }), claudeArgs({ prompt: "p", model: "sonnet", web: true })]) {
      expect(allowed(a)).not.toContain("mcp__orcie__request_browser_help");
      expect(allowed(a).some((t) => t.startsWith("mcp__browser"))).toBe(false);
      expect(a[a.indexOf("--disallowedTools") + 1]!.split(",")).toContain("mcp__browser");
      expect(a).not.toContain("--mcp-config");
    }
    expect(toolAllowed("mcp__browser__browser_navigate", true, true)).toBe(true);
    expect(toolAllowed("mcp__browser__browser_navigate", true, false)).toBe(false);
    expect(toolAllowed("mcp__browser__browser_navigate", false, true)).toBe(false);
    expect(toolAllowed("mcp__browser__../x", true, true)).toBe(false);
    // RCE-equivalent and file-sending tools are refused by the hook too, whatever the switches say (backend on 6709669).
    for (const t of ["mcp__browser__browser_run_code_unsafe", "mcp__browser__browser_file_upload", "mcp__browser__browser_drop", "mcp__browser__browser_install"]) expect(toolAllowed(t, true, true), t).toBe(false);
    expect(parseClaudeLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__browser__browser_navigate", input: { url: "https://mail.example.com/x?token=1" } }] } })))
      .toEqual([{ type: "tool", name: "mcp__browser__browser_navigate", summary: "", host: "mail.example.com" }]);
    expect(validModel("--dangerously-skip-permissions")).toBe(false);
    expect(validModel("claude-sonnet-5-5")).toBe(true);
    expect(validSession("-x")).toBe(false);
    expect(() => claudeArgs({ prompt: "p", model: "--x" })).toThrow();
    expect(() => claudeArgs({ prompt: "p", model: "m", sessionId: "--resume" })).toThrow();
  });
  it("bounds the cached transcript with --autocompact for Anthropic's own models only", () => {
    const a = claudeArgs({ prompt: "p", model: "sonnet" });
    expect(a[a.indexOf("--autocompact") + 1]).toBe("100000");
    // A limited turn (DeepSeek/OpenRouter) keeps its own larger window and default compaction.
    expect(claudeArgs({ prompt: "p", model: "sonnet", limited: true })).not.toContain("--autocompact");
  });
  it("D46: the CLI gets no provider credential, only the tunnel's base URL and the turn's model key", () => {
    const src = { PATH: "/bin", HOME: "/data", CLAUDE_CODE_OAUTH_TOKEN: "oauth", ANTHROPIC_API_KEY: "k", AGENT_TOKEN: "a", OPENAI_API_KEY: "o" };
    expect(claudeEnv(src)).toEqual({ PATH: "/bin", HOME: "/data" });
    expect(claudeEnv(src, undefined, { root: "http://127.0.0.1:7000/model", key: "turnkey" }))
      .toEqual({ PATH: "/bin", HOME: "/data", ANTHROPIC_BASE_URL: "http://127.0.0.1:7000/model/anthropic", ANTHROPIC_API_KEY: "turnkey" });
  });
});

describe("agent service", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  afterEach(() => { server?.close(); server = undefined; });
  async function start(runner: TurnFn) {
    server = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed) }); server.listen(0, "127.0.0.1"); await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const post = (url: string, body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }) =>
    fetch(`${url}/turn`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  const echo: TurnFn = async function* (i) { yield { type: "session", id: i.sessionId ?? "new-1" }; yield { type: "text", text: `echo: ${i.prompt}` }; };

  it("answers health without a token and nothing else", async () => {
    const url = await start(echo);
    expect((await fetch(`${url}/health`)).status).toBe(200);
    expect((await fetch(`${url}/turn`, { method: "POST" })).status).toBe(401);
    expect((await post(url, {}, { Authorization: "Bearer wrong", "Content-Type": "application/json" })).status).toBe(401);
    expect((await fetch(`${url}/other`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
  });
  it("streams a turn as newline-delimited json and resumes the given session", async () => {
    const url = await start(echo);
    const r = await post(url, { prompt: "hi", model: "sonnet", sessionId: "s-9" });
    expect(r.status).toBe(200);
    const lines = (await r.text()).trim().split("\n").map((l) => JSON.parse(l) as TurnLine);
    expect(lines).toEqual([{ type: "session", id: "s-9" }, { type: "text", text: "echo: hi" }]);
  });
  it("rejects bad requests, wrong content type and a runner that throws", async () => {
    const url = await start(async function* () { throw new Error("boom"); });
    expect((await post(url, "{")).status).toBe(400);
    expect((await post(url, { prompt: "", model: "m" })).status).toBe(400);
    expect((await post(url, { prompt: "x", model: "--bad" })).status).toBe(400);
    expect((await post(url, { prompt: "x", model: "m", sessionId: "--x" })).status).toBe(400);
    expect((await post(url, { prompt: "x", model: "m" }, { Authorization: `Bearer ${TOKEN}`, "Content-Type": "text/plain" })).status).toBe(415);
    const r = await post(url, { prompt: "x", model: "m" });
    expect(JSON.parse((await r.text()).trim())).toEqual({ type: "error", message: "boom" });
  });
  it("aborts the runner when the caller goes away", async () => {
    let aborted: Promise<void>; let mark!: () => void; aborted = new Promise((r) => (mark = r));
    const url = await start(async function* (_i, signal) { yield { type: "text", text: "start" }; signal.addEventListener("abort", mark); await new Promise(() => {}); });
    const ac = new AbortController();
    const r = await fetch(`${url}/turn`, { method: "POST", signal: ac.signal, headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ prompt: "x", model: "m" }) });
    await r.body!.getReader().read(); ac.abort();
    await aborted;
  });
  it("compares tokens without prefix matching and refuses short tokens", () => {
    expect(tokenMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(tokenMatches(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(tokenMatches(undefined, TOKEN)).toBe(false);
    expect(() => createAgentService({ token: "short", runner: withDecide(echo, toolAllowed) })).toThrow();
  });
});

describe("web tool lines (agent-browser B1)", () => {
  it("send WebFetch with the host only, never the URL, and nothing for a bad URL", async () => {
    const { parseClaudeLine, hostOf } = await import("../src/claude.js");
    const line = (input: unknown) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebFetch", input }] } });
    expect(parseClaudeLine(line({ url: "https://Docs.Example.com/a/b?token=secret#x" }))).toEqual([{ type: "tool", name: "WebFetch", summary: "", host: "docs.example.com" }]);
    expect(JSON.stringify(parseClaudeLine(line({ url: "https://x.example/p?token=secret" })))).not.toContain("secret");
    expect(parseClaudeLine(line({ url: "file:///etc/passwd" }))).toEqual([{ type: "tool", name: "WebFetch", summary: "" }]);
    expect(hostOf("not a url")).toBeUndefined();
  });
});

describe("ToolSearch and how stream calls end (owner's HR report, 0.0.52)", () => {
  it("ToolSearch is on the allowlist, in --allowedTools and through the hook's check; loading doesn't unlock other tools", () => {
    expect(ALLOWED_TOOLS).toContain("ToolSearch");
    const args = claudeArgs({ prompt: "x", model: "claude-test" } as Parameters<typeof claudeArgs>[0]);
    expect(args[args.indexOf("--allowedTools") + 1]!.split(",")).toContain("ToolSearch");
    expect(toolAllowed("ToolSearch", false)).toBe(true);
    // A tool ToolSearch can load but the turn isn't allowed is still refused by the same check.
    expect(toolAllowed("mcp__browser__browser_run_code_unsafe", true, true)).toBe(false);
    expect(toolAllowed("WebFetch", false)).toBe(false);
  });

  it("a tool_use carries its id and arguments, and each tool_result ends it with its own text (D150)", () => {
    expect(parseClaudeLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_01AB", name: "ToolSearch", input: {} }] } })))
      .toEqual([{ type: "tool", name: "ToolSearch", summary: "", id: "toolu_01AB", input: "{}" }]);
    expect(parseClaudeLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_01AC", name: "Bash", input: { command: "ls -la", description: "List files" } }] } })))
      .toEqual([{ type: "tool", name: "Bash", summary: "List files", id: "toolu_01AC", input: JSON.stringify({ command: "ls -la", description: "List files" }) }]);
    const res = (content: unknown, is_error?: boolean) => parseClaudeLine(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_01AB", content, ...(is_error === undefined ? {} : { is_error }) }] } }));
    const ok = (text: string) => [{ type: "tool_end", id: "toolu_01AB", ok: true, output: text }];
    const refused = (text: string) => [{ type: "tool_end", id: "toolu_01AB", ok: false, reason: "refused", output: text }];
    const err = (text: string, first = text) => [{ type: "tool_end", id: "toolu_01AB", ok: false, reason: "error", output: text, errorSummary: first }];
    expect(res("found 1 tool")).toEqual(ok("found 1 tool"));
    expect(res("Claude requested permissions to use ToolSearch, but you haven't granted it yet.", true)).toEqual(refused("Claude requested permissions to use ToolSearch, but you haven't granted it yet."));
    expect(res([{ type: "text", text: "PreToolUse:WebFetch hook error: WebFetch is not allowed for this agent" }], true)).toEqual(refused("PreToolUse:WebFetch hook error: WebFetch is not allowed for this agent"));
    expect(res("<tool_use_error>Claude requested permissions to use WebFetch, but you haven't granted it yet.</tool_use_error>", true)).toEqual(refused("<tool_use_error>Claude requested permissions to use WebFetch, but you haven't granted it yet.</tool_use_error>"));
    // The pinned CLI's text for a tool the turn's flags disable (hook-ci, 2.1.335; unchanged on 2.1.358).
    expect(res("<tool_use_error>Error: No such tool available: WebFetch. WebFetch is disabled for this session, in subagents as well as here.</tool_use_error>", true)).toEqual(refused("<tool_use_error>Error: No such tool available: WebFetch. WebFetch is disabled for this session, in subagents as well as here.</tool_use_error>"));
    // QA: a tool whose own output says "not allowed" is an error, not a refusal; so is an unknown tool the model made up.
    for (const t of ["<tool_use_error>Error: No such tool available: Foo</tool_use_error>", "No such tool available: A. B is disabled for this session", "Operation not allowed", "bash: PreToolUse: command not found", "blocked by the hook", "x requested permissions to use y"]) expect(res(t, true), t).toEqual(err(t));
    expect(res("ENOENT: no such file", true)).toEqual(err("ENOENT: no such file"));
    // D150: only the first non-empty line is the error summary; the whole text stays the detail.
    expect(res("\n  first bad line  \nsecond line", true)).toEqual(err("\n  first bad line  \nsecond line", "first bad line"));
    // A malformed id is dropped, both ways.
    expect(parseClaudeLine(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "bad id!", content: "x", is_error: true }] } }))).toEqual([]);
    expect(parseClaudeLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "x".repeat(65), name: "Read", input: {} }] } })))
      .toEqual([{ type: "tool", name: "Read", summary: "", input: "{}" }]);
  });
});

// D61: the turn stream is never silent for long: a ping line every pingMs, from the moment the turn is accepted (also while it
// waits for a slot) until it ends.
describe("agent service: turn pings (D61)", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  afterEach(() => { server?.close(); server = undefined; });
  async function start(runner: TurnFn, more: { maxTurns?: number } = {}) {
    server = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), pingMs: 40, ...more }); server.listen(0, "127.0.0.1"); await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const post = (url: string, signal?: AbortSignal) => fetch(`${url}/turn`, { method: "POST", ...(signal ? { signal } : {}), headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ prompt: "x", model: "m" }) });

  it("sends pings through a quiet stretch, between the turn's own lines, and stops when the turn ends", async () => {
    // The turn stays quiet until the test has read 3 pings off the stream (an awaited signal, not a sleep), so a slow
    // host can delay the pings but can't make the turn end before they are sent.
    let quietOver!: () => void; const quiet = new Promise<void>((r) => (quietOver = r));
    const url = await start(async function* () { yield { type: "session", id: "s-1" }; await quiet; yield { type: "text", text: "done" }; });
    const reader = (await post(url)).body!.getReader(), dec = new TextDecoder();
    let text = "";
    for (;;) {
      const r = await reader.read(); if (r.done) break;
      text += dec.decode(r.value, { stream: true });
      if (text.split("\n").filter((l) => l === '{"type":"ping"}').length >= 3) quietOver();
    }
    const lines = text.trim().split("\n").map((l) => JSON.parse(l) as { type: string });
    const real = lines.filter((l) => l.type !== "ping");
    expect(real).toEqual([{ type: "session", id: "s-1" }, { type: "text", text: "done" }]);
    expect(lines.filter((l) => l.type === "ping").length).toBeGreaterThanOrEqual(3);
    expect(lines.every((l) => l.type !== "ping" || Object.keys(l).length === 1)).toBe(true); // exactly {"type":"ping"}
    expect(lines.at(-1)).toEqual({ type: "text", text: "done" }); // nothing after the end
  });

  it("a turn waiting for a slot gets its answer started at once, and pings while it waits", async () => {
    let free!: () => void; const gate = new Promise<void>((r) => (free = r));
    let inTurn!: () => void; const firstHasSlot = new Promise<void>((r) => (inTurn = r));
    const url = await start(async function* (i) { inTurn(); yield { type: "session", id: "s" }; if (i.prompt === "x") await gate; yield { type: "text", text: "ok" }; }, { maxTurns: 1 });
    const first = post(url);
    await firstHasSlot; // the first turn holds the only slot (awaited, not a sleep: a slow host could let the second in first)
    const second = await post(url); // the slot is taken: before D61 its headers waited for the slot
    expect(second.status).toBe(200);
    const reader = second.body!.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain('{"type":"ping"}');
    free();
    await (await first).text();
    let rest = ""; for (;;) { const r = await reader.read(); if (r.done) break; rest += new TextDecoder().decode(r.value); }
    expect(rest).toContain('"text":"ok"');
  });
});

describe("tool details for the owner's activity line", () => {
  it("picks one allow-listed field per built-in tool, and never a Bash command", () => {
    expect(toolDetail("Read", { file_path: "/data/work/repo/src/app.ts" })).toBe("/data/work/repo/src/app.ts"); // shortened on the server, after redaction
    expect(toolDetail("Edit", { file_path: "notes.md", old_string: "secret", new_string: "x" })).toBe("notes.md");
    expect(toolDetail("Bash", { command: "curl -H 'Authorization: Bearer tok_123' x", description: "Fetch the status page" })).toBe("Fetch the status page");
    expect(toolDetail("Bash", { command: "echo tok_123" })).toBe("echo"); // no description: the program only, never its arguments
    expect(toolDetail("Grep", { pattern: "TODO\n(.*)", path: "/x" })).toBe("TODO\n(.*)"); // cleaned on the server, after redaction
    expect(toolDetail("Task", { description: "Review the diff", prompt: "long private prompt" })).toBe("Review the diff");
    expect(toolDetail("WebSearch", { query: "x" })).toBe("");
    expect(toolDetail("toString", { file_path: "x" })).toBe("");
    // Sent whole up to TOOL_DETAIL_MAX, so the server's redactor sees a secret that sits past the line's width (QA).
    expect(toolDetail("Bash", { description: "y".repeat(500) })).toBe("y".repeat(500));
    expect([...toolDetail("Bash", { description: "y".repeat(5000) })].length).toBe(TOOL_DETAIL_MAX);
    expect(parseClaudeLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "rm -rf /tmp/x", description: "Clean up" } }] } })))
      .toEqual([{ type: "tool", name: "Bash", summary: "Clean up", input: JSON.stringify({ command: "rm -rf /tmp/x", description: "Clean up" }) }]);
  });

  it("a Bash call without a description shows its program name only (owner: \"Bash · done\" said nothing)", () => {
    expect(toolDetail("Bash", { command: "git push https://x:ghp_abcdefghijklmnopqrstuvwxyz0123456789@github.com/o/r" })).toBe("git");
    expect(toolDetail("Bash", { command: "  npm run -s test", description: "   " })).toBe("npm");
    expect(toolDetail("Bash", { command: "TOKEN=sk-secret DEBUG=1 node x.js" })).toBe("node");
    expect(toolDetail("Bash", { command: "./tools/e2e.sh --all" })).toBe("e2e.sh");
    expect(programName("/usr/bin/python3 -I a.py")).toBe("python3");
    for (const odd of ["", "   ", "$(cat .env)", "'quoted' x", "`id`", "a=b", "x".repeat(41), "echo\u202e"]) expect(programName(odd), odd).toBe("");
    expect(toolDetail("Bash", { description: "Run routing tests", command: "npx vitest run" })).toBe("Run routing tests");
    expect(toolDetail("Bash", { command: 7 })).toBe("");
    expect(parseClaudeLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "git status --short" } }] } })))
      .toEqual([{ type: "tool", name: "Bash", summary: "git", input: JSON.stringify({ command: "git status --short" }) }]);
  });

  it("D150: only a provider built-in's arguments and result text may travel as detail", () => {
    for (const n of ["Bash", "Read", "Write", "Edit", "Grep", "Glob", "ToolSearch"]) expect(ioDetailTool(n), n).toBe(true);
    for (const n of ["WebFetch", "WebSearch", "mcp__browser__browser_navigate", "mcp__orcie__remember", "mcp__orcie__vault_get"]) expect(ioDetailTool(n), n).toBe(false);
  });
});
