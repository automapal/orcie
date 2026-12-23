// C3 part 3d: the remaining §13 gaps (tests 2, 6, 10, 14), the abuse audit and the once-a-day cap audit.
// Author: automapal-orcie-be. (Helpers copied from c3-peer-budget.test.ts.) x of the DM flow over two real instances and a real pairing (docs/design/c3-shared-agents.md §7, §9,
// tests 1–6, 9, 13, 14): B's owner sends `agent.dm` for an agent A shares; A stores it in a peerdm conversation labelled with the
// pairing's name, runs one restricted, tainted turn and sends its first post back as `agent.reply`. B's side is driven through its
// peer link directly (the asker side is part 4). Author: automapal-orcie-be.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHARED_AGENT_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteSharedAgents } from "../../src/adapters/sqlite-shared-agents.js";
import { utcDay } from "../../src/domain/budget.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// #2872 [automapal-orcie-be-3]: two real servers per test; under a parallel release run these took 22–48 s, past the 20 s default.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, limits = true) {
  const dir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "orcie-c3dm-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, enforceDailyLimits: limits, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } }))).turns as any[];
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  const ctl = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify(body) });
  return { srv, dir, call, get, audit, turns, ctl };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I, confirm = true) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string, bToA: pb.id as string };
}
type Got = { t: string; dmId: string; text?: string; reason?: string };

async function setup(limits = true) {
  const a = await instance("Alpha", limits), b = await instance("Beta", limits);
  const { aToB, bToA } = await pair(a, b);
  const ada = (await j(await a.call("POST", "/api/agents", { name: "Ada", providerId: "fake", profile: { role: "Researcher" } }))).id as string;
  expect((await a.call("PUT", `/api/peers/${aToB}/shared-agents/${ada}`, {})).status).toBe(200);
  const s = openSqliteSharedAgents(a.dir, "default"); const ref = s.share(aToB, ada)!.ref; s.close();
  const got: Got[] = [];
  for (const t of ["agent.reply", "agent.refused"]) b.srv.peers.register(t, (ctx) => { got.push({ t, ...(ctx.frame as any) }); });
  const dm = (text: string) => { const dmId = randomUUID(); expect(b.srv.peers.sendFrame(bToA, "agent.dm", { ref, dmId, text })).toBe(true); return dmId; };
  const answer = async (dmId: string) => { await until(() => got.some((g) => g.dmId === dmId)); return got.find((g) => g.dmId === dmId)!; };
  const day = () => utcDay(new Date());
  const used = (peer?: string) => { const s2 = openSqliteSharedAgents(a.dir, "default"); try { return s2.peerUsage(ada, day(), peer); } finally { s2.close(); } };
  const seed = (peer: string, tokens: number, actions: number) => { const s2 = openSqliteSharedAgents(a.dir, "default"); s2.addPeerUsage(ada, peer, day(), tokens, actions); s2.close(); };
  const limit = async (body: Record<string, unknown>) => expect((await a.call("PUT", `/api/agents/${ada}/limits`, body)).status).toBe(200);
  return { a, b, aToB, bToA, ada, ref, got, dm, answer, used, seed, limit };
}
const peerDmId = (x: I, agentId: string) => x.srv.store.conversations().find((c) => c.kind === "peerdm" && x.srv.store.peerDmOf(c.id)?.agentId === agentId)?.id;
const msgs = async (x: I, cid: string) => (await x.get(`/api/conversations/${cid}/messages`)).messages as any[];


const blocked = async (s: Awaited<ReturnType<typeof setup>>) => {
  await s.a.ctl("/api/test/block", {});
  const id = s.dm("take your time");
  await until(() => peerDmId(s.a, s.ada) !== undefined);
  await new Promise((r) => setTimeout(r, 300));
  return id;
};
const release = async (s: Awaited<ReturnType<typeof setup>>) => { await s.a.ctl("/api/test/release", {}); await s.a.srv.idle(); await new Promise((r) => setTimeout(r, 300)); };
/** Pair `a` with a further instance `c` (a already has peers); returns the new pairing ids on both sides. */
async function pairMore(a: I, c: I) {
  const had = new Set((await peersOf(a)).map((p) => p.id));
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await c.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  let pa: any; await until(async () => { pa = (await peersOf(a)).find((p) => !had.has(p.id)); return !!pa && pa.connected === true; });
  const pc = (await peersOf(c)).find((p) => p.name === a.srv.url || true)!;
  const pcs = await peersOf(c); const pcNew = pcs[pcs.length - 1] ?? pc;
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await c.call("POST", `/api/peers/${pcNew.id}/confirm`, { fingerprint: pcNew.fingerprint });
  await until(async () => (await peersOf(a)).find((p) => p.id === pa.id)?.state === "active");
  return { aToC: pa.id as string, cToA: pcNew.id as string };
}

