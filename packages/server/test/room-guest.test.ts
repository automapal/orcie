// C4 release 1, guest side (QA's check 4 for the Dec 7 release): a shared room is a mirror and a notice and runs nothing; only an agent
// the owner added can be woken; Leave, a host removal and a pairing cut end it for good. And the host side's share and removes.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteMirrors, type MirrorStore } from "../src/adapters/sqlite-mirrors.js";
import { openSqliteNetRooms, type NetRoomStore } from "../src/adapters/sqlite-netrooms.js";
import { createRoomGuest } from "../src/domain/room-guest.js";
import { createRoomHost } from "../src/domain/room-host.js";

let dir = "", mirrors: (MirrorStore & { close(): void }) | undefined, net: (NetRoomStore & { close(): void }) | undefined;
let t0 = 0, n = 0, convN = 0, reachable = true;
let peers: Record<string, { state: string; name: string }> = {};
let audits: Array<{ kind: string; detail: string }> = [];
let sent: Array<{ peerId: string; type: string; body: Record<string, unknown> }> = [];
let orgNotes: any[] = [];
let shown: any[] = [], turns: any[] = [], notices: any[] = [], notified: any[] = [];
const own: Record<string, { name: string }> = { me1: { name: "Helper" }, me2: { name: "Writer" } };
const deps = () => ({
  peer: (id: string) => peers[id], audit: (kind: string, detail: string) => { audits.push({ kind, detail }); }, now: () => new Date(t0),
  send: (peerId: string, type: string, body: Record<string, unknown>) => { if (!reachable) return false; sent.push({ peerId, type, body }); return true; },
});
const guest = () => createRoomGuest({
  ...deps(), store: mirrors!, ownAgent: (id) => own[id],
  createMirrorConversation: () => `conv_${++convN}`,
  notify: (r) => { notified.push(r); }, show: (r) => { shown.push(r); }, turn: (r) => { turns.push(r); }, notice: (c, text) => { notices.push({ c, text }); },
  selfOrg: () => "Home Org", notifyOrgAdded: (r) => { orgNotes.push(r); },
});
// What room-link.ts hands the hooks: a parsed frame from an active pairing, with the org from the pairing record.
const invite = (peerId = "pH", roomId = "room1", roomName = "Design") => ({ peerId, org: peers[peerId]!.name, roomId, roomName, orgs: [] as string[] });
const msg = (wake: string[], peerId = "pH", roomId = "room1", text = "hello") => ({ peerId, org: peers[peerId]!.name, roomId, roomSeq: ++n, sender: { org: "Host Org", displayName: "Ann", kind: "person" as const }, text, wake });
const leave = (roomId: string, agentId?: string, peerId = "pH") => ({ peerId, org: peers[peerId]!.name, roomId, ...(agentId ? { agentId } : {}) });
const refusals = () => audits.filter((a) => a.kind === "room.refused").map((a) => a.detail);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-rg-")); mirrors = openSqliteMirrors(dir, "w"); net = openSqliteNetRooms(dir, "w");
  t0 = Date.parse("2026-12-08T10:00:00Z"); n = 0; convN = 0; reachable = true;
  peers = { pH: { state: "active", name: "Host Org" }, pX: { state: "active", name: "Other Org" } };
  audits = []; sent = []; shown = []; turns = []; notices = []; notified = []; orgNotes = [];
});
afterEach(() => { mirrors?.close(); net?.close(); rmSync(dir, { recursive: true, force: true }); });

