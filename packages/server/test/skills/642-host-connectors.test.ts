// #642: connector entries for host agents: one MCP entry per ticked connector in mcp.json, the hook allowing only the tools the
// router offered this turn, and /host-mcp/c/<server> listing and calling through the turn's handler. [automapal-orcie-be-4]
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectorTools } from "../../src/ports.js";
import { createHostTurns, hostConnectorNames, hostConnectorServer, hostHookDecide, type HostHookDeps } from "../../src/adapters/host-hook.js";
import { hostMcpHandle } from "../../src/adapters/host-mcp.js";
import { writeHostMcpConfig } from "../../src/adapters/host-tmux.js";

const notes: ConnectorTools = [
  { server: "my_notes", tools: [{ name: "search", description: "Search notes", inputSchema: { type: "object" } }, { name: "get_page", inputSchema: { type: "object" } }] },
  { server: "linear-app", tools: [{ name: "list_issues", inputSchema: { type: "object" } }] },
];
const KEY = "orcie-host-" + "a".repeat(64);

function deps(over: Partial<HostHookDeps> = {}) {
  const audits: string[] = [];
  const turns = createHostTurns();
  const d: HostHookDeps = {
    keys: { who: (k) => (k === KEY ? "ag1" : undefined) },
    files: () => undefined, turns, enabled: () => true, isHost: () => true,
    audit: (_a, s) => { audits.push(s); }, connectors: () => notes, ...over,
  };
  return { d, audits, turns };
}
const rpc = (method: string, params?: object) => ({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) });

const dirs: string[] = [];
afterEach(() => { for (const x of dirs.splice(0)) rmSync(x, { recursive: true, force: true }); });

describe("writeHostMcpConfig with connectors", () => {
  it("one entry per connector on /c/<server>, with the session key, read-only", () => {
    const dir = mkdtempSync(join(tmpdir(), "h642-")); dirs.push(dir);
    const p = writeHostMcpConfig(dir, { url: "http://127.0.0.1:9/host-mcp", sessionKey: KEY, connectors: ["my_notes", "linear-app"] });
    expect(statSync(p).mode & 0o777).toBe(0o400);
    const cfg = JSON.parse(readFileSync(p, "utf8")) as { mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }> };
    expect(Object.keys(cfg.mcpServers)).toEqual(["orcie", "my_notes", "linear-app"]);
    expect(cfg.mcpServers["my_notes"]).toEqual({ type: "http", url: "http://127.0.0.1:9/host-mcp/c/my_notes", headers: { Authorization: `Bearer ${KEY}` } });
    // Rewritten without connectors: only Orcie's own
    const p2 = writeHostMcpConfig(dir, { url: "http://127.0.0.1:9/host-mcp", sessionKey: KEY });
    expect(Object.keys((JSON.parse(readFileSync(p2, "utf8")) as { mcpServers: object }).mcpServers)).toEqual(["orcie"]);
  });
  it("a connector named like an Object.prototype key (constructor) gets its own entry", () => {
    const dir = mkdtempSync(join(tmpdir(), "h642-")); dirs.push(dir);
    const p = writeHostMcpConfig(dir, { url: "http://127.0.0.1:9/host-mcp", sessionKey: KEY, connectors: ["constructor"] });
    const cfg = JSON.parse(readFileSync(p, "utf8")) as { mcpServers: Record<string, { url: string }> };
    expect(Object.keys(cfg.mcpServers)).toEqual(["orcie", "constructor"]);
    expect(cfg.mcpServers["constructor"]!.url).toBe("http://127.0.0.1:9/host-mcp/c/constructor");
  });
  it("a name breaking the connector rules, or a duplicate, throws", () => {
    const dir = mkdtempSync(join(tmpdir(), "h642-")); dirs.push(dir);
    for (const bad of ["orcie", "browser", "Bad", "a__b", "x_", "../x", "a/b", ""]) {
      expect(() => writeHostMcpConfig(dir, { url: "http://x/host-mcp", sessionKey: KEY, connectors: [bad] }), bad).toThrow("invalid connector name");
    }
    expect(() => writeHostMcpConfig(dir, { url: "http://x/host-mcp", sessionKey: KEY, connectors: ["my_notes", "my_notes"] })).toThrow("invalid connector name");
    expect(hostConnectorServer("my_notes")).toBe(true);
    expect(hostConnectorNames(notes)).toEqual(new Set(["mcp__my_notes__search", "mcp__my_notes__get_page", "mcp__linear-app__list_issues"]));
  });
});

