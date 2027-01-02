// C3 (D82) part 1, the owner's share screen over real HTTP and a real pairing (docs/design/c3-shared-agents.md §5, tests 8–10):
// a fresh pairing shares nothing; PUT shares with a new random ref and is idempotent; DELETE unshares and a re-share makes a new ref;
// a pairing not yet confirmed can't be shared with; cutting drops the shares; the per-agent total peer budget is 1..99; an owner
// session without two-step and a member are refused (test 8, [automapal-orcie-be-2]).
// Author: automapal-orcie-be.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteSharedAgents } from "../../src/adapters/sqlite-shared-agents.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, extra: Partial<Parameters<typeof startServer>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c3s-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 }, ...extra });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown, h: Record<string, string> = {}) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf, ...h }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  return { srv, dir, call, get };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pairBoth(a: I, b: I) {
  const pa = await pair(a, b);
  return { aToB: pa, bToA: (await peersOf(b))[0].id as string };
}
async function pair(a: I, b: I, confirm = true) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  if (confirm) {
    await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
    await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
    await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  }
  return pa.id as string;
}
const agent = async (x: I, name: string, role?: string) => {
  const r = await x.call("POST", "/api/agents", { name, providerId: "fake", ...(role ? { profile: { role } } : {}) });
  expect(r.status).toBe(201);
  return (await j(r)).id as string;
};
const refOf = (x: I, peerId: string, agentId: string) => { const s = openSqliteSharedAgents(x.dir, "default"); try { return s.share(peerId, agentId)?.ref; } finally { s.close(); } };

