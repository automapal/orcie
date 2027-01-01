// [automapal-orcie-be-2] byo-agents §9.2: a lease on the batch. `claim` hands out the unseen messages under a claim id with a TTL;
// `reply`/`ack` by claim id are idempotent; a lapsed claim is offered again with the same id and `upto`. Server tests on the
// test clock, runner tests with a fake CLI.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { EXTERNAL_CLIENT, EXTERNAL_DEVICE_LIMITS, EXTERNAL_LIMITS, compareExternalVersions } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const TOOL = createRequire(import.meta.url).resolve("@orcie/tools/orcie-external");
let dir: string; let srv: RunningServer; let child: ChildProcess | undefined;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-claim-"));
  srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 } });
});
afterEach(async () => { if (child) await stop(child); child = undefined; await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

const serviceToken = () => readFileSync(join(dir, "data", "service-token"), "utf8").trim();
async function login() {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
type S = { cookie: string; csrf: string };
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
const x = (token: string, method: string, path: string, body?: unknown) =>
  fetch(`${srv.externalUrl!.replace(/\/x\/v1$/, "")}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
let n = 0;
const say = async (s: S, conv: string, text: string) => { await send(s, "POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `m${++n}` }); await srv.idle(); };
const msgs = async (s: S, conv: string) => ((await get(s, `/api/conversations/${conv}/messages`)).messages as any[]);
const agentTexts = async (s: S, conv: string) => (await msgs(s, conv)).filter((m) => m.senderRole === "agent").map((m) => m.text as string);
const advance = (ms: number) => fetch(`${srv.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify({ advanceMs: ms }) });
const inboxIds = async (token: string) => ((await j(await x(token, "GET", "/x/v1/inbox"))).conversations as any[]).map((c) => c.conversationId as string);
async function hire(s: S, name = "remote") {
  const r = await send(s, "POST", "/api/agents/external", { name });
  expect(r.status).toBe(201);
  return j(r) as Promise<{ agent: { id: string; dmId: string }; token: string }>;
}

describe("claim lease (byo-agents §9.2)", () => {
  it("1. claim returns the batch and an id; a second claim is 409 claimed; another conversation is free", async () => {
    const s = await login();
    const a = await hire(s);
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Ops", agentIds: [a.agent.id] }));
    await say(s, a.agent.dmId, "one"); await say(s, a.agent.dmId, "two"); await say(s, room.id, "room one");
    const r = await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId });
    expect(r.status).toBe(200);
    const c = await j(r);
    expect(c.claimId).toMatch(/^[0-9a-f]{32}$/);
    expect(c.ttlMs).toBe(EXTERNAL_LIMITS.claimTtlMs);
    expect(c.messages.map((m: any) => m.text)).toEqual(["one", "two"]);
    expect(c.upto).toBe(c.messages.at(-1).seq);
    const again = await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId });
    expect(again.status).toBe(409);
    const ab = await j(again);
    expect(ab.code).toBe("claimed");
    expect(ab.retryAfterMs).toBeGreaterThan(0);
    expect(ab.retryAfterMs).toBeLessThanOrEqual(EXTERNAL_LIMITS.claimTtlMs);
    // The inbox lists only conversations with no open claim.
    expect(await inboxIds(a.token)).toEqual([room.id]);
    const other = await x(a.token, "POST", "/x/v1/claim", { conversationId: room.id });
    expect(other.status).toBe(200);
    expect((await j(other)).claimId).not.toBe(c.claimId);
    // Audited once per new claim, with the upto and never the text.
    const audit = (await get(s, "/api/audit?kind=external.claim")).entries as any[];
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain("room one");
    // Old and new body shapes do not mix.
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: c.claimId, upto: c.upto, text: "x" })).status).toBe(400);
    expect((await x(a.token, "POST", "/x/v1/ack", { conversationId: a.agent.dmId, claimId: c.claimId, upto: c.upto })).status).toBe(400);
  });

  it("2. reply twice with one claim id posts once, and both carry the same posted.seq", async () => {
    const s = await login();
    const a = await hire(s);
    await say(s, a.agent.dmId, "hello");
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    const r1 = await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: c.claimId, text: "hi back" });
    expect(r1.status).toBe(200);
    const p1 = (await j(r1)).posted;
    const r2 = await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: c.claimId, text: "hi back" });
    expect(r2.status).toBe(200);
    expect((await j(r2)).posted.seq).toBe(p1.seq);
    expect(await agentTexts(s, a.agent.dmId)).toEqual(["hi back"]);
    // Done: the conversation is read up to the claim, and a new claim has nothing to give.
    expect(await inboxIds(a.token)).toEqual([]);
    expect((await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }))).claimId).toBeNull();
    // ack is idempotent the same way.
    await say(s, a.agent.dmId, "again");
    const c2 = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    for (let i = 0; i < 2; i++) expect((await x(a.token, "POST", "/x/v1/ack", { conversationId: a.agent.dmId, claimId: c2.claimId })).status).toBe(200);
    expect(await agentTexts(s, a.agent.dmId)).toEqual(["hi back"]);
    expect(await inboxIds(a.token)).toEqual([]);
  });

  it("3. a lapsed claim comes back with the same id and upto, without the newer message", async () => {
    const s = await login();
    const a = await hire(s);
    await say(s, a.agent.dmId, "first");
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    await say(s, a.agent.dmId, "later");
    await advance(EXTERNAL_LIMITS.claimTtlMs + 1000);
    expect(await inboxIds(a.token)).toEqual([a.agent.dmId]);
    const r = await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId });
    expect(r.status).toBe(200);
    const again = await j(r);
    expect(again.claimId).toBe(c.claimId);
    expect(again.upto).toBe(c.upto);
    expect(again.messages.map((m: any) => m.text)).toEqual(["first"]);
    // Offered again, not a new claim: still one audit entry.
    expect(((await get(s, "/api/audit?kind=external.claim")).entries as any[])).toHaveLength(1);
    // Answering it reads up to its upto only: "later" is the next claim.
    await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: c.claimId, text: "ok" });
    const next = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    expect(next.claimId).not.toBe(c.claimId);
    expect(next.messages.map((m: any) => m.text)).toEqual(["later"]);
  });

  it("4. working {on:true, claimId} renews; a done or foreign claim id is 404", async () => {
    const s = await login();
    const a = await hire(s), b = await hire(s, "other");
    await say(s, a.agent.dmId, "go");
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    await advance(EXTERNAL_LIMITS.claimTtlMs - 60_000);
    expect((await x(a.token, "POST", "/x/v1/working", { conversationId: a.agent.dmId, on: true, claimId: c.claimId })).status).toBe(200);
    await advance(120_000); // past the first expiry, inside the renewed one
    expect((await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId })).status).toBe(409);
    expect(await inboxIds(a.token)).toEqual([]);
    // Another agent's claim id, on its own conversation.
    await say(s, b.agent.dmId, "hi b");
    const cb = await j(await x(b.token, "POST", "/x/v1/claim", { conversationId: b.agent.dmId }));
    expect((await x(a.token, "POST", "/x/v1/working", { conversationId: a.agent.dmId, on: true, claimId: cb.claimId })).status).toBe(404);
    await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: c.claimId, text: "done" });
    expect((await x(a.token, "POST", "/x/v1/working", { conversationId: a.agent.dmId, on: true, claimId: c.claimId })).status).toBe(404);
    // Plain working without a claim id still works.
    expect((await x(a.token, "POST", "/x/v1/working", { conversationId: a.agent.dmId, on: false })).status).toBe(200);
  });

  it("5. a foreign agent's or another conversation's claim id is 404; nothing posted, nothing advanced", async () => {
    const s = await login();
    const a = await hire(s), b = await hire(s, "other");
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Ops", agentIds: [a.agent.id] }));
    await say(s, a.agent.dmId, "for a"); await say(s, room.id, "in room"); await say(s, b.agent.dmId, "for b");
    const ca = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    const cb = await j(await x(b.token, "POST", "/x/v1/claim", { conversationId: b.agent.dmId }));
    // b's claim id in a's own conversation, and a's DM claim id used on the room.
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: cb.claimId, text: "nope" })).status).toBe(404);
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: room.id, claimId: ca.claimId, text: "nope" })).status).toBe(404);
    expect((await x(a.token, "POST", "/x/v1/ack", { conversationId: room.id, claimId: ca.claimId })).status).toBe(404);
    expect((await x(b.token, "POST", "/x/v1/ack", { conversationId: b.agent.dmId, claimId: ca.claimId })).status).toBe(404);
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: "0".repeat(32), text: "nope" })).status).toBe(404);
    for (const conv of [a.agent.dmId, room.id, b.agent.dmId]) expect(await agentTexts(s, conv)).toEqual([]);
    // Nothing advanced: after the claims lapse, everything is still unseen.
    await advance(EXTERNAL_LIMITS.claimTtlMs + 1000);
    expect((await inboxIds(a.token)).sort()).toEqual([a.agent.dmId, room.id].sort());
    expect(await inboxIds(b.token)).toEqual([b.agent.dmId]);
  });

  it("8. Pause all with an open claim: reply is 423 blocked and the claim stays open", async () => {
    const s = await login();
    const a = await hire(s);
    await say(s, a.agent.dmId, "hold on");
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    expect((await send(s, "POST", "/api/pause", {})).status).toBeLessThan(300);
    const r = await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: c.claimId, text: "late" });
    expect(r.status).toBe(423);
    expect((await j(r)).code).toBe("blocked");
    expect((await send(s, "POST", "/api/resume", {})).status).toBeLessThan(300);
    expect((await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId })).status).toBe(409);
    const ok = await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: c.claimId, text: "now" });
    expect(ok.status).toBe(200);
    expect(await agentTexts(s, a.agent.dmId)).toEqual(["now"]);
  });

  it("9. working {on:false, claimId} releases the claim unread: the next claim is new and takes newer messages", async () => {
    const s = await login();
    const a = await hire(s);
    await say(s, a.agent.dmId, "first");
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    await say(s, a.agent.dmId, "second");
    expect((await x(a.token, "POST", "/x/v1/working", { conversationId: a.agent.dmId, on: false, claimId: c.claimId })).status).toBe(200);
    expect(await inboxIds(a.token)).toEqual([a.agent.dmId]);
    const next = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    expect(next.claimId).not.toBe(c.claimId);
    expect(next.messages.map((m: any) => m.text)).toEqual(["first", "second"]);
    // The released id is gone: replying under it is 404 and posts nothing.
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: c.claimId, text: "late" })).status).toBe(404);
    expect(await agentTexts(s, a.agent.dmId)).toEqual([]);
  });

  const claimBlocked = async (token: string, conv: string, why: string) => {
    const r = await x(token, "POST", "/x/v1/claim", { conversationId: conv });
    expect(r.status).toBe(423);
    const b = await j(r);
    expect(b).toMatchObject({ code: "blocked", blocked: why });
    expect(b.messages).toBeUndefined();
    expect(JSON.stringify(b)).not.toContain("secret plan");
  };

  it("10. Pause all: claim is 423 blocked, hands over no text and makes no claim", async () => {
    const s = await login();
    const a = await hire(s);
    await say(s, a.agent.dmId, "secret plan");
    expect((await send(s, "POST", "/api/pause", {})).status).toBeLessThan(300);
    await claimBlocked(a.token, a.agent.dmId, "pause_all");
    expect(((await get(s, "/api/audit?kind=external.claim")).entries as any[])).toHaveLength(0);
    expect(((await get(s, "/api/audit?kind=external.refused")).entries as any[]).map((e) => e.detail)).toContain("claim while pause_all");
    expect((await send(s, "POST", "/api/resume", {})).status).toBeLessThan(300);
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    expect(c.messages.map((m: any) => m.text)).toEqual(["secret plan"]);
  });

  it("11. the agent's own pause: claim is 423, and a lapsed claim is not renewed until resume", async () => {
    const s = await login();
    const a = await hire(s), b = await hire(s, "other");
    await say(s, a.agent.dmId, "secret plan"); await say(s, b.agent.dmId, "for b");
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    await advance(EXTERNAL_LIMITS.claimTtlMs + 1000);
    expect((await send(s, "POST", `/api/agents/${a.agent.id}/pause`, {})).status).toBeLessThan(300);
    await claimBlocked(a.token, a.agent.dmId, "paused");
    // Only a is stopped.
    expect((await x(b.token, "POST", "/x/v1/claim", { conversationId: b.agent.dmId })).status).toBe(200);
    expect((await send(s, "POST", `/api/agents/${a.agent.id}/resume`, {})).status).toBeLessThan(300);
    // Not renewed while paused: still lapsed, so it comes back with the same id.
    const again = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    expect(again.claimId).toBe(c.claimId);
    expect(again.messages.map((m: any) => m.text)).toEqual(["secret plan"]);
  });
});

