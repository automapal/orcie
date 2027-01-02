// C4 release 1, guest side (QA's check 4 for the Dec 7 release): a shared room is a mirror and a notice and runs nothing; only an agent
// the owner added can be woken; Leave, a host removal and a pairing cut end it for good. And the host side's share and removes.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXTERNAL_LIMITS, ROOM_LIMITS } from "@orcie/contract";
import { openSqliteMirrors, type MirrorStore } from "../../src/adapters/sqlite-mirrors.js";
import { openSqliteNetRooms, type NetRoomStore } from "../../src/adapters/sqlite-netrooms.js";
import { createRoomGuest } from "../../src/domain/room-guest.js";
import { createRoomHost } from "../../src/domain/room-host.js";

let dir = "", mirrors: (MirrorStore & { close(): void }) | undefined, net: (NetRoomStore & { close(): void }) | undefined;
let t0 = 0, n = 0, convN = 0, reachable = true;
let peers: Record<string, { state: string; name: string }> = {};
let audits: Array<{ kind: string; detail: string }> = [];
let sent: Array<{ peerId: string; type: string; body: Record<string, unknown> }> = [];
let orgNotes: any[] = [];
let shown: any[] = [], turns: any[] = [], notices: any[] = [], notified: any[] = [];
const own: Record<string, { name: string; external?: boolean }> = { me1: { name: "Helper" }, me2: { name: "Writer" }, me3: { name: "Scout", external: true } };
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
// byo-agents §9.6: a message from an agent in the room, with the hop the host stamped on it.
const agentMsg = (wake: string[], hop: number, displayName = "Bot", peerId = "pH", roomId = "room1") => ({ peerId, org: peers[peerId]!.name, roomId, roomSeq: ++n, sender: { org: "Host Org", displayName, kind: "agent" as const }, text: "agent says", wake, hop });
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
    expect(g.view("conv_1")).toEqual({ hostOrg: "Host Org", state: "active", agents: [], hostActivity: [] });
    expect(turns).toEqual([]); expect(shown).toEqual([]); expect(sent).toEqual([]);
  });

  it("the owner's pages are told when a mirror changes: add and remove an agent, leave, and a pairing cut", async () => {
    const changed: string[] = [];
    const g = createRoomGuest({ ...deps(), store: mirrors!, ownAgent: (id) => own[id], createMirrorConversation: () => `conv_${++convN}`, notify: () => {}, show: () => {},
      notice: () => {}, selfOrg: () => "Home Org", notifyOrgAdded: () => {}, changed: (c) => { changed.push(c); } });
    await g.hooks.invited(invite()); await g.hooks.invited(invite("pH", "room2"));
    expect(g.addAgent("conv_1", "me1")).toEqual({ ok: true }); expect(g.removeAgent("conv_1", "me1")).toEqual({ ok: true });
    expect(g.leave("conv_1")).toEqual({ ok: true });
    g.peerCut("pH");
    expect(changed).toEqual(["conv_1", "conv_1", "conv_1", "conv_2"]);
    expect(g.addAgent("conv_1", "me1")).toMatchObject({ ok: false }); expect(changed).toHaveLength(4); // a refused change tells nobody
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

  it("D81 r2: a sender org that is neither the host's nor in the room's orgs is shown without an org; listed ones keep it", async () => {
    const g = guest();
    await g.hooks.invited({ ...invite(), orgs: ["Acme"] });
    const as = (org: string) => ({ ...msg([]), sender: { org, displayName: "Ann", kind: "person" as const } });
    await g.hooks.msg(as("Host Org")); await g.hooks.msg(as("acme")); await g.hooks.msg(as("Mallory"));
    expect(shown.map((x) => x.sender.org)).toEqual(["Host Org", "acme", ""]);
    expect(audits.filter((a) => a.kind === "room.sender_org")).toHaveLength(1);
    await g.hooks.msg(as("Mallory")); await g.hooks.msg(as(""));
    expect(audits.filter((a) => a.kind === "room.sender_org")).toHaveLength(1);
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
    // C4 test 9: every shown room.msg is acked to the host (its resend queue drops them).
    expect(sent).toEqual([{ peerId: "pH", type: "room.ack", body: { roomId: "room1", upTo: first } }, { peerId: "pH", type: "room.ack", body: { roomId: "room1", upTo: first + 1 } }]);
    sent = [];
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

  it("C4 test 9 [automapal-orcie-be-3]: a resent room.msg the guest already has is not shown again, only acked; a refused one is acked too", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1");
    sent = [];
    const at = (roomSeq: number, wake: string[] = []) => ({ ...msg(wake), roomSeq });
    await g.hooks.msg(at(1)); await g.hooks.msg(at(2));
    await g.hooks.msg(at(1)); await g.hooks.msg(at(2)); // the host's replay after a reconnect
    await g.hooks.msg(at(3));
    expect(shown.map((x) => x.roomSeq)).toEqual([1, 2, 3]);
    expect(sent.map((x) => x.body.upTo)).toEqual([1, 2, 2, 2, 3]);
    expect(mirrors!.lastSeq("conv_1")).toBe(3);
    mirrors!.setLastSeq("conv_1", 1); // never lowered
    expect(mirrors!.lastSeq("conv_1")).toBe(3);
    sent = [];
    await g.hooks.msg(at(4, ["me2"])); // not added: refused, and acked so the host stops sending it
    expect(sent).toEqual([{ peerId: "pH", type: "room.ack", body: { roomId: "room1", upTo: 4 } }]);
    expect(shown).toHaveLength(3);
    expect(refusals()).toEqual(["pairing pH: room.msg refused: not_added"]);
  });

  it("a room.msg for a room from another pairing is refused, even with the same room id", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1");
    await g.hooks.msg(msg(["me1"], "pX"));
    expect(turns).toEqual([]);
    expect(refusals()).toEqual(["pairing pX: room.msg refused: no_mirror"]);
  });

  it("a room.msg before its mirror exists (the join race) is refused but not acked, so the host's replay delivers it [automapal-orcie-be-3]", async () => {
    const g = guest();
    sent = [];
    await g.hooks.msg({ ...msg([]), roomSeq: 1 }); // the room.invite has not arrived yet
    expect(sent).toEqual([]);
    expect(refusals()).toEqual(["pairing pH: room.msg refused: no_mirror"]);
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1"); sent = [];
    await g.hooks.msg({ ...msg([]), roomSeq: 1 }); // the replay on the next session
    expect(shown.map((x) => x.roomSeq)).toEqual([1]);
    expect(sent).toEqual([{ peerId: "pH", type: "room.ack", body: { roomId: "room1", upTo: 1 } }]);
  });

  it("a room.msg for an ended mirror is refused as no_mirror and acked, like not_added, so the host stops resending it [automapal-orcie-be-3]", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1");
    g.leave("conv_1"); sent = [];
    await g.hooks.msg({ ...msg([]), roomSeq: 7 });
    expect(sent).toEqual([{ peerId: "pH", type: "room.ack", body: { roomId: "room1", upTo: 7 } }]);
    expect(shown).toEqual([]); expect(turns).toEqual([]);
    expect(refusals()).toEqual(["pairing pH: room.msg refused: no_mirror"]);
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

  it("test 12: past the turn limit the host is told once, with room.slow, however many more it sends within the minute", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1");
    for (let i = 0; i < 25; i++) await g.hooks.msg(msg(["me1"]));
    expect(turns).toHaveLength(20);
    expect(sent.filter((s) => s.type === "room.slow")).toEqual([{ peerId: "pH", type: "room.slow", body: { roomId: expect.any(String) } }]);
  });

  it("C4 test 3 [automapal-orcie-be-2]: Add my agent: only the owner's own agents, sent to the host as room.agents add; nothing changes if the host can't be told", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    expect(g.addAgent("conv_1", "not-mine")).toEqual({ ok: false, status: 404, code: "not_found" });
    // C4 test 3: an add naming an agent that is not this Orcie's own is refused and audited, with the reason only.
    expect(audits.filter((a) => a.kind === "room.agent_add_refused")).toEqual([{ kind: "room.agent_add_refused", detail: "mirror conv_1: agent add refused: not_own_agent" }]);
    expect(JSON.stringify(audits)).not.toContain("not-mine");
    expect(g.addAgent("conv_x", "me1")).toEqual({ ok: false, status: 404, code: "not_found" });
    expect(audits.filter((a) => a.kind === "room.agent_add_refused")).toHaveLength(1); // an unknown mirror is just not found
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
    expect(g.view("conv_1")).toEqual({ hostOrg: "Host Org", state: "ended", ended: "left", agents: [], hostActivity: [] });
    await g.hooks.msg(msg(["me1"]));
    await g.hooks.invited(invite());
    expect(turns).toEqual([]); expect(notified).toHaveLength(1);
    expect(convN).toBe(1); // no second conversation is even made
    expect(refusals()).toEqual(["pairing pH: room.msg refused: no_mirror", "pairing pH: room.invite refused: exists"]);
    expect(g.addAgent("conv_1", "me2")).toEqual({ ok: false, status: 409, code: "mirror_ended" });
    expect(g.leave("conv_1")).toEqual({ ok: false, status: 404, code: "not_found" });
  });

  it("room_ended: the host archiving ends the mirror as room_ended with its own notice; a plain removal stays removed", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    await g.hooks.ended({ ...leave("room1"), ended: true as const });
    expect(g.view("conv_1")).toMatchObject({ state: "ended", ended: "room_ended" });
    expect(notices.map((x) => x.text)).toEqual(["Ended by Host Org"]);
    await g.hooks.ended(leave("room1"));
    expect(refusals()).toEqual(["pairing pH: room.leave refused: no_mirror"]);
  });

  it("C4 test 3 [automapal-orcie-be-2]: the host removing this Orcie, or one of its agents, is final; a pairing cut ends every mirror of that pairing", async () => {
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

  it("C4 test 12: a room is shared with at most orgsMax Orcies; the next share is refused, sends nothing and records nothing [automapal-orcie-be-3]", () => {
    const h = host();
    const ids = Array.from({ length: ROOM_LIMITS.orgsMax + 1 }, (_, i) => `p${i}`);
    for (const id of ids) peers[id] = { state: "active", name: `Org ${id}` };
    for (const id of ids.slice(0, -1)) expect(h.share("r1", id)).toEqual({ ok: true });
    const before = sent.length;
    expect(h.share("r1", ids.at(-1)!)).toEqual({ ok: false, status: 409, code: "limit" });
    expect(sent.length).toBe(before);
    expect(h.view("r1").sharedWith).toHaveLength(ROOM_LIMITS.orgsMax);
    expect(h.view("r1").sharedWith.map((x) => x.peerId)).not.toContain(ids.at(-1));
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

  it("room_ended: archiving tells every paired guest the room ended (final there), with an audit entry each", () => {
    const changed: string[] = [];
    const h = createRoomHost({ ...deps(), store: net!, room: (id) => rooms[id], changed: (c) => { changed.push(c); } });
    h.share("r1", "pH"); h.share("r1", "pX");
    sent = []; changed.length = 0;
    h.endRoom("r1");
    expect(changed.length).toBeGreaterThan(0); expect(new Set(changed)).toEqual(new Set(["r1"])); // the host's own pages refresh
    expect(sent).toEqual([
      { peerId: "pH", type: "room.leave", body: { roomId: "r1", ended: true } },
      { peerId: "pX", type: "room.leave", body: { roomId: "r1", ended: true } },
    ]);
    expect(audits.filter((x) => x.kind === "room.ended")).toHaveLength(2);
    expect(h.view("r1").sharedWith).toEqual([]);
    expect(h.share("r1", "pH")).toEqual({ ok: false, status: 409, code: "already_shared" });
  });

  it("removing an agent or the whole Orcie is final and tells the other side", () => {
    const h = host();
    h.share("r1", "pH");
    net!.addMember({ roomId: "r1", peerId: "pH", agentRef: "g1", name: "Guest One", delivery: "all", joinedAt: new Date(t0).toISOString() }, { agentsPerRoom: 10, roomsPerPeer: 50 });
    expect(h.view("r1").remoteMembers).toEqual([{ peerId: "pH", agentId: "g1", name: "Guest One", org: "Host Org", state: "idle" }]);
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

  it("#198: removing an Orcie sends a plain room.leave, is final, and a second removal is 404", () => {
    const h = host();
    h.share("r1", "pH");
    expect(h.removePeer("r1", "pH")).toEqual({ ok: true });
    expect(sent.slice(1)).toEqual([{ peerId: "pH", type: "room.leave", body: { roomId: "r1" } }]);
    expect(h.removePeer("r1", "pH")).toMatchObject({ ok: false, status: 404 });
    expect(h.share("r1", "pH")).toEqual({ ok: false, status: 409, code: "already_shared" });
  });

  it("an answered share no longer lapses after the 7-day invite TTL", () => {
    const h = host();
    h.share("r1", "pH"); h.accepted("r1", "pH");
    t0 += 8 * 24 * 3600_000;
    expect(h.view("r1").sharedWith).toEqual([{ peerId: "pH", org: "Host Org" }]);
  });

  it("§3 step 4: accepted is true only the first time, and false for a room never shared [automapal-orcie-be-2]", () => {
    const h = host();
    expect(h.accepted("r1", "pH")).toBe(false);
    h.share("r1", "pH");
    expect(h.accepted("r1", "pH")).toBe(true);
    expect(h.accepted("r1", "pH")).toBe(false);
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

describe("D128: the guest owner posts in a mirror (stored at once, delivered when the host stores it)", () => {
  // The host as a stand-in: `hostSays` answers each room.post at once; "silent" never answers. `lines` is the stored state of the
  // owner's posts (a missing line is a deleted one); the fake time is real time, with a short window and short resends.
  let hostSays: string = "accepted";
  let lines = new Map<number, { delivery: "pending" | "delivered" | "failed"; failure?: string }>();
  let seqN = 0;
  const posts = () => sent.filter((x) => x.type === "room.post");
  const mk = (over: Record<string, unknown> = {}) => {
    let g!: ReturnType<typeof guest>;
    g = createRoomGuest({
      ...deps(), store: mirrors!, ownAgent: (id) => own[id], createMirrorConversation: () => `conv_${++convN}`,
      notify: (r) => { notified.push(r); }, show: (r) => { shown.push(r); }, turn: (r) => { turns.push(r); }, notice: (c, text) => { notices.push({ c, text }); },
      selfOrg: () => "Home Org", notifyOrgAdded: (r) => { orgNotes.push(r); }, postTimeoutMs: 60, resendAfterMs: [15, 30],
      delivery: { get: (_c, seq) => (lines.get(seq) as never) ?? "deleted", set: (_c, seq, st) => { lines.set(seq, st as never); } },
      send: (peerId, type, body) => {
        if (!reachable) return false;
        sent.push({ peerId, type, body });
        if (type === "room.post" && hostSays !== "silent") queueMicrotask(() => g.hooks.postResult({ peerId, roomId: String(body["roomId"]), postId: String(body["postId"]), result: hostSays as "accepted" }));
        return true;
      },
      ...over,
    });
    return g;
  };
  const store = (text = "x") => () => { const n = ++seqN; lines.set(n, { delivery: "pending" }); void text; return n; };
  const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
  beforeEach(() => { hostSays = "accepted"; lines = new Map(); seqN = 0; });
  it("post returns at once with the line stored pending; the host's accepted delivers it and then wakes the added agents (once)", async () => {
    const g = mk(); await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1"); await g.hooks.msg(msg([], "pH", "room1", "earlier")); sent = []; turns = [];
    hostSays = "silent";
    expect(g.post("conv_1", "hi from home", store())).toEqual({ ok: true });
    expect(lines.get(1)).toEqual({ delivery: "pending" });
    expect(turns).toEqual([]); // nobody woken before the host stored it
    const postId = String(posts()[0]!.body["postId"]);
    g.hooks.postResult({ peerId: "pH", roomId: "room1", postId, result: "accepted" });
    expect(lines.get(1)).toEqual({ delivery: "delivered" });
    expect(turns).toEqual([expect.objectContaining({ conversationId: "conv_1", agentIds: ["me1"], text: "hi from home" })]);
    g.hooks.postResult({ peerId: "pH", roomId: "room1", postId, result: "accepted" }); // a repeat answer changes and wakes nothing
    expect(turns).toHaveLength(1);
    g.turnStarted("conv_1", "me1");
    expect(g.agentPosted("conv_1", "me1", "my answer")).toBe(true);
  });
  it("resends the same post id while pending, and the window ends it as failed host_unreachable", async () => {
    const g = mk(); await g.hooks.invited(invite()); hostSays = "silent"; sent = [];
    g.post("conv_1", "x", store(), "pfix");
    await tick(120);
    expect(posts().map((x) => x.body["postId"])).toEqual(["pfix", "pfix", "pfix"]); // first send + two resends
    expect(lines.get(1)).toEqual({ delivery: "failed", failure: "host_unreachable" });
  });
  it("a refusal by the host fails the line with its reason; room_post_rate can be retried, not_shared cannot", async () => {
    const g = mk(); await g.hooks.invited(invite());
    hostSays = "not_shared"; g.post("conv_1", "a", store(), "pa"); await tick(5);
    expect(lines.get(1)).toEqual({ delivery: "failed", failure: "not_shared" });
    expect(g.resend({ conversationId: "conv_1", seq: 1, text: "a", postId: "pa" })).toEqual({ ok: false, status: 409, code: "not_shared" });
    hostSays = "room_post_rate"; g.post("conv_1", "b", store(), "pb"); await tick(5);
    expect(lines.get(2)).toEqual({ delivery: "failed", failure: "room_post_rate" });
    hostSays = "accepted"; sent = [];
    expect(g.resend({ conversationId: "conv_1", seq: 2, text: "b", postId: "pb" })).toEqual({ ok: true }); // Retry: same id, back to pending, then delivered
    await tick(5);
    expect(posts().map((x) => x.body["postId"])).toEqual(["pb"]);
    expect(lines.get(2)).toEqual({ delivery: "delivered" });
  });
  it("a late accepted delivers a failed post and wakes the agents; after the owner deleted the line it is audited only", async () => {
    const g = mk(); await g.hooks.invited(invite()); g.addAgent("conv_1", "me1"); turns = []; hostSays = "silent";
    g.post("conv_1", "late", store(), "plate");
    await tick(90);
    expect(lines.get(1)).toEqual({ delivery: "failed", failure: "host_unreachable" });
    g.hooks.postResult({ peerId: "pH", roomId: "room1", postId: "plate", result: "accepted" });
    expect(lines.get(1)).toEqual({ delivery: "delivered" });
    expect(turns).toHaveLength(1);
    g.post("conv_1", "gone", store(), "pgone"); await tick(90);
    expect(lines.get(2)).toEqual({ delivery: "failed", failure: "host_unreachable" });
    lines.delete(2); // the owner deleted it
    audits.length = 0;
    g.hooks.postResult({ peerId: "pH", roomId: "room1", postId: "pgone", result: "accepted" });
    expect(lines.has(2)).toBe(false); // not brought back
    expect(turns).toHaveLength(1); // nobody woken
    expect(audits.filter((a) => a.kind === "mirror.late_accept_after_delete")).toHaveLength(1);
  });
  it("the mirror ending fails a pending post with mirror_ended; an unknown mirror, or one that ended before, stores nothing", async () => {
    const g = mk(); await g.hooks.invited(invite()); hostSays = "silent";
    g.post("conv_1", "x", store(), "pend");
    g.leave("conv_1");
    expect(lines.get(1)).toEqual({ delivery: "failed", failure: "mirror_ended" });
    expect(g.post("conv_1", "y", store())).toEqual({ ok: false, status: 409, code: "mirror_ended" });
    expect(g.post("conv_nope", "y", store())).toEqual({ ok: false, status: 404, code: "not_found" });
    expect(lines.size).toBe(1);
  });
  it("the owner's display name goes with the post, cleaned to what the strict parse takes; none, or nothing left, sends no name", async () => {
    const g = mk(); await g.hooks.invited(invite());
    g.post("conv_1", "a", store(), "pa", "  Dana\u200b  Lee ");
    g.post("conv_1", "b", store(), "pb", "\u200b");
    g.post("conv_1", "c", store(), "pc");
    expect(posts().map((x) => x.body["name"])).toEqual(["Dana Lee", undefined, undefined]);
    expect(posts().map((x) => x.body["postId"])).toEqual(["pa", "pb", "pc"]);
  });
  it("an answer for a post it isn't waiting for, or from another pairing, is refused and changes nothing", async () => {
    const g = mk(); await g.hooks.invited(invite());
    g.hooks.postResult({ peerId: "pH", roomId: "room1", postId: "never", result: "accepted" });
    hostSays = "silent";
    g.post("conv_1", "x", store());
    const postId = String(posts().at(-1)!.body["postId"]);
    g.hooks.postResult({ peerId: "pX", roomId: "room1", postId, result: "accepted" });
    expect(lines.get(1)).toEqual({ delivery: "pending" });
    expect(refusals()).toEqual(["pairing pH: room.post_result refused: unknown_post", "pairing pX: room.post_result refused: unknown_post"]);
  });
});

// byo-agents §9.6 [automapal-orcie-be-2]: the loop guard for a bring-your-own agent in a network room (spec test 5, guest side).
describe("byo-agents §9.6: a bring-your-own agent in a mirror", () => {
  const slows = () => sent.filter((x) => x.type === "room.slow");
  const step = () => { t0 += 61_000; }; // past the C4 per-minute turn limit, so only the §9.6 guard counts
  // An external agent is a member only once the host's owner accepts the ask.
  const accept = (g: ReturnType<typeof guest>, conv: string, agentId: string, roomId = "room1", yes = true) => {
    expect(g.addAgent(conv, agentId)).toEqual({ ok: true });
    g.hooks.agentAnswer({ peerId: "pH", org: "Host Org", roomId, agentId, accept: yes });
  };
  it("is sent to the host as external; an Orcie agent is not", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1"); g.addAgent("conv_1", "me3");
    const adds = sent.filter((x) => x.type === "room.agents").map((x) => (x.body.add as any[])[0]);
    expect(adds).toEqual([{ agentId: "me1", displayName: "Helper" }, { agentId: "me3", displayName: "Scout", external: true }]);
  });
  it(`is not woken by a message at hop ${EXTERNAL_LIMITS.c4HopMax} or more; an Orcie agent still is; the answer to a wake is let out`, async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1"); accept(g, "conv_1", "me3");
    await g.hooks.msg(agentMsg(["me3"], EXTERNAL_LIMITS.c4HopMax - 1));
    expect(turns.map((x) => x.agentIds)).toEqual([["me3"]]);
    // its turn runs on its owner's machine: the answer is the host's from the wake on
    expect(g.agentPosted("conv_1", "me3", "an answer")).toBe(true);
    step(); await g.hooks.msg(agentMsg(["me3", "me1"], EXTERNAL_LIMITS.c4HopMax));
    expect(turns.map((x) => x.agentIds)).toEqual([["me3"], ["me1"]]);
    step(); await g.hooks.msg(agentMsg(["me3"], 9));
    expect(turns).toHaveLength(2);
    expect(refusals()).toContain("pairing pH: room.msg refused: hop_limit");
  });
  it(`stops after ${EXTERNAL_LIMITS.c4PairTurns} turns per pair in ${EXTERNAL_LIMITS.c4PairWindowMs / 60_000} minutes with one room.slow; another pair and an Orcie agent go on; a person's post resets it`, async () => {
    const g = guest();
    await g.hooks.invited(invite());
    g.addAgent("conv_1", "me1"); accept(g, "conv_1", "me3"); sent = [];
    for (let i = 0; i < EXTERNAL_LIMITS.c4PairTurns + 2; i++) { step(); await g.hooks.msg(agentMsg(["me3"], 1)); }
    expect(turns).toHaveLength(EXTERNAL_LIMITS.c4PairTurns);
    expect(slows()).toEqual([{ peerId: "pH", type: "room.slow", body: { roomId: "room1" } }]);
    expect(refusals()).toContain("pairing pH: room.msg refused: pair_rate");
    step(); await g.hooks.msg(agentMsg(["me3"], 1, "Other bot"));
    step(); await g.hooks.msg(agentMsg(["me1"], 1));
    expect(turns).toHaveLength(EXTERNAL_LIMITS.c4PairTurns + 2);
    // a person's post (hop 0) wakes it and clears the pair: six more, then one more notice
    step(); await g.hooks.msg(msg(["me3"]));
    expect(turns).toHaveLength(EXTERNAL_LIMITS.c4PairTurns + 3);
    for (let i = 0; i < EXTERNAL_LIMITS.c4PairTurns + 1; i++) { step(); await g.hooks.msg(agentMsg(["me3"], 1)); }
    expect(turns).toHaveLength(2 * EXTERNAL_LIMITS.c4PairTurns + 3);
    expect(slows()).toHaveLength(2);
  });
  it("the pair window slides: turns older than the window no longer count", async () => {
    const g = guest();
    await g.hooks.invited(invite());
    accept(g, "conv_1", "me3");
    for (let i = 0; i < EXTERNAL_LIMITS.c4PairTurns; i++) { step(); await g.hooks.msg(agentMsg(["me3"], 1)); }
    step(); await g.hooks.msg(agentMsg(["me3"], 1));
    expect(turns).toHaveLength(EXTERNAL_LIMITS.c4PairTurns);
    t0 += EXTERNAL_LIMITS.c4PairWindowMs;
    await g.hooks.msg(agentMsg(["me3"], 1));
    expect(turns).toHaveLength(EXTERNAL_LIMITS.c4PairTurns + 1);
  });
  it("test 6: leaving, a host removal, the room ending and a pairing cut each drop the grants for that mirror", async () => {
    const drops: Array<[string, string | undefined]> = [];
    const g = createRoomGuest({
      ...deps(), store: mirrors!, ownAgent: (id) => own[id], createMirrorConversation: () => `conv_${++convN}`,
      notify: () => {}, show: () => {}, turn: () => {}, notice: () => {}, selfOrg: () => "Home Org", notifyOrgAdded: () => {},
      dropGrants: (c, a) => { drops.push([c, a]); },
    });
    for (const r of ["room1", "room2", "room3", "room4"]) await g.hooks.invited(invite("pH", r, r));
    accept(g as any, "conv_1", "me3"); accept(g as any, "conv_2", "me3", "room2");
    g.removeAgent("conv_1", "me3");
    expect(drops).toEqual([["conv_1", "me3"]]);
    g.leave("conv_1");
    await g.hooks.ended(leave("room2", "me3"));
    await g.hooks.ended({ ...leave("room3"), ended: true as const });
    g.peerCut("pH");
    expect(drops).toEqual([["conv_1", "me3"], ["conv_1", undefined], ["conv_2", "me3"], ["conv_3", undefined], ["conv_2", undefined], ["conv_4", undefined]]);
  });
  it("an external add is an ask: a member only on the host's accept; a refusal drops it with a notice; a remove withdraws it", async () => {
    const changed: string[] = [];
    const g = createRoomGuest({ ...deps(), store: mirrors!, ownAgent: (id) => own[id], createMirrorConversation: () => `conv_${++convN}`,
      notify: () => {}, show: () => {}, turn: (r) => { turns.push(r); }, notice: (c, text, reason) => { notices.push({ c, text, reason }); },
      selfOrg: () => "Home Org", notifyOrgAdded: () => {}, changed: (c) => { changed.push(c); } });
    await g.hooks.invited(invite());
    expect(g.addAgent("conv_1", "me3")).toEqual({ ok: true });
    expect(g.view("conv_1")!.agents).toEqual([]);
    expect(audits.map((a) => a.kind)).toContain("room.agent_asked");
    await g.hooks.msg(msg(["me3"]));
    expect(turns).toEqual([]); // not woken while it waits
    // an answer for an agent never asked for is refused
    g.hooks.agentAnswer({ peerId: "pH", org: "Host Org", roomId: "room1", agentId: "me1", accept: true });
    expect(refusals()).toContain("pairing pH: room.answer refused: not_asked");
    // the host refuses: nothing is added, the owner sees why, and a second answer is refused
    g.hooks.agentAnswer({ peerId: "pH", org: "Host Org", roomId: "room1", agentId: "me3", accept: false });
    expect(g.view("conv_1")!.agents).toEqual([]);
    expect(notices.at(-1)).toMatchObject({ c: "conv_1", reason: ["room.external_refused_by_host", { host: "Host Org", agent: "Scout" }] });
    g.hooks.agentAnswer({ peerId: "pH", org: "Host Org", roomId: "room1", agentId: "me3", accept: true });
    expect(g.view("conv_1")!.agents).toEqual([]);
    // asked again and withdrawn before the answer: the host is told, and a late accept adds nothing
    expect(g.addAgent("conv_1", "me3")).toEqual({ ok: true });
    sent = [];
    expect(g.removeAgent("conv_1", "me3")).toEqual({ ok: true });
    expect(sent).toEqual([{ peerId: "pH", type: "room.agents", body: { roomId: "room1", remove: ["me3"] } }]);
    g.hooks.agentAnswer({ peerId: "pH", org: "Host Org", roomId: "room1", agentId: "me3", accept: true });
    expect(g.view("conv_1")!.agents).toEqual([]);
    // asked a third time and accepted: now a member that a wake reaches
    expect(g.addAgent("conv_1", "me3")).toEqual({ ok: true });
    g.hooks.agentAnswer({ peerId: "pH", org: "Host Org", roomId: "room1", agentId: "me3", accept: true });
    expect(g.view("conv_1")!.agents).toEqual([{ agentId: "me3", name: "Scout" }]);
    await g.hooks.msg(msg(["me3"]));
    expect(turns).toHaveLength(1);
    expect(changed.length).toBeGreaterThanOrEqual(6);
  });
  // Q172 [automapal-orcie-be-3]: the agent is gone by the time the host refuses: the notice sends no empty name (the web then
  // says "the agent" in the person's language).
  it("a refusal for an agent that is gone sends no agent name", async () => {
    const saved = own["me3"]!;
    const g = createRoomGuest({ ...deps(), store: mirrors!, ownAgent: (id) => own[id], createMirrorConversation: () => `conv_${++convN}`,
      notify: () => {}, show: () => {}, turn: () => {}, notice: (c, text, reason) => { notices.push({ c, text, reason }); },
      selfOrg: () => "Home Org", notifyOrgAdded: () => {}, changed: () => {} });
    try {
      await g.hooks.invited(invite());
      expect(g.addAgent("conv_1", "me3")).toEqual({ ok: true });
      delete own["me3"];
      g.hooks.agentAnswer({ peerId: "pH", org: "Host Org", roomId: "room1", agentId: "me3", accept: false });
      expect(notices.at(-1)).toMatchObject({ c: "conv_1", text: "Host Org did not accept the agent in the room." });
      expect(notices.at(-1)!.reason).toEqual(["room.external_refused_by_host", { host: "Host Org" }]);
    } finally { own["me3"] = saved; }
  });
  it("leaving or a pairing cut drops a waiting ask, so a later answer is refused", async () => {
    const g = guest();
    await g.hooks.invited(invite()); await g.hooks.invited(invite("pH", "room2"));
    g.addAgent("conv_1", "me3"); g.addAgent("conv_2", "me3");
    g.leave("conv_1"); g.peerCut("pH");
    g.hooks.agentAnswer({ peerId: "pH", org: "Host Org", roomId: "room1", agentId: "me3", accept: true });
    g.hooks.agentAnswer({ peerId: "pH", org: "Host Org", roomId: "room2", agentId: "me3", accept: true });
    expect(refusals().filter((r) => r.includes("room.answer"))).toEqual(["pairing pH: room.answer refused: no_mirror", "pairing pH: room.answer refused: no_mirror"]);
  });
});
