import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { claudeArgs, claudeEnv, createClaudeRunner, parseClaudeLine, toolAllowed, toolResultIds, type Runner, type TurnFn, withDecide, type HookAccess } from "../src/claude.js";
import { CODEX_ALLOWED_TOOLS, codexToolAllowed, createCodexRunner } from "../src/codex.js";
import { createAgentService } from "../src/service.js";
import { pidsToKill } from "../src/sweep.js";

const TOKEN = "t".repeat(32);

describe("D39 sweep: which processes go", () => {
  // 1 init, 7 service, 20 turn A's CLI (21 its Bash, 22 that Bash's child), 30 turn B's CLI (31 its Bash),
  // 40 a setsid sleep reparented to init, 41 a nohup sleep under it, 50 a double-forked process.
  const procs = [
    { pid: 1, ppid: 0 }, { pid: 7, ppid: 1 }, { pid: 20, ppid: 7 }, { pid: 21, ppid: 20 }, { pid: 22, ppid: 21 },
    { pid: 30, ppid: 7 }, { pid: 31, ppid: 30 }, { pid: 40, ppid: 1 }, { pid: 41, ppid: 40 }, { pid: 50, ppid: 1 },
  ];
  it("keeps init, the service and the running CLIs with their children; kills what was reparented to init", () => {
    expect(pidsToKill(procs, 7, [20])).toEqual([30, 31, 40, 41, 50]);
    expect(pidsToKill(procs, 7, [20, 30])).toEqual([40, 41, 50]);
    expect(pidsToKill(procs, 7, [])).toEqual([20, 21, 22, 30, 31, 40, 41, 50]);
  });
  it("never kills the service's own ancestors, and survives a parent loop", () => {
    expect(pidsToKill([{ pid: 1, ppid: 0 }, { pid: 3, ppid: 1 }, { pid: 7, ppid: 3 }, { pid: 9, ppid: 7 }], 7, [])).toEqual([9]);
    expect(pidsToKill([{ pid: 1, ppid: 0 }, { pid: 7, ppid: 1 }, { pid: 8, ppid: 9 }, { pid: 9, ppid: 8 }], 7, [])).toEqual([8, 9]);
  });
});

