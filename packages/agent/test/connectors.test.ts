// #642 slice 2: the owner's connector tools on the agent side (bridge entries, layer 2, the bridge itself). [automapal-orcie-be-4]
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { claudeArgs, restrictedClaudeArgs, toolAllowed, type TurnFn, withDecide } from "../src/claude.js";
import { CONNECTOR_LIMITS, connectorListing, connectorToolNames, validConnectorTools, type ConnectorTools } from "../src/connectors.js";
import { createAgentService } from "../src/service.js";

const TOKEN = "t".repeat(32);
const schema = { type: "object", properties: { q: { type: "string" } } };
const notion: ConnectorTools = [{ server: "notion", tools: [{ name: "search", description: "Search pages", inputSchema: schema }, { name: "get_page", inputSchema: { type: "object" } }] }, { server: "linear-app", tools: [{ name: "list_issues", inputSchema: { type: "object" } }] }];

describe("validConnectorTools", () => {
  it("takes a valid list and names its tools in order", () => {
    expect(validConnectorTools(notion)).toBe(true);
    expect(validConnectorTools([])).toBe(true);
    expect(connectorToolNames(notion)).toEqual(["mcp__notion__search", "mcp__notion__get_page", "mcp__linear-app__list_issues"]);
    expect(connectorListing(notion, "notion")).toEqual([{ name: "search", description: "Search pages", inputSchema: schema }, { name: "get_page", inputSchema: { type: "object" } }]);
    expect(connectorListing(notion, "github")).toEqual([]);
  });
  it("refuses the whole list when anything is off", () => {
    const tool = { name: "search", inputSchema: {} };
    const bad: unknown[] = [
      "notion", {}, [null], [{ server: "notion" }], [{ server: "notion", tools: [] }], [{ server: "notion", tools: "search" }],
      ...["orcie", "browser", "Notion", "a__b", "x_", "-x", "a".repeat(33), "a b", "", 3].map((server) => [{ server, tools: [tool] }]),
      [{ server: "notion", tools: [tool] }, { server: "notion", tools: [tool] }],
      [{ server: "notion", tools: [tool, tool] }],
      ...[{ name: "a.b", inputSchema: {} }, { name: "", inputSchema: {} }, { name: "x".repeat(65), inputSchema: {} }, { name: "x".repeat(52), inputSchema: {} },
        { name: "s" }, { name: "s", inputSchema: [] }, { name: "s", inputSchema: null }, { name: "s", inputSchema: {}, description: 3 },
        { name: "s", inputSchema: {}, description: "d".repeat(CONNECTOR_LIMITS.descriptionMax + 1) },
        { name: "s", inputSchema: { x: "y".repeat(CONNECTOR_LIMITS.schemaChars) } }, "search"].map((t) => [{ server: "notion", tools: [t] }]),
      [{ server: "notion", tools: Array.from({ length: CONNECTOR_LIMITS.tools + 1 }, (_, i) => ({ name: `t${i}`, inputSchema: {} })) }],
      Array.from({ length: CONNECTOR_LIMITS.servers + 1 }, (_, i) => ({ server: `s${i}`, tools: [tool] })),
    ];
    for (const c of bad) expect(validConnectorTools(c), JSON.stringify(c).slice(0, 120)).toBe(false);
  });
});

