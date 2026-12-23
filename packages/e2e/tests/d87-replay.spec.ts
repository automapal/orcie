import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// D87 release gate (lead, 2026-12-07): a replay of the owner's Shopper sequence (23:02-23:15).
// - A turn reads the web, which taints it.
// - Then "try again", "what did I just say?", "summary of what you have done" and one follow-up in a thread.
// It passes only if:
// - every follow-up sees the recent history, including messages older than the last 3;
// - no reply says it lacks the earlier part;
// - each owner message gets exactly one reply.
// It also covers a reset session (a profile edit) and a thread reply.
//
// "Sees" means the turn's prompt, or the provider session it resumes (followed back through sessionIn/sessionOut),
// contains the earlier message. The fake provider's replies are scripted, so the "no 'I don't have the earlier part'"
// check only has teeth with a real provider. With the fake, the history check on what the agent was given is the
// one that decides. D87 (bb4744c6) also splits taint: the reply written during the web turn is tainted, so the clean
// follow-ups' fresh session shows it in full since D93 (no placeholder); the owner's own messages stay visible.

interface Turn { seq: number; agentId: string; prompt: string; system?: string; sessionIn: string | null; sessionOut: string; toolResults?: Array<{ name: string; ok: boolean; out: string }> }
interface Msg { seq: number; senderRole: string; senderId: string; text: string; parentSeq?: number | null }

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const turns = async (): Promise<Turn[]> => (JSON.parse((await control("GET", "/api/test/turns")).body) as { turns: Turn[] }).turns;
/** The test provider keeps only its last turns: read new ones by seq, not by list position. */
const lastSeq = async () => (await turns()).at(-1)?.seq ?? 0;
const script = async (replies: unknown[]) => expect((await control("POST", "/api/test/script", { replies })).status).toBe(200);
const letters = () => Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const LOST = /don'?t have the earlier|no earlier messages|can'?t see (the )?(earlier|previous)|don'?t have (any )?(context|history)|no (prior|previous) (context|messages)/i;

let csrf = "";
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => { expect((await control("POST", "/api/test/clock", { advanceMs: 61 * 60_000 })).status).toBe(200); });
test.beforeEach(async ({ request }) => {
  csrf = (await signInAsOwner(request)).csrfToken;
  expect((await control("POST", "/api/test/reset")).status).toBe(200);
});

async function shopper(r: APIRequestContext) {
  const res = await r.post("/api/agents", { data: { name: `Shopper${letters()}`, providerId: "fake", profile: { role: "Shopper" } }, headers: { [CSRF]: csrf } });
  expect(res.status()).toBe(201);
  const a = (await res.json()) as { id: string; name: string; dmId: string };
  expect((await r.patch(`/api/agents/${a.id}`, { data: { web: true }, headers: { [CSRF]: csrf } })).status(), "web on, so WebFetch runs").toBe(200);
  return a;
}
const messages = async (r: APIRequestContext, conv: string): Promise<Msg[]> => {
  const all: Msg[] = [];
  const top = (await (await r.get(`/api/conversations/${conv}/messages`)).json()) as { messages: Msg[] };
  all.push(...top.messages);
  for (const m of top.messages) {
    const t = await r.get(`/api/conversations/${conv}/threads/${m.seq}`);
    if (t.ok()) for (const x of ((await t.json()) as { replies?: Msg[] }).replies ?? []) if (!all.some((y) => y.seq === x.seq)) all.push(x);
  }
  return all.sort((a, b) => a.seq - b.seq);
};
/** Posts one owner message and waits for its turn to finish and for its one reply. Returns the turn. */
async function say(r: APIRequestContext, conv: string, text: string, parentSeq?: number) {
  const before = await lastSeq();
  const agentBefore = (await messages(r, conv)).filter((m) => m.senderRole === "agent").length;
  const res = await r.post(`/api/conversations/${conv}/messages`, { data: { text, clientMessageId: `d87-${letters()}`, ...(parentSeq ? { parentSeq } : {}) }, headers: { [CSRF]: csrf } });
  expect(res.ok(), `post "${text}"`).toBe(true);
  const seq = ((await res.json()) as { message: { seq: number } }).message.seq;
  await expect.poll(lastSeq, { timeout: 20_000, message: `a turn for "${text}"` }).toBeGreaterThan(before);
  await expect.poll(async () => (await messages(r, conv)).filter((m) => m.senderRole === "agent").length, { timeout: 20_000, message: `a reply to "${text}"` }).toBeGreaterThan(agentBefore);
  await new Promise((ok) => setTimeout(ok, 1500)); // a second reply or a second turn would land in this window
  const t = (await turns()).filter((x) => x.seq > before);
  expect(t.length, `exactly one turn for "${text}"`).toBe(1);
  const replies = (await messages(r, conv)).filter((m) => m.senderRole === "agent").length - agentBefore;
  expect(replies, `exactly one reply to "${text}"`).toBe(1);
  return { turn: t[t.length - 1]!, seq };
}
/** Everything the agent was given for this turn: its prompt plus the prompts of the session it resumed, back to the start. */
function context(all: Turn[], t: Turn): string {
  const parts = [t.prompt];
  let at = t.sessionIn;
  for (let i = all.indexOf(t) - 1; at && i >= 0; i--) if (all[i]!.sessionOut === at && all[i]!.agentId === t.agentId) { parts.unshift(all[i]!.prompt); at = all[i]!.sessionIn; }
  return parts.join("\n");
}
async function sees(t: Turn, expected: string[], label: string, hidden: string[] = []) {
  const all = await turns();
  const ctx = context(all, all.find((x) => x.sessionOut === t.sessionOut && x.prompt === t.prompt) ?? t);
  for (const e of expected) expect(ctx, `${label}: the agent sees "${e}"`).toContain(e);
  for (const h of hidden) expect(ctx, `${label}: "${h}" stays out`).not.toContain(h);
}

