// #1364 slice 1 (docs/design/agent-skills-mcp.md §10.2, §10.5 item 1): a connector tool's read/write label (annotations, the
// owner's override) and who may trigger a ticked tool. A member's turn that calls a write tool ticked for owners is refused.
// Author: [automapal-orcie-be-2].
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { annotationLabel, defaultWho, parseWho, toolLabel, whoAllows } from "../../src/domain/mcp-permissions.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { MCP_ERROR_CODES } from "@orcie/contract";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1364s1-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** An MCP server with a read tool (`search`) and a write tool (`write`, no annotations). */
function fakeMcp() {
  const called: string[] = [];
  const fetchFn: Fetch = async (_url, init) => {
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: { name?: string } };
    if (m.id === undefined) return new Response(null, { status: 202 });
    if (m.method === "tools/call") called.push(m.params?.name ?? "");
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools: [{ name: "search", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }, { name: "write", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: "done" }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s" } });
  };
  return { fetchFn, called };
}

describe("#1364 slice 1: labels and who (pure)", () => {
  it("labels from annotations, the override wins, defaults follow the label, and who parses strictly", () => {
    expect(annotationLabel({ readOnlyHint: true })).toBe("read");
    expect(annotationLabel({ readOnlyHint: true, destructiveHint: true })).toBe("write");
    expect(annotationLabel(undefined)).toBe("write");
    expect(toolLabel({ readOnlyHint: true }, { label: "write", setBy: "p-1" })).toEqual({ label: "write", labelSource: "owner" });
    expect(toolLabel({}, undefined)).toEqual({ label: "write", labelSource: "annotation" });
    expect([defaultWho("read"), defaultWho("write")]).toEqual(["owners_and_members", "owners"]);
    expect(parseWho({ people: ["b", "a", "a"] })).toEqual({ people: ["a", "b"] });
    for (const bad of ["all", { people: [] }, { people: [1] }, { people: ["a"], x: 1 }, [], null]) expect(parseWho(bad)).toBeUndefined();
    expect(whoAllows("owners", { id: "m", owner: false })).toBe(false);
    expect(whoAllows({ people: ["m"] }, { id: "m", owner: false })).toBe(true);
    expect(whoAllows({ people: ["m"] }, { id: "o", owner: true })).toBe(false);
  });

  it("the store reads old-shape string ticks and new {name, who} ticks; an unparsable who reads as owners", () => {
    const dir = tmp();
    const s = openSqliteMcpConnectors(dir);
    try {
      s.put({ name: "notes", url: "https://mcp.example/", headers: {}, tools: [{ name: "search", inputSchema: {} }, { name: "write", inputSchema: {} }], refreshedAt: "2026-12-26T00:00:00.000Z" });
      s.setAgent("a1", [{ server: "notes", tools: ["search", "write"], who: { write: { people: ["p1"] } } }]);
      expect(s.agent("a1")).toEqual([{ server: "notes", tools: ["search", "write"], who: { write: { people: ["p1"] } } }]);
      s.setAgent("a2", [{ server: "notes", tools: ["search"] }]);
      expect(s.agent("a2")).toEqual([{ server: "notes", tools: ["search"] }]);
      s.setLabel("notes", "search", "write", "owner", "2026-12-26T00:00:00.000Z");
      expect(s.labels("notes")).toEqual({ search: { label: "write", setBy: "owner", setAt: "2026-12-26T00:00:00.000Z" } });
      s.setLabel("notes", "search", null, "owner", "x");
      expect(s.labels("notes")).toEqual({});
    } finally { s.close(); }
    // A row written by hand with a who that doesn't parse.
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.prepare("UPDATE agent_mcp SET tools=? WHERE agent_id='a1'").run(JSON.stringify(["search", { name: "write", who: "everyone" }]));
    db.close();
    const s2 = openSqliteMcpConnectors(dir);
    try { expect(s2.agent("a1")).toEqual([{ server: "notes", tools: ["search", "write"], who: { write: "owners" } }]); } finally { s2.close(); }
  });

  it("keepTicks (an OpenAPI re-import) keeps a {name, who} tick by its name, with its who, and drops one not kept", () => {
    const s = openSqliteMcpConnectors(tmp());
    try {
      s.put({ name: "items", url: "https://api.example/v1", headers: {}, tools: [], refreshedAt: "t", source: "openapi" });
      s.setAgent("a1", [{ server: "items", tools: ["addItem", "getItem", "delItem"], who: { addItem: { people: ["p1"] }, delItem: "owners" } }]);
      s.setAgent("a2", [{ server: "items", tools: ["getItem"], who: { getItem: "owners_and_members" } }]);
      expect(s.keepTicks("items", ["addItem", "getItem"])).toEqual(["a1"]);
      expect(s.agent("a1")).toEqual([{ server: "items", tools: ["addItem", "getItem"], who: { addItem: { people: ["p1"] } } }]);
      expect(s.agent("a2")).toEqual([{ server: "items", tools: ["getItem"], who: { getItem: "owners_and_members" } }]);
      expect(s.keepTicks("items", [])).toEqual(["a1", "a2"]);
      expect(s.agent("a1")).toEqual([]);
    } finally { s.close(); }
  });
});