// [automapal-orcie-be-2] byo-agents §9.3: steps the agent publishes under a claim. Stored with the claim, never as messages;
// attached to the reply when it posts, dropped by an ack, NO_REPLY or release.
describe("progress steps (byo-agents §9.3)", () => {
  const P = "/x/v1/progress";
  async function claimed(s: S, a: { agent: { dmId: string }; token: string }, text = "go") {
    await say(s, a.agent.dmId, text);
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    expect(c.claimId).toMatch(/^[0-9a-f]{32}$/);
    return c.claimId as string;
  }
  const step = (a: { agent: { dmId: string }; token: string }, claimId: string, extra: Record<string, unknown>) =>
    x(a.token, "POST", P, { conversationId: a.agent.dmId, claimId, ...extra });
  const lastAgent = async (s: S, conv: string) => (await msgs(s, conv)).filter((m) => m.senderRole === "agent").at(-1);

  it("1. two calls with one step make one row with the last status and ms; the 31st step is 429 too_many_steps", async () => {
    const s = await login();
    const a = await hire(s);
    const id = await claimed(s, a);
    const r = await step(a, id, { step: "read the file", status: "running" });
    expect(r.status).toBe(200);
    expect(await j(r)).toEqual({ ok: true });
    expect((await step(a, id, { step: "read the file", status: "done", ms: 1200 })).status).toBe(200);
    for (let i = 2; i <= EXTERNAL_LIMITS.stepsPerClaim; i++) expect((await step(a, id, { step: `s${i}`, status: "done", ms: 1 })).status).toBe(200);
    const over = await step(a, id, { step: "one too many", status: "done" });
    expect(over.status).toBe(429);
    expect((await j(over)).code).toBe("too_many_steps");
    // An existing step still updates when the list is full.
    expect((await step(a, id, { step: "s2", status: "failed", ms: 5 })).status).toBe(200);
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: id, text: "done" })).status).toBe(200);
    const steps = (await lastAgent(s, a.agent.dmId)).steps as any[];
    expect(steps).toHaveLength(EXTERNAL_LIMITS.stepsPerClaim);
    expect(steps[0]).toEqual({ step: "read the file", status: "done", ms: 1200 });
    expect(steps[1]).toEqual({ step: "s2", status: "failed", ms: 5 });
    expect(steps.map((x) => x.step)).not.toContain("one too many");
  });

  it("2. steps attach to the reply only, in first-call order; an ack, NO_REPLY or release leaves none", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    // Ack drops them.
    let id = await claimed(s, a, "first");
    await step(a, id, { step: "dropped by ack", status: "done" });
    expect((await x(a.token, "POST", "/x/v1/ack", { conversationId: dm, claimId: id })).status).toBe(200);
    // NO_REPLY drops them.
    id = await claimed(s, a, "second");
    await step(a, id, { step: "dropped by NO_REPLY", status: "done" });
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: dm, claimId: id, text: "NO_REPLY" })).status).toBe(200);
    // Release drops them.
    id = await claimed(s, a, "third");
    await step(a, id, { step: "dropped by release", status: "done" });
    expect((await x(a.token, "POST", "/x/v1/working", { conversationId: dm, on: false, claimId: id })).status).toBe(200);
    // The reply carries its own claim's steps, in first-call order, and only it.
    id = (await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: dm }))).claimId;
    await step(a, id, { step: "plan", status: "running" });
    await step(a, id, { step: "search", status: "done", ms: 300, publicNote: "found 3 matches" });
    await step(a, id, { step: "plan", status: "done", ms: 40_700 });
    await step(a, id, { step: "lint", status: "skipped" });
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: dm, claimId: id, text: "answer" })).status).toBe(200);
    const agent = (await msgs(s, dm)).filter((m) => m.senderRole === "agent");
    expect(agent.map((m) => m.text)).toEqual(["answer"]);
    expect(agent[0].steps).toEqual([
      { step: "plan", status: "done", ms: 40_700 },
      { step: "search", status: "done", ms: 300, publicNote: "found 3 matches" },
      { step: "lint", status: "skipped" },
    ]);
    expect(JSON.stringify(await msgs(s, dm))).not.toMatch(/dropped by/);
    // A plain send_message carries no steps; a done claim takes no more.
    expect((await step(a, id, { step: "late", status: "done" })).status).toBe(404);
    expect((await x(a.token, "POST", `/x/v1/conversations/${dm}/messages`, { text: "aside" })).status).toBe(200);
    expect((await lastAgent(s, dm)).steps).toBeUndefined();
  });

  it("3. a step is not a message: lastSeq unchanged, no wake, no action counted, absent from read_room", async () => {
    const s = await login();
    const a = await hire(s), b = await hire(s, "watcher");
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Ops", agentIds: [a.agent.id, b.agent.id] }));
    await say(s, room.id, "go");
    const id = (await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: room.id }))).claimId;
    // b has the owner message; take it so b's inbox is empty.
    const bc = await j(await x(b.token, "POST", "/x/v1/claim", { conversationId: room.id }));
    expect((await x(b.token, "POST", "/x/v1/ack", { conversationId: room.id, claimId: bc.claimId })).status).toBe(200);
    expect(await inboxIds(b.token)).toEqual([]);
    const lastSeq = async () => ((await get(s, "/api/conversations")).conversations as any[]).find((c) => c.id === room.id).lastSeq as number;
    const seq0 = await lastSeq();
    await send(s, "PUT", `/api/agents/${a.agent.id}/limits`, { dailyActions: 1 });
    for (let i = 0; i < 5; i++) expect((await x(a.token, "POST", P, { conversationId: room.id, claimId: id, step: `secret step ${i}`, status: "done" })).status).toBe(200);
    expect(await lastSeq()).toBe(seq0);
    expect(await inboxIds(b.token)).toEqual([]);
    expect((await j(await x(a.token, "GET", "/x/v1/inbox"))).blocked).toBeUndefined();
    const rr = await j(await x(a.token, "GET", `/x/v1/conversations/${room.id}/messages`));
    expect(JSON.stringify(rr)).not.toContain("secret step");
    expect(JSON.stringify(await msgs(s, room.id))).not.toContain("secret step");
    // The one daily action is still there for the reply.
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: room.id, claimId: id, text: "answer" })).status).toBe(200);
  });

  it("4. bad bodies are 400: multi-line step, publicNote of 501, unknown status, negative ms, an extra key; a live token is refused", async () => {
    const s = await login();
    const a = await hire(s);
    const id = await claimed(s, a);
    const bad = [
      { step: "one\ntwo", status: "done" },
      { step: "ok", status: "done", publicNote: "n".repeat(501) },
      { step: "ok", status: "finished" },
      { step: "ok", status: "done", ms: -1 },
      { step: "ok", status: "done", extra: 1 },
      { step: "", status: "done" },
      { step: "s".repeat(81), status: "done" },
      { step: "ok", status: "done", ms: 86_400_001 },
      { step: "ok", status: "done", ms: 1.5 },
      { status: "done" },
    ];
    for (const b of bad) {
      const r = await step(a, id, b);
      expect(r.status, JSON.stringify(b)).toBe(400);
      expect((await j(r)).code).toBe("bad_body");
    }
    expect((await x(a.token, "POST", P, { conversationId: a.agent.dmId, step: "ok", status: "done" })).status).toBe(400);
    expect((await step(a, "0".repeat(32), { step: "ok", status: "done" })).status).toBe(404);
    expect((await step(a, id, { step: "ok", status: "done", publicNote: "n".repeat(500), ms: 86_400_000 })).status).toBe(200);
    const live = await step(a, id, { step: "leak", status: "done", publicNote: `see ${a.token}` });
    expect(live.status).toBe(400);
    expect((await j(live)).code).toBe("contains_token");
    // #1631 gap 6 [automapal-orcie-fe-3]: any other key in a note is stored redacted.
    expect((await step(a, id, { step: "note", status: "done", publicNote: `used sk-ant-${"b".repeat(24)} here` })).status).toBe(200);
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: id, text: "done" })).status).toBe(200);
    const stored = (await lastAgent(s, a.agent.dmId)).steps as any[];
    expect(stored.map((x) => x.step)).toEqual(["ok", "note"]);
    expect(stored[1].publicNote).toBe("used [token:anthropic] here");
  });

  it("5. at most 60 progress calls a minute per agent, inside the 120; the typing line carries the latest step", async () => {
    const s = await login();
    const a = await hire(s);
    const id = await claimed(s, a);
    const typing: any[] = [];
    srv.store.onEvent((_id, json) => { const e = JSON.parse(json); if (e.type === "typing" && e.conversationId === a.agent.dmId) typing.push(e); });
    expect((await step(a, id, { step: "first look", status: "running" })).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ on: true, step: "first look" }); // the typing line names the latest step
    for (let i = 1; i < EXTERNAL_LIMITS.progressPerMinute; i++) expect((await step(a, id, { step: "loop", status: "running", ms: i })).status).toBe(200);
    const over = await step(a, id, { step: "loop", status: "done" });
    expect(over.status).toBe(429);
    expect((await j(over)).code).toBe("rate_limited");
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: id, text: "done" })).status).toBe(200);
    expect((await lastAgent(s, a.agent.dmId)).steps).toEqual([{ step: "first look", status: "running" }, { step: "loop", status: "running", ms: EXTERNAL_LIMITS.progressPerMinute - 1 }]);
    expect(typing.at(-1)).toMatchObject({ on: false });
  });

  it("6. a lapsed claim offered again drops the dead turn's steps; a live renew keeps them (lead #7366)", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    const id = await claimed(s, a);
    await step(a, id, { step: "kept by renew", status: "done" });
    expect((await x(a.token, "POST", "/x/v1/working", { conversationId: dm, on: true, claimId: id })).status).toBe(200);
    await step(a, id, { step: "dead turn", status: "running" });
    await advance(EXTERNAL_LIMITS.claimTtlMs + 1000);
    const again = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: dm }));
    expect(again.claimId).toBe(id);
    await step(a, id, { step: "new turn", status: "done", ms: 10 });
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: dm, claimId: id, text: "done" })).status).toBe(200);
    expect((await lastAgent(s, dm)).steps).toEqual([{ step: "new turn", status: "done", ms: 10 }]);
  });
});