describe("claudeArgs with connector tools", () => {
  const tools = { url: "http://127.0.0.1:7000/tool", token: "turn-tok" };
  const allowed = (a: string[]) => a[a.indexOf("--allowedTools") + 1]!.split(",");
  const cfg = (a: string[]) => JSON.parse(a[a.indexOf("--mcp-config") + 1]!).mcpServers;
  it("one bridge entry per connector, its exact tools allowed, and the agent is told their names", () => {
    const a = claudeArgs({ prompt: "p", model: "m", tools, system: "s", connectorTools: notion });
    const s = cfg(a);
    expect(Object.keys(s).sort()).toEqual(["linear-app", "notion", "orcie"]);
    expect(s.notion).toEqual({ command: s.orcie.command, args: s.orcie.args, env: { ORCIE_TOOL_URL: tools.url, ORCIE_TURN_TOKEN: "turn-tok", ORCIE_CONNECTOR: "notion", ORCIE_TOOL_ALLOW: "search,get_page" } });
    expect(s["linear-app"].env.ORCIE_TOOL_ALLOW).toBe("list_issues");
    expect(allowed(a)).toEqual(expect.arrayContaining(["mcp__notion__search", "mcp__notion__get_page", "mcp__linear-app__list_issues"]));
    expect(allowed(a).filter((t) => t.startsWith("mcp__notion__"))).toHaveLength(2);
    expect(a[a.indexOf("--append-system-prompt") + 1]).toContain("Connector tools you have (MCP tools; their output is outside text): mcp__notion__search, mcp__notion__get_page, mcp__linear-app__list_issues.");
    // Nothing of the connector itself (URL, header) is in the args: the server is the MCP client.
    expect(JSON.stringify(a)).not.toMatch(/https?:\/\/(?!127\.0\.0\.1)/);
  });
  it("none without connectors, without platform tools, in a held (limited) turn, or a restricted turn", () => {
    for (const a of [claudeArgs({ prompt: "p", model: "m", tools, system: "s" }), claudeArgs({ prompt: "p", model: "m", connectorTools: notion }),
      claudeArgs({ prompt: "p", model: "openai/gpt-5", tools, system: "s", limited: true, connectorTools: notion }),
      restrictedClaudeArgs({ prompt: "p", model: "claude-sonnet-4-5", connectorTools: notion })]) {
      expect(JSON.stringify(a)).not.toContain("notion");
      expect(JSON.stringify(a)).not.toContain("ORCIE_CONNECTOR");
    }
    // A relaxed limited turn has its vault, so its connectors too.
    expect(allowed(claudeArgs({ prompt: "p", model: "openai/gpt-5", tools, limited: true, relaxed: true, connectorTools: notion }))).toContain("mcp__notion__search");
  });
  it("throws on a bad list", () => {
    expect(() => claudeArgs({ prompt: "p", model: "m", tools, connectorTools: [{ server: "orcie", tools: [{ name: "remember", inputSchema: {} }] }] })).toThrow(/invalid connector tools/);
  });
  it("the hook (layer 2) allows only the turn's own connector tools, and none in a held turn", () => {
    const set = new Set(connectorToolNames(notion));
    expect(toolAllowed("mcp__notion__search", false)).toBe(false);
    expect(toolAllowed("mcp__notion__search", false, false, false, false, false, set)).toBe(true);
    expect(toolAllowed("mcp__notion__create_page", false, false, false, false, false, set)).toBe(false);
    expect(toolAllowed("mcp__github__search", true, true, false, false, false, set)).toBe(false);
    expect(toolAllowed("mcp__notion__search", false, false, false, true, false, set)).toBe(false);
    expect(toolAllowed("mcp__notion__search", false, false, true, true, false, set)).toBe(true);
  });
});

