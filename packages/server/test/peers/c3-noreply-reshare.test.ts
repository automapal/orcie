// C3 §7.4 and §11 Q6 over two real instances and a real pairing (docs/design/c3-shared-agents.md):
// - §7.4: a turn that answers NO_REPLY sends no `agent.reply` (the asker gets `unavailable`, so it never waits for ever) and no
//   NO_REPLY line is stored in peerdm; a real answer is stored in peerdm for the owner and sent once.
// - §11 Q6: unshare and re-share keeps the old peerdm for the owner but starts a new ref; the new turn reads only messages after
//   the re-share (neither an answered message nor one whose turn the unshare cancelled).
// Harness copied from c3-gaps.test.ts. [automapal-orcie-be-2]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteSharedAgents } from "../../src/adapters/sqlite-shared-agents.js";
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
  const dm = (text: string, to = ref) => { const dmId = randomUUID(); expect(b.srv.peers.sendFrame(bToA, "agent.dm", { ref: to, dmId, text })).toBe(true); return dmId; };
  const answer = async (dmId: string) => { await until(() => got.some((g) => g.dmId === dmId)); return got.find((g) => g.dmId === dmId)!; };
  return { a, b, aToB, bToA, ada, ref, got, dm, answer };
}
const peerDmId = (x: I, agentId: string) => x.srv.store.conversations().find((c) => c.kind === "peerdm" && x.srv.store.peerDmOf(c.id)?.agentId === agentId)?.id;
const msgs = async (x: I, cid: string) => (await x.get(`/api/conversations/${cid}/messages`)).messages as any[];
const promptsWith = async (x: I, needle: string) => (await x.turns()).filter((t) => t.prompt.includes(needle));

describe("C3 §7.4: NO_REPLY is dropped", () => {
  it("a NO_REPLY turn sends no agent.reply and stores no NO_REPLY line; the asker gets unavailable once", async () => {
    const s = await setup();
    expect((await s.a.ctl("/api/test/script", { replies: [{ text: "NO_REPLY" }] })).status).toBeLessThan(300);
    const id = s.dm("nothing to say to this");
    expect(await s.answer(id)).toMatchObject({ t: "agent.refused", reason: "unavailable" });
    await s.a.srv.idle(); await new Promise((r) => setTimeout(r, 300));
    expect(s.got.filter((g) => g.dmId === id)).toHaveLength(1);
    expect(s.got.some((g) => g.t === "agent.reply")).toBe(false);
    const cid = peerDmId(s.a, s.ada)!;
    const lines = (await msgs(s.a, cid)).map((m) => m.text as string);
    expect(lines).toContain("nothing to say to this");
    expect(lines.some((t) => t.includes("NO_REPLY"))).toBe(false);
    expect((await s.a.audit("peer.dm_reply"))).toHaveLength(0);
    // The next message is answered as usual: the line was not left busy by the NO_REPLY turn.
    const next = s.dm("now say something");
    expect(await s.answer(next)).toMatchObject({ t: "agent.reply", text: "echo: now say something" });
    expect((await msgs(s.a, cid)).map((m) => m.text)).toContain("echo: now say something");
  });
});

describe("C3 §11 Q6: unshare and re-share", () => {
  it("keeps the old peerdm for the owner, gives a new ref, and the new turn reads only messages after the re-share", async () => {
    const s = await setup();
    const answered = s.dm("OLD-ANSWERED question");
    expect(await s.answer(answered)).toMatchObject({ t: "agent.reply" });
    // A second message whose turn is still running when the agent is unshared: the turn is cancelled, nothing is sent.
    await s.a.ctl("/api/test/block", {});
    const cancelled = s.dm("OLD-CANCELLED question");
    await until(async () => (await promptsWith(s.a, "OLD-CANCELLED")).length > 0);
    expect((await s.a.call("DELETE", `/api/peers/${s.aToB}/shared-agents/${s.ada}`)).status).toBe(204);
    await s.a.ctl("/api/test/release", {}); await s.a.srv.idle(); await new Promise((r) => setTimeout(r, 300));
    expect(s.got.some((g) => g.t === "agent.reply" && g.dmId === cancelled)).toBe(false);
    // The old ref is dead once unshared, and stays dead after the re-share.
    expect(await s.answer(s.dm("on the old ref"))).toMatchObject({ t: "agent.refused", reason: "not_shared" });
    const cid = peerDmId(s.a, s.ada)!;

    expect((await s.a.call("PUT", `/api/peers/${s.aToB}/shared-agents/${s.ada}`, {})).status).toBe(200);
    const st = openSqliteSharedAgents(s.a.dir, "default"); const ref2 = st.share(s.aToB, s.ada)!.ref; st.close();
    expect(ref2).not.toBe(s.ref);
    expect(await s.answer(s.dm("still the old ref"))).toMatchObject({ t: "agent.refused", reason: "not_shared" });

    const before = (await s.a.turns()).length;
    const fresh = s.dm("NEW question after the re-share", ref2);
    expect(await s.answer(fresh)).toMatchObject({ t: "agent.reply", text: "echo: NEW question after the re-share" });
    const after = (await s.a.turns()).slice(before);
    expect(after).toHaveLength(1);
    expect(after[0].restricted).toBe(true);
    expect(after[0].sessionIn).toBeNull(); // a fresh session: nothing carried over from before the unshare
    expect(after[0].prompt).toContain("NEW question after the re-share");
    expect(after[0].prompt).not.toContain("OLD-ANSWERED");
    expect(after[0].prompt).not.toContain("OLD-CANCELLED");
    expect(after[0].prompt).not.toContain("echo: OLD");

    // The owner keeps one peerdm with everything, old and new.
    expect(peerDmId(s.a, s.ada)).toBe(cid);
    expect(s.a.srv.store.conversations().filter((c) => c.kind === "peerdm")).toHaveLength(1);
    const lines = (await msgs(s.a, cid)).map((m) => m.text as string);
    for (const t of ["OLD-ANSWERED question", "echo: OLD-ANSWERED question", "OLD-CANCELLED question", "NEW question after the re-share", "echo: NEW question after the re-share"]) expect(lines).toContain(t);
  });
});
