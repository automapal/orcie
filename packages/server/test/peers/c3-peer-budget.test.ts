// x of the DM flow over two real instances and a real pairing (docs/design/c3-shared-agents.md §7, §9,
// tests 1–6, 9, 13, 14): B's owner sends `agent.dm` for an agent A shares; A stores it in a peerdm conversation labelled with the
// pairing's name, runs one restricted, tainted turn and sends its first post back as `agent.reply`. B's side is driven through its
// peer link directly (the asker side is part 4). Author: automapal-orcie-be.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHARED_AGENT_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteSharedAgents } from "../../src/adapters/sqlite-shared-agents.js";
import { utcDay } from "../../src/domain/budget.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, limits = true) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c3dm-")); dirs.push(dir);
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
const until = async (f: () => Promise<boolean> | boolean, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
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

describe("C3 part 3c: peer budget caps", () => {
  it("the pairing's cap (25% by default) refuses at its limit and allows the turn just under it", async () => {
    const { a, ada, aToB, dm, answer, seed, limit } = await setup();
    await limit({ dailyActions: 100 });
    seed(aToB, 0, 24);
    expect(await answer(dm("just under"))).toMatchObject({ t: "agent.reply" });
    seed(aToB, 0, 1); // 25 now, if the first turn cost nothing; more otherwise
    const r = await answer(dm("at the limit"));
    expect(r).toMatchObject({ t: "agent.refused", reason: "unavailable" });
    expect((await a.audit("peer.budget_cap")).length).toBe(1);
    expect((await a.audit("peer.dm_refused")).length).toBeGreaterThanOrEqual(1);
  });

  it("the pairing's cap counts tokens too", async () => {
    const { ada, aToB, dm, answer, seed, limit } = await setup();
    expect(ada).toBeTruthy();
    await limit({ dailyTokens: 1000 });
    seed(aToB, 249, 0);
    expect(await answer(dm("just under"))).toMatchObject({ t: "agent.reply" });
    seed(aToB, 1, 0);
    expect(await answer(dm("at the limit"))).toMatchObject({ t: "agent.refused", reason: "unavailable" });
  });

  it("the share's own budgetPct is the pairing's cap", async () => {
    const { a, ada, aToB, dm, answer, seed, limit } = await setup();
    await limit({ dailyActions: 100 });
    expect((await a.call("PUT", `/api/peers/${aToB}/shared-agents/${ada}`, { budgetPct: 10 })).status).toBe(200);
    seed(aToB, 0, 10);
    expect(await answer(dm("over ten"))).toMatchObject({ reason: "unavailable" });
  });

  it("the total cap (50%) counts all pairings together and refuses at its limit", async () => {
    const { a, ada, aToB, dm, answer, seed, limit } = await setup();
    await limit({ dailyActions: 100 });
    expect((await a.call("PUT", `/api/agents/${ada}/peer-budget`, { totalPct: 30 })).status).toBe(200);
    seed("other-pairing", 0, 29); // another pairing's use; this pairing has none, so only the total can refuse
    expect(await answer(dm("just under"))).toMatchObject({ t: "agent.reply" });
    seed("other-pairing", 0, 1);
    expect(await answer(dm("at the total"))).toMatchObject({ t: "agent.refused", reason: "unavailable" });
    expect(aToB).toBeTruthy();
    expect((await a.audit("peer.budget_cap")).join(" ")).toContain("total");
  });

  it("the caps apply even while daily limits are off (#421): the default budget is what they are a share of", async () => {
    const { a, ada, aToB, dm, answer, seed } = await setup(false);
    expect(ada).toBeTruthy();
    seed(aToB, 50_000_000, 100_000);
    expect(await answer(dm("over the share"))).toMatchObject({ t: "agent.refused", reason: "unavailable" });
    expect((await a.audit("peer.budget_cap")).length).toBe(1);
  });

  it("the owner's own turn still runs after a peer cap is hit", async () => {
    const { a, ada, aToB, dm, answer, seed, limit } = await setup();
    await limit({ dailyActions: 100 });
    seed(aToB, 0, 25);
    expect(await answer(dm("capped"))).toMatchObject({ reason: "unavailable" });
    const rr = await a.call("POST", "/api/rooms", { title: "own", agentIds: [ada] }); const rj = await j(rr); const room = rj.id as string;
    expect((await a.call("POST", `/api/conversations/${room}/messages`, { text: "ada: hello from the owner", clientMessageId: "o1" })).status).toBeLessThan(300);
    await until(async () => (await msgs(a, room)).some((m) => m.senderId === ada));
  });

  it("a peer turn's own cost is counted against its pairing", async () => {
    const { dm, answer, used, aToB } = await setup();
    await answer(dm("count me"));
    await until(() => used(aToB).actions + used(aToB).tokens > 0);
  });
});

describe("C3 part 3c: unshare and cut cancel a running turn", () => {
  async function running() {
    const s = await setup();
    await s.a.ctl("/api/test/block", {});
    const id = s.dm("take your time");
    await until(() => peerDmId(s.a, s.ada) !== undefined);
    await new Promise((r) => setTimeout(r, 300)); // let the turn start and wait at the block
    return { ...s, id };
  }
  const settled = async (s: Awaited<ReturnType<typeof running>>) => {
    await s.a.ctl("/api/test/release", {});
    await s.a.srv.idle();
    await new Promise((r) => setTimeout(r, 300));
  };

  it("an unshare during a turn stops it: no reply, no more usage", async () => {
    const s = await running();
    expect((await s.a.call("DELETE", `/api/peers/${s.aToB}/shared-agents/${s.ada}`)).status).toBe(204);
    const before = s.used();
    await settled(s);
    expect(s.got.some((g) => g.t === "agent.reply" && g.dmId === s.id)).toBe(false);
    expect(s.used()).toEqual(before);
    const cid = peerDmId(s.a, s.ada);
    expect(cid === undefined || !(await msgs(s.a, cid)).some((m) => m.senderRole === "agent")).toBe(true);
  });

  it("a cut during a turn does the same", async () => {
    const s = await running();
    expect((await s.a.call("DELETE", `/api/peers/${s.aToB}`)).status).toBe(204);
    const before = s.used();
    await settled(s);
    expect(s.got.some((g) => g.t === "agent.reply" && g.dmId === s.id)).toBe(false);
    expect(s.used()).toEqual(before);
  });
});
