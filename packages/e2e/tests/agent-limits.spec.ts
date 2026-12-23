import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, PORT, raw, serviceToken, signInAsOwner } from "./helpers";

// Per-agent pause and daily limits (spec 06.2, D41; QA's failing cases, written before the code to the commander's contract
// in #automapal). Owner only with CSRF and a passed-2FA session; 404 for an unknown or laid-off agent.
//   GET /api/agents/:id/limits, PUT /api/agents/:id/limits {dailyTokens?, dailyActions?} (whole number or null; tokens
//   1000..100,000,000, actions 1..100,000; defaults 5,000,000 and 1,000), POST /api/agents/:id/pause {} and /resume {}.
//   D42: pause and limits apply to every agent, autonomy off included; changing autonomy does not lift a pause. Audit kinds agent.pause, agent.resume, agent.limits; repeats write
//   nothing. At or over a limit no turn starts and the DM gets one system notice; an action is one tool call, checked during
//   the turn too (cancelled, nothing posted, message stays unread); a raised limit or resume wakes the agent.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
let csrf = "";

const post = (r: APIRequestContext, path: string, data: unknown = {}, headers: Record<string, string> = { [CSRF]: csrf }) => r.post(path, { data: data as object, headers });

async function agent(r: APIRequestContext, autonomy: "off" | "supervised" = "off") {
  const res = await post(r, "/api/agents", { name: `Lim${letters()}`, providerId: "fake" });
  expect(res.status(), await res.text()).toBe(201);
  const a = (await res.json()) as { id: string; name: string; dmId: string };
  if (autonomy !== "off") expect((await r.put(`/api/agents/${a.id}/autonomy`, { data: { level: autonomy }, headers: { [CSRF]: csrf } })).status()).toBe(200);
  return a;
}

test.describe("per-agent pause and daily limits (06.2)", () => {
  test.describe.configure({ mode: "serial" });
  // This spec hires about nine agents; moving the test clock past the hourly hire window before and after keeps it from
  // using up the 10-an-hour cap for the specs around it.
  const nextHour = async () => expect((await control("POST", "/api/test/clock", { advanceMs: 61 * 60_000 })).status).toBe(200);
  test.beforeAll(nextHour);
  test.afterAll(nextHour);
  test.beforeEach(async ({ request }) => {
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
});
