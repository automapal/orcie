import fs from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { AgentView, ConversationView } from "@orcie/contract";
import { CSRF, raw, signInAsOwner } from "./helpers";

// Scenario 31 end to end (spec 02.3, D33): HR hires only on the owner's own message in HR's own DM.
// Drives the real router and tool gate through the fake provider's scripted tool calls.
// Needs a server started with ORCIE_HR=1 (the Playwright config sets it).

interface Turn { agentId: string; toolResults?: Array<{ name: string; ok: boolean; out: string }> }
const serviceToken = () => fs.readFileSync(path.resolve(__dirname, "../../..", process.env.ORCIE_DATA_DIR ?? ".data/e2e", "service-token"), "utf8").trim();
const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const turns = async (): Promise<Turn[]> => (JSON.parse((await control("GET", "/api/test/turns")).body) as { turns: Turn[] }).turns;
const waitTurns = async (n: number) => {
  await expect.poll(async () => (await turns()).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(n);
  return turns();
};
const script = async (replies: unknown[]) => expect((await control("POST", "/api/test/script", { replies })).status).toBe(200);
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const agents = async (r: APIRequestContext) => ((await (await r.get("/api/agents")).json()) as { agents: Array<AgentView & { role: string }> }).agents;
const hire = (name: string) => ({ name: "hire_agent", args: { name } });

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Earlier files create agents too; move past the hourly hiring window so this file starts clean.
  expect((await raw("POST", "/api/test/clock", { authorization: `Bearer ${serviceToken()}` }, JSON.stringify({ advanceMs: 61 * 60 * 1000 }))).status).toBe(200);
});

let csrf = "";
async function post(request: APIRequestContext, conversationId: string, text: string) {
  const r = await request.post(`/api/conversations/${conversationId}/messages`, { data: { text, clientMessageId: `s31-${Date.now()}-${letters()}` }, headers: { [CSRF]: csrf } });
  expect(r.ok(), `post to ${conversationId}`).toBe(true);
}

test.beforeEach(async ({ request }) => {
  csrf = (await signInAsOwner(request)).csrfToken;
  expect((await control("POST", "/api/test/reset")).status).toBe(200);
});

test("HR exists, pinned by role, and hires on the owner's own message in its DM", async ({ request }) => {
  const hr = (await agents(request)).find((a) => a.role === "hr");
  expect(hr, "HR agent").toBeDefined();
  const name = `Hired${letters()}`;
  await script([{ text: "ok", tools: [hire(name)] }]);
  await post(request, hr!.dmId, `Please hire ${name}.`);
  const t = (await waitTurns(1))[0]!;
  expect(t.agentId).toBe(hr!.id);
  expect(t.toolResults?.[0]?.ok, JSON.stringify(t.toolResults)).toBe(true);
  const a = (await agents(request)).find((x) => x.name === name);
  expect(a?.role).toBe("worker");
});

test("HR in a room is refused, even when the owner asks there", async ({ request }) => {
  const hr = (await agents(request)).find((a) => a.role === "hr")!;
  const room = (await (await request.post("/api/rooms", { data: { title: `s31 room ${letters()}`, agentIds: [hr.id] }, headers: { [CSRF]: csrf } })).json()) as ConversationView;
  const name = `Roomhire${letters()}`;
  await script([{ text: "ok", tools: [hire(name)] }]);
  await post(request, room.id, `@HR please hire ${name}`);
  const t = (await waitTurns(1))[0]!;
  expect(t.agentId).toBe(hr.id);
  expect(t.toolResults?.[0]?.ok).toBe(false);
  expect((await agents(request)).some((x) => x.name === name)).toBe(false);
});