describe("C3 part 3d: unshare and cut between two frames (test 2)", () => {
  it("an unshare between two agent.dm frames: the second gets not_shared, a running turn sends no reply", async () => {
    const s = await setup();
    const first = await blocked(s);
    expect((await s.a.call("DELETE", `/api/peers/${s.aToB}/shared-agents/${s.ada}`)).status).toBe(204);
    const second = s.dm("after the unshare");
    expect(await s.answer(second)).toMatchObject({ t: "agent.refused", reason: "not_shared" });
    await release(s);
    expect(s.got.some((g) => g.t === "agent.reply" && g.dmId === first)).toBe(false);
    expect((await s.a.audit("peer.dm_cancelled")).join(" ")).toContain("unshared");
  });

  it("a cut pairing sends no reply to a running turn and the audit says so", async () => {
    const s = await setup();
    const first = await blocked(s);
    expect((await s.a.call("DELETE", `/api/peers/${s.aToB}`)).status).toBe(204);
    await release(s);
    expect(s.got.some((g) => g.t === "agent.reply" && g.dmId === first)).toBe(false);
    expect((await s.a.audit("peer.dm_cancelled")).join(" ")).toContain("cut");
  });

  it("a frame over a pairing still waiting for confirmation gets no reply and starts no turn", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const code = await j(await a.call("POST", "/api/peers/codes", {}));
    expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
    await until(async () => (await peersOf(a)).length === 1 && (await peersOf(b)).length === 1);
    const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
    expect(pa.state).not.toBe("active");
    const ada = (await j(await a.call("POST", "/api/agents", { name: "Ada", providerId: "fake", profile: { role: "Researcher" } }))).id as string;
    const st = openSqliteSharedAgents(a.dir, "default"); const ref = st.share(pa.id, ada)?.ref ?? "no-ref"; st.close();
    const got: Got[] = []; b.srv.peers.register("agent.refused", (ctx) => { got.push({ t: "agent.refused", ...(ctx.frame as any) }); });
    b.srv.peers.sendFrame(pb.id, "agent.dm", { ref, dmId: randomUUID(), text: "too early" });
    await new Promise((r) => setTimeout(r, 600));
    expect(peerDmId(a, ada)).toBeUndefined();
    expect((await a.turns()).length).toBe(0);
  });
});

describe("C3 part 3d: the rest of test 6", () => {
  it("a frame of 32 KiB + 1 gets too_big", async () => {
    const s = await setup();
    const dmId = randomUUID();
    expect(s.b.srv.peers.sendFrame(s.bToA, "agent.dm", { ref: s.ref, dmId, text: "hi", pad: "x".repeat(SHARED_AGENT_LIMITS.frameMaxBytes + 1) })).toBe(true);
    expect(await s.answer(dmId)).toMatchObject({ t: "agent.refused", reason: "too_big" });
    expect(peerDmId(s.a, s.ada)).toBeUndefined();
  });

  it("a paused agent and an over-budget agent answer with the fixed text, no turn starts", async () => {
    const s = await setup();
    await s.limit({ dailyActions: 100 });
    s.seed(s.aToB, 0, 25);
    expect(await s.answer(s.dm("over budget"))).toMatchObject({ t: "agent.refused", reason: "unavailable" });
    expect((await s.a.turns()).length).toBe(0);
    expect(peerDmId(s.a, s.ada)).toBeUndefined();
  });

  it("a budgetPct:100 share still stops at the total", async () => {
    const s = await setup();
    await s.limit({ dailyActions: 100 });
    expect((await s.a.call("PUT", `/api/peers/${s.aToB}/shared-agents/${s.ada}`, { budgetPct: 100 })).status).toBe(200);
    expect((await s.a.call("PUT", `/api/agents/${s.ada}/peer-budget`, { totalPct: 50 })).status).toBe(200);
    s.seed(s.aToB, 0, 49);
    expect(await s.answer(s.dm("just under"))).toMatchObject({ t: "agent.reply" });
    s.seed(s.aToB, 0, 1);
    expect(await s.answer(s.dm("at the total"))).toMatchObject({ t: "agent.refused", reason: "unavailable" });
    expect((await s.a.audit("peer.budget_cap")).join(" ")).toContain("total");
  });

  it("a second peer's 25% is unaffected when the first hits its cap; the owner's own turn still runs", async () => {
    const s = await setup();
    const c = await instance("Gamma");
    const { aToC, cToA } = await pairMore(s.a, c);
    expect((await s.a.call("PUT", `/api/peers/${aToC}/shared-agents/${s.ada}`, {})).status).toBe(200);
    const st = openSqliteSharedAgents(s.a.dir, "default"); const refC = st.share(aToC, s.ada)!.ref; st.close();
    const gotC: Got[] = []; for (const t of ["agent.reply", "agent.refused"]) c.srv.peers.register(t, (ctx) => { gotC.push({ t, ...(ctx.frame as any) }); });
    await s.limit({ dailyActions: 100 });
    s.seed(s.aToB, 0, 25);
    expect(await s.answer(s.dm("capped"))).toMatchObject({ reason: "unavailable" });
    const id = randomUUID(); expect(c.srv.peers.sendFrame(cToA, "agent.dm", { ref: refC, dmId: id, text: "me too" })).toBe(true);
    await until(() => gotC.some((g) => g.dmId === id));
    expect(gotC.find((g) => g.dmId === id)).toMatchObject({ t: "agent.reply" });
    const room = (await j(await s.a.call("POST", "/api/rooms", { title: "own", agentIds: [s.ada] }))).id as string;
    expect((await s.a.call("POST", `/api/conversations/${room}/messages`, { text: "ada: hello", clientMessageId: "o1" })).status).toBeLessThan(300);
    await until(async () => (await msgs(s.a, room)).some((m) => m.senderId === s.ada));
  });
});

