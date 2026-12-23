// #642 slice 4: connector bridges for the Codex and Gemini runners, and a limited turn on them keeping its connectors. [automapal-orcie-be-4]
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { toolAllowed, type RunInput, type TurnFn, withDecide } from "../src/claude.js";
import { codexArgs, codexToolAllowed } from "../src/codex.js";
import { connectorListing, connectorToolNames, type ConnectorTools } from "../src/connectors.js";
import { geminiArgs, geminiSettings, geminiToolAllowed, writeGeminiHome } from "../src/gemini.js";
import { createAgentService } from "../src/service.js";

const TOKEN = "t".repeat(32);
const notes: ConnectorTools = [
  { server: "my_notes", tools: [{ name: "search", inputSchema: { type: "object" } }, { name: "get_page", inputSchema: { type: "object" } }] },
  { server: "linear-app", tools: [{ name: "list_issues", inputSchema: { type: "object" } }] },
];
const tools = { url: "http://127.0.0.1:7000/tool", token: "turn-tok" };
const hook = { port: 7001, token: "hook-secret-token" };
const access = { root: "http://127.0.0.1:7100/m/abc", key: "turnkey" };
const allSet = new Set(connectorToolNames(notes));

describe("codexArgs with connector tools", () => {
  const base: RunInput = { prompt: "p", model: "gpt-6-luna", modelAccess: access, tools, hook, system: "PROFILE", connectorTools: notes };
  const entries = (a: string[]) => a.filter((x, i) => a[i - 1] === "-c" && /^mcp_servers\./.test(x));
  it("one bridge entry per connector, with the ticked tools and the turn's tool URL and token only", () => {
    const e = entries(codexArgs(base, { mcpPath: "/x/mcp.js" }));
    const mine = e.find((x) => x.startsWith("mcp_servers.my_notes="))!;
    expect(mine).toContain('ORCIE_CONNECTOR="my_notes"');
    expect(mine).toContain('ORCIE_TOOL_ALLOW="search,get_page"');
    expect(mine).toContain('ORCIE_TOOL_URL="http://127.0.0.1:7000/tool"');
    expect(mine).toContain('ORCIE_TURN_TOKEN="turn-tok"');
    expect(mine).toContain('args=["/x/mcp.js"]');
    for (const bad of ["ORCIE_LOCAL_EXEC", "ORCIE_HOOK_TOKEN", "AGENT_PORT", "hook-secret-token", "turnkey"]) expect(mine, bad).not.toContain(bad);
    expect(e.find((x) => x.startsWith("mcp_servers.linear-app="))).toContain('ORCIE_TOOL_ALLOW="list_issues"');
    const dev = codexArgs(base).find((x) => x.startsWith("developer_instructions="))!;
    expect(dev).toContain("PROFILE");
    expect(dev).toContain("mcp__my_notes__search");
  });
  it("none without tools or connectors; a malformed list throws", () => {
    const { tools: _t, ...noTools } = base;
    expect(entries(codexArgs(noTools)).map((x) => x.split("=")[0])).toEqual(["mcp_servers.orcie"]);
    expect(entries(codexArgs({ ...base, connectorTools: undefined })).map((x) => x.split("=")[0])).toEqual(["mcp_servers.orcie"]);
    expect(codexArgs({ ...base, connectorTools: undefined, system: undefined }).some((x) => x.startsWith("developer_instructions="))).toBe(false);
    expect(() => codexArgs({ ...base, connectorTools: [{ server: "orcie", tools: [{ name: "x", inputSchema: {} }] }] })).toThrow("invalid connector tools");
  });
  it("layer 2 allows only the turn's connector tools", () => {
    expect(codexToolAllowed("mcp__my_notes__search", false, false, false, true, false, allSet)).toBe(true);
    expect(codexToolAllowed("mcp__my_notes__create", false, false, false, true, false, allSet)).toBe(false);
    expect(codexToolAllowed("mcp__my_notes__search")).toBe(false);
  });
});

