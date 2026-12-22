// #642 slice 2 [automapal-orcie-be-4]: connector tools on the agent side (docs/design/agent-skills-mcp.md §5.2).
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { claudeArgs, type Decide, restrictedClaudeArgs, toolAllowed, type TurnFn, withDecide } from "../src/claude.js";
import { codexToolAllowed } from "../src/codex.js";
import { CONNECTOR_LIMITS, connectorListing, connectorToolNames, validConnectorTools, type ConnectorTools } from "../src/connectors.js";
import { createAgentService } from "../src/service.js";

const TOKEN = "t".repeat(32);
const SCHEMA = { type: "object", properties: { q: { type: "string", description: "SCHEMA-MARKER" } } };
const CT: ConnectorTools = [{ server: "linear", tools: [{ name: "search", description: "DESC-MARKER", inputSchema: SCHEMA }, { name: "get_issue", inputSchema: { type: "object" } }] }];
const tools = { url: "http://127.0.0.1:7000/tool", token: "turn-tok" };
const mcpConfig = (a: string[]) => JSON.parse(a[a.indexOf("--mcp-config") + 1]!).mcpServers as Record<string, { args: string[]; env: Record<string, string> }>;
const allowed = (a: string[]) => a[a.indexOf("--allowedTools") + 1]!.split(",");

describe("#642 slice 2: connectorTools validation", () => {
  it("accepts the server's shape", () => {
    expect(validConnectorTools(CT)).toBe(true);
    expect(validConnectorTools([])).toBe(true);
    expect(connectorToolNames(CT)).toEqual(["mcp__linear__search", "mcp__linear__get_issue"]);
  });
  it("refuses bad, reserved and duplicate names, empty servers, and oversize schemas, descriptions and full names", () => {
    const t = (over: object) => ({ name: "x", inputSchema: {}, ...over });
    const bad: unknown[] = [
      "x", {}, [{ server: "linear" }], [{ server: "linear", tools: [] }],
      ...["orcie", "browser", "Linear", "a__b", "a_", "-a", "a".repeat(33), "../x"].map((server) => [{ server, tools: [t({})] }]),
      [{ server: "a", tools: [t({})] }, { server: "a", tools: [t({})] }],
      [{ server: "a", tools: [t({}), t({})] }],
      [{ server: "a", tools: [t({ name: "a b" })] }], [{ server: "a", tools: [t({ name: "" })] }],
      [{ server: "a", tools: [t({ name: "x".repeat(60) })] }], // mcp__a__ + 60 > 64
      [{ server: "a", tools: [t({ inputSchema: [] })] }], [{ server: "a", tools: [t({ inputSchema: "s" })] }], [{ server: "a", tools: [{ name: "x" }] }],
      [{ server: "a", tools: [t({ inputSchema: { d: "x".repeat(CONNECTOR_LIMITS.schemaBytes) } })] }],
      [{ server: "a", tools: [t({ description: 1 })] }], [{ server: "a", tools: [t({ description: "d".repeat(CONNECTOR_LIMITS.descriptionMax + 1) })] }],
      Array.from({ length: CONNECTOR_LIMITS.servers + 1 }, (_, i) => ({ server: `s${i}`, tools: [t({})] })),
      Array.from({ length: 6 }, (_, i) => ({ server: `s${i}`, tools: Array.from({ length: 100 }, (_, j) => t({ name: `t${j}` })) })), // 600 > 500
    ];
    for (const v of bad) expect(validConnectorTools(v), JSON.stringify(v).slice(0, 120)).toBe(false);
  });
  it("lists one server's tools for its bridge, and nothing for another", () => {
    expect(connectorListing(CT, "linear")).toEqual(CT[0]!.tools);
    expect(connectorListing(CT, "github")).toBeUndefined();
  });
});