describe("C4 guest: a shared room", () => {
  it("a room.invite makes a mirror and a Needs-you notice, with the org from the pairing, and runs nothing", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    expect(notified).toEqual([{ conversationId: "conv_1", hostOrg: "Host Org", roomName: "Design" }]);
    expect(g.view("conv_1")).toEqual({ hostOrg: "Host Org", state: "active", agents: [] });
    expect(turns).toEqual([]); expect(shown).toEqual([]); expect(sent).toEqual([]);
  });

  it("a second share of the same room is refused; the same room id from another pairing is another mirror", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    await g.hooks.invited(invite());
    await g.hooks.invited(invite("pX"));
    expect(notified.map((x) => x.hostOrg)).toEqual(["Host Org", "Other Org"]);
    expect(refusals()).toEqual(["pairing pH: room.invite refused: exists"]);
  });

  it("a room.msg that wakes an agent the owner hasn't added is refused and audited, and nothing is shown or run", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    await g.hooks.msg(msg(["me1"]));
    expect(turns).toEqual([]); expect(shown).toEqual([]);
    expect(refusals()).toEqual(["pairing pH: room.msg refused: not_added"]);
    // Added to this mirror: now it may be woken, and only it.
    expect(g.addAgent("conv_1", "me1")).toEqual({ ok: true });
    await g.hooks.msg(msg(["me1"]));
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ conversationId: "conv_1", agentIds: ["me1"], hostOrg: "Host Org" });
    await g.hooks.msg(msg(["me1", "me2"]));
    expect(turns).toHaveLength(1);
    expect(refusals()).toContain("pairing pH: room.msg refused: not_added");
  });

  it("today's wiring has no turn: an added agent's wake shows the message and runs nothing", async () => {
    const g = createRoomGuest({ ...deps(), store: mirrors!, ownAgent: (id) => own[id], createMirrorConversation: () => `conv_${++convN}`,
      notify: (r) => { notified.push(r); }, show: (r) => { shown.push(r); }, notice: () => undefined, selfOrg: () => "Home Org", notifyOrgAdded: () => undefined });
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1");
    await g.hooks.msg(msg(["me1"]));
    expect(shown).toHaveLength(1); expect(turns).toEqual([]);
    await g.hooks.msg(msg(["me2"]));
    expect(shown).toHaveLength(1);
    expect(refusals()).toEqual(["pairing pH: room.msg refused: not_added"]);
  });

  it("C4 guest turns: an added agent's post goes back as a room.reply only after the host woke it there, answering the last wake", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1"); g.addAgent("conv_1", "me2");
    sent = [];
    // Not woken yet: nothing of ours leaves a mirror on its own.
    expect(g.agentPosted("conv_1", "me1", "unasked")).toBe(false);
    expect(sent).toEqual([]);
    await g.hooks.msg(msg(["me1"]));
    const first = n;
    await g.hooks.msg({ ...msg(["me1"]), parentSeq: 7 });
    expect(g.agentPosted("conv_1", "me1", "no turn yet")).toBe(false); // woken, but only a turn that wake started may answer
    g.turnStarted("conv_1", "me1");
    expect(g.agentPosted("conv_1", "me1", "an answer")).toBe(true);
    expect(sent).toEqual([{ peerId: "pH", type: "room.reply", body: { roomId: "room1", agentId: "me1", text: "an answer", inReplyTo: first + 1, parentSeq: 7 } }]);
    expect(audits.at(-1)).toEqual({ kind: "room.reply_sent", detail: `mirror conv_1: agent me1 answered room message ${first + 1}` });
    // me2 was added but never woken; an agent not added, an unknown conversation and an unreachable host send nothing.
    expect(g.agentPosted("conv_1", "me2", "x")).toBe(false);
    expect(g.agentPosted("conv_1", "nobody", "x")).toBe(false);
    expect(g.agentPosted("conv_9", "me1", "x")).toBe(false);
    reachable = false;
    expect(g.agentPosted("conv_1", "me1", "lost")).toBe(false);
    expect(audits.at(-1)).toEqual({ kind: "room.reply_unsent", detail: `mirror conv_1: agent me1 answered room message ${first + 1} (host unreachable)` });
    expect(sent).toHaveLength(1);
    reachable = true;
    // The turn ends: that wake is used up, and a later turn (a resume, a new day) answers nothing.
    g.turnEnded("conv_1", "me1");
    g.turnStarted("conv_1", "me1");
    expect(g.agentPosted("conv_1", "me1", "stale")).toBe(false);
    g.turnEnded("conv_1", "me1");
    // A wake that arrives while a turn runs is kept for the next turn, not used up by the one that was already running.
    await g.hooks.msg(msg(["me1"]));
    g.turnStarted("conv_1", "me1");
    await g.hooks.msg(msg(["me1"]));
    const second = n;
    g.turnEnded("conv_1", "me1");
    g.turnStarted("conv_1", "me1");
    sent = [];
    expect(g.agentPosted("conv_1", "me1", "next")).toBe(true);
    expect(sent[0]!.body).toMatchObject({ inReplyTo: second });
    g.turnEnded("conv_1", "me1");
    // A left mirror sends nothing, and its agents are no one's to wake.
    expect(g.leave("conv_1")).toEqual({ ok: true });
    expect(g.agentPosted("conv_1", "me1", "after")).toBe(false);
    expect(g.activeAgents("conv_1")).toEqual([]);
  });

  it("a room.msg for a room from another pairing is refused, even with the same room id", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1");
    await g.hooks.msg(msg(["me1"], "pX"));
    expect(turns).toEqual([]);
    expect(refusals()).toEqual(["pairing pX: room.msg refused: no_mirror"]);
  });

  it("a message that wakes nobody is shown but runs nothing; the host can start at most 20 turns a minute", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1");
    await g.hooks.msg(msg([]));
    expect(shown).toHaveLength(1); expect(turns).toEqual([]);
    for (let i = 0; i < 21; i++) await g.hooks.msg(msg(["me1"]));
    expect(turns).toHaveLength(20);
    expect(refusals()).toEqual(["pairing pH: room.msg refused: rate"]);
  });

  it("Add my agent: only the owner's own agents, sent to the host as room.agents add; nothing changes if the host can't be told", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    expect(g.addAgent("conv_1", "not-mine")).toEqual({ ok: false, status: 404, code: "not_found" });
    expect(g.addAgent("conv_x", "me1")).toEqual({ ok: false, status: 404, code: "not_found" });
    reachable = false;
    expect(g.addAgent("conv_1", "me1")).toEqual({ ok: false, status: 409, code: "peer_unreachable" });
    expect(g.view("conv_1")?.agents).toEqual([]);
    reachable = true;
    expect(g.addAgent("conv_1", "me1")).toEqual({ ok: true });
    expect(g.addAgent("conv_1", "me1")).toEqual({ ok: false, status: 409, code: "already_added" });
    expect(sent).toEqual([{ peerId: "pH", type: "room.agents", body: { roomId: "room1", add: [{ agentId: "me1", displayName: "Helper" }] } }]);
    expect(g.view("conv_1")?.agents).toEqual([{ agentId: "me1", name: "Helper" }]);
  });

  it("Leave ends the mirror even when the host can't be told, and every later frame for it is refused", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1");
    reachable = false;
    expect(g.leave("conv_1")).toEqual({ ok: true });
    expect(g.view("conv_1")).toEqual({ hostOrg: "Host Org", state: "ended", ended: "left", agents: [] });
    await g.hooks.msg(msg(["me1"]));
    await g.hooks.invited(invite());
    expect(turns).toEqual([]); expect(notified).toHaveLength(1);
    expect(convN).toBe(1); // no second conversation is even made
    expect(refusals()).toEqual(["pairing pH: room.msg refused: no_mirror", "pairing pH: room.invite refused: exists"]);
    expect(g.addAgent("conv_1", "me2")).toEqual({ ok: false, status: 409, code: "mirror_ended" });
    expect(g.leave("conv_1")).toEqual({ ok: false, status: 404, code: "not_found" });
  });

  it("the host removing this Orcie, or one of its agents, is final; a pairing cut ends every mirror of that pairing", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    await g.hooks.invited(invite("pH", "room2", "Ops"));
    g.addAgent("conv_1", "me1"); g.addAgent("conv_1", "me2");
    await g.hooks.ended(leave("room1", "me2"));
    expect(g.view("conv_1")?.agents).toEqual([{ agentId: "me1", name: "Helper" }]);
    await g.hooks.msg(msg(["me2"]));
    expect(turns).toEqual([]);
    // The host's removal is final, so the owner can't add that agent back here either (both sides agree); their own remove is not.
    expect(g.addAgent("conv_1", "me2")).toEqual({ ok: false, status: 409, code: "agent_removed" });
    expect(g.removeAgent("conv_1", "me1")).toEqual({ ok: true });
    expect(g.addAgent("conv_1", "me1")).toEqual({ ok: true });
    await g.hooks.ended(leave("room1"));
    expect(g.view("conv_1")).toMatchObject({ state: "ended", ended: "removed" });
    g.peerCut("pH");
    expect(g.view("conv_2")).toMatchObject({ state: "ended", ended: "pairing_cut" });
    expect(notices.map((x) => x.text)).toEqual(["Writer was removed by Host Org", "Removed by Host Org", "Ended: pairing cut"]);
    expect(g.isMirror("room1", "pH")).toBe(true); expect(g.isMirror("nope", "pH")).toBe(false); expect(g.isMirror("room1", "pX")).toBe(false);
  });
});