describe("Gemini settings with connector tools", () => {
  const base: RunInput = { prompt: "p", model: "gemini-2.5-pro", modelAccess: access, tools, hook, system: "PROFILE", connectorTools: notes };
  it("mcpServers entries, tools.core names (a server name with _ too) and --allowed-mcp-server-names", () => {
    const s = geminiSettings(base, { mcpPath: "/x/mcp.js" }) as { tools: { core: string[] }; mcpServers: Record<string, { args: string[]; env: Record<string, string>; trust: boolean }> };
    expect(Object.keys(s.mcpServers)).toEqual(["orcie", "my_notes", "linear-app"]);
    expect(s.mcpServers["my_notes"]).toEqual({ command: expect.any(String), args: ["/x/mcp.js"], trust: true,
      env: { ORCIE_TOOL_URL: tools.url, ORCIE_TURN_TOKEN: tools.token, ORCIE_CONNECTOR: "my_notes", ORCIE_TOOL_ALLOW: "search,get_page" } });
    expect(s.tools.core).toEqual(expect.arrayContaining(["mcp_my_notes_search", "mcp_my_notes_get_page", "mcp_linear-app_list_issues", "mcp_orcie_exec"]));
    const a = geminiArgs(base);
    expect(a.filter((x, i) => a[i - 1] === "--allowed-mcp-server-names")).toEqual(["orcie", "my_notes", "linear-app"]);
  });
  it("none without tools; a malformed list throws", () => {
    const { tools: _t, ...noTools } = base;
    const s = geminiSettings(noTools) as { tools: { core: string[] }; mcpServers: Record<string, unknown> };
    expect(Object.keys(s.mcpServers)).toEqual(["orcie"]);
    expect(s.tools.core.some((t) => t.startsWith("mcp_my_notes_"))).toBe(false);
    expect(geminiArgs(noTools).filter((x, i, a) => a[i - 1] === "--allowed-mcp-server-names")).toEqual(["orcie"]);
    expect(() => geminiSettings({ ...base, connectorTools: [{ server: "Bad", tools: [{ name: "x", inputSchema: {} }] }] })).toThrow("invalid connector tools");
    expect(() => geminiArgs({ ...base, connectorTools: "x" as never })).toThrow("invalid connector tools");
  });
  it("GEMINI.md carries the profile and the connectors note", () => {
    const home = mkdtempSync(join(tmpdir(), "g642-"));
    try {
      writeGeminiHome(home, base);
      const md = readFileSync(join(home, ".gemini", "GEMINI.md"), "utf8");
      expect(md.startsWith("PROFILE")).toBe(true);
      expect(md).toContain("mcp__my_notes__search");
      writeGeminiHome(home, { ...base, connectorTools: undefined });
      expect(readFileSync(join(home, ".gemini", "GEMINI.md"), "utf8")).toBe("PROFILE");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  it("layer 2 allows only the turn's connector tools", () => {
    expect(geminiToolAllowed("mcp__linear-app__list_issues", false, false, false, true, false, allSet)).toBe(true);
    expect(geminiToolAllowed("mcp__linear-app__delete", false, false, false, true, false, allSet)).toBe(false);
    expect(geminiToolAllowed("mcp__linear-app__list_issues")).toBe(false);
  });
});

describe("a limited turn on a runner that takes connectors when limited", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  afterEach(() => { server?.close(); server = undefined; });
  const post = (url: string, path: string, token: string, body: object) => fetch(`${url}${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  async function run(runner: ReturnType<typeof withDecide>) {
    let input!: Parameters<TurnFn>[0]; let release!: () => void; let ready!: () => void;
    const started = new Promise<void>((r) => (ready = r));
    const fn: TurnFn = async function* (i) { input = i; ready(); await new Promise<void>((r) => (release = r)); yield { type: "text", text: "done" }; };
    server = createAgentService({ token: TOKEN, runner: Object.assign(fn, runner), toolUrl: "http://127.0.0.1:1/tool", port: 1, sweep: () => undefined });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const r = post(url, "/turn", TOKEN, { prompt: "x", model: "m", limited: true, connectorTools: notes });
    await started;
    const tok = input.tools!.token;
    const out = {
      input: input.connectorTools,
      decide: await (await post(url, "/decide", input.hook!.token, { tool: "mcp__my_notes__search", input: {} })).json(),
      other: await (await post(url, "/decide", input.hook!.token, { tool: "mcp__my_notes__create", input: {} })).json(),
      listing: await (await post(url, "/connector-tools", tok, { server: "my_notes" })).json(),
    };
    release(); (await r).body?.cancel().catch(() => {});
    return out;
  }
  // A fresh function each time: withDecide assigns onto the one it is given.
  const noop = (): TurnFn => async function* () { /* replaced */ };
  it("Codex and Gemini keep them (the bridge is ours); a plain limited runner still holds them", async () => {
    for (const decide of [codexToolAllowed, geminiToolAllowed]) {
      const o = await run(withDecide(noop(), decide, { connectorsWhenLimited: true }));
      expect(o.input).toEqual(notes);
      expect(o.decide).toEqual({ allow: true });
      expect(o.other).toMatchObject({ allow: false });
      expect(o.listing).toEqual({ tools: connectorListing(notes, "my_notes") });
      server?.close(); server = undefined;
    }
    const held = await run(withDecide(noop(), toolAllowed));
    expect(held.decide).toMatchObject({ allow: false });
    expect(held.listing).toEqual({ tools: [] });
  });
});