describe("the hook with connector tools", () => {
  it("allows a tool the router offered this turn (then the turn's decision), refuses one not offered or outside a turn", () => {
    const { d, audits, turns } = deps();
    expect(hostHookDecide(d, KEY, { tool: "mcp__my_notes__search", input: {} })).toMatchObject({ allow: false, reason: "tools run only inside an Orcie turn" });
    const decided: string[] = [];
    const end = turns.begin("ag1", (t) => { decided.push(t); return { allow: true }; }, async () => "", [notes[0]!])!;
    expect(hostHookDecide(d, KEY, { tool: "mcp__my_notes__search", input: {} })).toEqual({ status: 200, allow: true });
    expect(decided).toEqual(["mcp__my_notes__search"]);
    expect(hostHookDecide(d, KEY, { tool: "mcp__my_notes__delete", input: {} })).toMatchObject({ allow: false });
    expect(hostHookDecide(d, KEY, { tool: "mcp__linear-app__list_issues", input: {} })).toMatchObject({ allow: false });
    expect(hostHookDecide(d, KEY, { tool: "mcp__orcie__vault_get", input: {} })).toMatchObject({ allow: false });
    expect(audits.some((a) => a.startsWith("refused mcp__linear-app__list_issues"))).toBe(true);
    end();
    // A turn without connectors: refused
    turns.begin("ag1", () => ({ allow: true }), async () => "");
    expect(hostHookDecide(d, KEY, { tool: "mcp__my_notes__search", input: {} })).toMatchObject({ allow: false });
  });
  it("the turn's decision still refuses an offered tool (taint, guests)", () => {
    const { d, turns } = deps();
    turns.begin("ag1", () => ({ allow: false, reason: "not on a guest's turn" }), async () => "", notes);
    expect(hostHookDecide(d, KEY, { tool: "mcp__my_notes__search", input: {} })).toMatchObject({ allow: false, reason: "not on a guest's turn" });
  });
});

describe("/host-mcp/c/<server>", () => {
  it("initialize names the connector; tools/list gives only its ticked tools", async () => {
    const { d } = deps();
    expect((await hostMcpHandle(d, KEY, rpc("initialize"), "my_notes")).body).toMatchObject({ result: { serverInfo: { name: "my_notes" } } });
    expect((await hostMcpHandle(d, KEY, rpc("tools/list"), "my_notes")).body).toEqual({ jsonrpc: "2.0", id: 1, result: { tools: [
      { name: "search", description: "Search notes", inputSchema: { type: "object" } }, { name: "get_page", inputSchema: { type: "object" } }] } });
    expect((await hostMcpHandle(d, KEY, rpc("tools/list"), "other")).body).toMatchObject({ result: { tools: [] } });
    const broken = deps({ connectors: () => { throw new Error("db"); } });
    expect((await hostMcpHandle(broken.d, KEY, rpc("tools/list"), "my_notes")).body).toMatchObject({ result: { tools: [] } });
  });
  it("a bad server name, a wrong key, the switch off: refused", async () => {
    const { d } = deps();
    for (const bad of ["orcie", "Bad", "a__b", "x/y"]) expect((await hostMcpHandle(d, KEY, rpc("tools/list"), bad)).body, bad).toMatchObject({ error: { message: "no such connector" } });
    expect((await hostMcpHandle(d, "nope", rpc("tools/list"), "my_notes")).status).toBe(401);
    const off = deps({ enabled: () => false });
    expect((await hostMcpHandle(off.d, KEY, rpc("tools/list"), "my_notes")).body).toMatchObject({ error: { code: -32002 } });
  });
  it("tools/call runs through the turn's handler with the full name, only when offered this turn", async () => {
    const { d, audits, turns } = deps();
    const call = rpc("tools/call", { name: "search", arguments: { q: "x" } });
    expect((await hostMcpHandle(d, KEY, call, "my_notes")).body).toMatchObject({ result: { isError: true, content: [{ text: "tools run only inside an Orcie turn" }] } });
    const calls: Array<[string, unknown]> = [];
    turns.begin("ag1", () => ({ allow: true }), async (n, a) => { calls.push([n, a]); if (n.endsWith("get_page")) throw new Error("connector down"); return "found it"; }, [notes[0]!]);
    expect((await hostMcpHandle(d, KEY, call, "my_notes")).body).toMatchObject({ result: { isError: false, content: [{ text: "found it" }] } });
    expect(calls).toEqual([["mcp__my_notes__search", { q: "x" }]]);
    expect((await hostMcpHandle(d, KEY, rpc("tools/call", { name: "get_page" }), "my_notes")).body).toMatchObject({ result: { isError: true, content: [{ text: "connector down" }] } });
    // Not offered: another connector's tool, an unknown name, Orcie's own tool on a connector entry
    expect((await hostMcpHandle(d, KEY, rpc("tools/call", { name: "list_issues" }), "linear-app")).body).toMatchObject({ error: { message: "unknown tool" } });
    expect((await hostMcpHandle(d, KEY, rpc("tools/call", { name: "delete" }), "my_notes")).body).toMatchObject({ error: { message: "unknown tool" } });
    expect((await hostMcpHandle(d, KEY, rpc("tools/call", { name: 5 }), "my_notes")).body).toMatchObject({ error: { message: "unknown tool" } });
    expect(calls).toHaveLength(2);
    expect(audits.filter((a) => a.includes("not offered this turn"))).toHaveLength(3);
    // Orcie's own endpoint still refuses a connector name
    expect((await hostMcpHandle(d, KEY, rpc("tools/call", { name: "mcp__my_notes__search" }))).body).toMatchObject({ error: { message: "unknown tool" } });
  });
});
