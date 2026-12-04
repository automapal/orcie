import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, PORT, raw, serviceToken, signInAsOwner } from "./helpers";

// Per-agent pause and daily limits (spec 06.2, D41; QA's failing cases, written before the code to the commander's contract
// in #automapal). Owner only with CSRF and a passed-2FA session; 404 for an unknown or laid-off agent.
//   GET /api/agents/:id/limits, PUT /api/agents/:id/limits {dailyTokens?, dailyActions?} (whole number or null; tokens
//   1000..100,000,000, actions 1..100,000; defaults 5,000,000 and 1,000), POST /api/agents/:id/pause {} and /resume {}.
//   D42: pause and limits apply to every agent, autonomy off included; changing autonomy does not lift a pause. Audit kinds agent.pause, agent.resume, agent.limits; repeats write
//   nothing. At or over a limit no turn starts and the DM gets one system notice; an action is one tool call, checked during
//   the turn too (cancelled, nothing posted, message stays unread); a raised limit or resume wakes the agent.
// Marked as expected to fail until the step lands; remove the beforeEach test.fail line in that commit.
const PENDING = "per-agent pause and daily limits not on main yet";

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
let csrf = "";

type Msg = { seq: number; senderId: string; text: string; kind?: string };
const messages = async (r: APIRequestContext, id: string) => ((await (await r.get(`/api/conversations/${id}/messages`)).json()) as { messages: Msg[] }).messages;
const turns = async () => (JSON.parse((await control("GET", "/api/test/turns")).body) as { turns: Array<{ agentId: string }> }).turns;
const turnsOf = async (id: string) => (await turns()).filter((t) => t.agentId === id).length;
const audit = async (r: APIRequestContext, kind: string, id: string) =>
  ((await (await r.get(`/api/audit?kind=${kind}&limit=500`)).json()).entries as Array<{ agentId?: string; detail: string }>).filter((e) => e.agentId === id);
const post = (r: APIRequestContext, path: string, data: unknown = {}, headers: Record<string, string> = { [CSRF]: csrf }) => r.post(path, { data: data as object, headers });
const say = (r: APIRequestContext, dm: string, text: string) => post(r, `/api/conversations/${dm}/messages`, { text, clientMessageId: `al-${letters()}` });

async function agent(r: APIRequestContext, autonomy: "off" | "supervised" = "off") {
  const res = await post(r, "/api/agents", { name: `Lim${letters()}`, providerId: "fake" });
  expect(res.status(), await res.text()).toBe(201);
  const a = (await res.json()) as { id: string; name: string; dmId: string };
  if (autonomy !== "off") expect((await r.put(`/api/agents/${a.id}/autonomy`, { data: { level: autonomy }, headers: { [CSRF]: csrf } })).status()).toBe(200);
  return a;
}
const replies = async (r: APIRequestContext, a: { id: string; dmId: string }) => (await messages(r, a.dmId)).filter((m) => m.senderId === a.id).length;