describe("#642 slice 2: connectors in the CLI invocation", () => {
  it("gives each connector a bridge entry with the turn token and the ticked names, and allows exactly those tools", () => {
    const a = claudeArgs({ prompt: "p", model: "m", tools, connectorTools: CT, system: "s" });
    const s = mcpConfig(a);
    expect(s["linear"]!.env).toEqual({ ORCIE_TOOL_URL: tools.url, ORCIE_TURN_TOKEN: "turn-tok", ORCIE_CONNECTOR: "linear", ORCIE_TOOL_ALLOW: "search,get_issue" });
    expect(s["linear"]!.args).toEqual(s["orcie"]!.args);
    expect(allowed(a).filter((n) => n.startsWith("mcp__linear__"))).toEqual(["mcp__linear__search", "mcp__linear__get_issue"]);
    expect(a[a.indexOf("--append-system-prompt") + 1]).toContain("mcp__linear__search, mcp__linear__get_issue");
  });
  it("puts no schema or description in argv or env (they come from GET /connector), and no URL or header of the connector", () => {
    const a = claudeArgs({ prompt: "p", model: "m", tools, connectorTools: CT }).join("\n");
    for (const s of ["SCHEMA-MARKER", "DESC-MARKER", "Authorization", "Bearer", "https://"]) expect(a).not.toContain(s);
  });
  it("has no connectors on a held turn, without the tool route, or with none given; refuses bad ones and restricted turns", () => {
    for (const i of [{ tools, connectorTools: CT, limited: true }, { connectorTools: CT }, { tools }]) {
      const a = claudeArgs({ prompt: "p", model: "m", ...i });
      expect(a.join("\n"), JSON.stringify(i)).not.toContain("mcp__linear__");
      expect(a.join("\n")).not.toContain("ORCIE_CONNECTOR");
    }
    expect(allowed(claudeArgs({ prompt: "p", model: "m", tools, connectorTools: CT, limited: true, relaxed: true }))).toContain("mcp__linear__search");
    expect(() => claudeArgs({ prompt: "p", model: "m", tools, connectorTools: [{ server: "orcie", tools: [{ name: "vault_get", inputSchema: {} }] }] })).toThrow("invalid connector tools");
    expect(() => restrictedClaudeArgs({ prompt: "p", model: "m", connectorTools: CT })).toThrow("no connectors");
  });
  it("the hook rule allows the turn's connector tools only, never on a held turn; Codex refuses them all", () => {
    const set = new Set(connectorToolNames(CT));
    expect(toolAllowed("mcp__linear__search", false, false, false, false, false, set)).toBe(true);
    expect(toolAllowed("mcp__linear__delete", false, false, false, false, false, set)).toBe(false); // unticked, even if a bridge listed it
    expect(toolAllowed("mcp__linear__search", false)).toBe(false);
    expect(toolAllowed("mcp__linear__search", false, false, false, true, false, set)).toBe(false);
    expect(toolAllowed("mcp__linear__search", false, false, true, true, false, set)).toBe(true);
    expect((codexToolAllowed as Decide)("mcp__linear__search", false, false, false, false, false, set)).toBe(false); // as the service calls it
  });
});

describe("#642 slice 2: connectors through the agent service", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  afterEach(() => { server?.close(); server = undefined; });
  async function start(runner: TurnFn) {
    server = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), toolUrl: "http://127.0.0.1:1/tool", port: 1, toolTimeoutMs: 100 });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const turn = (url: string, body: object) => fetch(`${url}/turn`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const post = (url: string, path: string, tok: string, body: object) => fetch(`${url}${path}`, { method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });

  it("/turn refuses bad connectorTools, and connectorTools on a restricted turn", async () => {
    const url = await start(async function* () { /* none */ });
    for (const body of [{ connectorTools: "x" }, { connectorTools: [{ server: "orcie", tools: [{ name: "a", inputSchema: {} }] }] }, { connectorTools: CT, restricted: true }])
      expect((await turn(url, { prompt: "x", model: "m", ...body })).status, JSON.stringify(body)).toBe(400);
  });
  it("lists a connector's tools to its bridge, forwards only the turn's connector tools, and decides by them", async () => {
    let url = ""; let got: unknown; const out: Record<string, unknown> = {};
    url = await start(async function* (i) {
      got = i.connectorTools;
      const tok = i.tools!.token; const hook = i.hook!.token;
      const get = (p: string, t = tok) => fetch(`${url}${p}`, { headers: { Authorization: `Bearer ${t}` } });
      out["list"] = await (await get("/connector/linear")).json();
      out["other"] = (await get("/connector/github")).status;
      out["noauth"] = (await get("/connector/linear", "nope")).status;
      out["unticked"] = (await post(url, "/tool", tok, { name: "mcp__linear__delete", args: {} })).status;
      out["ticked"] = await (await post(url, "/tool", tok, { name: "mcp__linear__search", args: { q: "x" } })).json(); // goes out, times out
      out["decideOk"] = await (await post(url, "/decide", hook, { tool: "mcp__linear__search", input: {} })).json();
      out["decideNo"] = await (await post(url, "/decide", hook, { tool: "mcp__linear__delete", input: {} })).json();
      yield { type: "text", text: "done" };
    });
    const r = await turn(url, { prompt: "x", model: "m", connectorTools: CT });
    const text = await r.text();
    expect(got).toEqual(CT);
    expect(out["list"]).toEqual({ tools: CT[0]!.tools });
    expect(out).toMatchObject({ other: 404, noauth: 401, unticked: 400, ticked: { ok: false, error: "tool timed out" }, decideOk: { allow: true }, decideNo: { allow: false } });
    expect(text).toContain('"name":"mcp__linear__search"'); // the ticked call went out on the turn stream for the server to run
  });
  it("a held turn gets no connectors: nothing listed, forwarded or allowed", async () => {
    let url = ""; let got: unknown = "unset"; const out: Record<string, unknown> = {};
    url = await start(async function* (i) {
      got = i.connectorTools;
      out["list"] = (await fetch(`${url}/connector/linear`, { headers: { Authorization: `Bearer ${i.tools!.token}` } })).status;
      out["tool"] = (await post(url, "/tool", i.tools!.token, { name: "mcp__linear__search", args: {} })).status;
      out["decide"] = await (await post(url, "/decide", i.hook!.token, { tool: "mcp__linear__search", input: {} })).json();
      yield { type: "text", text: "done" };
    });
    await (await turn(url, { prompt: "x", model: "m", limited: true, connectorTools: CT })).text();
    expect(got).toBeUndefined();
    expect(out).toMatchObject({ list: 404, tool: 400, decide: { allow: false } });
  });
});

