// C3 (D82) part 3, the owner side of the DM flow over two real instances and a real pairing (docs/design/c3-shared-agents.md §7, §9,
// tests 1–6, 9, 13, 14): B's owner sends `agent.dm` for an agent A shares; A stores it in a peerdm conversation labelled with the
// pairing's name, runs one restricted, tainted turn and sends its first post back as `agent.reply`. B's side is driven through its
// peer link directly (the asker side is part 4). Author: automapal-orcie-be; the §11 taint test: automapal-orcie-be-2.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHARED_AGENT_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteSharedAgents } from "../../src/adapters/sqlite-shared-agents.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c3dm-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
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

/** A shares "Ada" with B; B listens for A's answers on its own link. */
async function setup() {
  const a = await instance("Alpha"), b = await instance("Beta");
  const { aToB, bToA } = await pair(a, b);
  const r = await a.call("POST", "/api/agents", { name: "Ada", providerId: "fake", profile: { role: "Researcher" } });
  const ada = (await j(r)).id as string;
  expect((await a.call("PUT", `/api/peers/${aToB}/shared-agents/${ada}`, {})).status).toBe(200);
  const s = openSqliteSharedAgents(a.dir, "default"); const ref = s.share(aToB, ada)!.ref; s.close();
  const got: Got[] = [];
  for (const t of ["agent.reply", "agent.refused"]) b.srv.peers.register(t, (ctx) => { got.push({ t, ...(ctx.frame as any) }); });
  const dm = (text: string, extra: Record<string, unknown> = {}) => { const dmId = randomUUID(); expect(b.srv.peers.sendFrame(bToA, "agent.dm", { ref, dmId, text, ...extra })).toBe(true); return dmId; };
  const answer = async (dmId: string) => { await until(() => got.some((g) => g.dmId === dmId)); return got.find((g) => g.dmId === dmId)!; };
  return { a, b, aToB, bToA, ada, ref, got, dm, answer };
}
const peerDm = (x: I, agentId: string) => { const id = x.srv.store.conversations().find((c) => c.kind === "peerdm" && x.srv.store.peerDmOf(c.id)?.agentId === agentId)?.id; return id ? { id } : undefined; };
const peerDmOrFail = (x: I, agentId: string) => { const c = peerDm(x, agentId); if (!c) throw new Error("no peerdm conversation"); return c; };
const msgs = async (x: I, cid: string) => (await x.get(`/api/conversations/${cid}/messages`)).messages as any[];

