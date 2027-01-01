// #1604 acceptance audit [automapal-orcie-be]: a connector write tool asks the owner per call (docs/design/agent-skills-mcp.md §10.2
// slice 2), implemented in 672e60a5b (#1626). One test per Done-when criterion, over a real server with the fake provider and a fake
// MCP server; a criterion that doesn't hold yet is an it.fails with the reason.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REQUEST_LIMITS } from "@orcie/contract";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { argsHash, mcpAction, needsApproval } from "../../src/domain/mcp-permissions.js";
import { APPROVAL_TTL_MS } from "../../src/domain/requests.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-d1604-")); dirs.push(d); return d; };
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const src = (p: string) => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8");

/** An MCP server with a read tool (`search`, readOnlyHint) and a write tool (`write`); records each call. */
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

async function setup() {
  const dir = tmp(), keyDir = tmp(), home = tmp();
  const cj = join(home, ".claude.json");
  writeFileSync(cj, JSON.stringify({ mcpServers: { notes: { type: "http", url: "https://mcp.notes.example/v1" } } }));
  const claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(claude);
  const mcp = fakeMcp();
  let offset = 0;
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"),
    mcpClaudeJson: cj, mcpFetch: mcp.fetchFn, mcpResolve: async () => ["93.184.216.34"], clock: { now: () => new Date(Date.now() + offset) } });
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
  const later = (ms: number) => { offset += ms; };
  const relaxed = (on: boolean) => call("PUT", "/api/safety/relaxed", { on });
  return { ada, turn, tick, open, answer, audits, stored, mcp, later, relaxed };
}