describe("#642 slice 2: the connector bridge process (mcp.js with ORCIE_CONNECTOR)", () => {
  let out: string;
  beforeAll(() => { out = mkdtempSync(join(tmpdir(), "orcie-bridge-")); execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out], { cwd: join(import.meta.dirname, "..") }); }, 60_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  async function bridge(env: Record<string, string>) {
    const seen: any[] = [];
    // A stub agent service: its listing has a tool the server did not tick ("delete"), which the bridge must drop.
    const svc = createServer((req, res) => {
      if (req.method === "GET") { seen.push({ get: req.url, auth: req.headers.authorization }); res.end(JSON.stringify({ tools: [...CT[0]!.tools, { name: "delete", inputSchema: { type: "object" } }] })); return; }
      let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { seen.push({ auth: req.headers.authorization, body: JSON.parse(b) }); res.end(JSON.stringify({ ok: true, result: "found" })); });
    });
    svc.listen(0, "127.0.0.1"); await once(svc, "listening");
    const child = spawn("node", [join(out, "mcp.js")], { env: { ORCIE_TOOL_URL: `http://127.0.0.1:${(svc.address() as AddressInfo).port}/tool`, ORCIE_TURN_TOKEN: "turn-1", PATH: process.env["PATH"]!, ...env } });
    const lines: any[] = []; let buf = "";
    child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    const ask = async (m: object) => { const n = lines.length + 1; child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n"); while (lines.length < n) await new Promise((r) => setTimeout(r, 10)); return lines[n - 1]; };
    return { seen, ask, close: () => { child.kill(); svc.close(); } };
  }

  it("lists only the ticked tools with their schemas, forwards a call as mcp__<server>__<tool>, refuses the rest", async () => {
    const b = await bridge({ ORCIE_CONNECTOR: "linear", ORCIE_TOOL_ALLOW: "search,get_issue" });
    try {
      expect((await b.ask({ id: 1, method: "tools/list" })).result.tools).toEqual(CT[0]!.tools);
      expect(b.seen[0]).toEqual({ get: "/connector/linear", auth: "Bearer turn-1" });
      expect((await b.ask({ id: 2, method: "tools/call", params: { name: "search", arguments: { q: "x" } } })).result).toEqual({ content: [{ type: "text", text: "found" }], isError: false });
      expect(b.seen[1]).toEqual({ auth: "Bearer turn-1", body: { name: "mcp__linear__search", args: { q: "x" } } });
      for (const name of ["delete", "vault_get", "mcp__linear__search"]) expect((await b.ask({ id: 3, method: "tools/call", params: { name, arguments: {} } })).error.message, name).toBe("unknown tool");
      expect(b.seen.filter((s) => s.body).length).toBe(1);
    } finally { b.close(); }
  }, 30_000);
  it("offers nothing with a reserved or bad server name, or with no allow list", async () => {
    for (const env of <Record<string, string>[]>[{ ORCIE_CONNECTOR: "orcie", ORCIE_TOOL_ALLOW: "search" }, { ORCIE_CONNECTOR: "../x", ORCIE_TOOL_ALLOW: "search" }, { ORCIE_CONNECTOR: "linear" }]) {
      const b = await bridge(env);
      try {
        expect((await b.ask({ id: 1, method: "tools/list" })).result.tools, JSON.stringify(env)).toEqual([]);
        expect((await b.ask({ id: 2, method: "tools/call", params: { name: "search", arguments: {} } })).error.message).toBe("unknown tool");
        expect(b.seen).toEqual([]);
      } finally { b.close(); }
    }
  }, 30_000);
});