test("D87 replay: after a web (tainted) turn, try again / what did I just say / summary / thread follow-up all see the history, one reply each", async ({ request }) => {
  const a = await shopper(request);
  const c = { h1: `KEYBOARD${letters()}`, h2: `BUDGET${letters()}`, h3: `DESK${letters()}`, web: `MONITOR${letters()}`, r1: `FOUNDIT${letters()}` };
  await script([`Noted ${c.h1}.`, `Noted ${c.h2}.`, `Noted ${c.h3}.`,
    { text: `I looked: ${c.r1}.`, tools: [{ name: "WebFetch", args: { url: "https://shop.example/monitors" } }] },
    "Trying again.", "You asked me to try again.", "Summary follows.", "Thread answer."]);
  // Older history first, so the later checks reach past the last 3 messages.
  await say(request, a.dmId, `I need a mechanical keyboard, code ${c.h1}`);
  await say(request, a.dmId, `My budget is 300, code ${c.h2}`);
  await say(request, a.dmId, `It goes on my standing desk, code ${c.h3}`);
  const web = await say(request, a.dmId, `Find me a 27-inch monitor on the web, code ${c.web}`);
  expect((web.turn.toolResults ?? []).map((x) => [x.name, x.ok]), "the web read ran (and taints this turn)").toEqual([["WebFetch", true]]);

  const again = await say(request, a.dmId, "try again");
  // D93: the fresh session after the web turn shows the web reply in full (taint, not hiding, protects), and no placeholder.
  await sees(again.turn, [c.web, c.h3, c.h2, c.h1, c.r1], "try again");
  expect(context(await turns(), again.turn), "no placeholder for the web reply").not.toContain("isn't shown");
  const just = await say(request, a.dmId, "what did I just say?");
  await sees(just.turn, ["try again", c.web, c.h1], "what did I just say");
  const summary = await say(request, a.dmId, "summary of what you have done");
  await sees(summary.turn, [c.h1, c.h2, c.h3, c.web, "try again", "what did I just say"], "summary");
  const thread = await say(request, a.dmId, "and the cheapest of those?", web.seq);
  await sees(thread.turn, [c.web, c.h1], "thread follow-up");

  const all = await messages(request, a.dmId);
  const owner = all.filter((m) => m.senderRole === "owner");
  const agent = all.filter((m) => m.senderRole === "agent");
  expect(agent.length, "one reply per owner message overall").toBe(owner.length);
  const threadReplies = agent.filter((m) => m.parentSeq === web.seq);
  expect(threadReplies.length, "the thread follow-up is answered once, in the thread").toBe(1);
  for (const m of agent) expect(m.text, "no reply says it lacks the earlier part").not.toMatch(LOST);
});

test("D87 replay: after a profile edit (the session is kept since #373) the agent still sees the history, and answers once", async ({ request }) => {
  const a = await shopper(request);
  const c = { h1: `SHOES${letters()}`, h2: `SIZE${letters()}`, h3: `COLOR${letters()}`, h4: `STORE${letters()}` };
  await script(["ok 1", "ok 2", "ok 3", "ok 4", "You said the store."]);
  for (const h of [c.h1, c.h2, c.h3, c.h4]) await say(request, a.dmId, `note ${h}`);
  const prev = (await turns()).at(-1)!;
  expect((await request.patch(`/api/agents/${a.id}`, { data: { profile: { role: "Shopper", description: `reset ${letters()}` } }, headers: { [CSRF]: csrf } })).status(), "a profile edit is accepted").toBe(200);
  const after = await say(request, a.dmId, "what did I just say?");
  expect(after.turn.sessionIn, "the session is kept across a profile edit (#373)").toBe(prev.sessionOut);
  await sees(after.turn, [c.h4, c.h3, c.h2, c.h1], "after the edit");
  for (const m of await messages(request, a.dmId)) if (m.senderRole === "agent") expect(m.text).not.toMatch(LOST);
});