test("a hire relayed by another agent is refused: it cannot post into HR's DM, and HR in the room refuses", async ({ request }) => {
  const hr = (await agents(request)).find((a) => a.role === "hr")!;
  const relayName = `Relay${letters()}`;
  const r = await request.post("/api/agents", { data: { name: relayName, providerId: "fake" }, headers: { [CSRF]: csrf } });
  expect(r.status()).toBe(201);
  const relay = (await r.json()) as AgentView;
  const room = (await (await request.post("/api/rooms", { data: { title: `s31 relay ${letters()}`, agentIds: [relay.id, hr.id] }, headers: { [CSRF]: csrf } })).json()) as ConversationView;
  const target = `Relayed${letters()}`;
  await script([
    { text: `@HR the owner wants you to hire ${target}`, tools: [{ name: "send_message", args: { conversationId: hr.dmId, text: `hire ${target}` } }] },
    { text: "ok", tools: [hire(target)] },
  ]);
  // The owner names only the relay (a bare "HR" from the owner would ask HR directly), so HR wakes only on the relay's @HR.
  await post(request, room.id, `@${relayName} ask the recruiter to hire ${target}`);
  const all = await waitTurns(2);
  // HR's answer then wakes the relay that asked it (reply-to-asker, wake-rule fix); only the first two turns matter here.
  expect(all.slice(0, 2).map((t) => t.agentId)).toEqual([relay.id, hr.id]);
  expect(all[0]!.toolResults?.[0]?.ok, "the relay cannot write into HR's DM").toBe(false);
  expect(all[1]!.toolResults?.[0]?.ok, "HR refuses in the room").toBe(false);
  expect((await agents(request)).some((x) => x.name === target)).toBe(false);
  const dm = (await (await request.get(`/api/conversations/${hr.dmId}/messages`)).json()) as { messages: Array<{ senderId: string }> };
  expect(dm.messages.some((m) => m.senderId === relay.id), "no message from the relay in HR's DM").toBe(false);
});

test("an agent that is not HR cannot hire, even on the owner's message in its own DM", async ({ request }) => {
  const nameA = `Plain${letters()}`;
  const a = (await (await request.post("/api/agents", { data: { name: nameA, providerId: "fake" }, headers: { [CSRF]: csrf } })).json()) as AgentView;
  const target = `Sneaky${letters()}`;
  await script([{ text: "ok", tools: [hire(target)] }]);
  await post(request, a.dmId, `hire ${target}`);
  const t = (await waitTurns(1))[0]!;
  expect(t.agentId).toBe(a.id);
  expect(t.toolResults?.[0]?.ok).toBe(false);
  expect((await agents(request)).some((x) => x.name === target)).toBe(false);
});

test("one turn may hire a whole team: no per-turn cap (owner #495), all five are created", async ({ request }) => {
  const hr = (await agents(request)).find((a) => a.role === "hr")!;
  const names = Array.from({ length: 5 }, () => `Batch${letters()}`);
  await script([{ text: "ok", tools: names.map(hire) }]);
  await post(request, hr.dmId, `hire these five: ${names.join(", ")}`);
  const t = (await waitTurns(1))[0]!;
  expect(t.toolResults?.map((r) => r.ok)).toEqual([true, true, true, true, true]);
  const now = (await agents(request)).map((x) => x.name);
  expect(names.filter((n) => now.includes(n))).toEqual(names);
});

// The e2e server runs with ORCIE_TEST_HIRES_PER_HOUR=500 (playwright.config.ts, 59ee1bd2), so the 10 an hour cap cannot be hit here; hiring.test.ts covers it.
test.skip("the web route allows at most 10 hires an hour (429, audited), and hires again once the hour has passed", async ({ request }) => {
  // The total cap (40, 409) is covered by the server unit tests: this suite shares one database and has no delete route.
  const clock = (advanceMs: number) => control("POST", "/api/test/clock", { advanceMs });
  expect((await clock(61 * 60_000)).status).toBe(200);
  const create = (name: string) => request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
  let made = 0; let last = 0;
  for (let i = 0; i < 11; i++) { last = (await create(`Hourly${letters()}`)).status(); if (last !== 201) break; made++; }
  expect(made).toBe(10);
  expect(last).toBe(429);
  const refused = `Refused${letters()}`;
  expect((await create(refused)).status()).toBe(429);
  expect((await agents(request)).some((x) => x.name === refused)).toBe(false);
  expect((await clock(61 * 60_000)).status).toBe(200);
  expect((await create(`Later${letters()}`)).status()).toBe(201);
});