describe("C3 share routes", () => {
  it("a fresh pairing shares nothing; share, budget, idempotent, unshare, and a re-share gets a new ref", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const p = await pair(a, b);
    const ada = await agent(a, "Ada");
    const list = (await a.get(`/api/peers/${p}/shared-agents`)).agents as any[];
    expect(list.find((x) => x.agentId === ada)).toEqual({ agentId: ada, name: "Ada", role: "", shared: false, budgetPct: 25 });
    expect(list.every((x) => x.shared === false)).toBe(true);
    expect(list.some((x) => x.name === "HR" || x.agentId === "hr")).toBe(false); // HR's hiring powers stay the owner's

    const put = await a.call("PUT", `/api/peers/${p}/shared-agents/${ada}`, {});
    expect(put.status).toBe(200);
    expect(await j(put)).toEqual({ agentId: ada, name: "Ada", role: "", shared: true, budgetPct: 25 });
    const ref1 = refOf(a, p, ada)!;
    expect(ref1).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(ref1).not.toContain(ada);
    expect((await j(await a.call("PUT", `/api/peers/${p}/shared-agents/${ada}`, {}))).shared).toBe(true);
    expect(refOf(a, p, ada)).toBe(ref1); // idempotent: same ref
    expect((await j(await a.call("PUT", `/api/peers/${p}/shared-agents/${ada}`, { budgetPct: 40 }))).budgetPct).toBe(40);
    for (const bad of [{ budgetPct: 0 }, { budgetPct: 101 }, { budgetPct: 2.5 }, { budgetPct: "40" }, { other: 1 }, []]) {
      expect((await a.call("PUT", `/api/peers/${p}/shared-agents/${ada}`, bad)).status, JSON.stringify(bad)).toBe(400);
    }

    expect((await a.call("DELETE", `/api/peers/${p}/shared-agents/${ada}`)).status).toBe(204);
    expect(((await a.get(`/api/peers/${p}/shared-agents`)).agents as any[]).find((x) => x.agentId === ada).shared).toBe(false);
    expect((await a.call("DELETE", `/api/peers/${p}/shared-agents/${ada}`)).status).toBe(204); // already gone: still 204
    await a.call("PUT", `/api/peers/${p}/shared-agents/${ada}`, {});
    expect(refOf(a, p, ada)).not.toBe(ref1);

    const audit = JSON.stringify(await a.get("/api/audit"));
    expect(audit).toContain("peer.share"); expect(audit).toContain("peer.unshare");
  });

  it("refuses: an unknown pairing or agent (404), no CSRF, a pairing not confirmed yet (409 peer_not_active)", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const p = await pair(a, b, false);
    const ada = await agent(a, "Ada");
    expect((await a.call("PUT", `/api/peers/${p}/shared-agents/${ada}`, {})).status).toBe(409);
    expect((await j(await a.call("PUT", `/api/peers/${p}/shared-agents/${ada}`, {}))).code).toBe("peer_not_active");
    expect((await a.call("GET", `/api/peers/00000000-0000-4000-8000-000000000000/shared-agents`)).status).toBe(404);
    expect((await a.call("PUT", `/api/peers/${p}/shared-agents/00000000-0000-4000-8000-000000000000`, {})).status).toBe(404);
    expect((await a.call("PUT", `/api/peers/${p}/shared-agents/${ada}`, {}, { "x-csrf-token": "wrong" })).status).toBe(403);
  });

  it("§13 test 8 [automapal-orcie-be-2]: the share routes refuse an owner session without two-step and a member's session", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const p = await pair(a, b);
    const ada = await agent(a, "Ada");
    const token = readFileSync(join(a.dir, "service-token"), "utf8").trim();
    const login = async (as: Record<string, string>) => {
      const l = await fetch(`${a.srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(as) });
      const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
      const csrf = ((await (await fetch(`${a.srv.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
      return { cookie, csrf };
    };
    const as = (s: { cookie: string; csrf: string }, method: string, path: string) =>
      fetch(`${a.srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(method === "GET" ? {} : { body: "{}" }) });
    // A member, approved by the owner.
    const mem = await login({ as: "person", email: "m@example.com" });
    const people = (await a.get("/api/people")).people as Array<{ id: string; email: string }>;
    expect((await a.call("POST", `/api/people/${people.find((x) => x.email === "m@example.com")!.id}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    // The owner signed in again, two-step not passed in this session (the owner has it set up).
    const half = await login({ as: "owner" });
    // Two-step missing: 403 2fa_required. A member: 404, since owner-only routes are not shown to members at all.
    for (const [s, status, error] of [[half, 403, "2fa_required"], [mem, 404, "not_found"]] as const) {
      for (const [m, path] of [["GET", `/api/peers/${p}/shared-agents`], ["PUT", `/api/peers/${p}/shared-agents/${ada}`], ["DELETE", `/api/peers/${p}/shared-agents/${ada}`]] as const) {
        const r = await as(s, m, path);
        expect([r.status, (await j(r)).error], `${m} ${path}`).toEqual([status, error]);
      }
    }
    expect(refOf(a, p, ada)).toBeUndefined(); // nothing was shared by the refused calls
    // The same routes work for the owner's two-step session, so the refusals above are the session's, not the route's.
    expect((await a.call("PUT", `/api/peers/${p}/shared-agents/${ada}`, {})).status).toBe(200);
  });

  it("cutting the pairing drops its shares", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const p = await pair(a, b);
    const ada = await agent(a, "Ada");
    expect((await a.call("PUT", `/api/peers/${p}/shared-agents/${ada}`, {})).status).toBe(200);
    expect((await a.call("DELETE", `/api/peers/${p}`)).status).toBe(204);
    expect(refOf(a, p, ada)).toBeUndefined();
    expect((await a.call("GET", `/api/peers/${p}/shared-agents`)).status).toBe(404);
  });

  it("the total peer budget: 50 by default, 1..99, per agent", async () => {
    const a = await instance("Alpha");
    const ada = await agent(a, "Ada");
    expect(await a.get(`/api/agents/${ada}/peer-budget`)).toEqual({ totalPct: 50 });
    expect(await j(await a.call("PUT", `/api/agents/${ada}/peer-budget`, { totalPct: 60 }))).toEqual({ totalPct: 60 });
    expect(await a.get(`/api/agents/${ada}/peer-budget`)).toEqual({ totalPct: 60 });
    for (const bad of [{ totalPct: 100 }, { totalPct: 0 }, { totalPct: 5.5 }, {}, { totalPct: 60, x: 1 }]) {
      expect((await a.call("PUT", `/api/agents/${ada}/peer-budget`, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await a.call("GET", `/api/agents/00000000-0000-4000-8000-000000000000/peer-budget`)).status).toBe(404);
  });
});

describe("C3 share store", () => {
  it("a ref answers only for its own peer; shares survive a reopen; dropPeer leaves other peers' shares", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-c3st-")); dirs.push(dir);
    let s = openSqliteSharedAgents(dir, "default");
    const now = new Date(Date.UTC(2026, 11, 18));
    const r1 = s.put("p1", "ada", undefined, now).row, r2 = s.put("p2", "ada", 10, now).row;
    expect(r1.ref).not.toBe(r2.ref);
    expect(s.byRef("p1", r1.ref)?.agentId).toBe("ada");
    expect(s.byRef("p2", r1.ref)).toBeUndefined(); // another peer's ref is unknown here
    s.close(); s = openSqliteSharedAgents(dir, "default");
    expect(s.share("p2", "ada")).toEqual(r2);
    expect(s.dropPeer("p1")).toBe(1);
    expect([s.share("p1", "ada"), s.share("p2", "ada")?.ref]).toEqual([undefined, r2.ref]);
    s.close();
  });
});

