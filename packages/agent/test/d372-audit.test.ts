// #372 audit: the issue's acceptance criteria (Token efficiency 1: platform tools as CLI commands for Claude agents), one test
// per Done-when bullet, against the CLI, the Claude runner's args and env, the other runners and the agent image. A met
// criterion is a plain `it`; a gap is `it.fails` with the reason above it. The server side is test/tools/d372-audit.test.ts.
// Author: [automapal-orcie-frontend]
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCall, CLI_TOOLS, main, usageFor } from "../src/cli.js";
import { CLAUDE_MCP_TOOLS, CLI_TOOLS_NOTE, claudeArgs, claudeEnv, VAULT_TOOL_NAMES, type RunInput } from "../src/claude.js";
import { CODEX_ALLOWED_TOOLS } from "../src/codex.js";
import { GEMINI_ALLOWED_TOOLS } from "../src/gemini.js";
import { TOOLS } from "../src/tools.js";

const ROOT = join(__dirname, "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const tools = { url: "http://127.0.0.1:7000/tool", token: "canary-turn-token" };
const base: RunInput = { prompt: "go", model: "claude-opus-5-5", system: "You are an agent.", tools };
const flag = (args: string[], f: string) => { const i = args.indexOf(f); return i < 0 ? undefined : args[i + 1]; };
const allowed = (args: string[]) => (flag(args, "--allowedTools") ?? "").split(",").filter(Boolean);
const mcp = (args: string[]) => JSON.parse(flag(args, "--mcp-config") ?? '{"mcpServers":{}}') as { mcpServers: Record<string, { env?: Record<string, string> }> };
/** The command names the agent image links to orcie-tool (the Dockerfile's `for t in ...; do ln -s orcie-tool` loop). */
const imageLinks = () => (/for t in ([a-z_ ]+); do ln -s orcie-tool/.exec(read("packages/agent/Dockerfile"))?.[1] ?? "").trim().split(/\s+/).filter(Boolean);

/** Runs the CLI's main() against a stand-in agent service /tool that answers `body`. */
async function run(argv: string[], body: { ok: boolean; result?: unknown; error?: string } = { ok: true, result: "saved" }) {
  const seen: Array<{ auth: string | undefined; body: unknown }> = [];
  const svc = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { seen.push({ auth: req.headers.authorization, body: JSON.parse(b) }); res.end(JSON.stringify(body)); }); });
  svc.listen(0, "127.0.0.1"); await once(svc, "listening");
  let out = "", err = "";
  try {
    const code = await main(argv, { ORCIE_TOOL_URL: `http://127.0.0.1:${(svc.address() as AddressInfo).port}/tool`, ORCIE_TURN_TOKEN: "canary-turn-token" }, { out: (s) => (out += s), err: (s) => (err += s) });
    return { code, out, err, seen };
  } finally { svc.close(); }
}