describe("C4 host: share and remove", () => {
  const rooms: Record<string, { name: string; archived: boolean }> = { r1: { name: "Design", archived: false }, old: { name: "Old", archived: true } };
  const host = () => createRoomHost({ ...deps(), store: net!, room: (id) => rooms[id] });

  it("share sends room.invite to an active pairing and records it; the owner's view lists it", () => {
    const h = host();
    expect(h.share("r1", "pH")).toEqual({ ok: true });
    expect(sent).toEqual([{ peerId: "pH", type: "room.invite", body: { roomId: "r1", roomName: "Design", orgs: [] } }]);
    expect(h.view("r1")).toEqual({ sharedWith: [{ peerId: "pH", org: "Host Org" }], remoteMembers: [] });
    expect(h.share("r1", "pH")).toEqual({ ok: false, status: 409, code: "already_shared" });
  });

  it("step 33: a second share tells the first org, and only it, with the new org and not the first's own name; a first share sends no room.orgs", () => {
    const h = host();
    h.share("r1", "pH");
    expect(sent.map((x) => x.type)).toEqual(["room.invite"]);
    h.share("r1", "pX");
    expect(sent.map((x) => `${x.peerId}:${x.type}`)).toEqual(["pH:room.invite", "pX:room.invite", "pH:room.orgs"]);
    expect(sent[2]!.body).toEqual({ roomId: "r1", orgs: ["Other Org"] });
    expect(sent[1]!.body["orgs"]).toEqual(["Host Org"]);
  });

  it("an unknown room, a pairing that isn't active and an archived room are refused; an unreachable peer records nothing", () => {
    const h = host();
    peers.pX = { state: "cut", name: "Other Org" };
    expect(h.share("nope", "pH")).toMatchObject({ status: 404 });
    expect(h.share("r1", "pX")).toMatchObject({ status: 404 });
    expect(h.share("r1", "pZ")).toMatchObject({ status: 404 });
    expect(h.share("old", "pH")).toEqual({ ok: false, status: 409, code: "archived" });
    reachable = false;
    expect(h.share("r1", "pH")).toEqual({ ok: false, status: 409, code: "peer_unreachable" });
    expect(h.view("r1").sharedWith).toEqual([]);
  });

  it("removing an agent or the whole Orcie is final and tells the other side", () => {
    const h = host();
    h.share("r1", "pH");
    net!.addMember({ roomId: "r1", peerId: "pH", agentRef: "g1", name: "Guest One", delivery: "all", joinedAt: new Date(t0).toISOString() }, { agentsPerRoom: 10, roomsPerPeer: 50 });
    expect(h.view("r1").remoteMembers).toEqual([{ peerId: "pH", agentId: "g1", name: "Guest One", org: "Host Org" }]);
    expect(h.removeAgent("r1", "pH", "nope")).toMatchObject({ status: 404 });
    expect(h.removeAgent("r1", "pH", "g1")).toEqual({ ok: true });
    expect(net!.hasLeft("r1", "pH", "g1")).toBe(true);
    expect(h.removePeer("r1", "pH")).toEqual({ ok: true });
    expect(h.view("r1")).toEqual({ sharedWith: [], remoteMembers: [] });
    expect(h.share("r1", "pH")).toEqual({ ok: false, status: 409, code: "already_shared" });
    expect(sent.slice(1)).toEqual([
      { peerId: "pH", type: "room.leave", body: { roomId: "r1", agentId: "g1" } },
      { peerId: "pH", type: "room.leave", body: { roomId: "r1" } },
    ]);
  });

  it("an answered share no longer lapses after the 7-day invite TTL", () => {
    const h = host();
    h.share("r1", "pH"); h.accepted("r1", "pH");
    t0 += 8 * 24 * 3600_000;
    expect(h.view("r1").sharedWith).toEqual([{ peerId: "pH", org: "Host Org" }]);
  });
});

