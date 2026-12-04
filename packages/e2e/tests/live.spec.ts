import http from "node:http";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, ECHO_DM, PORT, raw, serviceToken, signInAsOwner } from "./helpers";

// Web UI design §8 and §9 over the API: typing, agent status, activity, and Stop (spec 01.9).
// A turn is held open with the fake provider's block, so "working" and Stop are deterministic.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
type Ev = { id: number; type: string; [k: string]: unknown };

/** An event stream reader that keeps every frame until closed. */
function openStream(cookie: string, lastEventId?: number) {
  const events: Ev[] = [];
  let req: http.ClientRequest;
  const ready = new Promise<void>((resolve, reject) => {
    req = http.get({ host: "127.0.0.1", port: Number(PORT), path: "/api/events", headers: { cookie, ...(lastEventId !== undefined ? { "last-event-id": String(lastEventId) } : {}) } }, (res) => {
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
async function cookieOf(r: APIRequestContext) {
  return (await r.storageState()).cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}
const messages = async (r: APIRequestContext, id: string) => ((await (await r.get(`/api/conversations/${id}/messages`)).json()) as { messages: Array<{ seq: number; senderId: string; text: string }> }).messages;
const maxEventId = async (cookie: string) => {
  const s = openStream(cookie, 0); await s.ready; await new Promise((r) => setTimeout(r, 800)); s.close();
  return s.events.reduce((m, e) => Math.max(m, e.id), 0);
};

test.describe.configure({ mode: "serial" });
let csrf = "";
test.beforeEach(async ({ request }) => {
  csrf = (await signInAsOwner(request)).csrfToken;
  expect((await control("POST", "/api/test/reset")).status).toBe(200);
});
test.afterEach(async () => { await control("POST", "/api/test/release"); });

test("a turn shows typing on and working, then typing off and idle when it ends", async ({ request }) => {
  const s = openStream(await cookieOf(request)); await s.ready;
  expect((await control("POST", "/api/test/block")).status).toBe(200);
  await request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: `hi ${letters()}`, clientMessageId: `lv-${letters()}` }, headers: { [CSRF]: csrf } });
  await expect.poll(() => s.events.some((e) => e.type === "typing" && e.conversationId === ECHO_DM && e.on === true), { timeout: 5000 }).toBe(true);
  expect(s.events.some((e) => e.type === "agent" && e.agentId === "echo" && e.status === "working")).toBe(true);
  const agents = ((await (await request.get("/api/agents")).json()) as { agents: Array<{ id: string; status: string }> }).agents;
  expect(agents.find((a) => a.id === "echo")?.status).toBe("working");
  await control("POST", "/api/test/release");
  await expect.poll(() => s.events.some((e) => e.type === "typing" && e.conversationId === ECHO_DM && e.on === false), { timeout: 5000 }).toBe(true);
  await expect.poll(() => s.events.some((e) => e.type === "agent" && e.agentId === "echo" && e.status === "idle"), { timeout: 5000 }).toBe(true);
  s.close();
});

test("Stop ends a running turn, posts nothing from it, and the message is answered on the next turn", async ({ request }) => {
  const s = openStream(await cookieOf(request)); await s.ready;
  expect((await control("POST", "/api/test/block")).status).toBe(200);
  const first = `stop-me ${letters()}`;
  await request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: first, clientMessageId: `lv-${letters()}` }, headers: { [CSRF]: csrf } });
  await expect.poll(() => s.events.some((e) => e.type === "typing" && e.on === true), { timeout: 5000 }).toBe(true);
  const before = await messages(request, ECHO_DM);

  // Refusals first: no anti-forgery token, an unknown agent, no session.
  expect((await request.post("/api/agents/echo/stop", { data: {} })).status()).toBe(403);
  expect([403, 404]).toContain((await request.post("/api/agents/nobody/stop", { data: {}, headers: { [CSRF]: csrf } })).status());
  expect([401, 403, 404]).toContain((await raw("POST", "/api/agents/echo/stop", { origin: `http://127.0.0.1:${PORT}`, [CSRF]: csrf }, "{}")).status);

  const stop = await request.post("/api/agents/echo/stop", { data: {}, headers: { [CSRF]: csrf } });
  expect(stop.status()).toBe(200);
  await expect.poll(() => s.events.some((e) => e.type === "typing" && e.on === false), { timeout: 5000 }).toBe(true);
  await expect.poll(() => s.events.some((e) => e.type === "agent" && e.agentId === "echo" && e.status === "idle"), { timeout: 5000 }).toBe(true);
  await control("POST", "/api/test/release"); // the fake would now finish; its reply must not appear
  await new Promise((r) => setTimeout(r, 1000));
  expect(await messages(request, ECHO_DM), "nothing from the cancelled turn").toEqual(before);

  // The stopped message stays unseen and is delivered with the next one.
  const second = `after-stop ${letters()}`;
  await request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: second, clientMessageId: `lv-${letters()}` }, headers: { [CSRF]: csrf } });
  await expect.poll(async () => (await messages(request, ECHO_DM)).filter((m) => m.senderId === "echo").length, { timeout: 10_000 }).toBeGreaterThan(before.filter((m) => m.senderId === "echo").length);
  const turns = (JSON.parse((await control("GET", "/api/test/turns")).body) as { turns: Array<{ prompt: string }> }).turns;
  const last = turns[turns.length - 1]!.prompt;
  expect(last).toContain(first);
  expect(last).toContain(second);
  s.close();
});

