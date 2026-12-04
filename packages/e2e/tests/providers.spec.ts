import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// P0a (plan row P, owner's rule; contract providers.ts, 9efdcf1, 2151b3b; built in ebc7600): QA's black-box cases.
// The provider is chosen at the hire and fixed after it; a hire for a provider that isn't signed in is refused, on the owner's
// route and through HR's hire_agent; a body naming providerId is refused, never ignored. `model_not_for_provider` needs a second
// shipped provider with a built-in list (the e2e server runs the test provider, which has none), so it waits for P1.

interface Turn { agentId: string; toolResults?: Array<{ name: string; ok: boolean; out: string }> }
interface Group { id: string; name: string; signedIn: boolean; models: string[]; defaultModel: string }
type Agent = { id: string; name: string; role?: string; providerId: string; model: string; dmId?: string };
const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const turns = async (): Promise<Turn[]> => (JSON.parse((await control("GET", "/api/test/turns")).body) as { turns: Turn[] }).turns;
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const agents = async (r: APIRequestContext) => ((await (await r.get("/api/agents")).json()) as { agents: Agent[] }).agents;
const groups = async (r: APIRequestContext) => ((await (await r.get("/api/models")).json()) as { providers: Group[] }).providers;

let csrf = "";
const made: Agent[] = [];
test.beforeAll(async () => { expect((await control("POST", "/api/test/clock", { advanceMs: 61 * 60_000 })).status).toBe(200); });
test.beforeEach(async ({ request }) => {
  csrf = (await signInAsOwner(request)).csrfToken;
  expect((await control("POST", "/api/test/reset")).status).toBe(200);
});
test.afterAll(async ({ request }) => {
  csrf = (await signInAsOwner(request)).csrfToken;
  for (const a of made) await request.post(`/api/agents/${a.id}/layoff`, { data: { confirm: a.name }, headers: { [CSRF]: csrf } });
  await control("POST", "/api/test/clock", { advanceMs: 61 * 60_000 });
});

test("GET /api/models: grouped by provider, each with signedIn and its own default; owner only", async ({ request }) => {
  const r = await request.get("/api/models");
  expect(r.status()).toBe(200);
  const body = (await r.json()) as { providers: Group[]; models?: string[] };
  expect(body.providers.length).toBeGreaterThan(0);
  const seen = new Set<string>();
  for (const g of body.providers) {
    expect(Object.keys(g).sort(), g.id).toEqual(["defaultModel", "id", "models", "name", "signedIn"]);
    expect(typeof g.signedIn).toBe("boolean");
    expect(g.models.length).toBeGreaterThan(0);
    expect(g.defaultModel).toBe(g.models[0]);
    for (const m of g.models) { expect(seen.has(m), `${m} is listed under two providers`).toBe(false); seen.add(m); }
  }
  expect(body.providers.map((g) => g.id)).toContain("claude");
  expect((await raw("GET", "/api/models")).status, "signed out").toBe(401);
});

// test.fail until the hire route answers provider_not_signed_in for a shipped provider that isn't set up on this server: today
// parseCreateAgent refuses it first as "unknown providerId" with no code (QA on ebc7600). Flip to test() with the fix.
test.fail("a hire for a provider that isn't signed in gets 400 provider_not_signed_in and creates nothing", async ({ request }) => {
  const out = (await groups(request)).filter((g) => !g.signedIn);
  test.skip(out.length === 0, "every shipped provider is signed in on this server");
  for (const g of out) {
    const name = `Pns${letters()}`;
    const r = await request.post("/api/agents", { data: { name, providerId: g.id, model: g.defaultModel }, headers: { [CSRF]: csrf } });
    expect(r.status(), await r.text()).toBe(400);
    expect((await r.json()).code).toBe("provider_not_signed_in");
    expect((await agents(request)).some((a) => a.name === name)).toBe(false);
  }
});

test("providerId is fixed after the hire: PATCH and PUT /resources naming it get 400 provider_fixed, even with the same value", async ({ request }) => {
  const name = `Pfx${letters()}`;
  const h = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
  expect(h.status(), await h.text()).toBe(201);
  const a = (await h.json()) as Agent;
  made.push(a);
  for (const providerId of ["claude", "fake", ""]) {
    const p = await request.patch(`/api/agents/${a.id}`, { data: { providerId }, headers: { [CSRF]: csrf } });
    expect(p.status(), `PATCH providerId=${providerId}`).toBe(400);
    expect((await p.json()).code).toBe("provider_fixed");
    const q = await request.put(`/api/agents/${a.id}/resources`, { data: { providerId }, headers: { [CSRF]: csrf } });
    expect(q.status(), `PUT providerId=${providerId}`).toBe(400);
    expect((await q.json()).code).toBe("provider_fixed");
  }
  // Mixed with a field that would otherwise be accepted: still refused whole, nothing stored.
  const before = (await agents(request)).find((x) => x.id === a.id)!;
  const mixed = await request.patch(`/api/agents/${a.id}`, { data: { providerId: "claude", profile: { role: "Changed" } }, headers: { [CSRF]: csrf } });
  expect((await mixed.json()).code).toBe("provider_fixed");
  const after = (await agents(request)).find((x) => x.id === a.id)!;
  expect(after.providerId).toBe("fake");
  expect(after).toEqual(before);
});

// test.fail for the same reason: HR gets "unknown providerId" (QA on ebc7600).
test.fail("HR's hire_agent gets the same refusal as a tool error with the code first, and hires nothing", async ({ request }) => {
  const out = (await groups(request)).filter((g) => !g.signedIn);
  test.skip(out.length === 0, "every shipped provider is signed in on this server");
  const hr = (await agents(request)).find((x) => x.role === "hr")!;
  const dm = hr.dmId ?? `dm-${hr.name.toLowerCase()}`;
  const name = `Hpn${letters()}`;
  expect((await control("POST", "/api/test/script", { replies: [{ text: "ok", tools: [
    { name: "hire_agent", args: { name, providerId: out[0]!.id, model: out[0]!.defaultModel } },
  ] }] })).status).toBe(200);
  const r = await request.post(`/api/conversations/${dm}/messages`, { data: { text: "please hire", clientMessageId: `pv-${Date.now()}-${letters()}` }, headers: { [CSRF]: csrf } });
  expect(r.ok(), await r.text()).toBe(true);
  await expect.poll(async () => (await turns()).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  const t = (await turns())[0]!;
  expect(t.toolResults?.map((x) => x.ok), JSON.stringify(t.toolResults)).toEqual([false]);
  expect(t.toolResults![0]!.out).toMatch(/^.{0,40}provider_not_signed_in/);
  expect((await agents(request)).some((a) => a.name === name)).toBe(false);
});