describe("#372 acceptance audit", () => {
  it("1. cli.ts builds to dist/cli.js; orcie-tool <command> (and a link named after it) POSTs {name, args} with the turn token; 0 ok / 1 error / 2 usage on stderr; no args lists every command; positional, flags and --json", async () => {
    expect(existsSync(join(ROOT, "packages/agent/src/cli.ts"))).toBe(true);
    expect(JSON.parse(read("packages/agent/tsconfig.build.json"))).toMatchObject({ compilerOptions: { outDir: "dist", rootDir: "src" }, include: ["src"] });
    // The image's wrapper: orcie-tool passes its args through; any other name (a link) becomes the command.
    const wrapper = read("packages/agent/bin/orcie-tool");
    expect(wrapper).toContain('b="$(basename "$0")"');
    expect(wrapper).toContain('exec node /app/dist/cli.js "$@"');
    expect(wrapper).toContain('exec node /app/dist/cli.js "$b" "$@"');
    const ok = await run(["remember", "a durable note"]);
    expect(ok).toMatchObject({ code: 0, out: "saved\n", err: "" });
    expect(ok.seen).toEqual([{ auth: "Bearer canary-turn-token", body: { name: "remember", args: { text: "a durable note" } } }]);
    const bad = await run(["recall", "x"], { ok: false, error: "refused in this turn" });
    expect(bad.code).toBe(1); expect(bad.err).toContain("refused in this turn"); expect(bad.out).toBe("");
    const usage = await run(["read_room"]);
    expect(usage.code).toBe(2); expect(usage.seen).toHaveLength(0); expect(usage.err).toContain("read_room");
    expect(usageFor("read_room")).toContain("read_room");
    const list = await run([]);
    expect(list.code).toBe(0); expect(list.seen).toHaveLength(0);
    for (const t of CLI_TOOLS) expect(list.out, t).toContain(t);
    // Every platform tool but the vault ones is a command, each with a usage line and the --json fallback.
    expect(CLI_TOOLS).toEqual(TOOLS.map((t) => t.name).filter((n) => !n.startsWith("vault_")));
    for (const t of CLI_TOOLS) { expect(usageFor(t), t).toBeTruthy(); expect(buildCall([t, "--json", '{"k":1}']), t).toEqual({ name: t, args: { k: 1 } }); }
    expect(buildCall(["send_message", "#orcie-team", "status"]).args).toEqual({ room: "#orcie-team", text: "status" });
    expect(buildCall(["recall", "plan", "--limit", "5"]).args).toEqual({ query: "plan", limit: 5 });
  });

  it("2. the vault tools (+ vault_fill when on) stay on the orcie MCP server with ORCIE_TOOL_ALLOW; no other mcp__orcie__ tool in --allowedTools; Codex and Gemini keep theirs", () => {
    const args = claudeArgs(base);
    const orcie = allowed(args).filter((t) => t.startsWith("mcp__orcie__"));
    expect(orcie).toEqual([...CLAUDE_MCP_TOOLS]);
    expect(CLAUDE_MCP_TOOLS.slice(0, 3)).toEqual(VAULT_TOOL_NAMES);
    expect(CLAUDE_MCP_TOOLS.every((t) => /^mcp__orcie__vault_(list|get|request|fill)$/.test(t))).toBe(true);
    expect(mcp(args).mcpServers["orcie"]?.env?.["ORCIE_TOOL_ALLOW"]).toBe(CLAUDE_MCP_TOOLS.map((t) => t.slice("mcp__orcie__".length)).join(","));
    // The goal's "Codex, Gemini and DSH keep the MCP server unchanged": their lists still carry the platform tools.
    for (const list of [CODEX_ALLOWED_TOOLS, GEMINI_ALLOWED_TOOLS]) { expect(list).toContain("mcp__orcie__remember"); expect(list).toContain("mcp__orcie__send_message"); }
  });

  it("3. claudeEnv passes ORCIE_TOOL_URL and ORCIE_TURN_TOKEN; the CLI (env and note) only with input.tools, never in a restricted turn", () => {
    const env = claudeEnv({ PATH: "/usr/bin", HOME: "/home/agent" }, undefined, undefined, undefined, tools);
    expect(env).toMatchObject({ ORCIE_TOOL_URL: tools.url, ORCIE_TURN_TOKEN: tools.token });
    const none = claudeEnv({ PATH: "/usr/bin", HOME: "/home/agent" });
    expect(none["ORCIE_TOOL_URL"]).toBeUndefined(); expect(none["ORCIE_TURN_TOKEN"]).toBeUndefined();
    expect(flag(claudeArgs(base), "--append-system-prompt")).toContain(CLI_TOOLS_NOTE);
    // A limited turn without tools, and any turn without tools: the system text as given, no orcie server.
    for (const input of [{ ...base, tools: undefined }, { ...base, tools: undefined, limited: true }] as RunInput[]) {
      const a = claudeArgs(input);
      expect(flag(a, "--append-system-prompt")).toBe("You are an agent.");
      expect(mcp(a).mcpServers["orcie"]).toBeUndefined();
    }
    // A restricted turn: no built-in tools (so no Bash to run a command in), no MCP server, no note.
    const r = claudeArgs({ ...base, restricted: true });
    expect(flag(r, "--tools")).toBe("");
    expect(flag(r, "--disallowedTools")?.split(",")).toContain("Bash");
    expect(flag(r, "--append-system-prompt")).toBe("You are an agent.");
    expect(mcp(r).mcpServers).toEqual({});
  });

  // GAP: the note is 824 characters, about 206 tokens at 4 characters a token (more, as the snake_case names split into
  // several tokens each), over the "≤ ~150 tokens" box. It lists every command instead of pointing at `orcie-tool` for them.
  it.fails("4. GAP: the CLI note appended to the system prompt is compact (≤ ~150 tokens)", () => {
    expect(CLI_TOOLS_NOTE).toMatch(/orcie-tool/);
    expect(Math.ceil(CLI_TOOLS_NOTE.length / 4)).toBeLessThanOrEqual(150);
  });

  // GAP: the Dockerfile's link loop names 27 commands; room_note, self_update, runbook_list, runbook_read, runbook_write,
  // runbook_delete, list_todo_recipients, assign_todo, check_todo and withdraw_todo have no link in /usr/local/bin, yet the
  // note tells the agent they are "shell commands in your PATH". `orcie-tool self_update ...` works; `self_update ...` is
  // command not found.
  it.fails("5. GAP: the agent image installs /usr/local/bin/orcie-tool plus a link for every command, and keeps the MCP server", () => {
    const df = read("packages/agent/Dockerfile");
    expect(df).toContain("COPY packages/agent/bin/orcie-tool /usr/local/bin/orcie-tool");
    expect(df).toContain("COPY --from=build /src/packages/agent/dist ./dist"); // dist/cli.js and dist/mcp.js (vault, browser help)
    expect(CLI_TOOLS.filter((t) => !imageLinks().includes(t))).toEqual([]);
  });

  it("6. tests: CLI arg mapping and the /tool roundtrip in packages/agent/test; the claude, tools and connector tests assert the new MCP config and allowedTools", () => {
    const cli = read("packages/agent/test/cli.test.ts");
    expect(cli).toContain("#372 orcie-tool CLI: argument mapping");
    expect(cli).toContain("#372 orcie-tool CLI process: calls /tool with the turn token");
    for (const f of ["agent.test.ts", "tools.test.ts", "connectors.test.ts"]) expect(read(`packages/agent/test/${f}`), f).toMatch(/CLAUDE_MCP_TOOLS|CLI_TOOLS_NOTE|ORCIE_TOOL_ALLOW/);
  });
});