describe("C3 part 2: what a pairing shares with us (agents.list / agents.listed / agents.changed)", () => {
  it("the peer sees exactly {ref, name, role} of what is shared with it, nothing else; a share or unshare reaches it", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pairBoth(a, b);
    const ada = await agent(a, "Ada", "Researcher");
    await agent(a, "Bo"); // not shared
    expect(await b.get(`/api/peers/${bToA}/agents`)).toEqual({ agents: [], stale: false }); // a fresh pairing shares nothing
    expect((await a.call("PUT", `/api/peers/${aToB}/shared-agents/${ada}`, {})).status).toBe(200);
    // agents.changed made B's kept answer stale, so the next read asks again
    const seen = async () => (await b.get(`/api/peers/${bToA}/agents`)) as { agents: any[]; stale: boolean };
    await until(async () => (await seen()).agents.length === 1);
    const got = await seen();
    expect(got.stale).toBe(false);
    expect(Object.keys(got.agents[0]).sort()).toEqual(["name", "ref", "role"]);
    expect(got.agents[0]).toEqual({ ref: refOf(a, aToB, ada), name: "Ada", role: "Researcher" });
    expect(JSON.stringify(got)).not.toContain(ada); // the agent id never crosses
    // What A shares is A's list, not B's: A sees nothing shared WITH it
    expect((await a.get(`/api/peers/${aToB}/agents`)).agents).toEqual([]);
    expect((await a.call("DELETE", `/api/peers/${aToB}/shared-agents/${ada}`)).status).toBe(204);
    await until(async () => (await seen()).agents.length === 0);
  });

  it("HR and a connected agent are never listed and can't be shared: PUT on either is 404 (#9242)", async () => {
    // peerShareable's two exclusions, each on its own: dropping either turns this red [automapal-orcie-fe-3]
    const a = await instance("Alpha", { hrProviderId: "fake", connectorResolve: async () => ["93.184.216.34"], connectorSend: async () => ({ status: 200, body: "{}" }) });
    const b = await instance("Beta");
    const p = await pair(a, b);
    const ada = await agent(a, "Ada");
    expect(((await a.get("/api/agents")).agents as any[]).some((x) => x.id === "hr")).toBe(true); // the fixture really has HR
    const made = await a.call("POST", "/api/connectors", { name: "svc", service: "Example", url: "https://agent.example.com/v1/chat", consent: true });
    expect(made.status).toBe(201);
    const conn = (await j(made)).agent.id as string;
    const ids = ((await a.get(`/api/peers/${p}/shared-agents`)).agents as any[]).map((x) => x.agentId);
    expect(ids).toContain(ada);
    expect(ids).not.toContain("hr");
    expect(ids).not.toContain(conn);
    for (const id of ["hr", conn]) {
      expect((await a.call("PUT", `/api/peers/${p}/shared-agents/${id}`, {})).status, id).toBe(404);
      expect(refOf(a, p, id), id).toBeUndefined();
    }
  });

  it("a cut pairing is 404, an unknown one too", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pairBoth(a, b);
    expect((await b.call("GET", `/api/peers/00000000-0000-4000-8000-000000000000/agents`)).status).toBe(404);
    expect((await a.call("DELETE", `/api/peers/${aToB}`)).status).toBe(204);
    expect((await a.call("GET", `/api/peers/${aToB}/agents`)).status).toBe(404);
    await until(async () => (await b.call("GET", `/api/peers/${bToA}/agents`)).status === 404);
  });
});