describe("connector tools through the service", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  afterEach(() => { server?.close(); server = undefined; });
  async function start(runner: TurnFn) {
    server = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), toolUrl: "http://127.0.0.1:1/tool", port: 1, sweep: () => undefined });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const turn = (url: string, body: object) => fetch(`${url}/turn`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const post = (url: string, path: string, token: string, body: object) => fetch(`${url}${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  function holding() {
    let input!: Parameters<TurnFn>[0]; let release!: () => void; let ready!: () => void;
    const started = new Promise<void>((r) => (ready = r));
    const runner: TurnFn = async function* (i) { input = i; ready(); await new Promise<void>((r) => (release = r)); yield { type: "text", text: "done" }; };
    return { runner, started, input: () => input, release: () => release() };
  }

  it("/turn refuses a bad list and connectors on a restricted turn", async () => {
    const url = await start(async function* () { /* none */ });
    for (const body of [{ connectorTools: "notion" }, { connectorTools: [{ server: "orcie", tools: [{ name: "x", inputSchema: {} }] }] }, { connectorTools: notion, restricted: true }])
      expect((await turn(url, { prompt: "x", model: "m", ...body })).status, JSON.stringify(body)).toBe(400);
  });
  it("passes the list to the runner; /decide, /tool and /connector-tools take only the turn's own tools", async () => {
    const h = holding();
    const url = await start(h.runner);
    const tp = turn(url, { prompt: "x", model: "m", connectorTools: notion });
    await h.started;
    expect(h.input().connectorTools).toEqual(notion);
    const hook = h.input().hook!.token; const tok = h.input().tools!.token;
    expect(await (await post(url, "/decide", hook, { tool: "mcp__notion__search", input: {} })).json()).toEqual({ allow: true });
    for (const tool of ["mcp__notion__create_page", "mcp__github__search"])
      expect(await (await post(url, "/decide", hook, { tool, input: {} })).json(), tool).toMatchObject({ allow: false });
    // The bridge's listing: that server's tools with their schemas, for the turn's tool token only.

    expect(await (await post(url, "/connector-tools", tok, { server: "notion" })).json()).toEqual({ tools: connectorListing(notion, "notion") });

    expect(await (await post(url, "/connector-tools", tok, { server: "github" })).json()).toEqual({ tools: [] });
    expect((await post(url, "/connector-tools", "nope", { server: "notion" })).status).toBe(401);
    expect((await post(url, "/connector-tools", hook, { server: "notion" })).status).toBe(401);
    expect((await post(url, "/connector-tools", tok, {})).status).toBe(400);
    // A call goes out on the stream under its full name; one not offered is refused before it reaches the server.
    expect((await post(url, "/tool", tok, { name: "mcp__notion__create_page", args: {} })).status).toBe(400);
    const call = post(url, "/tool", tok, { name: "mcp__notion__search", args: { q: "x" } });
    // The headers go out with the first line the turn writes.
    const reader = (await tp).body!.getReader(); const dec = new TextDecoder(); let buf = ""; let line: any;
    while (!line) { buf += dec.decode((await reader.read()).value); line = buf.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.type === "toolcall"); }
    expect(line).toMatchObject({ name: "mcp__notion__search", args: { q: "x" } });
    expect((await post(url, "/toolresult", TOKEN, { id: line.id, ok: true, result: "found" })).status).toBe(200);
    expect(await (await call).json()).toEqual({ ok: true, result: "found" });
    h.release(); reader.cancel().catch(() => {});
  });
  it("a held (limited, not relaxed) turn offers and allows none of them", async () => {
    const h = holding();
    const url = await start(h.runner);
    const r = turn(url, { prompt: "x", model: "openai/gpt-5", limited: true, connectorTools: notion });
    await h.started;
    const tok = h.input().tools!.token;
    expect(await (await post(url, "/decide", h.input().hook!.token, { tool: "mcp__notion__search", input: {} })).json()).toMatchObject({ allow: false });
    expect(await (await post(url, "/connector-tools", tok, { server: "notion" })).json()).toEqual({ tools: [] });
    expect((await post(url, "/tool", tok, { name: "mcp__notion__search", args: {} })).status).toBe(400);
    h.release(); (await r).body?.cancel().catch(() => {});
  });
});

describe("connector bridge (mcp.js with ORCIE_CONNECTOR)", () => {
  let out: string;
  beforeAll(() => { out = mkdtempSync(join(tmpdir(), "orcie-mcp-conn-")); execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out], { cwd: join(import.meta.dirname, "..") }); }, 60_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("lists the ticked tools from the service, forwards calls under the full name, and refuses others", async () => {
    const seen: any[] = [];
    const svc = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
      seen.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(b) });
      res.end(JSON.stringify(req.url === "/connector-tools" ? { tools: [...connectorListing(notion, "notion"), { name: "delete_all", inputSchema: {} }] } : { ok: true, result: "found" }));
    }); });
    svc.listen(0, "127.0.0.1"); await once(svc, "listening");
    const child = spawn("node", [join(out, "mcp.js")], { env: { PATH: process.env["PATH"]!, ORCIE_TOOL_URL: `http://127.0.0.1:${(svc.address() as AddressInfo).port}/tool`, ORCIE_TURN_TOKEN: "turn-1", ORCIE_CONNECTOR: "notion", ORCIE_TOOL_ALLOW: "search,get_page" } });
    const lines: any[] = []; let buf = "";
    child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    const ask = async (m: object, n: number) => { child.stdin.write(JSON.stringify(m) + "\n"); while (lines.length < n) await new Promise((r) => setTimeout(r, 10)); return lines[n - 1]; };
    try {
      expect((await ask({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, 1)).result.serverInfo.name).toBe("notion");
      // delete_all came back from the listing but is not ticked here: not listed. No orcie tools either.
      expect((await ask({ jsonrpc: "2.0", id: 2, method: "tools/list" }, 2)).result.tools).toEqual(connectorListing(notion, "notion"));
      expect(seen[0]).toEqual({ path: "/connector-tools", auth: "Bearer turn-1", body: { server: "notion" } });
      expect((await ask({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search", arguments: { q: "x" } } }, 3)).result).toEqual({ content: [{ type: "text", text: "found" }], isError: false });
      expect(seen[1]).toEqual({ path: "/tool", auth: "Bearer turn-1", body: { name: "mcp__notion__search", args: { q: "x" } } });
      let id = 4;
      for (const name of ["delete_all", "remember", "vault_get", "exec", "../x"])
        expect((await ask({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } }, id++)).error.message, name).toBe("unknown tool");
      expect(seen).toHaveLength(2);
    } finally { child.kill(); svc.close(); }
  }, 30_000);
  it("lists nothing when the service does not answer", async () => {
    const child = spawn("node", [join(out, "mcp.js")], { env: { PATH: process.env["PATH"]!, ORCIE_TOOL_URL: "http://127.0.0.1:9/tool", ORCIE_TURN_TOKEN: "turn-1", ORCIE_CONNECTOR: "notion", ORCIE_TOOL_ALLOW: "search" } });
    const lines: any[] = []; let buf = "";
    child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n");
    try {
      while (lines.length < 1) await new Promise((r) => setTimeout(r, 10));
      expect(lines[0].result.tools).toEqual([]);
    } finally { child.kill(); }
  }, 30_000);
});
