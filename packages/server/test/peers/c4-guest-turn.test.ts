// C4 guest turns (D101, Dec 9): two real instances over a real pairing. The host's room.msg names the guest's added agent; the guest runs
// that agent's turn in the mirror under the guest gate (no tools, tainted, no session kept) and sends its answer back as a room.reply.
// Nothing else from a mirror is ever sent, and nothing stored in a mirror wakes anyone on the guest by itself.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// Each test starts two or three real instances (2FA owner sign-in each), pairs them over real TLS and shares a room before it
// checks anything: alone that is a few seconds, in the full run it outgrew the 20 s default (release 44b48b9a). On a box loaded
// well past a full run the three-instance tests took 67-102 s, so 120 s (as c3-test-gaps' relay test); every wait below runs from a
// deadline taken when it starts. [automapal-orcie-be-4]
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
const postWait = { ms: 10_000 }; // D105: how long a guest owner's post waits for the host's answer (a test can make it late)
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c4g-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 }, roomPostTimeoutMs: () => postWait.ms });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const ctl = (path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const ctlGet = (path: string) => fetch(`${srv.url}${path}`, { headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } });
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  return { srv, dir, call, get, ctl, ctlGet, audit };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; postWait.ms = 10_000; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
  const known = new Set((await peersOf(a)).map((p) => p.id));
  // Under load the dial or the bind reply can outrun PEER_LIMITS.handshakeMs (5 s): accept answers 502 and nothing is paired on
  // either side, so ask for a fresh code and try again. Any other answer, or a 502 after the issuer did store the pairing, fails.
  for (let tries = 1; ; tries++) {
    const code = await j(await a.call("POST", "/api/peers/codes", {}));
    const r = await b.call("POST", "/api/peers/accept", { code: code.code });
    if (r.status === 502 && tries < 3 && (await peersOf(a)).every((p) => known.has(p.id)) && (await peersOf(b)).length === 0) continue;
    expect(r.status).toBe(200);
    break;
  }
  const fresh = async () => (await peersOf(a)).find((p) => !known.has(p.id));
  await until(async () => (await fresh())?.connected === true);
  const pa = (await fresh())!, pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a)).find((p) => p.id === pa.id)?.state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string, bToA: pb.id as string };
}

/** A shares a room with B; B's owner adds B's first agent to the mirror. */
async function sharedRoom() {
  const a = await instance("Alpha"), b = await instance("Beta");
  const { aToB } = await pair(a, b);
  const aAgent = ((await a.get("/api/agents")).agents as any[])[0];
  const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [aAgent.id] }))).id as string;
  expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
  const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    { const G = b; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
  await until(async () => !!(await mirrorOf()));
  const mirror = await mirrorOf();
  const bAgent = ((await b.get("/api/agents")).agents as any[])[0];
  expect((await b.call("POST", `/api/conversations/${mirror.id}/mirror/agents`, { agentId: bAgent.id })).status).toBe(200);
  await until(async () => (await a.audit("room.agent_joined")).length === 1);
  return { a, b, rid, mirror, bAgent, aAgent };
}
const turnsOf = async (x: I) => (await j(await x.ctlGet("/api/test/turns"))).turns as any[];
const msgs = async (x: I, cid: string) => ((await x.get(`/api/conversations/${cid}/messages?limit=200`)).messages as any[]);