describe("D39 hook wiring in the CLI invocation", () => {
  it("runs with no settings sources, so only managed settings (the hooks) apply", () => {
    const a = claudeArgs({ prompt: "p", model: "m" });
    expect(a[a.indexOf("--setting-sources") + 1]).toBe("");
  });
  it("gives the CLI the hook's port and per-turn token, and nothing of the service's own", () => {
    const hook: HookAccess = { port: 7000, token: "h".repeat(48) };
    expect(claudeEnv({ PATH: "/bin", AGENT_TOKEN: "a", ORCIE_TURN_TOKEN: "x" }, hook)).toEqual({ PATH: "/bin", AGENT_PORT: "7000", ORCIE_HOOK_TOKEN: "h".repeat(48) });
  });
  it("reads tool_result ids from the CLI's stream", () => {
    expect(toolResultIds(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1" }, { type: "text", text: "x" }] } }))).toEqual(["toolu_1"]);
    expect(toolResultIds(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1" }] } }))).toEqual([]);
    expect(toolResultIds("not json")).toEqual([]);
  });
  it("allows ToolSearch, which the CLI needs to load deferred MCP tools, in --allowedTools and in the hook's rule (HR on 0.0.52)", () => {
    const allowed = (a: string[]) => a[a.indexOf("--allowedTools") + 1]!.split(",");
    expect(allowed(claudeArgs({ prompt: "x", model: "sonnet" }))).toContain("ToolSearch");
    expect(allowed(claudeArgs({ prompt: "x", model: "sonnet", web: true, browser: true }))).toContain("ToolSearch");
    expect(toolAllowed("ToolSearch", false)).toBe(true);
    expect(CODEX_ALLOWED_TOOLS).not.toContain("ToolSearch"); // Codex has no such tool; its list stays the platform tools and exec
  });
  it("maps a refused or failed tool_result to a fixed code, never its text; a good result gives nothing (HR on 0.0.52)", () => {
    const res = (content: unknown, is_error = true) => parseClaudeLine(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", is_error, content }] } }));
    expect(res("Claude requested permissions to use ToolSearch, but you haven't granted it yet.")).toEqual([{ type: "tool_end", ok: false, reason: "not_allowed" }]);
    expect(res([{ type: "text", text: "PreToolUse:Bash hook error: mcp__browser__browser_run_code_unsafe is not allowed for this agent" }])).toEqual([{ type: "tool_end", ok: false, reason: "not_allowed" }]);
    expect(res("Exit code 1\nsecret-looking output")).toEqual([{ type: "tool_end", ok: false, reason: "failed" }]);
    expect(res("fine", false)).toEqual([]);
  });
  it("allows the turn's tools only; web tools only when web is on", () => {
    expect(toolAllowed("Bash", false)).toBe(true);
    expect(toolAllowed("WebFetch", false)).toBe(false);
    expect(toolAllowed("WebFetch", true)).toBe(true);
    expect(toolAllowed("mcp__other__x", true)).toBe(false);
  });
});

describe("D39 hook endpoints on the agent service", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  afterEach(() => { server?.close(); server = undefined; });
  const swept: number[][] = [];

  /** A runner that hands the test its hook access and waits until released, like a CLI that is mid-turn. */
  function holdingRunner() {
    let hook!: HookAccess; let release!: () => void;
    const ready = new Promise<void>((r) => { (holdingRunner as any).r = r; });
    const runner: TurnFn = async function* (i) {
      hook = i.hook!; hook.onPid?.(4242);
      (holdingRunner as any).r();
      await new Promise<void>((r) => (release = r));
      yield { type: "text", text: "done" };
    };
    return { runner, ready, hook: () => hook, release: () => release() };
  }
  async function start(runner: TurnFn, decide?: (tool: string, web: boolean, browser: boolean) => boolean) {
    server = createAgentService({ token: TOKEN, runner: withDecide(runner, decide ?? toolAllowed), port: 1, sweep: (keep) => swept.push(keep) });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const turn = (url: string, body: object) => fetch(`${url}/turn`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const hookCall = (url: string, path: string, token: string, body: object) => fetch(`${url}${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });

  it("decides with the turn's hook token only, by the turn's allowlist, and sweeps at the end of the turn", async () => {
    const h = holdingRunner();
    const url = await start(h.runner);
    const t = turn(url, { prompt: "x", model: "m" });
    await h.ready;
    const tok = h.hook().token;
    expect(tok).toMatch(/^[0-9a-f]{48}$/);
    expect(await (await hookCall(url, "/decide", tok, { tool: "Bash", input: {}, id: "toolu_1" })).json()).toEqual({ allow: true });
    expect(await (await hookCall(url, "/decide", tok, { tool: "WebFetch", input: {} })).json()).toMatchObject({ allow: false });
    expect((await hookCall(url, "/decide", TOKEN, { tool: "Bash" })).status).toBe(401); // the agent token is not a hook token
    expect((await hookCall(url, "/decide", "nope", { tool: "Bash" })).status).toBe(401);
    expect((await hookCall(url, "/posttool", tok, { id: "toolu_1" })).status).toBe(200);
    expect((await hookCall(url, "/tool", tok, { name: "remember" })).status).toBe(401); // the hook token runs no tools
    h.release();
    expect((await (await t).text()).trim()).toBe(JSON.stringify({ type: "text", text: "done" }));
    expect(swept.at(-1)).toEqual([]); // that turn's CLI is no longer spared
    expect((await hookCall(url, "/decide", tok, { tool: "Bash" })).status).toBe(401); // the token dies with the turn
  });
  it("the tool rule comes only from the runner (lead on 9f58cc3): each runner carries its own, and the service has no default", () => {
    expect(createClaudeRunner().decide).toBe(toolAllowed);
    expect(createCodexRunner({ codexHome: "/nowhere" }).decide).toBe(codexToolAllowed);
    expect(createCodexRunner({ codexHome: "/nowhere" }).decide("Bash", true, true)).toBe(false); // Codex's own shell, under any setting
    const bare = (async function* () { /* no rule */ }) as unknown as Runner;
    expect(() => createAgentService({ token: TOKEN, runner: bare })).toThrow(/no tool rule/);
    // @ts-expect-error: there is no separate decide option to pair a runner with another list
    createAgentService({ token: TOKEN, runner: createCodexRunner({ codexHome: "/nowhere" }), decide: toolAllowed }).close();
  });
  it("after ToolSearch, the hook still refuses a tool outside the list: loading a definition grants nothing (QA on the HR fix)", async () => {
    const h = holdingRunner();
    const url = await start(h.runner);
    const t = turn(url, { prompt: "x", model: "m", web: true, browser: true });
    await h.ready;
    const decide = async (tool: string) => ((await (await hookCall(url, "/decide", h.hook().token, { tool, input: { query: "select:mcp__browser__browser_run_code_unsafe" } })).json()) as { allow: boolean }).allow;
    expect(await decide("ToolSearch")).toBe(true);
    for (const no of ["mcp__browser__browser_run_code_unsafe", "mcp__browser__browser_file_upload", "mcp__browser__browser_drop", "mcp__other__anything"]) expect(await decide(no), no).toBe(false);
    expect(await decide("mcp__browser__browser_navigate")).toBe(true); // the browser's listed tools still work with web and browser on
    h.release(); await (await t).text();
  });
  it("a Claude agent is never allowed the Codex exec tool", async () => {
    const h = holdingRunner();
    const url = await start(h.runner);
    const t = turn(url, { prompt: "x", model: "m", web: true, browser: true });
    await h.ready;
    expect(await (await hookCall(url, "/decide", h.hook().token, { tool: "mcp__orcie__exec" })).json()).toMatchObject({ allow: false });
    h.release(); await (await t).text();
  });
  it("a Codex agent (decide = codexToolAllowed): exec and the platform tools; not Bash (Codex's own shell), apply_patch, web or browser tools", async () => {
    const h = holdingRunner();
    const url = await start(h.runner, createCodexRunner({ codexHome: "/nowhere" }).decide); // the rule comes from the Codex runner itself
    const t = turn(url, { prompt: "x", model: "gpt-5.5", web: true, browser: true });
    await h.ready;
    const tok = h.hook().token;
    const decide = async (tool: string) => ((await (await hookCall(url, "/decide", tok, { tool, input: {} })).json()) as { allow: boolean }).allow;
    for (const ok of ["mcp__orcie__exec", "mcp__orcie__remember", "mcp__orcie__send_message", "mcp__orcie__hire_agent"]) expect(await decide(ok), ok).toBe(true);
    for (const no of ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "apply_patch", "exec_command", "write_stdin", "WebSearch", "WebFetch", "web_search",
      "mcp__browser__browser_navigate", "mcp__orcie__request_browser_help", "mcp__orcie__exec2", "mcp__other__exec", "update_plan", "request_user_input"]) expect(await decide(no), no).toBe(false);
    h.release(); await (await t).text();
  });
});