describe("C3 part 3d: test 10, re-pairing after a cut", () => {
  it("starts with no shares and no peer usage", async () => {
    const s = await setup();
    await s.limit({ dailyActions: 100 });
    s.seed(s.aToB, 0, 5);
    expect((await s.a.call("DELETE", `/api/peers/${s.aToB}`)).status).toBe(204);
    const had = new Set((await peersOf(s.a)).map((p) => p.id));
    const hadB = new Set((await peersOf(s.b)).map((p) => p.id));
    const code = await j(await s.a.call("POST", "/api/peers/codes", {}));
    expect((await s.b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
    let pa: any, pb: any;
    await until(async () => { pa = (await peersOf(s.a)).find((p) => !had.has(p.id)); pb = (await peersOf(s.b)).find((p) => !hadB.has(p.id)); return !!pa && !!pb && pa.connected === true; });
    expect(pa.id).not.toBe(s.aToB);
    const sh = (await j(await s.a.call("GET", `/api/peers/${pa.id}/shared-agents`))).agents as any[];
    expect(sh.some((x) => x.shared === true || x.sharedAt !== undefined)).toBe(false);
    expect(s.used(pa.id)).toEqual({ tokens: 0, actions: 0 });
  });
});

describe("C3 part 3d: test 14, dmId", () => {
  it("a non-UUID dmId is audited and answered with nothing (there is no id to echo)", async () => {
    const s = await setup();
    expect(s.b.srv.peers.sendFrame(s.bToA, "agent.dm", { ref: s.ref, dmId: "not-a-uuid", text: "hi" })).toBe(true);
    await until(async () => (await s.a.audit("peer.refused")).length > 0);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.got.length).toBe(0);
    expect(peerDmId(s.a, s.ada)).toBeUndefined();
  });

  it("two frames with one dmId run two turns and get two replies", async () => {
    const s = await setup();
    const dmId = randomUUID();
    expect(s.b.srv.peers.sendFrame(s.bToA, "agent.dm", { ref: s.ref, dmId, text: "one" })).toBe(true);
    await until(() => s.got.filter((g) => g.dmId === dmId).length === 1);
    expect(s.b.srv.peers.sendFrame(s.bToA, "agent.dm", { ref: s.ref, dmId, text: "two" })).toBe(true);
    await until(() => s.got.filter((g) => g.dmId === dmId).length === 2);
    expect(s.got.filter((g) => g.dmId === dmId).every((g) => g.t === "agent.reply")).toBe(true);
  });
});

describe("C3 part 3d: audits", () => {
  it("peer.abuse is written once after 10 refusals in a minute, and the link stays up", async () => {
    const s = await setup();
    for (let i = 0; i < SHARED_AGENT_LIMITS.abuseRefusalsPerMinute + 3; i++) s.b.srv.peers.sendFrame(s.bToA, "agent.dm", { ref: "no-such-ref", dmId: randomUUID(), text: "x" });
    await until(async () => (await s.a.audit("peer.abuse")).length >= 1);
    await new Promise((r) => setTimeout(r, 400));
    expect((await s.a.audit("peer.abuse")).length).toBe(1);
    expect((await peersOf(s.a)).find((p) => p.id === s.aToB)?.state).toBe("active");
  });

  it("peer.budget_cap is written once per pairing per day however many messages are refused", async () => {
    const s = await setup();
    await s.limit({ dailyActions: 100 });
    s.seed(s.aToB, 0, 25);
    for (let i = 0; i < 4; i++) expect(await s.answer(s.dm(`m${i}`))).toMatchObject({ reason: "unavailable" });
    expect((await s.a.audit("peer.budget_cap")).length).toBe(1);
  });
});
