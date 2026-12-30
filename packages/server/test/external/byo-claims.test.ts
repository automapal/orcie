// byo-agents §9.7 [automapal-orcie-be-4]: the server half of resumable claims. GET /x/v1/claims/:id answers only for the agent's own
// claim; GET /x/v1/claims?taskId= lists its claims for one Orcie task, newest first, at most 20. Done claims are kept
// EXTERNAL_LIMITS.claimKeepDays and survive a restart; `working {on:true, claimId, waiting:"session"}` puts a claim in
// waiting_session until the next renewal without waiting, a step or the reply. Tests 4, 6, 7 and the server half of test 1;
// the runner half (sessionBusy) is be-2's. Written before the code.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXTERNAL_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let dir: string; let srv: RunningServer;
const j = (r: Response) => r.json() as Promise<any>;
const start = () => startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 } });
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-claims-")); srv = await start(); });
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

const DAY = 86_400_000;
const serviceToken = () => readFileSync(join(dir, "data", "service-token"), "utf8").trim();
type S = { cookie: string; csrf: string; id: string };
async function login(): Promise<S> {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken as string, id: me.personId as string };
}
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
const ctl = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify(body) });
const x = (token: string, method: string, path: string, body?: unknown) =>
  fetch(`${srv.externalUrl!.replace(/\/x\/v1$/, "")}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
let n = 0;
const say = async (s: S, conv: string, text: string) => { await send(s, "POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `m${++n}` }); await srv.idle(); };
const agentTexts = async (s: S, conv: string) => ((await get(s, `/api/conversations/${conv}/messages`)).messages as any[]).filter((m) => m.senderRole === "agent").map((m) => m.text as string);
const advance = (ms: number) => ctl("/api/test/clock", { advanceMs: ms });
type A = { agent: { id: string; dmId: string }; token: string };
async function hire(s: S, name = "far"): Promise<A> {
  const r = await send(s, "POST", "/api/agents/external", { name });
  expect(r.status).toBe(201);
  return j(r);
}
/** The owner says something and the agent claims it; returns the claim id. */
async function claimed(s: S, a: A, text = "hello"): Promise<string> {
  await say(s, a.agent.dmId, text);
  const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
  expect(c.claimId).toMatch(/^[0-9a-f]{32}$/);
  return c.claimId as string;
}
const reply = (a: A, claimId: string, text: string) => x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId, text });
const working = (a: A, body: Record<string, unknown>) => x(a.token, "POST", "/x/v1/working", { conversationId: a.agent.dmId, ...body });
const claimOf = (a: A, id: string) => x(a.token, "GET", `/x/v1/claims/${id}`);
const task = async (agentId: string, createdBy: string): Promise<string> => {
  const r = await ctl("/api/test/task", { agentId, createdBy, title: "Look into it", text: "please" });
  expect(r.status).toBe(201);
  return (await j(r)).id as string;
};
const VIEW_KEYS = ["claimId", "conversationId", "expiresAt", "state"];

describe("claims (byo-agents §9.7)", () => {
  it("1 (server half). waiting_session: the card and GET /claims/:id say so throughout, the id stays, a step clears it, one reply posts", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    const typing: any[] = [];
    srv.store.onEvent((_id, json) => { const e = JSON.parse(json); if (e.type === "typing" && e.conversationId === dm) typing.push(e); });
    const id = await claimed(s, a);
    expect((await working(a, { on: true, claimId: id, waiting: "session" })).status).toBe(200);
    const { id: _eventId, ...card } = typing.at(-1);
    expect(card).toEqual({ type: "typing", conversationId: dm, agentId: a.agent.id, on: true, waiting: "session", queued: 0, claimId: id, claimAt: expect.any(String) });
    expect(await j(await claimOf(a, id))).toMatchObject({ claimId: id, state: "waiting_session" });
    // A message after the claim's upto is queued behind it; the next waiting renewal counts it, same claim id.
    await say(s, dm, "and another thing");
    expect((await working(a, { on: true, claimId: id, waiting: "session" })).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ on: true, waiting: "session", queued: 1 });
    expect(await j(await claimOf(a, id))).toMatchObject({ claimId: id, state: "waiting_session" });
    // The claim is still the open one: a second claim on the conversation is 409 claimed.
    expect((await x(a.token, "POST", "/x/v1/claim", { conversationId: dm })).status).toBe(409);
    // A step clears it.
    expect((await x(a.token, "POST", "/x/v1/progress", { conversationId: dm, claimId: id, step: "reading", status: "running" })).status).toBe(200);
    expect((await j(await claimOf(a, id))).state).toBe("open");
    expect(typing.at(-1)).not.toHaveProperty("waiting");
    // Back to waiting, then a renewal without waiting clears it too.
    expect((await working(a, { on: true, claimId: id, waiting: "session" })).status).toBe(200);
    expect((await j(await claimOf(a, id))).state).toBe("waiting_session");
    expect((await working(a, { on: true, claimId: id })).status).toBe(200);
    expect((await j(await claimOf(a, id))).state).toBe("open");
    const { id: _e2, ...plain } = typing.at(-1);
    expect(plain).toEqual({ type: "typing", conversationId: dm, agentId: a.agent.id, on: true, claimId: id, claimAt: expect.any(String), step: "reading", stepAt: expect.any(String) });
    // And the reply: waiting again, then one reply posts and the claim is done.
    expect((await working(a, { on: true, claimId: id, waiting: "session" })).status).toBe(200);
    const r = await reply(a, id, "hi back");
    expect(r.status).toBe(200);
    const v = await j(await claimOf(a, id));
    expect(v).toMatchObject({ claimId: id, state: "done", posted: { text: "hi back" } });
    expect(await agentTexts(s, dm)).toEqual(["hi back"]);
    expect(typing.at(-1)).toMatchObject({ on: false });
  });

  it("1b. waiting is only \"session\", needs on:true and an open claim id; anything else is 400 and leaves the claim as it was", async () => {
    const s = await login();
    const a = await hire(s);
    const id = await claimed(s, a);
    for (const body of [{ on: true, claimId: id, waiting: "other" }, { on: true, claimId: id, waiting: true }, { on: false, claimId: id, waiting: "session" }, { on: true, waiting: "session" }]) {
      const r = await working(a, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect((await j(r)).code).toBe("bad_body");
    }
    expect((await j(await claimOf(a, id))).state).toBe("open");
  });

  it("4. a restart between the reply and a repeated reply: one message, the same posted.seq", async () => {
    const s = await login();
    const a = await hire(s);
    const id = await claimed(s, a);
    const first = await j(await reply(a, id, "hi back"));
    expect(first.posted).toMatchObject({ seq: expect.any(Number), text: "hi back" });
    await srv.stop();
    srv = await start();
    const again = await reply(a, id, "hi back");
    expect(again.status).toBe(200);
    expect((await j(again)).posted.seq).toBe(first.posted.seq);
    const s2 = await login();
    expect(await agentTexts(s2, a.agent.dmId)).toEqual(["hi back"]);
    expect(await j(await claimOf(a, id))).toMatchObject({ state: "done", posted: { seq: first.posted.seq } });
  });

  it("1c. the card's claimId, claimAt and stepAt are the server's, kept across a restart [automapal-orcie-fe-3]", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    const typing: any[] = [];
    const listen = () => srv.store.onEvent((_id, json) => { const e = JSON.parse(json); if (e.type === "typing" && e.conversationId === dm && e.on) typing.push(e); });
    listen();
    const t0 = Date.parse((await j(await ctl("/api/test/clock", { advanceMs: 0 }))).now ?? new Date().toISOString());
    const id = await claimed(s, a);
    const progress = (step: string, status = "running") => x(a.token, "POST", "/x/v1/progress", { conversationId: dm, claimId: id, step, status });
    await advance(60_000);
    expect((await progress("reading")).status).toBe(200);
    const first = typing.at(-1);
    expect(first).toMatchObject({ claimId: id, step: "reading" });
    const claimAt = Date.parse(first.claimAt), readingAt = Date.parse(first.stepAt);
    expect(readingAt - claimAt).toBeGreaterThanOrEqual(60_000);
    expect(readingAt - claimAt).toBeLessThan(70_000);
    expect(Math.abs(claimAt - t0)).toBeLessThan(60_000);
    // A status update to the same step keeps its time; a new step starts a new one.
    await advance(30_000);
    expect((await progress("reading", "done")).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ claimAt: first.claimAt, stepAt: first.stepAt });
    expect((await progress("writing")).status).toBe(200);
    expect(Date.parse(typing.at(-1).stepAt) - readingAt).toBeGreaterThanOrEqual(30_000);
    expect(Date.parse(typing.at(-1).stepAt) - readingAt).toBeLessThan(40_000);
    const writing = typing.at(-1);
    // Restart: a renewal sends the same claim, step and times (nothing is taken from the clock now).
    await srv.stop();
    srv = await start();
    listen();
    await advance(45_000);
    expect((await working(a, { on: true, claimId: id })).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ claimId: id, claimAt: writing.claimAt, step: "writing", stepAt: writing.stepAt });
    expect(typing.at(-1)).not.toHaveProperty("waiting");
    // Waiting keeps them too.
    expect((await working(a, { on: true, claimId: id, waiting: "session" })).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ claimId: id, claimAt: writing.claimAt, stepAt: writing.stepAt, waiting: "session", queued: 0 });
  });

  it("4b. an open claim survives a restart with its id and state", async () => {
    const s = await login();
    const a = await hire(s);
    const id = await claimed(s, a);
    expect((await working(a, { on: true, claimId: id, waiting: "session" })).status).toBe(200);
    await srv.stop();
    srv = await start();
    expect(await j(await claimOf(a, id))).toMatchObject({ claimId: id, state: "waiting_session" });
    expect((await reply(a, id, "after restart")).status).toBe(200);
  });

  it(`6. a done claim is kept ${EXTERNAL_LIMITS.claimKeepDays} days: on day 6 a repeat returns the same posted; on day 8 it is 404 and nothing posts`, async () => {
    expect(EXTERNAL_LIMITS.claimKeepDays).toBe(7);
    const s = await login();
    const a = await hire(s);
    const id = await claimed(s, a);
    const first = await j(await reply(a, id, "hi back"));
    await advance(6 * DAY);
    const day6 = await reply(a, id, "hi back");
    expect(day6.status).toBe(200);
    expect((await j(day6)).posted).toEqual(first.posted);
    expect((await claimOf(a, id)).status).toBe(200);
    await advance(2 * DAY);
    const day8 = await reply(a, id, "hi back");
    expect(day8.status).toBe(404);
    expect((await j(day8)).code).toBe("not_found");
    expect((await claimOf(a, id)).status).toBe(404);
    // A new claim prunes the old row; the old id stays 404 and the new one works. (A fresh sign-in: 8 days outlast the session.)
    const s8 = await login();
    const id2 = await claimed(s8, a, "again");
    expect(id2).not.toBe(id);
    expect((await claimOf(a, id)).status).toBe(404);
    expect(await agentTexts(s8, a.agent.dmId)).toEqual(["hi back"]);
  });

  it("7. GET /claims/:id: own claim only, no extra text; released is 404; ?taskId= is own, newest first, at most 20", async () => {
    const s = await login();
    const a = await hire(s);
    const b = await hire(s, "other");
    const dm = a.agent.dmId;
    const id = await claimed(s, a, "a secret message");
    const r = await claimOf(a, id);
    expect(r.status).toBe(200);
    const v = await j(r);
    expect(Object.keys(v).sort()).toEqual(VIEW_KEYS);
    expect(v).toEqual({ claimId: id, conversationId: dm, state: "open", expiresAt: expect.any(String) });
    expect(Date.parse(v.expiresAt)).toBeGreaterThan(Date.now());
    expect(JSON.stringify(v)).not.toContain("secret");
    // Another agent's claim, an unknown id and a malformed id are all 404.
    for (const [tok, cid] of [[b.token, id], [a.token, "0".repeat(32)], [a.token, "nope"]] as const) {
      const o = await x(tok, "GET", `/x/v1/claims/${cid}`);
      expect(o.status, `${cid}`).toBe(404);
      expect((await j(o)).code).toBe("not_found");
    }
    // Done: state and the posted MessageView, nothing else.
    const posted = (await j(await reply(a, id, "hi back"))).posted;
    const done = await j(await claimOf(a, id));
    expect(Object.keys(done).sort()).toEqual([...VIEW_KEYS, "posted"].sort());
    expect(done).toMatchObject({ state: "done", posted });
    expect(JSON.stringify(done)).not.toContain("secret");
    // A NO_REPLY claim is done with posted null.
    const quiet = await claimed(s, a, "nothing to say");
    await reply(a, quiet, "NO_REPLY");
    expect(await j(await claimOf(a, quiet))).toMatchObject({ state: "done", posted: null });
    // Released (working on:false) is deleted: 404, like a pruned one.
    const rel = await claimed(s, a, "drop this");
    expect((await working(a, { on: false, claimId: rel })).status).toBe(200);
    expect((await claimOf(a, rel)).status).toBe(404);

    // ?taskId=: a claim made while the agent runs an Orcie task records the task's id.
    expect((await x(a.token, "GET", "/x/v1/claims")).status).toBe(400);
    expect(await j(await x(a.token, "GET", `/x/v1/claims?taskId=${id}`))).toEqual({ items: [] }); // made before any task
    const t = await task(a.agent.id, s.id);
    const ids: string[] = [];
    for (let i = 0; i < 22; i++) { const c = await claimed(s, a, `job ${i}`); await reply(a, c, `done ${i}`); ids.push(c); }
    const list = await j(await x(a.token, "GET", `/x/v1/claims?taskId=${encodeURIComponent(t)}`));
    expect(list.items).toHaveLength(20);
    expect(list.items.map((c: any) => c.claimId)).toEqual(ids.slice(-20).reverse());
    expect(list.items[0]).toMatchObject({ claimId: ids[21], conversationId: dm, taskId: t, state: "done", posted: { text: "done 21" } });
    expect(await j(await claimOf(a, ids[0]!))).toMatchObject({ taskId: t });
    // The claims made before the task carry no taskId.
    expect(await j(await claimOf(a, id))).not.toHaveProperty("taskId");
    // Another agent's task or an unknown task: an empty list, not an error.
    const tb = await task(b.agent.id, s.id);
    expect(await j(await x(a.token, "GET", `/x/v1/claims?taskId=${encodeURIComponent(tb)}`))).toEqual({ items: [] });
    expect(await j(await x(b.token, "GET", `/x/v1/claims?taskId=${encodeURIComponent(t)}`))).toEqual({ items: [] });
    expect(await j(await x(a.token, "GET", "/x/v1/claims?taskId=unknown"))).toEqual({ items: [] });
  });
});