describe("C4 guest: step 33, one more org in the room", () => {
  const orgsFrame = (orgs: string[], peerId = "pH", roomId = "room1") => ({ peerId, org: peers[peerId]!.name, roomId, orgs });
  it("a new org gets one notice line and one Needs-you item; an org already known gets none", async () => {
    const g = guest();
    await g.hooks.invited({ ...invite(), orgs: ["Acme"] });
    await g.hooks.orgs(orgsFrame(["Acme", "Globex"]));
    expect(notices.map((x) => x.text)).toEqual(["Host Org shared this room with Globex, including earlier messages."]);
    expect(orgNotes).toEqual([expect.objectContaining({ hostOrg: "Host Org", newOrg: "Globex", roomId: "room1" })]);
    await g.hooks.orgs(orgsFrame(["Acme", "Globex"]));
    expect(notices).toHaveLength(1);
  });
  it("this Orcie's own org is never announced as added, and a room that is not a mirror here is refused", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    await g.hooks.orgs(orgsFrame(["Home Org"]));
    expect(notices).toEqual([]);
    await g.hooks.orgs(orgsFrame(["Globex"], "pH", "nope"));
    expect(refusals()).toEqual(["pairing pH: room.orgs refused: no_mirror"]);
  });
  it("an ended mirror ignores it", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    const m = mirrors!.byRoom("pH", "room1")!; g.leave(m.conversationId);
    await g.hooks.orgs(orgsFrame(["Globex"]));
    expect(notices).toEqual([]);
    expect(refusals()).toEqual(["pairing pH: room.orgs refused: no_mirror"]);
  });
});

