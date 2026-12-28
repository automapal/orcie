// #1604 (docs/design/agent-skills-mcp.md §10.2 slice 2): a connector write tool asks the owner before each call, by default. The
// grant is pinned to the exact arguments and used once; `approval: never` skips the ask in a clean turn only; a read tool never asks.
// Author: [automapal-orcie-be].
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { argsHash, argsJson, needsApproval } from "../../src/domain/mcp-permissions.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1604-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** An MCP server with a read tool (`search`) and a write tool (`write`, no annotations); records each call's name and arguments. */
function fakeMcp() {
  const called: Array<{ name: string; args: unknown }> = [];
  const fetchFn: Fetch = async (_url, init) => {
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: { name?: string; arguments?: unknown } };
    if (m.id === undefined) return new Response(null, { status: 202 });
    if (m.method === "tools/call") called.push({ name: m.params?.name ?? "", args: m.params?.arguments });
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools: [{ name: "search", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }, { name: "write", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: "done" }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s" } });
  };
  return { fetchFn, called };
}

describe("#1604: approval rules (pure)", () => {
  it("write asks unless never in a clean turn; read never asks; the hash ignores key order", () => {
    expect(needsApproval("write", undefined, false)).toBe(true);
    expect(needsApproval("write", "always", false)).toBe(true);
    expect(needsApproval("write", "never", false)).toBe(false);
    expect(needsApproval("write", "never", true)).toBe(true);
    expect(needsApproval("read", undefined, true)).toBe(false);
    expect(argsJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    expect(argsHash({ b: 1, a: 2 })).toBe(argsHash({ a: 2, b: 1 }));
    expect(argsHash(undefined)).toBe(argsHash({}));
    expect(argsHash({ a: 1 })).not.toBe(argsHash({ a: 2 }));
  });

  it("the store keeps an approval tick, reads a bad one as always, and an old tick has none", () => {
    const s = openSqliteMcpConnectors(tmp());
    try {
      s.put({ name: "notes", url: "https://mcp.example/", headers: {}, tools: [{ name: "search", inputSchema: {} }, { name: "write", inputSchema: {} }], refreshedAt: "2026-12-28T00:00:00.000Z" });
      s.setAgent("a1", [{ server: "notes", tools: ["search", "write"], approval: { write: "never" } }]);
      expect(s.agent("a1")).toEqual([{ server: "notes", tools: ["search", "write"], approval: { write: "never" } }]);
      s.setAgent("a2", [{ server: "notes", tools: ["write"] }]);
      expect(s.agent("a2")).toEqual([{ server: "notes", tools: ["write"] }]);
    } finally { s.close(); }
  });
});

describe("#1604: a write tool asks the owner", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });

  async function setup() {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const cj = join(home, ".claude.json");
    writeFileSync(cj, JSON.stringify({ mcpServers: { notes: { type: "http", url: "https://mcp.notes.example/v1" } } }));
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const mcp = fakeMcp();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, mcpFetch: mcp.fetchFn, mcpResolve: async () => ["93.184.216.34"] });
    const url = srv.url;
    const s = await ownerSession(url, dir, true);
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any };
    };
    const ada = (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).body as { id: string };
    const room = (await call("POST", "/api/rooms", { title: "Design", agentIds: [ada.id] })).body as { id: string };
    expect((await call("POST", "/api/mcp-connectors/notes/refresh", {})).status).toBe(200);
    let n = 0;
    /** One owner-only turn in which Ada calls the given tools in order; their results. */
    const turn = async (...tools: Array<[string, Record<string, unknown>]>) => {
      claude.script([{ text: "ok", tools: tools.map(([t, args]) => ({ name: `mcp__notes__${t}`, args })) }], ada.id);
      expect((await call("POST", `/api/conversations/${room.id}/messages`, { text: "@Ada go", clientMessageId: `m${++n}` })).status).toBe(201);
      await srv!.idle();
      const t = claude.turns.filter((x) => x.agentId === ada.id && x.prompt.includes("@Ada go")).at(-1)!;
      return t.toolResults.filter((r) => r.name.startsWith("mcp__notes__"));
    };
    const tick = (tools: unknown[]) => call("PUT", `/api/agents/${ada.id}/mcp-connectors`, { connectors: [{ server: "notes", tools }] });
    const open = async () => (await call("GET", "/api/requests?state=open")).body.requests as Array<Record<string, any>>;
    const answer = (id: number, option: number) => call("POST", `/api/requests/${id}/answer`, { option });
    const audits = async (kind: string) => ((await call("GET", `/api/audit?kind=${kind}`)).body.entries as Array<{ detail: string }>).map((e) => e.detail);
    const stored = () => { const db = openSqliteMcpConnectors(dir); try { return db.agent(ada.id); } finally { db.close(); } };
    return { call, ada, turn, tick, open, answer, audits, stored, mcp };
  }

  it("asks first, runs once after approval with the same arguments, and asks again for a second call or other arguments", async () => {
    const s = await setup();
    expect((await s.tick(["write"])).status).toBe(200);
    const args = { title: "Plan", body: "x" };
    const [first] = await s.turn(["write", args]);
    expect(first!.ok).toBe(false);
    expect(first!.out).toMatch(/waiting for owner approval #\d+; call again with the same arguments after approval/);
    expect(s.mcp.called).toEqual([]);
    const reqs = await s.open();
    expect(reqs).toHaveLength(1);
    const r = reqs[0]!;
    expect(r).toMatchObject({ kind: "approval", agentId: s.ada.id, action: `mcp notes.write ${argsHash(args)}` });
    expect(r.mcp).toMatchObject({ server: "notes", tool: "write", label: "write", args: JSON.stringify(args), argsHash: argsHash(args) });
    expect(r.mcp.tainted).toBeUndefined();
    expect(r.title).toContain("notes.write");
    // The same call again before an answer: no second request, still waiting.
    const [again] = await s.turn(["write", { body: "x", title: "Plan" }]);
    expect(again!.out).toContain(`waiting for owner approval #${r.id}`);
    expect(await s.open()).toHaveLength(1);
    expect((await s.answer(r.id, 0)).status).toBe(200);
    // Approved: the same arguments (any key order) run once.
    const [ran] = await s.turn(["write", { body: "x", title: "Plan" }]);
    expect(ran!.ok).toBe(true);
    expect(s.mcp.called).toEqual([{ name: "write", args }]);
    expect(await s.audits("connector.approval_used")).toEqual([`notes.write: #${r.id} ${argsHash(args)}`]);
    // The grant is used: the next call with the same arguments asks again, as does one with other arguments.
    const [next] = await s.turn(["write", args]);
    expect(next!.ok).toBe(false);
    const [other] = await s.turn(["write", { title: "Other" }]);
    expect(other!.ok).toBe(false);
    expect(s.mcp.called).toHaveLength(1);
    const now = await s.open();
    expect(now.map((x) => x.mcp.argsHash).sort()).toEqual([argsHash(args), argsHash({ title: "Other" })].sort());
    expect((await s.audits("connector.approval_asked")).length).toBe(3);
  });

  it("a denied call is refused with the request's number; a read tool never asks", async () => {
    const s = await setup();
    expect((await s.tick(["write", "search"])).status).toBe(200);
    const [read] = await s.turn(["search", { q: "a" }]);
    expect(read!.ok).toBe(true);
    expect(await s.open()).toEqual([]);
    await s.turn(["write", { a: 1 }]);
    const [r] = await s.open();
    expect((await s.answer(r!.id, 1)).status).toBe(200);
    const [denied] = await s.turn(["write", { a: 1 }]);
    expect(denied!.ok).toBe(false);
    expect(denied!.out).toContain(`owner denied #${r!.id}`);
    expect(s.mcp.called.map((c) => c.name)).toEqual(["search"]);
    expect(await s.open()).toEqual([]);
  });

  it("approval never runs in a clean turn; a tainted turn never reaches the tool; always and bad values", async () => {
    const s = await setup();
    expect((await s.tick([{ name: "write", approval: "never" }, "search"])).status).toBe(200);
    expect(s.stored()).toEqual([{ server: "notes", tools: ["search", "write"], approval: { write: "never" } }]);
    const [clean] = await s.turn(["write", { a: 1 }]);
    expect(clean!.ok).toBe(true);
    // A connector's output taints the turn. The tool gate already refuses any connector call in a tainted turn (stricter than §10.2,
    // which would ask); needsApproval's tainted rule above is the second line if that gate is ever loosened. No request is made.
    const [read, write] = await s.turn(["search", {}], ["write", { a: 2 }]);
    expect(read!.ok).toBe(true);
    expect(write!.ok).toBe(false);
    expect(write!.out).toBe("not available while handling untrusted input");
    expect(await s.open()).toEqual([]);
    expect(s.mcp.called.map((c) => c.name)).toEqual(["write", "search"]);
    // always is stored as sent; a bad approval value is refused.
    expect((await s.tick([{ name: "write", approval: "always" }])).status).toBe(200);
    expect(s.stored()).toEqual([{ server: "notes", tools: ["write"], approval: { write: "always" } }]);
    for (const bad of ["sometimes", true, null]) expect((await s.tick([{ name: "write", approval: bad }])).body.code).toBe("bad_body");
  });
});