test.describe("per-agent pause and daily limits (06.2)", () => {
  test.describe.configure({ mode: "serial" });
  // This spec hires about nine agents; moving the test clock past the hourly hire window before and after keeps it from
  // using up the 10-an-hour cap for the specs around it.
  const nextHour = async () => expect((await control("POST", "/api/test/clock", { advanceMs: 61 * 60_000 })).status).toBe(200);
  test.beforeAll(nextHour);
  test.afterAll(nextHour);
  test.beforeEach(async ({ request }) => {
    test.fail(true, PENDING);
    csrf = (await signInAsOwner(request)).csrfToken;
    expect((await control("POST", "/api/test/reset")).status).toBe(200);
  });
  test.afterEach(async () => { await control("POST", "/api/test/release"); });

  test("only the owner, with CSRF; unknown and laid-off agents are 404", async ({ request, playwright }) => {
    const a = await agent(request);
    expect((await post(request, `/api/agents/${a.id}/pause`, {}, {})).status()).toBe(403);
    expect((await request.put(`/api/agents/${a.id}/limits`, { data: { dailyActions: 5 } })).status()).toBe(403);
    const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    expect((await ctx.post("/api/test/login", { data: { as: "person", email: `lim-${letters()}@example.com` }, headers: { authorization: `Bearer ${serviceToken()}` } })).status()).toBe(200);
    const m = await (await ctx.get("/api/session")).json();
    for (const [method, path] of [["GET", `/api/agents/${a.id}/limits`], ["PUT", `/api/agents/${a.id}/limits`], ["POST", `/api/agents/${a.id}/pause`], ["POST", `/api/agents/${a.id}/resume`]] as const) {
      const res = await ctx.fetch(path, { method, data: method === "GET" ? undefined : (method === "PUT" ? { dailyActions: 5 } : {}), headers: { [CSRF]: m.csrfToken } });
      expect([401, 403], `${method} ${path}`).toContain(res.status());
    }
    await ctx.dispose();
    expect((await request.get("/api/agents/no-such-agent/limits")).status()).toBe(404);
    expect((await post(request, "/api/agents/no-such-agent/pause")).status()).toBe(404);
    expect((await post(request, `/api/agents/${a.id}/layoff`, { confirm: a.name })).status()).toBe(200);
    expect((await request.get(`/api/agents/${a.id}/limits`)).status()).toBe(404);
    expect((await post(request, `/api/agents/${a.id}/pause`)).status()).toBe(404);
  });

  test("GET limits shows the defaults, the day's usage and the next 00:00 UTC", async ({ request }) => {
    const a = await agent(request);
    const l = await (await request.get(`/api/agents/${a.id}/limits`)).json();
    expect(l).toMatchObject({ agentId: a.id, autonomy: "off", paused: false, dailyTokens: null, dailyActions: null, effectiveDailyTokens: 5_000_000, effectiveDailyActions: 1000, usedTokens: 0, usedActions: 0 });
    expect(l.resetsAt).toMatch(/T00:00:00(\.000)?Z$/);
    expect(l.overLimit).toBeUndefined();
  });

  test("the limits body is closed and bounded: refusals change nothing and write no audit row", async ({ request }) => {
    const a = await agent(request);
    const before = await (await request.get(`/api/agents/${a.id}/limits`)).json();
    for (const b of [{}, { dailyActions: 5, x: 1 }, { dailyTokens: 999 }, { dailyTokens: 100_000_001 }, { dailyActions: 0 }, { dailyActions: 100_001 },
      { dailyActions: 1.5 }, { dailyActions: -1 }, { dailyActions: "5" }, { dailyTokens: true }]) {
      expect((await request.put(`/api/agents/${a.id}/limits`, { data: b, headers: { [CSRF]: csrf } })).status(), JSON.stringify(b)).toBe(400);
    }
    expect(await (await request.get(`/api/agents/${a.id}/limits`)).json()).toEqual(before);
    expect(await audit(request, "agent.limits", a.id)).toEqual([]);
    expect((await request.put(`/api/agents/${a.id}/limits`, { data: { dailyActions: 50 }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await request.put(`/api/agents/${a.id}/limits`, { data: { dailyActions: 50 }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await audit(request, "agent.limits", a.id)).length, "a repeat writes no row").toBe(1);
    expect((await request.put(`/api/agents/${a.id}/limits`, { data: { dailyActions: null }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await (await request.get(`/api/agents/${a.id}/limits`)).json()).effectiveDailyActions).toBe(1000);
  });

  test("D42: an agent at autonomy off can be paused, and changing its autonomy does not lift the pause", async ({ request }) => {
    const a = await agent(request, "off");
    expect((await post(request, `/api/agents/${a.id}/pause`)).status()).toBe(200);
    expect((await (await request.get(`/api/agents/${a.id}/limits`)).json()).paused).toBe(true);
    for (const level of ["supervised", "off"]) {
      expect((await request.put(`/api/agents/${a.id}/autonomy`, { data: { level }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      expect((await (await request.get(`/api/agents/${a.id}/limits`)).json()).paused, `still paused after autonomy ${level}`).toBe(true);
    }
    await say(request, a.dmId, `hello ${letters()}`);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await replies(request, a), "a paused agent at off is not woken").toBe(0);
    expect((await audit(request, "agent.pause", a.id)).length).toBe(1);
    expect((await post(request, `/api/agents/${a.id}/resume`)).status()).toBe(200);
    await expect.poll(() => replies(request, a), { timeout: 10_000 }).toBe(1);
  });

  test("pause cancels the running turn and posts nothing; while paused nothing wakes it; resume answers once", async ({ request }) => {
    const a = await agent(request);
    const other = await agent(request);
    expect((await control("POST", "/api/test/block")).status).toBe(200);
    await say(request, a.dmId, `first ${letters()}`);
    await expect.poll(() => turnsOf(a.id), { timeout: 10_000 }).toBe(1);
    const t0 = Date.now();
    expect((await post(request, `/api/agents/${a.id}/pause`)).status()).toBe(200);
    await expect.poll(async () => (await (await request.get("/api/agents")).json()).agents.find((x: { id: string }) => x.id === a.id)?.status, { timeout: 5000 }).not.toBe("working");
    expect(Date.now() - t0).toBeLessThan(5000);
    await control("POST", "/api/test/release");
    await say(request, a.dmId, `second ${letters()}`);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await replies(request, a), "nothing from the cancelled turn, nothing while paused").toBe(0);
    expect(await turnsOf(a.id), "no new turn while paused").toBe(1);
    await say(request, other.dmId, `still here ${letters()}`);
    await expect.poll(() => replies(request, other), { timeout: 10_000 }).toBe(1);
    expect((await post(request, `/api/agents/${a.id}/pause`)).status()).toBe(200);
    expect((await audit(request, "agent.pause", a.id)).length, "a repeated pause writes nothing").toBe(1);
    expect((await post(request, `/api/agents/${a.id}/resume`)).status()).toBe(200);
    await expect.poll(() => replies(request, a), { timeout: 10_000 }).toBe(1);
    await new Promise((r) => setTimeout(r, 1000));
    expect(await replies(request, a), "woken once, not once per message").toBe(1);
    expect((await audit(request, "agent.resume", a.id)).length).toBe(1);
  });

  test("Pause all and a per-agent pause are separate: resuming all does not resume a paused agent", async ({ request }) => {
    const a = await agent(request);
    expect((await post(request, `/api/agents/${a.id}/pause`)).status()).toBe(200);
    expect((await post(request, "/api/pause")).status()).toBe(200);
    try {
      await say(request, a.dmId, `hello ${letters()}`);
      expect((await post(request, `/api/agents/${a.id}/resume`)).status()).toBe(200);
      await new Promise((r) => setTimeout(r, 1500));
      expect(await replies(request, a), "Pause all still holds").toBe(0);
    } finally { expect((await post(request, "/api/resume")).status()).toBe(200); }
    await expect.poll(() => replies(request, a), { timeout: 10_000 }).toBe(1);
    expect((await post(request, `/api/agents/${a.id}/pause`)).status()).toBe(200);
    expect((await post(request, "/api/pause")).status()).toBe(200);
    expect((await post(request, "/api/resume")).status()).toBe(200);
    await say(request, a.dmId, `again ${letters()}`);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await replies(request, a), "the per-agent pause survives Resume all").toBe(1);
  });

  test("the action limit: a turn that goes over is cancelled with nothing posted; no turn starts after; one notice; raising wakes it", async ({ request }) => {
    const a = await agent(request);
    expect((await request.put(`/api/agents/${a.id}/limits`, { data: { dailyActions: 1 }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await control("POST", "/api/test/script", { replies: [{ text: "over the limit", tools: [{ name: "promise_list", args: {} }, { name: "promise_list", args: {} }] }] })).status).toBe(200);
    await say(request, a.dmId, `work ${letters()}`);
    await expect.poll(async () => (await (await request.get(`/api/agents/${a.id}/limits`)).json()).overLimit, { timeout: 10_000 }).toBe("actions");
    expect(await replies(request, a), "nothing from the cancelled turn").toBe(0);
    const started = await turnsOf(a.id);
    await say(request, a.dmId, `more ${letters()}`);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await turnsOf(a.id), "no turn starts while over the limit").toBe(started);
    const notices = (await messages(request, a.dmId)).filter((m) => m.senderId !== a.id && /limit/i.test(m.text) && m.kind === "system");
    expect(notices.length, "one system notice, not one per message").toBe(1);
    expect((await request.put(`/api/agents/${a.id}/limits`, { data: { dailyActions: null }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    await expect.poll(() => replies(request, a), { timeout: 10_000 }).toBe(1);
  });
});
