// #1414 QA-2 [automapal-orcie-be-3]: a connector tool's `who` reads each person's role fresh, and their state too. A person the
// owner disabled while their line waited in the batch (the agent was busy) no longer counts: a disabled co-owner is not an owner,
// and a disabled member named in `who: {people}` is not that person. Disabling someone cuts what they started (sessions, grants);
// a queued line of theirs must not still trigger a write tool.
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1414q2-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** An MCP server with one write tool (no annotations). */
function fakeMcp() {
  const called: string[] = [];
  const fetchFn: Fetch = async (_url, init) => {
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: { name?: string } };
    if (m.id === undefined) return new Response(null, { status: 202 });
    if (m.method === "tools/call") called.push(m.params?.name ?? "");
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools: [{ name: "write", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: "done" }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s" } });
  };
  return { fetchFn, called };
}

describe("#1414 QA-2: a disabled person's queued line", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });

  async function setup(coOwner: boolean) {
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
    const ownerId = (await call("GET", "/api/session")).body.personId as string;
    const ada = (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).body as { id: string };
    const room = (await call("POST", "/api/rooms", { title: "Design", agentIds: [ada.id] })).body as { id: string };
    expect((await call("POST", "/api/mcp-connectors/notes/refresh", {})).status).toBe(200);
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const login = async () => {
      const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
      const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
      const s = await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string; personId: string };
      return { cookie, csrf: s.csrfToken, personId: s.personId };
    };
    let me = await login();
    expect((await call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [room.id], agents: [] })).status).toBe(200);
    if (coOwner) {
      // A full co-owner (no scope), written by hand: the invite flow is not what is under test.
      const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
      const db = new DatabaseSync(join(dir, "orcie.db"));
      db.prepare("UPDATE people SET role='owner' WHERE id=?").run(me.personId);
      db.close();
      // Her session now owes a second factor (D115), enrolled here; the confirm hands out a new session. (A fresh test login
      // would not do: it signs in non-owners only.)
      const held = me;
      const en = (await as(held)("POST", "/api/2fa/enroll", {})).body as { secret: string };
      const conf = await fetch(`${url}/api/2fa/confirm`, { method: "POST", headers: { cookie: held.cookie, "x-csrf-token": held.csrf, "content-type": "application/json" }, body: JSON.stringify({ code: codeAt(base32Decode(en.secret), Math.floor(Date.now() / 30_000)) }) });
      expect(conf.status).toBe(200);
      const cookie = (conf.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
      const s2 = await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string; personId: string };
      me = { cookie, csrf: s2.csrfToken, personId: s2.personId };
    }
    const mia = as(me);
    let n = 0;
    const say = (who: typeof call, text: string) => who("POST", `/api/conversations/${room.id}/messages`, { text, clientMessageId: `q${++n}` });
    /**
     * Ada is busy; Mia writes "@Ada go"; `between` runs (the owner disables her); the owner posts after her line (so the turn is
     * not tainted); Ada's next turn handles both lines and calls write. The tool result.
     */
    const miaThen = async (between: () => Promise<void>) => {
      claude.blockNext();
      claude.script([{ text: "busy" }, { text: "ok", tools: [{ name: "mcp__notes__write", args: {} }] }]);
      expect((await say(call, "@Ada wait")).status).toBe(201);
      expect((await say(mia, "@Ada go")).status).toBe(201);
      await between();
      expect((await say(call, "fine by me")).status).toBe(201);
      claude.release();
      await srv!.idle();
      const t = claude.turns.filter((x) => x.agentId === ada.id).at(-1)!;
      expect(t.prompt).toContain("@Ada go");
      return t.toolResults.find((r) => r.name === "mcp__notes__write")!;
    };
    const disable = async () => { expect((await call("PATCH", `/api/people/${me.personId}`, { state: "disabled" })).status).toBe(200); };
    const tick = (tools: unknown[]) => call("PUT", `/api/agents/${ada.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: tools.map((t) => ({ ...(typeof t === "string" ? { name: t } : t as object), approval: "never" })) }] });
    return { miaId: me.personId, ownerId, miaThen, disable, tick, mcp };
  }

  it("control: an approved co-owner's line may trigger a write tool ticked for owners", async () => {
    const s = await setup(true);
    expect((await s.tick(["write"])).status).toBe(200);
    expect((await s.miaThen(async () => {})).ok).toBe(true);
    expect(s.mcp.called).toEqual(["write"]);
  });

  it("a co-owner disabled while their line waits is no longer an owner: write (owners) is refused", async () => {
    const s = await setup(true);
    expect((await s.tick(["write"])).status).toBe(200);
    const r = await s.miaThen(s.disable);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/not allowed for/);
    expect(s.mcp.called).toEqual([]);
  });

  it("a member disabled while their line waits no longer matches who: {people} naming them", async () => {
    const s = await setup(false);
    expect((await s.tick([{ name: "write", who: { people: [s.miaId, s.ownerId] } }])).status).toBe(200);
    const r = await s.miaThen(s.disable);
    expect(r.ok).toBe(false);
    expect(s.mcp.called).toEqual([]);
  });
});
