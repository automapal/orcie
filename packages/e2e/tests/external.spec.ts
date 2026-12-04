import http from "node:http";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, PORT, raw, serviceToken, signInAsOwner } from "./helpers";

// X, external agents (spec 07.5, 04.7, D43; QA's cases against the contract in packages/contract/src/external.ts).
// Owner routes on the UI port; the agent's API under /x/v1 on its own listener (127.0.0.1, port from GET /api/external),
// token only in `Authorization: Bearer`. Black-box: everything here goes through the two HTTP listeners.
const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
let csrf = "";

interface X { status: number; body: any; ms: number }
function x(port: number, method: string, path: string, token?: string, body?: unknown, extra: Record<string, string> = {}): Promise<X> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: "127.0.0.1", port, method, path, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(data ? { "content-type": "application/json" } : {}), ...extra } }, (res) => {
      let s = ""; res.on("data", (c) => (s += c)); res.on("end", () => { let b: unknown = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode ?? 0, body: b, ms: Date.now() - t0 }); });
    });
    req.on("error", reject); if (data) req.write(data); req.end();
  });
}
type Ext = { agent: { id: string; name: string; kind: string; dmId: string }; token: string; endpoint: string; port: number };
let shared: Ext | undefined;
/** The suite runs close to the 40-agent total cap, so the spec shares one external agent and lays off the only other one. */
async function one(r: APIRequestContext): Promise<Ext> { shared ??= await external(r); return shared; }
async function external(r: APIRequestContext, deny?: string[]): Promise<Ext> {
  const res = await r.post("/api/agents/external", { data: { name: `Ext${letters()}`, ...(deny ? { deny } : {}) }, headers: { [CSRF]: csrf } });
  expect(res.status(), await res.text()).toBe(201);
  const b = (await res.json()) as { agent: { id: string; name: string; kind: string; dmId: string }; token: string; endpoint: string };
  const l = (await (await r.get("/api/external")).json()).listener as { host: string; port: number };
  return { ...b, port: l.port };
}
const room = async (r: APIRequestContext, agentIds: string[]) => {
  const res = await r.post("/api/rooms", { data: { title: `x-${letters()}`, agentIds }, headers: { [CSRF]: csrf } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as { id: string };
};
const say = (r: APIRequestContext, c: string, text: string) => r.post(`/api/conversations/${c}/messages`, { data: { text, clientMessageId: `x-${letters()}` }, headers: { [CSRF]: csrf } });

test.describe("X: external agents", () => {
  test.describe.configure({ mode: "serial" });
  const nextHour = async () => expect((await control("POST", "/api/test/clock", { advanceMs: 61 * 60_000 })).status).toBe(200);
  test.beforeAll(nextHour);
  test.afterAll(async ({ request }) => {
    // Lay the shared agent off so it does not count toward the 40-agent cap for the specs after this one.
    if (shared) {
      csrf = (await signInAsOwner(request)).csrfToken;
      expect((await request.post(`/api/agents/${shared.agent.id}/layoff`, { data: { confirm: shared.agent.name }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    }
    await nextHour();
  });
  test.beforeEach(async ({ request }) => {
    csrf = (await signInAsOwner(request)).csrfToken;
    expect((await control("POST", "/api/test/reset")).status).toBe(200);
  });

  test("owner routes: owner only with CSRF; the token is shown once and never again; kind is external", async ({ request, playwright }) => {
    expect((await request.post("/api/agents/external", { data: { name: `Ext${letters()}` } })).status()).toBe(403);
    const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    expect((await ctx.post("/api/test/login", { data: { as: "person", email: `x-${letters()}@example.com` }, headers: { authorization: `Bearer ${serviceToken()}` } })).status()).toBe(200);
    const m = await (await ctx.get("/api/session")).json();
    expect([401, 403]).toContain((await ctx.post("/api/agents/external", { data: { name: `Ext${letters()}` }, headers: { [CSRF]: m.csrfToken } })).status());
    await ctx.dispose();
    const a = await one(request);
    expect(a.agent.kind).toBe("external");
    expect(a.token.length).toBeGreaterThanOrEqual(40);
    expect(a.endpoint).toContain(`127.0.0.1:${a.port}/x/v1`);
    const everywhere = JSON.stringify([await (await request.get("/api/agents")).json(), await (await request.get("/api/audit?limit=500")).json(), await (await request.get("/api/external")).json()]);
    expect(everywhere).not.toContain(a.token);
    expect((await request.post(`/api/agents/${a.agent.id}/restart`, { data: {}, headers: { [CSRF]: csrf } })).status()).toBe(409);
    expect((await request.put(`/api/agents/${a.agent.id}/resources`, { data: { cpus: 1 }, headers: { [CSRF]: csrf } })).status()).toBe(409);
  });

  test("the listener: its own port, header token only, same 401 for every bad token, UI routes absent", async ({ request }) => {
    const a = await one(request);
    expect(a.port).not.toBe(Number(PORT));
    expect((await x(a.port, "GET", "/x/v1/me", a.token)).body).toEqual({ agentId: a.agent.id, name: a.agent.name });
    const bad = [await x(a.port, "GET", "/x/v1/me"), await x(a.port, "GET", "/x/v1/me", "orx_" + "A".repeat(43)), await x(a.port, "GET", `/x/v1/me?token=${a.token}`)];
    for (const b of bad) { expect(b.status).toBe(401); expect(b.body).toEqual(bad[0]!.body); }
    expect((await x(a.port, "GET", "/api/agents", a.token)).status).toBe(404);
    expect((await x(a.port, "GET", "/x/v1/conversations/%E0%A4%A/messages", a.token)).status).toBe(404);
    const ui = await raw("GET", "/x/v1/me", { authorization: `Bearer ${a.token}` });
    expect(ui.body, "the agent API is not served on the UI port (at most the web app's HTML)").not.toContain(a.agent.id);
  });

  test("rotating, revoking and laying off stop the old token at once, and end an open long poll", async ({ request }) => {
    const a = await one(request);
    const poll = x(a.port, "GET", "/x/v1/inbox?wait=20", a.token);
    await new Promise((r) => setTimeout(r, 500));
    const rot = await request.post(`/api/agents/${a.agent.id}/token`, { data: {}, headers: { [CSRF]: csrf } });
    expect(rot.status()).toBe(200);
    const fresh = (await rot.json()).token as string;
    const p = await poll;
    expect(p.status, "the open poll ends with 401").toBe(401);
    expect(p.ms).toBeLessThan(5000);
    expect((await x(a.port, "GET", "/x/v1/me", a.token)).status).toBe(401);
    expect((await x(a.port, "GET", "/x/v1/me", fresh)).status).toBe(200);
    expect((await request.delete(`/api/agents/${a.agent.id}/token`, { headers: { [CSRF]: csrf } })).status()).toBeLessThan(300);
    expect((await x(a.port, "GET", "/x/v1/me", fresh)).status).toBe(401);
    const again = await request.post(`/api/agents/${a.agent.id}/token`, { data: {}, headers: { [CSRF]: csrf } });
    expect(again.status()).toBe(200);
    a.token = (await again.json()).token as string;
    const b = await external(request);
    expect((await request.post(`/api/agents/${b.agent.id}/layoff`, { data: { confirm: b.agent.name, archive: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await x(b.port, "GET", "/x/v1/me", b.token)).status).toBe(401);
  });

  test("reach: only its own conversations, a denied agent hides a room, replies are tainted and spoofed fields refused", async ({ request }) => {
    const a = await one(request);
    const shared = await room(request, [a.agent.id, "echo"]);
    const other = await room(request, ["echo"]);
    expect((await x(a.port, "GET", `/x/v1/conversations/${other.id}/messages`, a.token)).status).toBe(404);
    expect((await x(a.port, "POST", `/x/v1/conversations/${other.id}/messages`, a.token, { text: "hi" })).status).toBe(404);
    expect((await x(a.port, "POST", "/x/v1/ack", a.token, { conversationId: other.id, upto: 1 })).status).toBe(404);
    await say(request, shared.id, `@${a.agent.name} hello ${letters()}`);
    const inbox = await x(a.port, "GET", "/x/v1/inbox?wait=5", a.token);
    const item = (inbox.body.conversations as Array<{ conversationId: string; messages: Array<{ seq: number }> }>).find((c) => c.conversationId === shared.id);
    expect(item, "the room's message reaches the inbox").toBeTruthy();
    const upto = item!.messages.at(-1)!.seq;
    expect((await x(a.port, "POST", "/x/v1/reply", a.token, { conversationId: shared.id, text: "spoof", upto, senderId: "echo" })).status).toBe(400);
    expect((await x(a.port, "POST", "/x/v1/reply", a.token, { conversationId: shared.id, text: "ok", upto: upto + 1000 })).status).toBe(400);
    const rep = await x(a.port, "POST", "/x/v1/reply", a.token, { conversationId: shared.id, text: `reply ${letters()}`, upto });
    expect(rep.status, JSON.stringify(rep.body)).toBe(200);
    // D43 on both views: the agent API and the owner's message view (91cdc4b) carry the taint flag.
    const mine = ((await x(a.port, "GET", `/x/v1/conversations/${shared.id}/messages`, a.token)).body.messages as Array<{ senderId: string; senderRole: string; tainted?: boolean }>).filter((m) => m.senderId === a.agent.id);
    expect(mine.length).toBe(1);
    expect(mine[0]).toMatchObject({ senderRole: "agent", tainted: true });
    const ownerView = ((await (await request.get(`/api/conversations/${shared.id}/messages`)).json()).messages as Array<{ senderId: string; tainted?: boolean }>).filter((m) => m.senderId === a.agent.id);
    expect(ownerView.length).toBe(1);
    expect(ownerView[0]!.tainted, "the owner's view marks the external agent's post as untrusted").toBe(true);
    expect((await request.put(`/api/agents/${a.agent.id}/deny`, { data: { agentIds: ["echo"] }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await x(a.port, "GET", `/x/v1/conversations/${shared.id}/messages`, a.token)).status, "a room with a denied agent is invisible").toBe(404);
    expect(((await x(a.port, "GET", "/x/v1/conversations", a.token)).body.conversations as Array<{ conversationId: string }>).some((c) => c.conversationId === shared.id)).toBe(false);
  });

  test("the deny list is readable by the owner only, and never reaches the agent or other views", async ({ request, playwright }) => {
    const a = await one(request);
    expect((await request.put(`/api/agents/${a.agent.id}/deny`, { data: { agentIds: ["echo"] }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    const got = await request.get(`/api/agents/${a.agent.id}/deny`);
    expect(got.status()).toBe(200);
    expect((await got.json()).agentIds).toEqual(["echo"]);
    expect((await request.get("/api/agents/echo/deny")).status(), "an agent that isn't external").toBe(409);
    expect((await request.get("/api/agents/no-such-agent/deny")).status()).toBe(404);
    const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    expect([401, 403]).toContain((await ctx.get(`/api/agents/${a.agent.id}/deny`)).status());
    expect((await ctx.post("/api/test/login", { data: { as: "person", email: `x-${letters()}@example.com` }, headers: { authorization: `Bearer ${serviceToken()}` } })).status()).toBe(200);
    expect([401, 403]).toContain((await ctx.get(`/api/agents/${a.agent.id}/deny`)).status());
    await ctx.dispose();
    // Nowhere else: not on the agent's own API, not on the owner's agents list.
    const me = await x(a.port, "GET", "/x/v1/me", a.token);
    expect(me.status).toBe(200);
    expect(Object.keys(me.body).sort()).toEqual(["agentId", "name"]);
    expect(JSON.stringify((await x(a.port, "GET", "/x/v1/conversations", a.token)).body)).not.toMatch(/deny/i);
    const view = ((await (await request.get("/api/agents")).json()).agents as Array<Record<string, unknown>>).find((v) => v.id === a.agent.id)!;
    expect(Object.keys(view).some((k) => /deny/i.test(k))).toBe(false);
    expect((await x(a.port, "GET", `/x/v1/agents/${a.agent.id}/deny`, a.token)).status, "no deny route on the listener").toBe(404);
  });

  test("pause, Pause all and limits apply: inbox says why, reply and send get 423", async ({ request }) => {
    const a = await one(request);
    expect((await request.post(`/api/agents/${a.agent.id}/pause`, { data: {}, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await x(a.port, "GET", "/x/v1/inbox", a.token)).body).toMatchObject({ conversations: [], blocked: "paused" });
    expect((await x(a.port, "POST", `/x/v1/conversations/${a.agent.dmId}/messages`, a.token, { text: "hi" })).status).toBe(423);
    expect((await request.post(`/api/agents/${a.agent.id}/resume`, { data: {}, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await request.post("/api/pause", { data: {}, headers: { [CSRF]: csrf } })).status()).toBe(200);
    try {
      expect((await x(a.port, "GET", "/x/v1/inbox", a.token)).body.blocked).toBe("pause_all");
    } finally { expect((await request.post("/api/resume", { data: {}, headers: { [CSRF]: csrf } })).status()).toBe(200); }
  });

  test("no vault: a grant to an external agent is refused (grant_not_container)", async ({ request }) => {
    test.fail(true, "V server not on main yet");
    const a = await one(request);
    const e = await request.post("/api/vault", { data: { service: `svc${letters()}`, account: "qa@example.com", secret: `Canary${letters()}${letters()}` }, headers: { [CSRF]: csrf } });
    expect(e.status()).toBe(201);
    const g = await request.put(`/api/vault/${(await e.json()).id}/grants`, { data: { agentIds: [a.agent.id] }, headers: { [CSRF]: csrf } });
    expect(g.status()).toBe(400);
    expect((await g.json()).code).toBe("grant_not_container");
  });
});