test("an activity summary never carries message text or remembered text", async ({ request }) => {
  const s = openStream(await cookieOf(request)); await s.ready;
  const canary = `CANARY${letters()}`;
  await control("POST", "/api/test/script", { replies: [{ text: "ok", tools: [
    { name: "send_message", args: { conversationId: ECHO_DM, text: `secret ${canary}` } },
    { name: "remember", args: { text: `secret ${canary}` } },
  ] }] });
  await request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: "note this", clientMessageId: `lv-${letters()}` }, headers: { [CSRF]: csrf } });
  await expect.poll(() => s.events.filter((e) => e.type === "activity" && (e as any).item).length, { timeout: 5000 }).toBe(2);
  await expect.poll(() => s.events.filter((e) => e.type === "activity" && (e as any).update).length, { timeout: 5000, message: "every call ends" }).toBe(2);
  const acts = s.events.filter((e) => e.type === "activity");
  expect(JSON.stringify(acts)).not.toContain(canary);
  for (const a of acts.filter((e) => (e as any).item)) expect(String((a as any).item.summary).length).toBeLessThanOrEqual(120);
  s.close();
});

// Lead's decision on QA's point 2: typing, agent status and activity are live state, not history. They must not be
// written to the replayable event log, or a client resuming from before a turn replays stale "working" and old tool calls.
// Known defect at b0fb279 (publishEvent stores them in the events table): marked as failing until fixed; remove test.fail then.
test("a resuming client gets messages replayed, but no typing, agent status or activity", async ({ request }) => {
  test.fail(true, "live state is still written to the replayable event log (QA finding on b0fb279)");
  const cookie = await cookieOf(request);
  const from = await maxEventId(cookie);
  await control("POST", "/api/test/script", { replies: [{ text: "ok", tools: [{ name: "remember", args: { text: "x" } }] }] });
  await request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: `replay ${letters()}`, clientMessageId: `lv-${letters()}` }, headers: { [CSRF]: csrf } });
  await expect.poll(async () => (await messages(request, ECHO_DM)).at(-1)?.senderId, { timeout: 10_000 }).toBe("echo");
  const s = openStream(cookie, from); await s.ready; await new Promise((r) => setTimeout(r, 800)); s.close();
  expect(s.events.some((e) => e.type === "message"), "messages are replayed").toBe(true);
  expect(s.events.filter((e) => ["typing", "agent", "activity"].includes(e.type)).map((e) => e.type), "live state replayed").toEqual([]);
});