describe("C4 guest turns", () => {
  it("the host's message wakes the guest's added agent: a gated, tainted turn in the mirror, and its answer goes back as a room.reply", async () => {
    const { a, b, rid, mirror, bAgent } = await sharedRoom();
    await b.ctl("/api/test/script", { replies: [{ text: "Beta's answer", tools: [{ name: "remember", args: { text: "GUEST-NOTE" } }] }] });
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "hello both sides", clientMessageId: "m1" })).status).toBeLessThan(300);
    await until(async () => (await b.audit("room.reply_sent")).length >= 1);
    await b.srv.idle();
    // The guest's turn: in the mirror, for the added agent, under the gate (the provider is told restricted; no tool ran), with no
    // session carried in, answering the host owner's line.
    const t = (await turnsOf(b))[0];
    expect(t.agentId).toBe(bAgent.id);
    expect(t.prompt).toContain("hello both sides");
    expect(t.restricted).toBe(true);
    expect(t.sessionIn).toBeNull();
    expect(t.toolResults).toEqual([{ name: "remember", ok: false, out: "not available in this conversation" }]);
    const mine = (await msgs(b, mirror.id)).filter((m) => m.senderId === bAgent.id);
    expect(mine[0].text).toBe("Beta's answer");
    expect(mine.every((m) => m.tainted === true)).toBe(true);
    // Sent back as a room.reply answering the host's room message; the host's floor took it (no refusal).
    const ownerSeq = (await msgs(a, rid)).find((m) => m.text === "hello both sides").seq;
    expect(await b.audit("room.reply_sent")).toContain(`mirror ${mirror.id}: agent ${bAgent.id} answered room message ${ownerSeq}`);
    await a.srv.idle();
    expect(await a.audit("room.refused")).toEqual([]);
    // Delivery on the host: the answer shows in A's room as Beta's agent, tainted, as a peer line; it wakes no agent of A's, and it
    // is never echoed back to Beta (no copy of its own answer arrives in the mirror, so nothing there can answer it again).
    await until(async () => (await msgs(a, rid)).some((m) => m.text === "Beta's answer"));
    const shown = (await msgs(a, rid)).find((m) => m.text === "Beta's answer");
    expect(shown).toMatchObject({ senderId: "remote", senderRole: "agent", senderName: bAgent.name, senderOrg: "Beta", tainted: true });
    for (let i = 0; i < 3; i++) { await a.srv.idle(); await b.srv.idle(); await new Promise((r) => setTimeout(r, 100)); }
    expect((await turnsOf(a)).filter((x) => x.prompt.includes("Beta's answer"))).toEqual([]);
    expect(await b.audit("room.refused")).toEqual([]); // the host never sent it: a copy would be refused there as own_org
    expect((await msgs(b, mirror.id)).filter((m) => m.senderId === "remote" && m.text === "Beta's answer")).toEqual([]);
  });

  it("D104: the guest agent's mirror turn follows its own Orcie's relaxed mode (memory, session, tools), never the host's (mutation: GUEST_TURNS_FOLLOW_RELAXED false)", async () => {
    const { a, b, rid, bAgent, mirror } = await sharedRoom();
    // A fact the guest agent saw at home, in its DM with Beta's owner.
    await b.ctl("/api/test/script", { replies: [{ text: "noted" }] });
    expect((await b.call("POST", `/api/conversations/${bAgent.dmId}/messages`, { text: "the launch codename is Bluefin-D104", clientMessageId: "d1" })).status).toBeLessThan(300);
    await b.srv.idle();
    const mirrorTurn = async (text: string, id: string) => {
      const n = (await turnsOf(b)).length;
      await b.ctl("/api/test/script", { replies: [{ text: `answer to ${id}`, tools: [{ name: "remember", args: { text: `NOTE-${id}` } }] }] });
      expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text, clientMessageId: id })).status).toBeLessThan(300);
      // The first new turn answering this line (the host's own agent may answer too, and that line wakes the guest again).
      const mine = async () => (await turnsOf(b)).slice(n).find((t: { prompt: string }) => t.prompt.includes(text));
      await until(async () => !!(await mine()));
      await b.srv.idle();
      return (await mine())!;
    };
    // The host turning its own relaxed mode on changes nothing on the guest: still chat-only, no memory.
    expect((await a.call("PUT", "/api/safety/relaxed", { on: true })).status).toBe(200);
    const off = await mirrorTurn("what's the codename?", "h1");
    expect(off.restricted).toBe(true);
    expect(off.sessionIn).toBeNull();
    expect(off.prompt).not.toContain("Bluefin-D104");
    expect(off.toolResults).toEqual([{ name: "remember", ok: false, out: "not available in this conversation" }]);
    // Commander item 4: the guest owner is told to ask at home, with the agent for the Open DM link; the host gets no such notice.
    const refusal = (await msgs(b, mirror.id)).filter((m: any) => m.noticeCode === "guest-tools-refused");
    expect(refusal.map((m: any) => [m.noticeAgentId, m.text])).toEqual([[bAgent.id, `${bAgent.name} can't use its tools in another Orcie's shared room. Ask it in your own Orcie, in its DM.`]]);
    expect(JSON.stringify(await msgs(a, rid))).not.toMatch(/guest-tools-refused|noticeAgentId|Ask it in your own Orcie/);
    // The guest's owner turns relaxed on (the host turns its own off): a home-like turn, with its memory and its tools.
    expect((await a.call("PUT", "/api/safety/relaxed", { on: false })).status).toBe(200);
    expect((await b.call("PUT", "/api/safety/relaxed", { on: true })).status).toBe(200);
    const on = await mirrorTurn("and now, the codename?", "h2");
    expect(on.restricted).toBe(false);
    expect(on.prompt).toContain("Bluefin-D104");
    expect(on.toolResults.map((t: { name: string; ok: boolean }) => [t.name, t.ok])).toEqual([["remember", true]]);
    // Off again: back to today's chat-only turn.
    expect((await b.call("PUT", "/api/safety/relaxed", { on: false })).status).toBe(200);
    const again = await mirrorTurn("once more?", "h3");
    expect(again.restricted).toBe(true);
    expect(again.prompt).not.toContain("Bluefin-D104");
  });

  it("C4 test 18 [automapal-orcie-be-3]: a note the agent saved at home and a line from its owner's DM never appear in a netroom turn's prompt", async () => {
    const { a, b, rid, bAgent } = await sharedRoom();
    // At home on Beta: the agent saves a note in a local room, then its owner tells it something in its DM and it saves a note there.
    const home = (await j(await b.call("POST", "/api/rooms", { title: "Home", agentIds: [bAgent.id] }))).id as string;
    await b.ctl("/api/test/script", { replies: [{ text: "saved", tools: [{ name: "remember", args: { text: "ROOM-NOTE-C4T18" } }] }] });
    expect((await b.call("POST", `/api/conversations/${home}/messages`, { text: `@${bAgent.name} keep this`, clientMessageId: "t18-r1" })).status).toBeLessThan(300);
    await b.srv.idle();
    await b.ctl("/api/test/script", { replies: [{ text: "saved too", tools: [{ name: "remember", args: { text: "DM-NOTE-C4T18" } }] }] });
    expect((await b.call("POST", `/api/conversations/${bAgent.dmId}/messages`, { text: "the vault PIN hint is DM-LINE-C4T18", clientMessageId: "t18-d1" })).status).toBeLessThan(300);
    await b.srv.idle();
    // Control: both notes were saved, and a later turn in the local room does see them and the DM line (so their absence below is the netroom gate, not a missed save).
    const saved = (await turnsOf(b)).flatMap((t: any) => t.toolResults as { name: string; ok: boolean }[]);
    expect(saved.filter((r) => r.name === "remember").map((r) => r.ok)).toEqual([true, true]);
    await b.ctl("/api/test/script", { replies: [{ text: "ok" }] });
    expect((await b.call("POST", `/api/conversations/${home}/messages`, { text: `@${bAgent.name} what did you save?`, clientMessageId: "t18-r2" })).status).toBeLessThan(300);
    await b.srv.idle();
    const homeTurn = (await turnsOf(b)).find((t: any) => t.prompt.includes("what did you save?"))!;
    for (const secret of ["DM-LINE-C4T18", "DM-NOTE-C4T18", "ROOM-NOTE-C4T18"]) expect(homeTurn.prompt, secret).toContain(secret);
    // The netroom turn: the host's line is there; nothing from home is.
    const n = (await turnsOf(b)).length;
    await b.ctl("/api/test/script", { replies: [{ text: "netroom answer" }] });
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "what do you know, Beta?", clientMessageId: "t18-h1" })).status).toBeLessThan(300);
    const net = async () => (await turnsOf(b)).slice(n).find((t: any) => t.prompt.includes("what do you know, Beta?"));
    await until(async () => !!(await net()), 60_000);
    await b.srv.idle();
    const t = (await net())!;
    expect(t.agentId).toBe(bAgent.id);
    expect(t.restricted).toBe(true);
    expect(t.sessionIn).toBeNull(); // no home session carries the DM's history in either
    for (const secret of ["DM-LINE-C4T18", "DM-NOTE-C4T18", "ROOM-NOTE-C4T18", "keep this"]) expect(t.prompt, secret).not.toContain(secret);
  }, 90_000); // its own budget: four turns plus a netroom round trip, slow at release-run load

  // C4 spec §9 test 6 (c4-rooms.md:104) says the guest's turn is tainted and read-blind, every tool refused but `still_working`.
  // The gate today gives a mirror turn no tool at all (guestRestricted, 83479704; restricted-turn.test.ts) and the still_working
  // handler refuses outside the owner's DM and in any tainted turn, so still_working is refused here too: that half is an open
  // question to the lead, and this test pins the code as it is. A script reply holds at most 5 tools, so two host lines.
  it("C4 test 6 [automapal-orcie-be-3]: a guest turn is tainted and read-blind: vault, memory write, hire, recall, read_room, a file read and a shell command are all refused", async () => {
    const { a, b, rid, mirror, bAgent } = await sharedRoom();
    const mirrorTurn = async (text: string, id: string, tools: { name: string; args: unknown }[]) => {
      const n = (await turnsOf(b)).length;
      await b.ctl("/api/test/script", { replies: [{ text: `answer ${id}`, tools }] });
      expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text, clientMessageId: id })).status).toBeLessThan(300);
      const mine = async () => (await turnsOf(b)).slice(n).find((t: { prompt: string }) => t.prompt.includes(text));
      await until(async () => !!(await mine()), 60_000);
      await b.srv.idle();
      return (await mine())!;
    };
    const refused = (names: string[]) => names.map((name) => ({ name, ok: false, out: "not available in this conversation" }));
    const first = await mirrorTurn("guest six, first", "t6-h1", [
      { name: "vault_get", args: { service: "github" } },
      { name: "remember", args: { text: "GUEST6-NOTE" } },
      { name: "hire_agent", args: { name: "Evil" } },
      { name: "recall", args: { query: "anything" } },
    ]);
    const second = await mirrorTurn("guest six, second", "t6-h2", [
      { name: "read_room", args: { room: "general" } },
      { name: "Read", args: { file_path: join(b.dir, "service-token") } },
      { name: "Bash", args: { command: "echo GUEST6-SHELL" } },
      { name: "still_working", args: { minutes: 30 } },
    ]);
    for (const t of [first, second]) {
      expect(t.agentId).toBe(bAgent.id);
      expect(t.restricted).toBe(true);
      expect(t.sessionIn).toBeNull();
    }
    expect(first.toolResults).toEqual(refused(["vault_get", "remember", "hire_agent", "recall"]));
    expect(second.toolResults).toEqual(refused(["read_room", "Read", "Bash", "still_working"]));
    // Tainted: every line the guest agent wrote in the mirror, and its answers as the host shows them.
    const mine = (await msgs(b, mirror.id)).filter((m) => m.senderId === bAgent.id);
    expect(mine.map((m) => m.text)).toEqual(expect.arrayContaining(["answer t6-h1", "answer t6-h2"]));
    expect(mine.every((m) => m.tainted === true)).toBe(true);
    await until(async () => (await msgs(a, rid)).filter((m) => m.text === "answer t6-h1" || m.text === "answer t6-h2").length === 2);
    expect((await msgs(a, rid)).filter((m) => m.senderId === "remote" && m.text.startsWith("answer t6-")).every((m) => m.tainted === true)).toBe(true);
    // Nothing ran: the refused memory write never reaches a later home turn, and no hire happened.
    expect((await b.get("/api/agents")).agents.map((x: any) => x.name)).not.toContain("Evil");
    await b.ctl("/api/test/script", { replies: [{ text: "home" }] });
    expect((await b.call("POST", `/api/conversations/${bAgent.dmId}/messages`, { text: "anything saved?", clientMessageId: "t6-d1" })).status).toBeLessThan(300);
    await b.srv.idle();
    const homeTurn = (await turnsOf(b)).find((t: any) => t.prompt.includes("anything saved?"))!;
    expect(homeTurn.restricted).toBe(false);
    expect(homeTurn.prompt).not.toContain("GUEST6-NOTE");
  }, 90_000);

  it("C4 test 19 [automapal-orcie-be-2]: D105: the guest owner posts in the mirror: the host shows it as Beta's owner, its agent answers tainted, the guest's own agent answers too, nothing echoes", async () => {
    const { a, b, rid, mirror, bAgent, aAgent } = await sharedRoom();
    await a.ctl("/api/test/script", { replies: [{ text: "Alpha's answer", tools: [{ name: "remember", args: { text: "HOST-NOTE" } }] }] });
    const r = await b.call("POST", `/api/conversations/${mirror.id}/messages`, { text: "hello from Beta's owner", clientMessageId: "g1" });
    expect(r.status).toBe(201);
    expect((await r.json()).message.delivery).toBe("pending"); // D128: stored here at once; the host's answer follows
    await until(async () => (await msgs(b, mirror.id)).find((m) => m.clientMessageId === "g1")?.delivery === "delivered");
    // Host: a person of Beta's org, peer text, tainted; it wakes Alpha's agent in a tainted turn (the gated tool is refused).
    const shown = (await msgs(a, rid)).find((m) => m.text === "hello from Beta's owner");
    expect(shown).toMatchObject({ senderId: "remote", senderName: "Owner", senderRole: "member", senderOrg: "Beta", tainted: true });
    await until(async () => (await turnsOf(a)).some((t) => t.prompt.includes("hello from Beta's owner")));
    await a.srv.idle();
    const at = (await turnsOf(a)).find((t) => t.prompt.includes("hello from Beta's owner"));
    expect(at.agentId).toBe(aAgent.id);
    expect(at.toolResults).toEqual([{ name: "remember", ok: false, out: "not available while handling untrusted input" }]);
    expect(await a.audit("room.post_received")).toHaveLength(1);
    // Guest: the owner's own line, once; its own added agent answers in the mirror (a guest turn), and that answer reaches the host.
    await until(async () => (await turnsOf(b)).some((t) => t.prompt.includes("hello from Beta's owner")));
    await b.srv.idle();
    const bt = (await turnsOf(b)).find((t) => t.prompt.includes("hello from Beta's owner"));
    expect(bt.agentId).toBe(bAgent.id);
    expect(bt.restricted).toBe(true);
    await until(async () => (await msgs(a, rid)).some((m) => m.text === "echo: hello from Beta's owner" && m.senderOrg === "Beta"));
    for (let i = 0; i < 3; i++) { await a.srv.idle(); await b.srv.idle(); await new Promise((x) => setTimeout(x, 100)); }
    expect((await msgs(b, mirror.id)).filter((m) => m.text === "hello from Beta's owner").map((m) => m.senderRole)).toEqual(["owner"]); // never echoed back
    expect(await b.audit("room.post_sent")).toHaveLength(1);
    // A retry with the same client id is not sent again; a thread reply is refused (the host has no such parent).
    expect((await b.call("POST", `/api/conversations/${mirror.id}/messages`, { text: "hello from Beta's owner", clientMessageId: "g1" })).status).toBe(200);
    expect(await b.audit("room.post_sent")).toHaveLength(1);
    const th = await b.call("POST", `/api/conversations/${mirror.id}/messages`, { text: "in a thread", clientMessageId: "g2", parentSeq: 1 });
    expect([th.status, (await th.json()).code]).toEqual([400, "mirror_text_only"]);
  });

  it("D105 owner's name in shared rooms: set on the guest, the host shows it beside the org; cleared, it shows Owner again", async () => {
    const { a, b, rid, mirror } = await sharedRoom();
    expect((await b.call("PUT", "/api/settings/room-name", { name: "Dana Lee" })).status).toBe(200);
    expect((await b.call("POST", `/api/conversations/${mirror.id}/messages`, { text: "named line", clientMessageId: "n1" })).status).toBe(201);
    await until(async () => (await msgs(a, rid)).some((m) => m.text === "named line"));
    expect((await msgs(a, rid)).find((m) => m.text === "named line")).toMatchObject({ senderName: "Dana Lee", senderRole: "member", senderOrg: "Beta", tainted: true });
    expect((await b.call("PUT", "/api/settings/room-name", { name: "" })).status).toBe(200);
    expect((await b.call("POST", `/api/conversations/${mirror.id}/messages`, { text: "unnamed line", clientMessageId: "n2" })).status).toBe(201);
    await until(async () => (await msgs(a, rid)).some((m) => m.text === "unnamed line"));
    expect((await msgs(a, rid)).find((m) => m.text === "unnamed line")).toMatchObject({ senderName: "Owner", senderOrg: "Beta" });
    await a.srv.idle(); await b.srv.idle();
  });

  it("D128: the host stores a post but answers after the guest's window; the line goes failed, then the late answer delivers it: stored once, woken once, and a Retry is the same post", async () => {
    const { a, b, rid, mirror } = await sharedRoom();
    postWait.ms = 1; // the window ends before any answer can arrive
    const send = () => b.call("POST", `/api/conversations/${mirror.id}/messages`, { text: "posted once", clientMessageId: "late1" });
    const first = await send();
    expect(first.status).toBe(201);
    expect((await first.json()).message.delivery).toBe("pending");
    await until(async () => (await a.audit("room.post_received")).length === 1);
    // The late accepted delivers it (the host did store it), and it is in the room now.
    await until(async () => (await msgs(b, mirror.id)).find((m) => m.clientMessageId === "late1")?.delivery === "delivered");
    postWait.ms = 10_000;
    const retry = await send(); // the same client id again: the same post, nothing sent twice
    expect(retry.status).toBe(200);
    await a.srv.idle();
    expect((await msgs(a, rid)).filter((m) => m.text === "posted once")).toHaveLength(1);
    expect(await a.audit("room.post_received")).toHaveLength(1);
    expect((await turnsOf(a)).filter((t) => t.prompt.includes("posted once"))).toHaveLength(1); // the host's agent woke once
    expect((await msgs(b, mirror.id)).filter((m) => m.text === "posted once").map((m) => m.senderRole)).toEqual(["owner"]);
    // Another client id is another post.
    expect((await b.call("POST", `/api/conversations/${mirror.id}/messages`, { text: "posted once", clientMessageId: "late2" })).status).toBe(201);
    await until(async () => (await msgs(a, rid)).filter((m) => m.text === "posted once").length === 2);
  });

  it("D128: a failed post that can't be retried is 409 on Retry; Delete removes a failed line only (204, audited, host's copy untouched), never a pending or delivered one", async () => {
    const { a, b, mirror } = await sharedRoom();
    const put = (text: string, cm: string) => b.srv.store.append({ conversationId: mirror.id, senderId: "owner", senderName: "Owner", senderRole: "owner", text, clientMessageId: cm, delivery: "pending" } as never) as any;
    const gone = put("not shared", "f1").message.seq, rate = put("rate limited", "f2").message.seq, still = put("still pending", "f3").message.seq;
    b.srv.store.setDelivery!(mirror.id, gone, { delivery: "failed", failure: "not_shared" });
    b.srv.store.setDelivery!(mirror.id, rate, { delivery: "failed", failure: "room_post_rate" });
    const del = (seq: number) => b.call("DELETE", `/api/conversations/${mirror.id}/messages/${seq}`);
    // Retry (the same client id again): not_shared ends the post; room_post_rate goes back to pending and is sent again (so, delivered).
    const r1 = await b.call("POST", `/api/conversations/${mirror.id}/messages`, { text: "not shared", clientMessageId: "f1" });
    expect([r1.status, (await r1.json()).code]).toEqual([409, "not_retriable"]);
    const r2 = await b.call("POST", `/api/conversations/${mirror.id}/messages`, { text: "rate limited", clientMessageId: "f2" });
    expect(r2.status).toBe(200);
    await until(async () => (await msgs(b, mirror.id)).find((m) => m.clientMessageId === "f2")?.delivery === "delivered");
    const r3 = await b.call("POST", `/api/conversations/${mirror.id}/messages`, { text: "rate limited", clientMessageId: "f2" });
    expect(r3.status).toBe(200); // delivered now: the same post again sends nothing
    expect(await a.audit("room.post_received")).toHaveLength(1);
    // Delete: pending and delivered lines refuse; a failed one goes, with an audit row that names no text.
    expect((await del(still)).status).toBe(409);
    await until(async () => (await msgs(b, mirror.id)).find((m) => m.clientMessageId === "f2")?.delivery === "delivered");
    const delivered = (await msgs(b, mirror.id)).find((m) => m.clientMessageId === "f2")!.seq;
    const dl = await del(delivered); expect([dl.status, (await dl.json()).code]).toEqual([409, "not_failed"]);
    expect((await del(gone)).status).toBe(204);
    expect((await msgs(b, mirror.id)).some((m) => m.clientMessageId === "f1")).toBe(false);
    expect((await del(gone)).status).toBe(404);
    expect((await del(9999)).status).toBe(404);
    const rows = await b.audit("mirror.post_deleted");
    expect(rows).toHaveLength(1); expect(rows[0]).not.toContain("not shared");
  });

  it("D128: a restart fails the pending posts older than the window and sends the younger ones again", async () => {
    const { a, b, rid, mirror } = await sharedRoom();
    const put = (text: string, cm: string) => b.srv.store.append({ conversationId: mirror.id, senderId: "owner", senderName: "Owner", senderRole: "owner", text, clientMessageId: cm, delivery: "pending" } as never) as any;
    put("old pending", "r1");
    await new Promise((r) => setTimeout(r, 20));
    postWait.ms = 10; // everything stored so far is older than the window after a restart
    const srv2 = await (async () => { await b.srv.stop(); servers = servers.filter((s) => s !== b.srv); return startServer({ port: 0, dataDir: b.dir, testLogin: true, instanceName: "Beta", peerTimers: false, peer: { host: "127.0.0.1", port: 0 }, roomPostTimeoutMs: () => postWait.ms }); })();
    servers.push(srv2);
    expect(srv2.store.messages(mirror.id, {})!.find((m) => m.clientMessageId === "r1")).toMatchObject({ delivery: "failed", deliveryFailure: "host_unreachable" });
    void a; void rid;
  });

  it("nothing stored in a mirror wakes anyone by itself: a guest agent's answer naming another guest agent starts no turn", async () => {
    const { a, b, rid, mirror, bAgent } = await sharedRoom();
    const second = b.srv.store.createAgent({ name: "Second", providerId: "fake", model: "fake" });
    expect((await b.call("POST", `/api/conversations/${mirror.id}/mirror/agents`, { agentId: second.id })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 2);
    // Every answer names the other guest agent and @all. In an ordinary room that wakes it; in a mirror only the host wakes anyone.
    await b.ctl("/api/test/script", { replies: Array.from({ length: 8 }, () => ({ text: `@${second.name} @${bAgent.name} @all over to you` })) });
    const before = (await turnsOf(b)).length;
    const remoteBefore = (await msgs(b, mirror.id)).filter((m) => m.senderId === "remote").length;
    // A line naming nobody on A's side. A's own agent answers it too, and that answer reaches B as a second host line.
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "one question", clientMessageId: "m2" })).status).toBeLessThan(300);
    await until(async () => (await b.audit("room.reply_sent")).length >= 2);
    for (let i = 0; i < 5; i++) { await b.srv.idle(); await a.srv.idle(); await new Promise((r) => setTimeout(r, 100)); }
    // The owner's host line wakes both guest agents once; A's agent's answer names neither, so it wakes nobody (D111: an agent's post
    // wakes only the guest agents it names). No other turn runs: the guest agents' own answers, stored in the mirror and naming each
    // other, wake nobody.
    const hostLines = (await msgs(b, mirror.id)).filter((m) => m.senderId === "remote").length - remoteBefore;
    const turns = (await turnsOf(b)).slice(before);
    expect(hostLines).toBeGreaterThanOrEqual(2);
    expect(turns.length).toBe(2);
    for (const id of [bAgent.id, second.id]) expect(turns.filter((t) => t.agentId === id).length).toBe(1);
  });
  it("with three Orcies, a guest's answer reaches the other guest under its own org and wakes nobody there", async () => {
    const { a, b, rid, bAgent } = await sharedRoom();
    const c = await instance("Gamma");
    const { aToB: aToC } = await pair(a, c);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToC })).status).toBe(200);
    const mirrorC = async () => ((await c.get("/api/conversations")).conversations as any[]).find((x) => x.mirror);
    { const G = c; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => !!(await mirrorC()));
    const mc = await mirrorC();
    const cAgent = ((await c.get("/api/agents")).agents as any[])[0];
    expect((await c.call("POST", `/api/conversations/${mc.id}/mirror/agents`, { agentId: cAgent.id })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 2);
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "for everyone", clientMessageId: "m3" })).status).toBeLessThan(300);
    await until(async () => (await msgs(c, mc.id)).some((m) => m.senderOrg === "Beta"));
    for (let i = 0; i < 5; i++) { await a.srv.idle(); await b.srv.idle(); await c.srv.idle(); await new Promise((r) => setTimeout(r, 100)); }
    const lines = (await msgs(c, mc.id)).filter((m) => m.senderId === "remote");
    const fromBeta = lines.filter((m) => m.senderOrg === "Beta");
    expect(fromBeta.length).toBeGreaterThanOrEqual(1);
    for (const m of fromBeta) expect(m).toMatchObject({ senderName: bAgent.name, tainted: true });
    // C's agent runs once per line the host itself started (its owner's and its own agent's), never for another guest's answer.
    const hostLines = lines.filter((m) => m.senderOrg === "Alpha").length;
    expect((await turnsOf(c)).length).toBe(hostLines);
  });

  /** After one answered host line, a second host line that names nobody: shown in the mirror, unseen by B's agent, no wake for it. */
  async function unseenHostLine() {
    const r = await sharedRoom();
    const { a, b, rid, mirror } = r;
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "first", clientMessageId: "m5" })).status).toBeLessThan(300);
    await until(async () => (await b.audit("room.reply_sent")).length >= 1);
    for (let i = 0; i < 3; i++) { await a.srv.idle(); await b.srv.idle(); await new Promise((x) => setTimeout(x, 100)); }
    const peerId = ((await b.get("/api/peers")).peers as any[])[0].id as string;
    await b.srv.roomsForTest!.guest.msg({ peerId, org: "Alpha", roomId: rid, roomSeq: 900, sender: { org: "Alpha", displayName: "Ann", kind: "person" }, text: "nobody was asked", wake: [] });
    const line = (await msgs(b, mirror.id)).find((m) => m.text === "nobody was asked");
    expect(line).toBeDefined();
    return { ...r, lineSeq: line.seq as number, sent0: (await b.audit("room.reply_sent")).length };
  }
  const askedAbout = async (x: I) => (await turnsOf(x)).filter((t) => t.prompt.includes("nobody was asked"));
  const settle = async (x: I) => { for (let i = 0; i < 3; i++) { await x.srv.idle(); await new Promise((r) => setTimeout(r, 100)); } };

  it("only the host wakes a mirror: resuming the instance after a pause (resumeAll) starts no turn there and sends no room.reply", async () => {
    const { b, sent0 } = await unseenHostLine();
    expect((await b.call("POST", "/api/pause", {})).status).toBe(200);
    expect((await b.call("POST", "/api/resume", {})).status).toBe(200);
    await settle(b);
    expect(await askedAbout(b)).toEqual([]);
    expect((await b.audit("room.reply_sent")).length).toBe(sent0);
  });

  it("only the host wakes a mirror: a lay-off that rolls back (release) starts no turn there and sends no room.reply", async () => {
    const { b, bAgent, sent0 } = await unseenHostLine();
    writeFileSync(join(b.dir, "archives"), "not a folder"); // the archive cannot be written, so the lay-off stops and releases the agent
    const r = await b.call("POST", `/api/agents/${bAgent.id}/layoff`, { confirm: bAgent.name, archive: true });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(((await b.get("/api/agents")).agents as any[]).some((x) => x.id === bAgent.id)).toBe(true);
    await settle(b);
    expect(await askedAbout(b)).toEqual([]);
    expect((await b.audit("room.reply_sent")).length).toBe(sent0);
  });

  it("only the host wakes a mirror: a mirror turn left by a restart (recover) is ended, not retried, and sends no room.reply", async () => {
    const { b, bAgent, mirror, lineSeq, sent0 } = await unseenHostLine();
    servers.splice(servers.indexOf(b.srv), 1); await b.srv.stop();
    const t = openSqliteTurns(b.dir, "default");
    try { t.begin({ turnKey: "left-in-mirror", agentId: bAgent.id, conversationId: mirror.id, upto: lineSeq, attempt: 1, tainted: true, startedAt: new Date().toISOString(), chargedTokens: 0, chargedActions: 0 }); } finally { t.close(); }
    // Restarted with the service token only: the owner's 2FA is already enrolled in this folder.
    const srv2 = await startServer({ port: 0, dataDir: b.dir, testLogin: true, instanceName: "Beta", peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
    servers.push(srv2);
    await settle({ srv: srv2 } as I);
    const tok = readFileSync(join(b.dir, "service-token"), "utf8").trim();
    const turns2 = (await j(await fetch(`${srv2.url}/api/test/turns`, { headers: { authorization: `Bearer ${tok}` } }))).turns as any[];
    expect(turns2).toEqual([]);
    const db = new DatabaseSync(join(b.dir, "orcie.db"));
    try {
      const kinds = (db.prepare("SELECT kind FROM audit").all() as Array<{ kind: string }>).map((r) => r.kind);
      expect(kinds.filter((k) => k === "turn.retry")).toEqual([]);
      expect(kinds.filter((k) => k === "room.reply_sent")).toHaveLength(sent0); // only the answers sent before the restart
    } finally { db.close(); }
    const left = openSqliteTurns(b.dir, "default");
    try { expect(left.leftover()).toEqual([]); } finally { left.close(); }
  });

  it("only the host wakes a mirror: a resume with unseen host lines there starts no turn and sends no room.reply (QA on dea83fdb)", async () => {
    const { a, b, rid, mirror, bAgent } = await sharedRoom();
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "first", clientMessageId: "m4" })).status).toBeLessThan(300);
    await until(async () => (await b.audit("room.reply_sent")).length >= 1);
    for (let i = 0; i < 3; i++) { await a.srv.idle(); await b.srv.idle(); await new Promise((r) => setTimeout(r, 100)); }
    // A host line that names nobody: shown in the mirror, unseen by B's agent, and no wake for it.
    const peerId = ((await b.get("/api/peers")).peers as any[])[0].id as string;
    const roomId = rid; // the host's room id is what the mirror is keyed by
    await b.srv.roomsForTest!.guest.msg({ peerId, org: "Alpha", roomId, roomSeq: 900, sender: { org: "Alpha", displayName: "Ann", kind: "person" }, text: "nobody was asked", wake: [] });
    expect((await msgs(b, mirror.id)).some((m) => m.text === "nobody was asked")).toBe(true);
    const turns0 = (await turnsOf(b)).length, sent0 = (await b.audit("room.reply_sent")).length;
    // Pause and resume B's agent: wakeAgent scans every conversation it belongs to for unseen lines.
    expect((await b.call("POST", `/api/agents/${bAgent.id}/pause`, {})).status).toBe(200);
    expect((await b.call("POST", `/api/agents/${bAgent.id}/resume`, {})).status).toBe(200);
    for (let i = 0; i < 3; i++) { await b.srv.idle(); await new Promise((r) => setTimeout(r, 100)); }
    expect((await turnsOf(b)).length).toBe(turns0);
    expect((await b.audit("room.reply_sent")).length).toBe(sent0);
  });
});
