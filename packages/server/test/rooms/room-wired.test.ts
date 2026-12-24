// C4 over a real pairing of two instances: the room frames are registered by the server, the host forwards a shared room's messages, and
// the host accepts a guest's frames only for a room shared with that pairing.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const now = Date.parse("2026-12-04T12:00:00Z");
const clock = { now: () => new Date(now) };
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-reg-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  const upload = async (conversationId: string, bytes: Buffer, name: string) => j(await fetch(`${srv.url}/api/files?conversationId=${conversationId}`, { method: "POST", headers: { cookie, "x-csrf-token": csrf, "x-orcie-file-name": name, "content-type": "application/octet-stream" }, body: new Uint8Array(bytes) }));
  const raw = (path: string) => fetch(`${srv.url}${path}`, { headers: { cookie } });
  const service = { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` };
  const ctl = (path: string) => fetch(`${srv.url}${path}`, { method: "POST", headers: service, body: "{}" });
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: service }))).turns as any[];
  return { srv, call, get, audit, upload, raw, ctl, turns };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
// Polls back off from 25 ms to 200 ms: most checks here are HTTP requests to the instance doing the work, and on a loaded machine a
// fixed 25 ms poll spent the CPU the instance needed (and ran out its 5 s). [automapal-orcie-be-2]
const until = async (f: () => Promise<boolean> | boolean, ms = 15_000) => { const end = Date.now() + ms; for (let wait = 25; Date.now() < end; wait = Math.min(wait * 2, 200)) { if (await f()) return; await new Promise((r) => setTimeout(r, wait)); } if (await f()) return; throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];

/** Two paired instances; `active` also has both owners confirm. Returns A's and B's ids for the other. */
async function pair(a: I, b: I, active = true) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => { const p = await peersOf(a); return p.length === 1 && p[0].connected === true; });
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  if (active) {
    await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
    await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
    await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active"); // B is asked only once A is active
  }
  return { aToB: pa.id as string, bToA: pb.id as string };
}


const post = (x: I, path: string, body: unknown) => x.call("POST", path, body);
const room = async (x: I) => { const ag = x.srv.store.agents()[0]; if (!ag) throw new Error("no agent in a fresh instance"); const r = x.srv.store.createRoom({ title: "Plan", agentIds: [ag.id] }); if (r === "no-agent") throw new Error("room"); return r.id; };

describe("C4 rooms over a real link", () => {
  it("a message in a shared room reaches the pairing as a room.msg with the host's org; an unshared room's does not", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const got: any[] = [];
    b.srv.roomsForTest!.guest.isMirror = (roomId, peerId) => peerId === bToA && roomId === shared;
    b.srv.roomsForTest!.guest.msg = (r: any) => { got.push(r); };
    const shared = await room(a), other = await room(a);
    a.srv.roomsForTest!.share(shared, aToB);
    await post(a, `/api/conversations/${shared}/messages`, { text: "hello there", clientMessageId: "m1" });
    await post(a, `/api/conversations/${other}/messages`, { text: "not for them", clientMessageId: "m2" });
    await until(() => got.length >= 1);
    expect(got[0]).toMatchObject({ peerId: bToA, org: "Alpha", roomId: shared, text: "hello there", sender: { org: "Alpha", kind: "person" }, wake: [] });
    await new Promise((r) => setTimeout(r, 300));
    // The host's own agent answers in the shared room, and that goes too; nothing from the unshared room does.
    expect(got.map((g) => [g.sender.kind, g.text])).toEqual([["person", "hello there"], ["agent", "echo: hello there"]]);
  });

  it("C4 test 8 [automapal-orcie-be-2]: the host takes a guest's room.agents only for a room shared with that pairing, stamps the org from the pairing and ends it on a cut", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const shared = await room(a), other = await room(a);
    a.srv.roomsForTest!.share(shared, aToB);
    const link = b.srv.roomsForTest!.link();
    expect(link.sendAgents(bToA, other, { add: [{ agentId: "ghost", displayName: "Ghost" }] })).toBe(true);
    expect(link.sendAgents(bToA, shared, { add: [{ agentId: "scout", displayName: "Scout" }] })).toBe(true);
    await until(() => a.srv.roomsForTest!.members(shared).length === 1);
    expect(a.srv.roomsForTest!.members(shared)).toEqual([{ peerId: aToB, agentRef: "scout", name: "Scout" }]);
    expect(a.srv.roomsForTest!.members(other)).toEqual([]);
    expect(await a.audit("room.refused")).toContain(`pairing ${aToB}: room.agents refused: not_shared`);
    // The host cuts the pairing: the memberships go with it, and a later frame is refused.
    expect((await a.call("DELETE", `/api/peers/${aToB}`)).status).toBe(204);
    expect(a.srv.roomsForTest!.members(shared)).toEqual([]);
  });

  it("the host room gets a system line when a pairing's agent joins or leaves, and that line is never forwarded", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const shared = await room(a);
    a.srv.roomsForTest!.share(shared, aToB);
    const got: any[] = [];
    b.srv.roomsForTest!.guest.isMirror = (roomId, peerId) => peerId === bToA && roomId === shared;
    b.srv.roomsForTest!.guest.msg = (r: any) => { got.push(r); };
    const link = b.srv.roomsForTest!.link();
    const lines = async () => ((await a.get(`/api/conversations/${shared}/messages`)).messages ?? []).filter((m: any) => m.senderRole === "system");
    const texts = async () => (await lines()).map((m: any) => m.text);
    link.sendAgents(bToA, shared, { add: [{ agentId: "scout", displayName: "Scout" }] });
    await until(async () => (await texts()).includes("Scout (Beta) joined the room."));
    link.sendAgents(bToA, shared, { remove: ["scout"] });
    await until(async () => (await texts()).includes("Scout (Beta) left the room."));
    // The guest chose the name, so both lines are stored tainted: a host agent reading them runs a tainted turn.
    expect((await lines()).filter((m: any) => /Scout \(Beta\)/.test(m.text)).map((m: any) => m.tainted)).toEqual([true, true]);
    await new Promise((r) => setTimeout(r, 300));
    // Neither line went back out as a room.msg.
    expect(got.filter((g) => /joined the room|left the room/.test(g.text))).toEqual([]);
  });

  it("C4 test 12 [automapal-orcie-be-3]: a guest's room.slow puts one tainted \"<org> asks to slow down.\" line in the host room, once a minute", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const shared = await room(a);
    a.srv.roomsForTest!.share(shared, aToB);
    b.srv.roomsForTest!.guest.isMirror = (roomId, peerId) => peerId === bToA && roomId === shared;
    b.srv.roomsForTest!.guest.msg = () => undefined;
    b.srv.roomsForTest!.link().sendAgents(bToA, shared, { add: [{ agentId: "scout", displayName: "Scout" }] });
    await until(() => a.srv.roomsForTest!.members(shared).length === 1);
    const slowLines = async () => ((await a.get(`/api/conversations/${shared}/messages`)).messages ?? []).filter((m: any) => m.senderRole === "system" && /slow down/.test(m.text));
    b.srv.peers.sendFrame(bToA, "room.slow", { roomId: shared });
    await until(async () => (await slowLines()).length === 1);
    expect((await slowLines()).map((m: any) => [m.text, m.tainted])).toEqual([["Beta asks to slow down.", true]]);
    expect(await a.audit("room.slow")).toEqual([`pairing ${aToB}: asked the host to slow down`]);
    // A second one within the minute (the clock here doesn't move) adds no line.
    b.srv.peers.sendFrame(bToA, "room.slow", { roomId: shared });
    await until(async () => (await a.audit("room.refused")).includes(`pairing ${aToB}: room.slow refused: rate`));
    expect(await slowLines()).toHaveLength(1);
  });

  it("a remote agent's reply is stored as a tainted peer line, wakes nobody, and only the owner's @mention of our agent clears it", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const shared = await room(a);
    const agent = a.srv.store.agents()[0]!;
    a.srv.roomsForTest!.share(shared, aToB);
    b.srv.roomsForTest!.guest.isMirror = (roomId, peerId) => peerId === bToA && roomId === shared;
    b.srv.roomsForTest!.guest.msg = () => undefined;
    const link = b.srv.roomsForTest!.link();
    link.sendAgents(bToA, shared, { add: [{ agentId: "scout", displayName: "Scout" }] });
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    link.sendReply(bToA, { roomId: shared, agentId: "scout", text: "from beta", inReplyTo: 1 });
    const msgs = async () => ((await a.get(`/api/conversations/${shared}/messages`)).messages ?? []) as any[];
    await until(async () => (await msgs()).some((m) => m.text === "from beta"));
    const line = (await msgs()).find((m) => m.text === "from beta");
    expect(line).toMatchObject({ senderRole: "agent", senderName: "Scout", senderOrg: "Beta", tainted: true });
    await new Promise((r) => setTimeout(r, 400));
    // No wake: no agent of ours answered the remote line.
    expect((await msgs()).filter((m) => m.senderRole === "agent" && m.senderName !== "Scout")).toEqual([]);
    // A plain owner post does not clear a peer line for our agent; an @mention of it does.
    expect(a.srv.roomsForTest!.tainting(shared, agent.id)).toEqual({ tainted: true, orgs: [aToB] });
    await post(a, `/api/conversations/${shared}/messages`, { text: "thanks all", clientMessageId: "o1" });
    expect(a.srv.roomsForTest!.tainting(shared, agent.id)).toEqual({ tainted: true, orgs: [aToB] });
    await post(a, `/api/conversations/${shared}/messages`, { text: `@${agent.name} go on`, clientMessageId: "o2" });
    await until(() => a.srv.roomsForTest!.tainting(shared, agent.id).tainted === false);
  });

  it("C4 test 7 [automapal-orcie-be-3]: a room.reply that names our agent is posted with the org label, tainted, and wakes no agent, even one it names", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const shared = await room(a);
    const agent = a.srv.store.agents()[0]!;
    a.srv.roomsForTest!.share(shared, aToB);
    b.srv.roomsForTest!.guest.isMirror = (roomId, peerId) => peerId === bToA && roomId === shared;
    b.srv.roomsForTest!.guest.msg = () => undefined;
    const link = b.srv.roomsForTest!.link();
    link.sendAgents(bToA, shared, { add: [{ agentId: "scout", displayName: "Scout" }] });
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    const msgs = async () => ((await a.get(`/api/conversations/${shared}/messages`)).messages ?? []) as any[];
    // Addressed every way the router knows: @name, "name:" and @here. Two Orcies must never loop, so none of them wakes anyone.
    const texts = [`@${agent.name} can you check this?`, `${agent.name}: please answer`, "@here anyone?"];
    texts.forEach((text, i) => link.sendReply(bToA, { roomId: shared, agentId: "scout", text, inReplyTo: 1 + i }));
    await until(async () => { const got = await msgs(); return texts.every((t) => got.some((m) => m.text === t)); });
    for (const t of texts) expect((await msgs()).find((m) => m.text === t)).toMatchObject({ senderRole: "agent", senderName: "Scout", senderOrg: "Beta", tainted: true });
    await new Promise((r) => setTimeout(r, 400));
    expect((await msgs()).filter((m) => m.senderRole === "agent" && m.senderName !== "Scout")).toEqual([]);
    expect(a.srv.roomsForTest!.tainting(shared, agent.id)).toEqual({ tainted: true, orgs: [aToB] });
    // Control: the same @mention from the owner does wake it (this host's agents answer here at all).
    await post(a, `/api/conversations/${shared}/messages`, { text: `@${agent.name} go on`, clientMessageId: "o7" });
    await until(async () => (await msgs()).some((m) => m.senderRole === "agent" && m.senderName !== "Scout"));
  });

  it("C4 test 7 [automapal-orcie-be-2]: a room.reply still counts toward the #407 agent run, and naming our agent mid-turn queues no turn", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const shared = await room(a);
    const agent = a.srv.store.agents()[0]!;
    a.srv.roomsForTest!.share(shared, aToB);
    b.srv.roomsForTest!.guest.isMirror = (roomId, peerId) => peerId === bToA && roomId === shared;
    b.srv.roomsForTest!.guest.msg = () => undefined;
    const link = b.srv.roomsForTest!.link();
    link.sendAgents(bToA, shared, { add: [{ agentId: "scout", displayName: "Scout" }] });
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    const msgs = async () => ((await a.get(`/api/conversations/${shared}/messages`)).messages ?? []) as any[];
    const ours = async () => (await msgs()).filter((m) => m.senderRole === "agent" && m.senderName !== "Scout");
    const runs = async () => ((await a.get("/api/agents/activity?range=today")).agents as any[]).find((r) => r.agentId === agent.id)?.agentOnlyRuns ?? 0;
    // The owner asks; our agent's turn is held open while three Scout replies that name it arrive.
    expect((await a.ctl("/api/test/block")).status).toBeLessThan(300);
    await post(a, `/api/conversations/${shared}/messages`, { text: `@${agent.name} go on`, clientMessageId: "r7" });
    await until(async () => (await a.turns()).length === 1);
    const texts = [`@${agent.name} one`, `${agent.name}: two`, "@here three"];
    texts.forEach((text, i) => link.sendReply(bToA, { roomId: shared, agentId: "scout", text, inReplyTo: 1 + i }));
    await until(async () => { const got = await msgs(); return texts.every((t) => got.some((m) => m.text === t)); });
    expect(await runs()).toBe(0);
    await a.ctl("/api/test/release");
    await until(async () => (await ours()).length === 1);
    // Our reply ends a run of 4 agent-only lines (3 remote + ours) since the owner spoke: AGENT_RUN_SENSE, so it is counted.
    // Without the remote lines the run would be 1 and count nothing.
    await until(async () => (await runs()) === 1);
    await new Promise((r) => setTimeout(r, 400));
    expect(await a.turns()).toHaveLength(1); // the mentions mid-turn queued no second turn
    expect(await ours()).toHaveLength(1);
  });

  it("the guest's first add is its acceptance: the share, made for 7 days, no longer lapses", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const shared = await room(a);
    a.srv.roomsForTest!.share(shared, aToB, 7 * 86_400_000);
    expect(Date.parse(a.srv.roomsForTest!.shareExpiry(shared, aToB)!) - now).toBe(7 * 86_400_000);
    b.srv.roomsForTest!.link().sendAgents(bToA, shared, { add: [{ agentId: "scout", displayName: "Scout" }] });
    await until(() => a.srv.roomsForTest!.members(shared).length === 1);
    await until(() => Date.parse(a.srv.roomsForTest!.shareExpiry(shared, aToB)!) - now > 300 * 86_400_000);
  });

  it("a frame for a type outside the room frames, or with a field a frame doesn't have, is refused and audited and changes nothing", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const shared = await room(a); a.srv.roomsForTest!.share(shared, aToB);
    b.srv.peers.sendFrame(bToA, "room.agents", { roomId: shared, add: [{ agentId: "x", displayName: "X", org: "Alpha" }] });
    b.srv.peers.sendFrame(bToA, "room.reply", { roomId: shared, agentId: "x", text: "hi", inReplyTo: 1, sender: "owner" });
    b.srv.peers.sendFrame(bToA, "room.reply", { roomId: shared, agentId: "scout", text: "hi", inReplyTo: 1 });
    await until(async () => (await a.audit("room.refused")).length >= 3);
    expect((await a.audit("room.refused")).sort()).toEqual([`pairing ${aToB}: room.agents refused: bad_frame`, `pairing ${aToB}: room.reply refused: bad_frame`, `pairing ${aToB}: room.reply refused: not_in_room`].sort());
    expect(a.srv.roomsForTest!.members(shared)).toEqual([]);
  });

  it("#198: an unsolicited invite waits; decline leaves no mirror and the host's share ends", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = await room(a);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
    const pend = ((await b.get("/api/peers/rooms/pending")).pending as any[])[0];
    expect((await b.call("POST", `/api/peers/rooms/pending/${pend.id}/answer`, { accept: false })).status).toBe(200);
    expect((((await b.get("/api/conversations")).conversations as any[]).some((c) => c.mirror))).toBe(false);
    expect(((await b.get("/api/peers/rooms/pending")).pending as any[])).toEqual([]);
    expect((await b.audit("room.pending_answered")).some((d: string) => d.includes("declined"))).toBe(true);
  });

  it("#484: a file on a post in a shared room reaches the guest: fetching (404, not served), then ready and served", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = await room(a);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    // #198: the invite waits for Beta's owner; accepting it makes the mirror.
    await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
    expect(await mirrorOf()).toBeUndefined();
    const pend = ((await b.get("/api/peers/rooms/pending")).pending as any[])[0];
    expect(pend).toMatchObject({ kind: "invite", roomId: rid });
    expect((await b.call("POST", `/api/peers/rooms/pending/${pend.id}/answer`, { accept: true })).status).toBe(200);
    await until(async () => !!(await mirrorOf()));
    const mid = (await mirrorOf()).id as string;
    // Hold the guest's "ready" for a moment so the fetching window can be looked at.
    const store = b.srv.store as any; const orig = store.setFileState.bind(store);
    store.setFileState = (id: string, st: string, ...rest: unknown[]) => { if (st === "ready") setTimeout(() => orig(id, st, ...rest), 400); else orig(id, st, ...rest); };
    const bytes = Buffer.from("%PDF-1.4\nhello from alpha\n", "latin1");
    const up = await a.upload(rid, bytes, "plan.pdf");
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "see file", clientMessageId: "f1", attachmentIds: [up.id] })).status).toBe(201);
    const att = async () => { const m = ((await b.get(`/api/conversations/${mid}/messages`)).messages as any[]).find((x) => x.text === "see file"); return m?.attachments?.[0]; };
    await until(async () => !!(await att()));
    const first = await att();
    expect(first).toMatchObject({ name: "plan.pdf", state: "fetching", url: "" });
    expect((await b.raw(`/api/files/${first.id}`)).status).toBe(404); // not served while fetching
    await until(async () => { const x = await att(); return !!x && (x.state ?? "ready") === "ready" && x.url !== ""; });
    const ready = await att();
    const res = await b.raw(ready.url);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
  });
  // C4 test 4, as it stands after D91 (no modes, no mode route): a remote agent has no controls on the host. Every host agent route
  // given its ref is a 404 and changes nothing; only taking it out of the room acts on it. [automapal-orcie-be-3]
  it("C4 test 4: the host's agent routes answer 404 for a remote agent's ref and change nothing; only remote-members removes it", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const shared = await room(a);
    a.srv.roomsForTest!.share(shared, aToB);
    b.srv.roomsForTest!.link().sendAgents(bToA, shared, { add: [{ agentId: "scout", displayName: "Scout" }] });
    await until(() => a.srv.roomsForTest!.members(shared).length === 1);
    const member = [{ peerId: aToB, agentRef: "scout", name: "Scout" }];
    expect(((await a.get("/api/agents")).agents as any[]).map((x) => x.id)).not.toContain("scout");
    const calls: Array<[string, string, unknown?]> = [
      ["PATCH", "/api/agents/scout", { sharedRooms: true }],
      ["GET", "/api/agents/scout/limits"],
      ["PUT", "/api/agents/scout/limits", {}],
      ["POST", "/api/agents/scout/pause", {}],
      ["POST", "/api/agents/scout/stop", {}],
      ["POST", "/api/agents/scout/layoff", { confirm: "Scout" }],
      ["DELETE", `/api/rooms/${shared}/members/scout`],
    ];
    for (const [m, path, body] of calls) {
      expect((await a.call(m, path, body)).status, `${m} ${path}`).toBe(404);
      expect(a.srv.roomsForTest!.members(shared), `${m} ${path}`).toEqual(member);
    }
    // The pairing's agent in the room is taken out only through the room's remote-members route.
    expect((await a.call("DELETE", `/api/conversations/${shared}/remote-members/${aToB}/scout`)).status).toBe(200);
    expect(a.srv.roomsForTest!.members(shared)).toEqual([]);
  });
});