// --- the runner ---
const until = async (f: () => Promise<boolean>, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out"); };
function fakeCli() {
  // Logs each call's message lines; "slow" takes two seconds; answers "echo: <last line>".
  const f = join(dir, "fake-cli.mjs");
  writeFileSync(f, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
let s = ""; for await (const c of process.stdin) s += c;
const lines = s.split("\\n").filter((l) => /^\\[[^\\]]*\\] /.test(l)).map((l) => l.replace(/^\\[[^\\]]*\\] /, ""));
appendFileSync(${JSON.stringify(join(dir, "calls.log"))}, JSON.stringify(lines) + "\\n");
const last = lines.at(-1) ?? "";
if (last === "slow") await new Promise((r) => setTimeout(r, 2000));
console.log(JSON.stringify({ type: "result", is_error: false, result: "echo: " + last, session_id: "sess-1" }));
`);
  chmodSync(f, 0o755);
  return f;
}
const calls = () => (existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]) : []);
const runner = (token: string) => spawn(process.execPath, [TOOL, "run"], { env: { ...process.env, ORCIE_URL: srv.externalUrl!, ORCIE_TOKEN: token, ORCIE_AGENT_CMD: fakeCli(), ORCIE_EXTERNAL_STATE: join(dir, "state") }, stdio: "ignore" });
async function stop(p: ChildProcess) { if (p.exitCode !== null) return; const done = new Promise((r) => p.once("exit", r)); p.kill(); await done; }

describe("runner with claims (byo-agents §9.2)", () => {
  it("6. killed after the CLI answered and the claim was saved: on restart the reply posts once and the CLI does not run again", async () => {
    const s = await login();
    const a = await hire(s);
    await say(s, a.agent.dmId, "question");
    // What a runner leaves when killed after the CLI answered and the answer was saved, before the reply went out.
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    mkdirSync(join(dir, "state"), { recursive: true, mode: 0o700 });
    const stateFile = join(dir, "state", `${a.agent.id}.json`);
    writeFileSync(stateFile, JSON.stringify({ sessions: {}, pending: { [a.agent.dmId]: { claimId: c.claimId, text: "saved answer" } } }), { mode: 0o600 });
    child = runner(a.token);
    await until(async () => (await agentTexts(s, a.agent.dmId)).includes("saved answer"));
    await until(async () => !JSON.parse(readFileSync(stateFile, "utf8")).pending?.[a.agent.dmId]);
    await stop(child);
    // Killed after the reply but before the state was cleared: the replay is a repeat and posts nothing.
    writeFileSync(stateFile, JSON.stringify({ sessions: {}, pending: { [a.agent.dmId]: { claimId: c.claimId, text: "saved answer" } } }), { mode: 0o600 });
    child = runner(a.token);
    await until(async () => !JSON.parse(readFileSync(stateFile, "utf8")).pending?.[a.agent.dmId]);
    await stop(child);
    expect(await agentTexts(s, a.agent.dmId)).toEqual(["saved answer"]);
    expect(calls()).toEqual([]);
    expect(await inboxIds(a.token)).toEqual([]);
  });

  it("7. ten messages posted during a turn come in the next claims in seq order, none lost, none twice", async () => {
    const s = await login();
    const a = await hire(s);
    child = runner(a.token);
    await say(s, a.agent.dmId, "slow");
    await until(async () => calls().length === 1);
    for (let i = 1; i <= 10; i++) await say(s, a.agent.dmId, `m${i}`);
    await until(async () => (await agentTexts(s, a.agent.dmId)).includes("echo: m10"));
    const later = calls().slice(1).flat();
    expect(later).toEqual(Array.from({ length: 10 }, (_, i) => `m${i + 1}`));
    expect((await agentTexts(s, a.agent.dmId))[0]).toBe("echo: slow");
    expect(await inboxIds(a.token)).toEqual([]);
  });
});

// [automapal-orcie-be-2] #1661 slice 1 (d1661-external-registry.md §7): hello, bye, the X-Orcie-Device header and the state rule,
// on the test clock. Each agent stays under the 120 calls a minute of real time; hello is 10 a minute on the test clock.
describe("device registry (d1661)", () => {
  const xd = (token: string, device: string, method: string, path: string, body?: unknown) =>
    fetch(`${srv.externalUrl!.replace(/\/x\/v1$/, "")}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-orcie-device": device }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const hb = (deviceId: string, extra: Record<string, unknown> = {}) => ({ deviceId, deviceName: "studio", clientVersion: "1.4.0", adapters: [{ name: "codex", output: "codex-jsonl" }], capabilities: ["claim", "progress", "ask", "session", "teleport"], ...extra });
  const hello = (token: string, body: unknown) => x(token, "POST", "/x/v1/hello", body);
  const reg = (agentId: string) => srv.externalDevicesForTest!.registry(agentId);
  const dev = (agentId: string, id: string) => reg(agentId).devices.find((d) => d.deviceId === id);
  const restartWith = async (client: { minVersion: string; recommendedVersion: string }) => {
    await srv.stop();
    srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0, client } });
  };

  it("1. a full hello is 200 with accepted = the intersection; unknown capabilities are ignored; an extra key or an adapter cmd is 400", async () => {
    const s = await login();
    const a = await hire(s);
    const id = randomUUID();
    const r = await hello(a.token, hb(id));
    expect(r.status).toBe(200);
    expect(await j(r)).toEqual({ accepted: ["claim", "progress", "ask", "session"], minVersion: EXTERNAL_CLIENT.minVersion, recommendedVersion: EXTERNAL_CLIENT.recommendedVersion, heartbeatMs: EXTERNAL_DEVICE_LIMITS.heartbeatMs });
    const d = dev(a.agent.id, id)!;
    expect(d).toMatchObject({ name: "studio", clientVersion: "1.4.0", state: "online", adapters: [{ name: "codex", output: "codex-jsonl" }], sessions: [{ conversationId: null, adapter: "codex", lastClaimAt: null }] });
    expect(d.offlineReason).toBeUndefined();
    expect((await hello(a.token, { ...hb(randomUUID()), extra: 1 })).status).toBe(400);
    expect((await hello(a.token, hb(randomUUID(), { adapters: [{ name: "codex", output: "codex-jsonl", cmd: "codex" }] }))).status).toBe(400);
    expect((await hello(a.token, hb("not-a-uuid"))).status).toBe(400);
    expect(reg(a.agent.id).devices).toHaveLength(1);
    // A restart with the same id updates the same row.
    expect((await hello(a.token, hb(id, { clientVersion: "1.5.0", deviceName: "studio\u0007two" }))).status).toBe(200);
    expect(reg(a.agent.id).devices.map((x) => [x.name, x.clientVersion])).toEqual([["studiotwo", "1.5.0"]]);
  });

  it("1b. accepted is what the runner asked for, within what this server supports: [claim] gets [claim]", async () => {
    const s = await login();
    const a = await hire(s);
    const r = await hello(a.token, hb(randomUUID(), { capabilities: ["claim"] }));
    expect(r.status).toBe(200);
    expect((await j(r)).accepted).toEqual(["claim"]);
    expect((await j(await hello(a.token, hb(randomUUID(), { capabilities: [] })))).accepted).toEqual([]);
  });

  it("2. versions: below min is 426 and the row says upgrade_required; below recommended is 200 with notice; 1.10.0 > 1.9.0; the 21st online device is 429 until one says bye", async () => {
    await restartWith({ minVersion: "1.2.0", recommendedVersion: "1.4.0" });
    const s = await login();
    const a = await hire(s);
    const old = randomUUID();
    const r = await hello(a.token, hb(old, { clientVersion: "1.1.9" }));
    expect(r.status).toBe(426);
    expect(await j(r)).toMatchObject({ code: "upgrade_required", minVersion: "1.2.0", docs: expect.any(String) });
    expect(dev(a.agent.id, old)).toMatchObject({ state: "offline", offlineReason: "upgrade_required" });
    const mid = await hello(a.token, hb(randomUUID(), { clientVersion: "1.3.0" }));
    expect(mid.status).toBe(200);
    expect((await j(mid)).notice).toContain("1.4.0");
    const newer = await hello(a.token, hb(randomUUID(), { clientVersion: "1.10.0" }));
    expect((await j(newer)).notice).toBeUndefined();
    expect(compareExternalVersions("1.10.0", "1.9.0")).toBe(1);
    expect(compareExternalVersions("1.9.0", "1.10.0")).toBe(-1);
    expect(compareExternalVersions("1.9", "1.10.0")).toBeUndefined();
    // The upgraded runner clears the refusal.
    expect((await hello(a.token, hb(old))).status).toBe(200);
    expect(dev(a.agent.id, old)!.state).toBe("online");
    const ids = [old, ...reg(a.agent.id).devices.map((d) => d.deviceId).filter((d) => d !== old)];
    while (ids.length < 20) ids.push(randomUUID());
    // 10 hello a minute: the rest after the window.
    await advance(60_000);
    for (const id of ids.slice(3, 13)) expect((await hello(a.token, hb(id))).status).toBe(200);
    await advance(60_000);
    for (const id of ids.slice(13)) expect((await hello(a.token, hb(id))).status).toBe(200);
    await advance(30_000);
    for (const id of ids) expect((await xd(a.token, id, "GET", "/x/v1/me")).status).toBe(200);
    await advance(31_000);
    expect(reg(a.agent.id).devices.filter((d) => d.state === "online")).toHaveLength(20);
    const extra = randomUUID();
    const full = await hello(a.token, hb(extra));
    expect(full.status).toBe(429);
    expect((await j(full)).code).toBe("too_many_devices");
    expect(dev(a.agent.id, extra)).toBeUndefined();
    // Unregistered, it still works without the header.
    expect((await x(a.token, "GET", "/x/v1/me")).status).toBe(200);
    expect((await x(a.token, "POST", "/x/v1/bye", { deviceId: ids[5], reason: "exit" })).status).toBe(204);
    expect((await hello(a.token, hb(extra))).status).toBe(200);
    const after = reg(a.agent.id).devices;
    expect(after).toHaveLength(20);
    expect(after.map((d) => d.deviceId)).toContain(extra);
    expect(after.map((d) => d.deviceId)).not.toContain(ids[5]);
  });

  it("2b. hello is rate limited at 10 a minute per agent", async () => {
    const s = await login();
    const a = await hire(s);
    for (let i = 0; i < EXTERNAL_DEVICE_LIMITS.helloPerMinute; i++) expect((await hello(a.token, hb(randomUUID()))).status).toBe(200);
    const r = await hello(a.token, hb(randomUUID()));
    expect(r.status).toBe(429);
    expect((await j(r)).code).toBe("rate_limited");
    await advance(60_001);
    expect((await hello(a.token, hb(randomUUID()))).status).toBe(200);
  });

  it("3. the heartbeat is the lease: inbox polls, then working renewals, keep the device online for 2 h with no other route", async () => {
    const s = await login();
    const a = await hire(s);
    const id = randomUUID();
    expect((await hello(a.token, hb(id))).status).toBe(200);
    for (let t = 0; t < 3_600_000; t += 72_000) {
      await advance(72_000);
      expect((await xd(a.token, id, "GET", "/x/v1/inbox?wait=0")).status).toBe(200);
      expect(dev(a.agent.id, id)!.state).toBe("online");
    }
    await say(s, a.agent.dmId, "work");
    const c = await j(await xd(a.token, id, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }));
    expect(c.claimId).toBeTruthy();
    for (let t = 0; t < 3_600_000; t += 72_000) {
      await advance(72_000);
      expect((await xd(a.token, id, "POST", "/x/v1/working", { conversationId: a.agent.dmId, on: true, claimId: c.claimId })).status).toBe(200);
      expect(dev(a.agent.id, id)!.state).toBe("online");
    }
  });

  it("4. offline reasons: timeout at 75 s and not at 50 s; bye exit; bye upgrade then hello; revoking the token", async () => {
    const s = await login();
    const a = await hire(s);
    const id = randomUUID();
    await hello(a.token, hb(id));
    await advance(50_000);
    expect(dev(a.agent.id, id)!.state).toBe("online");
    await advance(25_000);
    expect(dev(a.agent.id, id)).toMatchObject({ state: "offline", offlineReason: "timeout" });
    await hello(a.token, hb(id));
    expect(dev(a.agent.id, id)!.state).toBe("online");
    expect((await x(a.token, "POST", "/x/v1/bye", { deviceId: id, reason: "exit" })).status).toBe(204);
    expect(dev(a.agent.id, id)).toMatchObject({ state: "offline", offlineReason: "client_exit" });
    await hello(a.token, hb(id));
    expect((await x(a.token, "POST", "/x/v1/bye", { deviceId: id, reason: "upgrade" })).status).toBe(204);
    expect(dev(a.agent.id, id)).toMatchObject({ state: "offline", offlineReason: "upgrading" });
    await hello(a.token, hb(id));
    expect(dev(a.agent.id, id)!.state).toBe("online");
    expect((await x(a.token, "POST", "/x/v1/bye", { deviceId: id, reason: "crash" })).status).toBe(400);
    expect((await send(s, "DELETE", `/api/agents/${a.agent.id}/token`)).status).toBe(204);
    expect(dev(a.agent.id, id)).toMatchObject({ state: "offline", offlineReason: "token_revoked" });
  });

  it("4b. issuing a new token takes the old token's devices offline with token_revoked until they say hello with the new one", async () => {
    const s = await login();
    const a = await hire(s);
    const id = randomUUID();
    expect((await hello(a.token, hb(id))).status).toBe(200);
    expect(dev(a.agent.id, id)!.state).toBe("online");
    const r = await send(s, "POST", `/api/agents/${a.agent.id}/token`, {});
    expect(r.status).toBe(200);
    const { token } = await j(r);
    expect(dev(a.agent.id, id)).toMatchObject({ state: "offline", offlineReason: "token_revoked" });
    expect((await hello(a.token, hb(id))).status).toBe(401);
    expect((await hello(token, hb(id))).status).toBe(200);
    expect(dev(a.agent.id, id)!.state).toBe("online");
  });

  it("5. one runner with three sessions is one device with three sessions; claim with the header marks its session", async () => {
    const s = await login();
    const a = await hire(s);
    const r1 = await j(await send(s, "POST", "/api/rooms", { title: "One", agentIds: [a.agent.id] }));
    const r2 = await j(await send(s, "POST", "/api/rooms", { title: "Two", agentIds: [a.agent.id] }));
    const id = randomUUID();
    const sessions = [a.agent.dmId, r1.id, r2.id].map((conversationId) => ({ conversationId, adapter: "codex" }));
    expect((await hello(a.token, hb(id, { sessions }))).status).toBe(200);
    expect(reg(a.agent.id).devices).toHaveLength(1);
    expect(dev(a.agent.id, id)!.sessions.map((x) => x.conversationId).sort()).toEqual([a.agent.dmId, r1.id, r2.id].sort());
    expect((await hello(a.token, hb(randomUUID(), { sessions: [{ conversationId: r1.id, adapter: "claude" }] }))).status).toBe(400);
    await say(s, r1.id, "hi");
    expect((await j(await xd(a.token, id, "POST", "/x/v1/claim", { conversationId: r1.id }))).claimId).toBeTruthy();
    const marked = dev(a.agent.id, id)!.sessions.filter((x) => x.lastClaimAt !== null).map((x) => x.conversationId);
    expect(marked).toEqual([r1.id]);
  });

  it("6. another agent's deviceId in the header or in bye changes nothing, and the call answers as without it", async () => {
    const s = await login();
    const a = await hire(s, "remote");
    const b = await hire(s, "other");
    const id = randomUUID();
    await hello(b.token, hb(id));
    const before = dev(b.agent.id, id)!;
    await advance(20_000);
    const plain = await j(await x(a.token, "GET", "/x/v1/me"));
    const r = await xd(a.token, id, "GET", "/x/v1/me");
    expect(r.status).toBe(200);
    expect(await j(r)).toEqual(plain);
    expect((await x(a.token, "POST", "/x/v1/bye", { deviceId: id, reason: "exit" })).status).toBe(204);
    expect(dev(b.agent.id, id)).toMatchObject({ state: "online", lastSeenAt: before.lastSeenAt });
    expect(reg(a.agent.id).devices).toEqual([]);
    // An unknown id is the same.
    expect((await xd(a.token, randomUUID(), "GET", "/x/v1/me")).status).toBe(200);
    expect(reg(a.agent.id).devices).toEqual([]);
  });

  it("8. lastSeenAt is written at most once per 10 s under 100 calls a second", async () => {
    const s = await login();
    const a = await hire(s, "busy");
    const id = randomUUID();
    await hello(a.token, hb(id));
    const w0 = srv.externalDevicesForTest!.seenWrites();
    for (let i = 0; i < 100; i++) { expect((await xd(a.token, id, "GET", "/x/v1/me")).status).toBe(200); await advance(10); }
    expect(srv.externalDevicesForTest!.seenWrites() - w0).toBe(0);
    // Kept in memory between writes, so the state is still current.
    const seen = Date.parse(dev(a.agent.id, id)!.lastSeenAt);
    await advance(10_000);
    await xd(a.token, id, "GET", "/x/v1/me");
    expect(srv.externalDevicesForTest!.seenWrites() - w0).toBe(1);
    expect(Date.parse(dev(a.agent.id, id)!.lastSeenAt) - seen).toBeGreaterThanOrEqual(10_000);
  });

  it("9. a runner with no hello still works and shows as an unregistered client with its last call", async () => {
    const s = await login();
    const a = await hire(s);
    expect(reg(a.agent.id)).toEqual({ devices: [] });
    expect((await x(a.token, "GET", "/x/v1/me")).status).toBe(200);
    const r = reg(a.agent.id);
    expect(r.devices).toEqual([]);
    expect(Date.parse(r.unregistered!.lastSeenAt)).not.toBeNaN();
  });

  it("10. prune: offline 31 days is deleted, 29 days is kept; laying off the agent deletes its devices", async () => {
    const s = await login();
    const a = await hire(s);
    const gone = randomUUID(), kept = randomUUID();
    await hello(a.token, hb(gone));
    await advance(2 * 86_400_000);
    await hello(a.token, hb(kept));
    await advance(29 * 86_400_000);
    expect(srv.externalDevicesForTest!.prune()).toBe(1);
    expect(reg(a.agent.id).devices.map((d) => d.deviceId)).toEqual([kept]);
    // The owner session from 31 days ago has expired.
    expect((await send(await login(), "POST", `/api/agents/${a.agent.id}/layoff`, { confirm: "remote" })).status).toBe(200);
    expect(reg(a.agent.id).devices).toEqual([]);
  });
});
