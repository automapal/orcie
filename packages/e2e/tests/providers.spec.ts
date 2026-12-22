import { expect, test, type APIRequestContext } from "@playwright/test";
import http from "node:http";
import { CSRF, PORT, raw, serviceToken, signInAsOwner } from "./helpers";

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
// #558: "local" is listed with no models of its own; its models are the registered endpoints' (own spec: p558), so these cases skip it.
const groups = async (r: APIRequestContext) => ((await (await r.get("/api/models")).json()) as { providers: Group[] }).providers.filter((g) => g.id !== "local");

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
  for (const g of body.providers.filter((x) => x.id !== "local")) {
    expect(Object.keys(g).sort(), g.id).toEqual(["defaultModel", "id", "models", "name", "signedIn"]);
    expect(typeof g.signedIn).toBe("boolean");
    expect(g.models.length).toBeGreaterThan(0);
    expect(g.defaultModel).toBe(g.models[0]);
    for (const m of g.models) { expect(seen.has(m), `${m} is listed under two providers`).toBe(false); seen.add(m); }
  }
  expect(body.providers.map((g) => g.id)).toContain("claude");
  expect((await raw("GET", "/api/models")).status, "signed out").toBe(401);
});

// A shipped provider that isn't set up on this server (QA on ebc7600; fixed by commander).
test("a hire for a provider that isn't signed in gets 400 provider_not_signed_in and creates nothing", async ({ request }) => {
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

test("D100: PATCH naming providerId gets 400 provider_via_resources; PUT /resources switches only with a valid provider and model", async ({ request }) => {
  const name = `Pfx${letters()}`;
  const h = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
  expect(h.status(), await h.text()).toBe(201);
  const a = (await h.json()) as Agent;
  made.push(a);
  for (const providerId of ["claude", "fake", ""]) {
    const p = await request.patch(`/api/agents/${a.id}`, { data: { providerId }, headers: { [CSRF]: csrf } });
    expect(p.status(), `PATCH providerId=${providerId}`).toBe(400);
    expect((await p.json()).code).toBe("provider_via_resources");
  }
  // A switch without a model, or to a provider nobody ships, is refused; its own provider is no change (a provider without a
  // built-in list takes the default list's models, P0).
  for (const data of [{ providerId: "" }, { providerId: "nope", model: "x" }, { providerId: "claude" }]) {
    const q = await request.put(`/api/agents/${a.id}/resources`, { data, headers: { [CSRF]: csrf } });
    expect(q.status(), `PUT ${JSON.stringify(data)}`).toBe(400);
  }
  expect((await request.put(`/api/agents/${a.id}/resources`, { data: { providerId: "fake", model: "sonnet" }, headers: { [CSRF]: csrf } })).status()).toBe(200);
  // Mixed with a field that would otherwise be accepted: still refused whole, nothing stored.
  const before = (await agents(request)).find((x) => x.id === a.id)!;
  const mixed = await request.patch(`/api/agents/${a.id}`, { data: { providerId: "claude", profile: { role: "Changed" } }, headers: { [CSRF]: csrf } });
  expect((await mixed.json()).code).toBe("provider_via_resources");
  const after = (await agents(request)).find((x) => x.id === a.id)!;
  expect(after.providerId).toBe("fake");
  expect(after).toEqual(before);
});

// The same through HR (QA on ebc7600; fixed by commander).
test("HR's hire_agent gets the same refusal as a tool error with the code first, and hires nothing", async ({ request }) => {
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

// P0b reset (b) (2151b3b, built in eedba06): only the provider's own "model not found" code moves an agent to its provider's
// default model, with one agent.model_reset audit row and one note in its DM; a transient failure never touches the model, and
// a second "model not found" on the default adds nothing.
test("model reset: transient keeps the model; model_not_found moves to the default once, with one audit row and one DM note", async ({ request }) => {
  type Msg = { senderId: string; text: string };
  const msgs = async (id: string) => ((await (await request.get(`/api/conversations/${id}/messages`)).json()) as { messages: Msg[] }).messages;
  const resets = async (id: string) => ((await (await request.get("/api/audit?kind=agent.model_reset&limit=500")).json()).entries as Array<{ agentId?: string }>).filter((e) => e.agentId === id).length;
  const name = `Pmr${letters()}`;
  const h = await request.post("/api/agents", { data: { name, providerId: "fake", model: "opus" }, headers: { [CSRF]: csrf } });
  expect(h.status(), await h.text()).toBe(201);
  const a = (await h.json()) as Agent & { dmId: string };
  made.push(a);
  const model = async () => (await agents(request)).find((x) => x.id === a.id)!.model;
  expect(await model()).toBe("opus");
  const say = async (text: string) => {
    const r = await request.post(`/api/conversations/${a.dmId}/messages`, { data: { text, clientMessageId: `pr-${Date.now()}-${letters()}` }, headers: { [CSRF]: csrf } });
    expect(r.ok(), await r.text()).toBe(true);
  };
  const systemCount = async () => (await msgs(a.dmId)).filter((m) => m.senderId === "system").length;

  // Transient: a notice, and nothing else changes.
  let sys = await systemCount();
  expect((await control("POST", "/api/test/script", { replies: [{ fail: "transient" }] })).status).toBe(200);
  await say("one");
  await expect.poll(systemCount, { timeout: 15_000 }).toBeGreaterThan(sys);
  expect(await model()).toBe("opus");
  expect(await resets(a.id)).toBe(0);

  // model_not_found: moved to the default, one audit row, one DM note naming both models.
  sys = await systemCount();
  expect((await control("POST", "/api/test/script", { replies: [{ fail: "model_not_found" }] })).status).toBe(200);
  await say("two");
  await expect.poll(model, { timeout: 15_000 }).toBe("fake-default");
  expect(await resets(a.id)).toBe(1);
  const notes = (await msgs(a.dmId)).filter((m) => m.senderId === "system" && m.text.includes("no longer exists at its provider"));
  expect(notes.length).toBe(1);
  expect(notes[0]!.text).toContain("opus");
  expect(notes[0]!.text).toContain("fake-default");

  // The next turn runs on the default.
  expect((await control("POST", "/api/test/reset")).status).toBe(200);
  expect((await control("POST", "/api/test/script", { replies: ["ok"] })).status).toBe(200);
  await say("three");
  await expect.poll(async () => (await turns()).filter((t) => t.agentId === a.id).length, { timeout: 15_000 }).toBeGreaterThan(0);
  expect(((await turns()).filter((t) => t.agentId === a.id).at(-1) as Turn & { model?: string }).model).toBe("fake-default");

  // A second model_not_found, already on the default: no new row, no new note.
  // (Its notice repeats an earlier one and is deduplicated, so wait for the agent's next good turn instead: turns run in order.)
  expect((await control("POST", "/api/test/reset")).status).toBe(200);
  expect((await control("POST", "/api/test/script", { replies: [{ fail: "model_not_found" }, "ok"] })).status).toBe(200);
  await say("four");
  await say("five");
  await expect.poll(async () => (await turns()).filter((t) => t.agentId === a.id).length, { timeout: 15_000 }).toBeGreaterThan(0);
  expect(await model()).toBe("fake-default");
  expect(await resets(a.id)).toBe(1);
  expect((await msgs(a.dmId)).filter((m) => m.senderId === "system" && m.text.includes("no longer exists at its provider")).length).toBe(1);
});

// provider_signed_out (lead's ruling, option a; built in 9d10e72): the status is in GET /api/agents and in `agent` events, set on
// sign-out and cleared on sign-in for every agent on that provider; a refused turn's notice carries noticeCode; nothing is
// deleted; a paused agent still reads provider_signed_out (the pause shows on the page, not in the status).
type Ev = { id: number; type: string; agentId?: string; status?: string };
function openStream(cookie: string) {
  const events: Ev[] = [];
  let req: http.ClientRequest;
  const ready = new Promise<void>((resolve, reject) => {
    req = http.get({ host: "127.0.0.1", port: Number(PORT), path: "/api/events", headers: { cookie } }, (res) => {
      let buf = "";
      res.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const f = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = /^data: (.*)$/m.exec(f);
          if (data) events.push(JSON.parse(data[1]!) as Ev);
        }
      });
      resolve();
    });
    req.on("error", reject);
  });
  return { events, ready, close: () => req.destroy() };
}

test("provider_signed_out: set and cleared in the view and the stream, notice coded, nothing deleted", async ({ request }) => {
  const name = `Pso${letters()}`;
  const h = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
  expect(h.status(), await h.text()).toBe(201);
  const a = (await h.json()) as Agent & { dmId: string };
  made.push(a);
  const view = async () => (await agents(request)).find((x) => x.id === a.id) as (Agent & { status: string; paused?: true }) | undefined;
  const cookie = (await request.storageState()).cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const s = openStream(cookie);
  await s.ready;
  const mine = (st: string) => s.events.filter((e) => e.type === "agent" && e.agentId === a.id && e.status === st).length;
  try {
    expect((await view())!.status).not.toBe("provider_signed_out");
    expect((await control("POST", "/api/test/provider-login", { signedIn: false })).status).toBe(200);
    await expect.poll(async () => (await view())!.status, { timeout: 10_000 }).toBe("provider_signed_out");
    await expect.poll(() => mine("provider_signed_out"), { timeout: 10_000 }).toBeGreaterThan(0);

    // A message while signed out: refused with a coded notice; the agent and its DM stay.
    const before = (await (await request.get(`/api/conversations/${a.dmId}/messages`)).json()).messages.length as number;
    const r = await request.post(`/api/conversations/${a.dmId}/messages`, { data: { text: "hello?", clientMessageId: `ps-${Date.now()}-${letters()}` }, headers: { [CSRF]: csrf } });
    expect(r.ok(), await r.text()).toBe(true);
    type M = { senderId: string; noticeCode?: string };
    await expect.poll(async () => ((await (await request.get(`/api/conversations/${a.dmId}/messages`)).json()).messages as M[]).some((m) => m.senderId === "system" && m.noticeCode === "provider_signed_out"), { timeout: 10_000 }).toBe(true);
    expect(((await (await request.get(`/api/conversations/${a.dmId}/messages`)).json()).messages as M[]).length).toBeGreaterThan(before);
    expect(await view()).toBeDefined();

    // Sign in again: cleared in the view and with an event, and the same agent answers.
    const signedOutEvents = mine("provider_signed_out");
    expect((await control("POST", "/api/test/provider-login", { signedIn: true })).status).toBe(200);
    await expect.poll(async () => (await view())!.status, { timeout: 10_000 }).not.toBe("provider_signed_out");
    await expect.poll(() => s.events.filter((e) => e.type === "agent" && e.agentId === a.id && e.status !== "provider_signed_out").length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(mine("provider_signed_out")).toBe(signedOutEvents);
    expect((await control("POST", "/api/test/reset")).status).toBe(200);
    expect((await control("POST", "/api/test/script", { replies: ["back"] })).status).toBe(200);
    await request.post(`/api/conversations/${a.dmId}/messages`, { data: { text: "again", clientMessageId: `ps-${Date.now()}-${letters()}` }, headers: { [CSRF]: csrf } });
    await expect.poll(async () => (await turns()).filter((t) => t.agentId === a.id).length, { timeout: 15_000 }).toBeGreaterThan(0);
  } finally {
    s.close();
    await control("POST", "/api/test/provider-login", { signedIn: true });
  }
});

// The lead's ruling (option a, revised): a paused, signed-out agent still reads provider_signed_out, with `paused` set (1651388).
test("provider_signed_out while paused: the status still reads provider_signed_out, with paused set", async ({ request }) => {
  const name = `Psp${letters()}`;
  const h = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
  expect(h.status(), await h.text()).toBe(201);
  const a = (await h.json()) as Agent;
  made.push(a);
  const view = async () => (await agents(request)).find((x) => x.id === a.id) as (Agent & { status: string; paused?: true });
  try {
    expect((await request.post(`/api/agents/${a.id}/pause`, { data: {}, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await control("POST", "/api/test/provider-login", { signedIn: false })).status).toBe(200);
    expect((await view()).paused).toBe(true);
    await expect.poll(async () => (await view()).status, { timeout: 5_000 }).toBe("provider_signed_out");
  } finally {
    await control("POST", "/api/test/provider-login", { signedIn: true });
    await request.post(`/api/agents/${a.id}/resume`, { data: {}, headers: { [CSRF]: csrf } });
  }
});