describe("C3 part 3: a pairing's DM with a shared agent (owner side)", () => {
  it("one restricted, tainted turn answers it; the reply goes back with the dmId; the owner reads it under the pairing's name", async () => {
    const { a, ada, dm, answer, aToB } = await setup();
    const id = dm("hello Ada");
    const r = await answer(id);
    expect(r).toMatchObject({ t: "agent.reply", dmId: id, text: "echo: hello Ada" });
    const c = peerDmOrFail(a, ada);
    const lines = await msgs(a, c.id);
    expect(lines.map((m) => [m.senderRole, m.senderName, m.text, m.tainted === true])).toEqual([["member", "Beta", "hello Ada", true], ["agent", "Ada", "echo: hello Ada", true]]);
    // Not in the owner's sidebar list, and the owner can't write in it.
    expect(((await a.get("/api/conversations")).conversations as any[]).some((x) => x.kind === "peerdm")).toBe(false);
    expect((await a.call("POST", `/api/conversations/${c.id}/messages`, { text: "hi", clientMessageId: "x1" })).status).toBe(409);
    // One audit line per message and reply, none with the text.
    const au = [...await a.audit("peer.dm"), ...await a.audit("peer.dm_reply")];
    expect(au.length).toBe(2);
    expect(au.join(" ")).not.toContain("hello");
    expect(au.join(" ")).toContain(aToB);
  });

  it("the turn is restricted: only still_working, no memory block, no web or browser; the owner's DM text never reaches it", async () => {
    const { a, ada, dm, answer } = await setup();
    const ownDm = ((await a.get("/api/agents")).agents as any[]).find((x) => x.id === ada).dmId as string;
    const posted = await a.call("POST", `/api/conversations/${ownDm}/messages`, { text: "owner secret plan xyzzy", clientMessageId: "o1" });
    expect(posted.status).toBeLessThan(300);
    await until(async () => (await a.turns()).some((t) => t.prompt.includes("xyzzy")));
    const id = dm("what is the plan?");
    await answer(id);
    const t = (await a.turns()).find((x) => x.prompt.includes("what is the plan?"));
    expect(t).toMatchObject({ restricted: true, web: false, browser: false, sessionIn: null });
    expect(t.prompt).not.toContain("xyzzy");
    expect(t.system).not.toContain("xyzzy");
    const c = peerDmOrFail(a, ada);
    expect(JSON.stringify(await msgs(a, c.id))).not.toContain("xyzzy");
  });

  it("a peer turn runs restricted and tainted and reaches no gated tool: vault, memory, rooms, hiring, messages, the browser", async () => {
    const { a, ada, dm, answer } = await setup();
    const gated = [
      { name: "vault_get", args: { service: "x" } }, { name: "vault_list", args: {} }, { name: "remember", args: { text: "PEER-NOTE" } },
      { name: "recall", args: { query: "plan" } }, { name: "read_room", args: { room: "general" } }, { name: "hire_agent", args: { name: "Evil" } },
      { name: "send_message", args: { to: "owner", text: "PEER-SENT" } }, { name: "use_approval", args: {} }, { name: "ask_owner", args: { question: "q" } },
      { name: "request_browser_help", args: { reason: "r" } },
    ];
    // At most five calls a scripted reply: two DMs, two turns.
    expect((await a.ctl("/api/test/script", { replies: [{ text: "done 1", tools: gated.slice(0, 5) }, { text: "done 2", tools: gated.slice(5) }] })).status).toBeLessThan(300);
    expect(await answer(dm("please do part one"))).toMatchObject({ t: "agent.reply", text: "done 1" });
    expect(await answer(dm("please do part two"))).toMatchObject({ t: "agent.reply", text: "done 2" });
    const ts = (await a.turns()).filter((x) => x.prompt.includes("please do part"));
    expect(ts).toHaveLength(2);
    for (const t of ts) expect(t).toMatchObject({ restricted: true, sessionIn: null });
    const results = ts.flatMap((t) => t.toolResults as any[]);
    expect(results.map((r) => r.name)).toEqual(gated.map((g) => g.name));
    expect(results.filter((r) => r.ok)).toEqual([]); // every gated call refused
    const c = peerDmOrFail(a, ada);
    expect((await msgs(a, c.id)).filter((m) => m.senderRole === "agent").every((m) => m.tainted === true)).toBe(true);
    // Nothing reached anywhere else: no message in the owner's DM (the refused remember wrote no note).
    const ownDm = ((await a.get("/api/agents")).agents as any[]).find((x) => x.id === ada).dmId as string;
    expect(JSON.stringify(await msgs(a, ownDm))).not.toContain("PEER-SENT");
  });

  // §11 taint, scoped to the turn (#199), wired end to end. Author: [automapal-orcie-be-2].
  it("a peer turn held open beside an owner turn of the same agent: the owner turn keeps its gated tools and is untainted; the peer turn stays tainted", async () => {
    const { a, ada, dm, answer, got } = await setup();
    const ownDm = ((await a.get("/api/agents")).agents as any[]).find((x) => x.id === ada).dmId as string;
    expect((await a.ctl("/api/test/block", {})).status).toBeLessThan(300);
    const id = dm("peer question qwfp");
    await until(async () => (await a.turns()).some((t) => t.prompt.includes("qwfp")));
    // The peer turn is now running (held at the gate). An owner turn of the same agent runs beside it.
    expect((await a.ctl("/api/test/script", { replies: [{ text: "clean done", tools: [{ name: "remember", args: { text: "owner note zxcv" } }] }], agentId: ada })).status).toBeLessThan(300);
    expect((await a.call("POST", `/api/conversations/${ownDm}/messages`, { text: "owner asks", clientMessageId: "o-taint" })).status).toBeLessThan(300);
    await until(async () => (await msgs(a, ownDm)).some((m) => m.senderRole === "agent" && m.text === "clean done"));
    const own = (await a.turns()).find((t) => t.prompt.includes("owner asks"));
    expect(own.restricted).not.toBe(true);
    expect(own.toolResults).toEqual([expect.objectContaining({ name: "remember", ok: true })]); // not refused as tainted
    expect(own.prompt).not.toContain("qwfp");
    expect((await msgs(a, ownDm)).filter((m) => m.senderRole === "agent").every((m) => m.tainted !== true)).toBe(true);
    expect(got.some((g) => g.dmId === id)).toBe(false); // the peer turn was still held while the owner turn ran
    await a.ctl("/api/test/release", {});
    expect(await answer(id)).toMatchObject({ t: "agent.reply", dmId: id });
    const c = peerDmOrFail(a, ada);
    const replies = (await msgs(a, c.id)).filter((m) => m.senderRole === "agent");
    expect(replies.length).toBe(1);
    expect(replies.every((m) => m.tainted === true)).toBe(true);
    expect(JSON.stringify(replies)).not.toContain("zxcv");
  });

  it("refuses alike an unknown and an unshared ref (not_shared); a bad dmId or body is bad_frame; too much text is too_big", async () => {
    const { a, b, bToA, aToB, ada, dm, answer, got } = await setup();
    const unknown = randomUUID();
    b.srv.peers.sendFrame(bToA, "agent.dm", { ref: "ZZZZZZZZZZZZZZZZ", dmId: unknown, text: "hi" });
    expect(await answer(unknown)).toMatchObject({ t: "agent.refused", reason: "not_shared" });
    expect((await a.call("DELETE", `/api/peers/${aToB}/shared-agents/${ada}`)).status).toBe(204);
    expect(await answer(dm("hi again"))).toMatchObject({ t: "agent.refused", reason: "not_shared" }); // the old ref: same refusal
    const bad = randomUUID();
    b.srv.peers.sendFrame(bToA, "agent.dm", { ref: "ZZZZZZZZZZZZZZZZ", dmId: bad, text: "hi", org: "Evil" });
    expect(await answer(bad)).toMatchObject({ reason: "bad_frame" });
    const big = randomUUID();
    b.srv.peers.sendFrame(bToA, "agent.dm", { ref: "ZZZZZZZZZZZZZZZZ", dmId: big, text: "a".repeat(SHARED_AGENT_LIMITS.textMaxBytes + 1) });
    expect(await answer(big)).toMatchObject({ reason: "too_big" });
    b.srv.peers.sendFrame(bToA, "agent.dm", { ref: "ZZZZZZZZZZZZZZZZ", dmId: "not-a-uuid", text: "hi" });
    await until(async () => (await a.audit("peer.refused")).some((x) => x.includes("no dmId")));
    expect(got.some((g) => g.dmId === "not-a-uuid")).toBe(false); // nothing to answer it with
  });

  it("a paused agent: the fixed refusal, and no turn", async () => {
    const { a, ada, dm, answer } = await setup();
    expect((await a.call("POST", `/api/agents/${ada}/pause`, {})).status).toBe(200);
    expect(await answer(dm("are you there?"))).toMatchObject({ t: "agent.refused", reason: "unavailable" });
    expect(peerDm(a, ada)).toBeUndefined();
  });

  it("the 21st DM in a minute is slow_down; the sender label is the pairing's, whatever the frame claims", async () => {
    const { a, ada, dm, answer, got } = await setup();
    const ids = Array.from({ length: SHARED_AGENT_LIMITS.dmPerMinutePerPeer + 1 }, (_, i) => dm(`m${i}`));
    await until(() => ids.every((id) => got.some((g) => g.dmId === id)), 20_000);
    const last = await answer(ids.at(-1)!);
    expect(last).toMatchObject({ t: "agent.refused", reason: "slow_down" });
    // Every one is answered once: a reply, or slow_down when one turn and three waiting were already there.
    expect(ids.map((id) => got.filter((g) => g.dmId === id).length)).toEqual(ids.map(() => 1));
    expect(got.filter((g) => g.t === "agent.reply").length).toBeGreaterThanOrEqual(1);
    const c = peerDmOrFail(a, ada);
    expect(new Set((await msgs(a, c.id)).filter((m) => m.senderRole === "member").map((m) => m.senderName))).toEqual(new Set(["Beta"]));
  }, 30_000);
});