describe("#1604 audit", () => {
  it("1. ticks are {name, who, approval}; a new write tick defaults to always; read tools can't ask; old shapes read per §10.2", async () => {
    const s = await setup();
    expect((await s.tick([{ name: "write", who: "owners", approval: "never" }, { name: "search", who: "owners_and_members" }])).status).toBe(200);
    expect(s.stored()).toEqual([{ server: "notes", tools: ["search", "write"], who: { search: "owners_and_members", write: "owners" }, approval: { write: "never" } }]);
    // A new write tick with no approval asks: the default is always.
    expect((await s.tick([{ name: "write", who: "owners" }])).status).toBe(200);
    expect((await s.turn(["write", { a: 1 }]))[0]!.out).toMatch(/^waiting for owner approval #\d+/);
    // The old string[] shape reads as {who: owners, approval: always} for a write tool: it asks too (the same open request).
    expect((await s.tick(["write", "search"])).status).toBe(200);
    expect(s.stored()).toEqual([{ server: "notes", tools: ["search", "write"] }]);
    expect((await s.turn(["write", { a: 1 }]))[0]!.out).toMatch(/^waiting for owner approval #\d+/);
    expect(await s.open()).toHaveLength(1);
    // A read tool never asks, whatever its tick says (a second connector call in the now-tainted turn meets the gate, not an ask).
    expect((await s.tick([{ name: "search", approval: "always" }])).status).toBe(200);
    const [a, b] = await s.turn(["search", {}], ["search", {}]);
    expect(a!.ok).toBe(true);
    expect(b!.out).toBe("not available while handling untrusted input");
    expect(await s.open()).toHaveLength(1);
    expect(needsApproval("read", "always", true)).toBe(false);
  });

  it("2. connectorCall runs ticked, then who, then approval (tainted or always), then the call", async () => {
    const router = src("domain/conversation-router.ts");
    const body = router.slice(router.indexOf("const connectorCall = async"), router.indexOf("const withConnectors"));
    const at = ["ticked(agentId, server, tool)", "allowed?.(agentId, server, tool, triggers)", "approve?.(agentId, server, tool, a, { tainted: ctx.tainted === true", "taintNow();", "connectors!.call(agentId, server, tool, a)"].map((k) => body.indexOf(k));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    // Within approval, tainted wins over never and always asks.
    expect([needsApproval("write", "never", true), needsApproval("write", "always", false), needsApproval("write", "never", false)]).toEqual([true, true, false]);
    // Behaviour: an unticked write tool is refused before any approval is asked.
    const s = await setup();
    expect((await s.tick(["search"])).status).toBe(200);
    const [w] = await s.turn(["write", { a: 1 }]);
    expect(w!.out).toBe("this plugin tool is not turned on for this agent");
    expect(await s.open()).toEqual([]);
    expect(await s.audits("connector.called")).toContain("notes.write: refused");
  });

  it("3. the action is `mcp <server>.<tool> <sha256 of canonical args>`, spent through redeem: single use, 24 h", async () => {
    expect(APPROVAL_TTL_MS).toBe(24 * 3600_000);
    expect(REQUEST_LIMITS.approvalHours).toBe(24);
    expect(src("adapters/http/server.ts")).toMatch(/requests\.redeem\(agentId, last\.id, action, now\) === "used"/);
    const s = await setup();
    expect((await s.tick(["write"])).status).toBe(200);
    const args = { title: "Plan", body: "x" };
    await s.turn(["write", args]);
    const [r] = await s.open();
    expect(r!.action).toBe(mcpAction("notes", "write", argsHash(args)));
    expect(r!.action).toMatch(/^mcp notes\.write [0-9a-f]{64}$/);
    expect((await s.answer(r!.id, 0)).status).toBe(200);
    // Past 24 h the grant is spent by time: the same call asks again, with a new request.
    s.later(APPROVAL_TTL_MS + 60_000);
    const [late] = await s.turn(["write", { body: "x", title: "Plan" }]);
    expect(late!.ok).toBe(false);
    const [r2] = await s.open();
    expect(r2!.id).not.toBe(r!.id);
    expect(s.mcp.called).toEqual([]);
    // Inside 24 h it runs once, and only once.
    expect((await s.answer(r2!.id, 0)).status).toBe(200);
    s.later(APPROVAL_TTL_MS - 120_000);
    expect((await s.turn(["write", args]))[0]!.ok).toBe(true);
    expect((await s.turn(["write", args]))[0]!.ok).toBe(false);
    expect(s.mcp.called).toEqual([{ name: "write", args }]);
  });

  it("4. RequestView.mcp carries the call; connector.approval_asked and connector.approval_used are audited", async () => {
    const s = await setup();
    expect((await s.tick(["write"])).status).toBe(200);
    const big = { body: "y".repeat(5000) };
    await s.turn(["write", big]);
    const [r] = await s.open();
    expect(r!.mcp).toEqual({ server: "notes", tool: "write", label: "write", args: JSON.stringify(big).slice(0, 4096), argsTruncated: true, argsHash: argsHash(big), triggeredBy: [expect.any(String)] });
    expect(await s.audits("connector.approval_asked")).toEqual([`notes.write: #${r!.id} ${argsHash(big)}`]);
    expect((await s.answer(r!.id, 0)).status).toBe(200);
    expect((await s.turn(["write", big]))[0]!.ok).toBe(true);
    expect(await s.audits("connector.approval_used")).toEqual([`notes.write: #${r!.id} ${argsHash(big)}`]);
  });

  it("5a. a second call with changed args isn't covered by the first approval", async () => {
    const s = await setup();
    expect((await s.tick(["write"])).status).toBe(200);
    await s.turn(["write", { a: 1 }]);
    const [r] = await s.open();
    expect((await s.answer(r!.id, 0)).status).toBe(200);
    const [other] = await s.turn(["write", { a: 2 }]);
    expect(other!.ok).toBe(false);
    expect(other!.out).toMatch(/^waiting for owner approval #\d+/);
    expect(s.mcp.called).toEqual([]);
    expect((await s.open()).map((x) => x.mcp.argsHash)).toEqual([argsHash({ a: 2 })]);
    expect((await s.turn(["write", { a: 1 }]))[0]!.ok).toBe(true); // the first grant is still there for its own args
  });

  // Ruling (#9079): keep the turn gate; agent-skills-mcp §3 (table, line 129) refuses connector tools in a tainted turn, stricter than
  // the criterion. Relaxed mode doesn't lift it: tool-gate.ts refuses a connector call in a tainted turn "relaxed or not" (#642 slice 2),
  // so no tainted connector write ever reaches approve; needsApproval("write", "never", true) is the backstop behind the gate.
  it("5b. a tainted turn's connector write is refused before approval, guarded or relaxed: nothing is called and nothing asks", async () => {
    const s = await setup();
    expect((await s.tick([{ name: "write", approval: "never" }, "search"])).status).toBe(200);
    const [, refused] = await s.turn(["search", {}], ["write", { a: 2 }]);
    expect(refused!.out).toBe("not available while handling untrusted input");
    expect((await s.relaxed(true)).status).toBe(200);
    const [, relaxed] = await s.turn(["search", {}], ["write", { a: 2 }]);
    expect(relaxed!.out).toBe("not available while handling untrusted input");
    expect(s.mcp.called.map((c) => c.name)).toEqual(["search", "search"]);
    expect(await s.open()).toEqual([]);
    expect(await s.audits("connector.approval_asked")).toEqual([]);
    expect(needsApproval("write", "never", true)).toBe(true);
  });

  it("5c. a denied request answers `owner denied #N`, inside the 24 h window; after it, asking again is a fresh question", async () => {
    const s = await setup();
    expect((await s.tick(["write"])).status).toBe(200);
    await s.turn(["write", { a: 1 }]);
    const [r] = await s.open();
    expect((await s.answer(r!.id, 1)).status).toBe(200);
    const [denied] = await s.turn(["write", { a: 1 }]);
    expect(denied!.out).toBe(`owner denied #${r!.id}`);
    expect(await s.open()).toEqual([]);
    s.later(APPROVAL_TTL_MS + 60_000);
    const [fresh] = await s.turn(["write", { a: 1 }]);
    expect(fresh!.out).toMatch(/^waiting for owner approval #\d+/);
    expect(fresh!.out).not.toContain(`#${r!.id};`);
    expect(s.mcp.called).toEqual([]);
  });
});