describe("D105: the guest owner posts in a mirror (lead: the host answers before anything is stored here)", () => {
  // The host as a stand-in: each room.post sent is answered at once with `hostSays` (or not at all with "silent").
  let hostSays: string = "accepted";
  const answering = () => {
    let g!: ReturnType<typeof guest>;
    const base = createRoomGuest({
      ...deps(), store: mirrors!, ownAgent: (id) => own[id], createMirrorConversation: () => `conv_${++convN}`,
      notify: (r) => { notified.push(r); }, show: (r) => { shown.push(r); }, turn: (r) => { turns.push(r); }, notice: (c, text) => { notices.push({ c, text }); },
      selfOrg: () => "Home Org", notifyOrgAdded: (r) => { orgNotes.push(r); }, postTimeoutMs: 50,
      send: (peerId, type, body) => {
        if (!reachable) return false;
        sent.push({ peerId, type, body });
        if (type === "room.post" && hostSays !== "silent") queueMicrotask(() => g.hooks.postResult({ peerId, roomId: String(body["roomId"]), postId: String(body["postId"]), result: hostSays as "accepted" }));
        return true;
      },
    });
    g = base; return g;
  };
  beforeEach(() => { hostSays = "accepted"; });
  it("accepted: the host was sent room.post, then the line is stored, then the added agents wake; the answer goes back after the last host message", async () => {
    const g = answering();
    await g.hooks.invited(invite());
    expect(g.addAgent("conv_1", "me1")).toEqual({ ok: true });
    await g.hooks.msg(msg([], "pH", "room1", "earlier"));
    await g.hooks.msg(msg([], "pH", "room1", "later"));
    expect(n).toBe(2);
    sent = []; turns = [];
    const order: string[] = [];
    const r = await g.post("conv_1", "hi from home", () => { order.push(`stored after ${sent.length} sent, ${turns.length} woken`); });
    expect(r).toEqual({ ok: true });
    expect(order).toEqual(["stored after 1 sent, 0 woken"]);
    expect(sent).toEqual([{ peerId: "pH", type: "room.post", body: { roomId: "room1", postId: expect.stringMatching(/^[A-Za-z0-9_-]{1,100}$/), text: "hi from home" } }]);
    expect(turns).toEqual([expect.objectContaining({ conversationId: "conv_1", agentIds: ["me1"], text: "hi from home", roomSeq: n })]);
    g.turnStarted("conv_1", "me1");
    expect(g.agentPosted("conv_1", "me1", "my answer")).toBe(true);
    expect(sent.at(-1)).toEqual({ peerId: "pH", type: "room.reply", body: { roomId: "room1", agentId: "me1", text: "my answer", inReplyTo: n } });
  });
  it("refused by the host, no answer in time, host unreachable, ended or unknown mirror: nothing stored here, nobody woken", async () => {
    const g = answering();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1"); turns = [];
    let stored = 0;
    const tryPost = (c = "conv_1") => g.post(c, "x", () => { stored++; });
    hostSays = "room_post_rate"; expect(await tryPost()).toEqual({ ok: false, status: 409, code: "room_post_rate" });
    hostSays = "not_shared"; expect(await tryPost()).toEqual({ ok: false, status: 409, code: "not_shared" });
    hostSays = "silent"; expect(await tryPost()).toEqual({ ok: false, status: 409, code: "host_unreachable" });
    hostSays = "accepted"; reachable = false; expect(await tryPost()).toEqual({ ok: false, status: 409, code: "host_unreachable" });
    reachable = true;
    expect(await tryPost("conv_nope")).toEqual({ ok: false, status: 404, code: "not_found" });
    g.leave("conv_1");
    expect(await tryPost()).toEqual({ ok: false, status: 409, code: "mirror_ended" });
    expect(stored).toBe(0);
    expect(turns).toEqual([]);
  });
  it("the owner's display name goes with the post, cleaned to what the strict parse takes; none, or nothing left, sends no name", async () => {
    const g = answering();
    await g.hooks.invited(invite());
    await g.post("conv_1", "a", () => {}, "pa", "  Dana\u200b  Lee ");
    await g.post("conv_1", "b", () => {}, "pb", "\u200b");
    await g.post("conv_1", "c", () => {}, "pc");
    expect(sent.filter((x) => x.type === "room.post").map((x) => x.body["name"])).toEqual(["Dana Lee", undefined, undefined]);
    expect(sent.filter((x) => x.type === "room.post").map((x) => x.body["postId"])).toEqual(["pa", "pb", "pc"]);
  });
  it("an answer for a post it isn't waiting for, or from another pairing, is refused and changes nothing", async () => {
    const g = answering();
    await g.hooks.invited(invite());
    g.hooks.postResult({ peerId: "pH", roomId: "room1", postId: "never", result: "accepted" });
    hostSays = "silent";
    let stored = 0;
    const p = g.post("conv_1", "x", () => { stored++; });
    const postId = String(sent.at(-1)!.body["postId"]);
    g.hooks.postResult({ peerId: "pX", roomId: "room1", postId, result: "accepted" }); // another pairing can't accept it
    expect(await p).toEqual({ ok: false, status: 409, code: "host_unreachable" });
    expect(stored).toBe(0);
    expect(refusals()).toEqual(["pairing pH: room.post_result refused: unknown_post", "pairing pX: room.post_result refused: unknown_post"]);
  });
});