describe("#1364 slice 1: routes and turns", () => {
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
    const as = (s: { cookie: string; csrf: string }) => async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any };
    };
    const call = as(await ownerSession(url, dir, true));
    const ada = (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).body as { id: string };
    const room = (await call("POST", "/api/rooms", { title: "Design", agentIds: [ada.id] })).body as { id: string };
    expect((await call("POST", "/api/mcp-connectors/notes/refresh", {})).status).toBe(200);
    // A member of the room.
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string; personId: string };
    expect((await call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [room.id], agents: [] })).status).toBe(200);
    const mia = as({ cookie, csrf: me.csrfToken });
    let n = 0;
    const say = (who: typeof call, text: string) => who("POST", `/api/conversations/${room.id}/messages`, { text, clientMessageId: `w${++n}` });
    const result = (tool: string) => claude.turns.filter((x) => x.agentId === ada.id).at(-1)!.toolResults.find((r) => r.name === `mcp__notes__${tool}`)!;
    /** One turn in the room, triggered by the owner alone, in which Ada calls `tool`; the tool result. */
    const callAsOwner = async (tool: string) => {
      claude.script([{ text: "ok", tools: [{ name: `mcp__notes__${tool}`, args: {} }] }]);
      expect((await say(call, "@Ada go")).status).toBe(201);
      await srv!.idle();
      return result(tool);
    };
    /**
     * One turn in which Ada calls `tool`, triggered by Mia's "@Ada go". A member's line taints the turn (and a tainted turn never
     * reaches a connector) unless the owner reviewed it (D91: a later owner post), so the owner posts after her while Ada is busy;
     * Ada's next turn then handles both lines, untainted, with Mia among the people behind it.
     */
    const callAsMember = async (tool: string) => {
      claude.blockNext();
      claude.script([{ text: "busy" }, { text: "ok", tools: [{ name: `mcp__notes__${tool}`, args: {} }] }]);
      expect((await say(call, "@Ada wait")).status).toBe(201);
      expect((await say(mia, "@Ada go")).status).toBe(201);
      expect((await say(call, "fine by me")).status).toBe(201);
      claude.release();
      await srv!.idle();
      const t = claude.turns.filter((x) => x.agentId === ada.id).at(-1)!;
      expect(t.prompt).toContain("@Ada go");
      return result(tool);
    };
    // #1604 [automapal-orcie-be]: approval never, so a write tool runs without asking; who is what these tests are about.
    const tick = (tools: unknown[]) => call("PUT", `/api/agents/${ada.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: tools.map((t) => ({ ...(typeof t === "string" ? { name: t } : t as object), approval: "never" })) }] });
    const audits = async (kind: string) => ((await call("GET", `/api/audit?kind=${kind}`)).body.entries as Array<{ detail: string }>).map((e) => e.detail);
    return { call, mia, miaId: me.personId, ada, callAsOwner, callAsMember, tick, audits, mcp, dir };
  }

  it("a member-triggered turn that calls a write tool ticked for owners only is refused; the owner's runs", async () => {
    const s = await setup();
    // Old-shape tick: who is the default for a write tool, owners.
    expect((await s.tick(["write"])).status).toBe(200);
    const r = await s.callAsMember("write");
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/not allowed for member/);
    expect(s.mcp.called).toEqual([]);
    expect(await s.audits("connector.called")).toContain("notes.write: refused (not allowed for member)");
    expect((await s.callAsOwner("write")).ok).toBe(true);
    expect(s.mcp.called).toEqual(["write"]);
    // New-shape tick, owners only, the same.
    expect((await s.tick([{ name: "write", who: "owners" }])).status).toBe(200);
    expect((await s.callAsMember("write")).ok).toBe(false);
  });

  it("a read tool is open to members by default; the owner's label flips it; who can name a person", async () => {
    const s = await setup();
    expect((await s.tick(["search", "write"])).status).toBe(200);
    expect((await s.callAsMember("search")).ok).toBe(true);
    // The owner labels search as write: its default who becomes owners at the next call.
    const put = (tool: string, body: unknown) => s.call("PUT", `/api/mcp-connectors/notes/tools/${tool}/label`, body);
    const lab = await put("search", { label: "write" });
    expect(lab.status).toBe(200);
    expect(lab.body).toMatchObject({ name: "search", label: "write", labelSource: "owner" });
    expect((await s.callAsMember("search")).ok).toBe(false);
    expect((await s.call("GET", "/api/local/mcp")).body.connectors[0].tools.map((t: { name: string; label: string; labelSource: string }) => [t.name, t.label, t.labelSource]))
      .toEqual([["search", "write", "owner"], ["write", "write", "annotation"]]);
    expect(await s.audits("connector.label_changed")).toEqual(["notes.search: write"]);
    expect((await put("search", { label: null })).body).toMatchObject({ label: "read", labelSource: "annotation" });
    expect((await s.callAsMember("search")).ok).toBe(true);
    // who names people exactly: with Mia and the owner (both are behind the turn) she may call write; with Mia alone the owner's
    // own line in the batch is refused, as is an owner-only turn.
    const ownerId = (await s.call("GET", "/api/session")).body.personId as string;
    expect((await s.tick([{ name: "write", who: { people: [s.miaId, ownerId] } }])).status).toBe(200);
    expect((await s.callAsMember("write")).ok).toBe(true);
    expect((await s.tick([{ name: "write", who: { people: [s.miaId] } }])).status).toBe(200);
    expect((await s.callAsOwner("write")).out).toMatch(/not allowed for owner/);
    // An object tick without who stores no who: it takes the default for its label at call time, like a bare name (follow-up to
    // #1433 [automapal-orcie-be-3]).
    expect((await s.tick([{ name: "write" }, "search"])).status).toBe(200);
    const db = openSqliteMcpConnectors(s.dir);
    try { expect(db.agent(s.ada.id)).toEqual([{ server: "notes", tools: ["search", "write"], approval: { search: "never", write: "never" } }]); } finally { db.close(); }
  });

  it("refuses bad ticks, unknown people, bad labels, unknown tools, and a member setting a label", async () => {
    const s = await setup();
    expect((await s.tick([{ name: "write", who: "everyone" }])).body.code).toBe("bad_body");
    expect((await s.tick([{ name: "write", extra: 1 }])).body.code).toBe("bad_body");
    expect((await s.tick(["write", { name: "write" }])).body.code).toBe("bad_body");
    const unknown = await s.tick([{ name: "write", who: { people: ["nobody"] } }]);
    expect([unknown.status, unknown.body.code]).toEqual([409, "person_unknown"]);
    expect(MCP_ERROR_CODES).toContain("person_unknown");
    const put = (path: string, body: unknown) => s.call("PUT", `/api/mcp-connectors/${path}/label`, body);
    expect((await put("notes/tools/search", { label: "admin" })).status).toBe(400);
    expect((await put("notes/tools/search", { label: "read", x: 1 })).status).toBe(400);
    expect((await put("notes/tools/nope", { label: "read" })).status).toBe(404);
    expect((await put("gone/tools/search", { label: "read" })).status).toBe(404);
    expect((await s.mia("PUT", "/api/mcp-connectors/notes/tools/search/label", { label: "read" })).status).toBe(404); // owner routes are 404 to a member
  });
});
