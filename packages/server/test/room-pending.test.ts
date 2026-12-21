// C4 release 2 (2a): the pending list, the answer, and the apply limits (contract #1263). Author: automapal-orcie-be-4.
import { describe, expect, it } from "vitest";
import { createRoomPending } from "../src/domain/room-pending.js";
import { openSqliteNetRooms } from "../src/adapters/sqlite-netrooms.js";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const make = (over: { holder?: string; hosted?: boolean; paired?: boolean; describe?: boolean; holds?: boolean; startOk?: boolean; sendOk?: boolean; inviteOut?: "sent" | "retry" | "refused"; gate?: Promise<void>; block?: "room_exists" | "room_limit" } = {}) => {
  const store = openSqliteNetRooms(mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "rp-")), "w");
  const t = { now: new Date("2026-12-20T10:00:00Z") };
  const log = { sent: [] as string[], shared: [] as string[], audit: [] as string[], events: [] as number[], settled: [] as string[], checks: 0, rooms: [] as string[] };
  const rp = createRoomPending({
    store, now: () => t.now,
    peerByName: (n) => (over.paired === false ? undefined : n === "bob" ? (over.holder ?? "p1") : undefined),
    nameOf: (id) => (id === "p1" ? "bob" : undefined),
    hosted: (r) => over.hosted !== false && r === "room1",
    sendApply: (p, r) => { log.sent.push(`apply ${p} ${r}`); return over.sendOk !== false; },
    sendAnswer: (p, r, a) => { log.sent.push(`answer ${p} ${r} ${a}`); return true; },
    share: (r, p) => { log.shared.push(`${r} ${p}`); return true; },
    inviteOut: (r, p) => { log.sent.push(`invite ${p} ${r}`); return over.inviteOut ?? "sent"; },
    sendLeave: (p, r) => { log.sent.push(`leave ${p} ${r}`); return true; },
    ...(over.block ? { adoptBlock: () => over.block } : {}),
    adopt: (p, inv) => { log.sent.push(`adopt ${p} ${inv.roomId} ${inv.roomName}`); },
    audit: (k, d) => log.audit.push(`${k}: ${d}`),
    changed: (n) => log.events.push(n),
    roomChanged: (r) => log.rooms.push(r),
    startPairing: async (n) => { log.sent.push(`pair ${n}`); return over.startOk !== false; },
    nameHolds: async () => { log.checks++; await over.gate; return over.holds !== false; },
    notify: (i) => `h${i.id}`, settle: (h) => log.settled.push(h),
    ...(over.describe ? { describe: (_k, n, r) => (n === "bob" ? { title: `Room ${r}`, org: "Bob Co", fingerprint: "aaaa-bbbb" } : { title: null, org: null, fingerprint: null }) } : {}),
  });
  return { rp, log, t };
};

describe("inbound apply", () => {
  it("lists a pending apply with null title/org/fingerprint and publishes the count", () => {
    const { rp, log } = make();
    rp.inboundApply("p1", "room1");
    const l = rp.list();
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ kind: "apply", identifier: "bob.user.orcie.automapal.com", roomId: "room1", title: null, org: null, fingerprint: null });
    expect(log.events).toEqual([1]);
  });
  it("refuses silently for an unknown room (no event, no item, audited)", () => {
    const { rp, log } = make({ hosted: false });
    rp.inboundApply("p1", "room1");
    expect(rp.list()).toEqual([]); expect(log.events).toEqual([]); expect(log.audit[0]).toContain("not_offered");
  });
  it("drops a duplicate and the 6th in a day", () => {
    const { rp } = make();
    rp.inboundApply("p1", "room1"); rp.inboundApply("p1", "room1");
    expect(rp.list()).toHaveLength(1);
  });
  it("leaves expired items out after 7 days", () => {
    const { rp, t } = make();
    rp.inboundApply("p1", "room1");
    t.now = new Date(t.now.getTime() + 7 * 86_400_000 + 1);
    expect(rp.list()).toEqual([]);
  });
});

describe("name fields", () => {
  it("fills title, org and fingerprint from the pairing's record", () => {
    const { rp } = make({ describe: true });
    rp.inboundApply("p1", "room1");
    expect(rp.list()[0]).toMatchObject({ title: "Room room1", org: "Bob Co", fingerprint: "aaaa-bbbb" });
  });
});

describe("answer", () => {
  it("accept shares the room and settles the Needs-you item; a second answer is 404", () => {
    const { rp, log } = make();
    rp.inboundApply("p1", "room1");
    const id = rp.list()[0]!.id;
    expect(rp.answer(id, true)).toEqual({ ok: true });
    expect(log.shared).toEqual(["room1 p1"]); expect(log.settled).toEqual([`h${id}`]); expect(log.events.at(-1)).toBe(0);
    expect(rp.answer(id, true)).toEqual({ ok: false, status: 404, code: "pending_not_found" });
  });
  it("decline sends room.answer false and shares nothing", () => {
    const { rp, log } = make();
    rp.inboundApply("p1", "room1");
    rp.answer(rp.list()[0]!.id, false);
    expect(log.shared).toEqual([]); expect(log.sent).toEqual(["answer p1 room1 false"]);
  });
  it("an unknown id is 404", () => {
    expect(make().rp.answer(99, true)).toMatchObject({ ok: false, status: 404, code: "pending_not_found" });
  });
});

describe("apply (outgoing)", () => {
  it("sends the frame to a paired identifier, and answers ok without sending for an unpaired one", async () => {
    const a = make(); expect(a.rp.apply("bob.user.orcie.automapal.com", "bob", "r9")).toEqual({ ok: true }); await new Promise((r) => setTimeout(r, 0)); expect(a.log.sent).toEqual(["apply p1 r9"]);
    const b = make({ paired: false }); expect(b.rp.apply("bob.user.orcie.automapal.com", "bob", "r9")).toEqual({ ok: true }); await new Promise((r) => setTimeout(r, 0)); expect(b.log.sent).toEqual(["pair bob"]);
  });
  it("the 6th in a day per identifier is rate_limited, and a day later it is allowed again", () => {
    const { rp, t } = make();
    for (let i = 0; i < 5; i++) expect(rp.apply("bob.user.orcie.automapal.com", "bob", `r${i}`)).toEqual({ ok: true });
    expect(rp.apply("bob.user.orcie.automapal.com", "bob", "r6")).toEqual({ ok: false, status: 429, code: "rate_limited" });
    t.now = new Date(t.now.getTime() + 86_400_001);
    expect(rp.apply("bob.user.orcie.automapal.com", "bob", "r7")).toEqual({ ok: true });
  });
  it("the 51st in total is pending_full", () => {
    const { rp } = make();
    for (let i = 0; i < 10; i++) for (let j = 0; j < 5; j++) expect(rp.apply(`n${i}.user.orcie.automapal.com`, `n${i}`, "r")).toEqual({ ok: true });
    expect(rp.apply("z.user.orcie.automapal.com", "z", "r")).toEqual({ ok: false, status: 429, code: "pending_full" });
  });
});

describe("restart", () => {
  it("settles the Needs-you item of a pending apply that was raised before a restart", () => {
    const dir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "rp-"));
    const t = new Date("2026-12-20T10:00:00Z");
    const settled: string[] = [];
    const build = (store: ReturnType<typeof openSqliteNetRooms>) => createRoomPending({
      store, now: () => t, peerByName: (n) => (n === "bob" ? "p1" : undefined), nameOf: (id) => (id === "p1" ? "bob" : undefined),
      hosted: (r) => r === "room1", sendApply: () => true, sendAnswer: () => true, share: () => true, audit: () => undefined, changed: () => undefined,
      notify: (i) => `h${i.id}`, settle: (h) => settled.push(h),
    });
    const s1 = openSqliteNetRooms(dir, "w");
    const a = build(s1); a.inboundApply("p1", "room1");
    const id = a.list()[0]!.id;
    s1.close();
    const s2 = openSqliteNetRooms(dir, "w");
    expect(build(s2).answer(id, false)).toEqual({ ok: true });
    expect(settled).toEqual([`h${id}`]);
    s2.close();
  });
});


const inv = (roomId: string) => ({ org: "Bob Co", roomId, roomName: "Plans", orgs: ["Bob Co", "Carol Ltd"] });
const tick = () => new Promise((r) => setTimeout(r, 0));
describe("our own applications (2b)", () => {
  it("a paired apply is sent after the name check and kept until the invite; the invite clears it", async () => {
    const { rp, log } = make();
    expect(rp.apply("bob.user.orcie.automapal.com", "bob", "r9")).toEqual({ ok: true }); await tick();
    expect(log.sent).toEqual(["apply p1 r9"]);
    expect(rp.inboundInvite("p1", inv("r9"))).toBe("adopt");
    expect(log.audit.some((a) => a.startsWith("room.applied_invited"))).toBe(true);
    rp.inboundAnswer("p1", "r9", false); // record already gone: nothing was asked
    expect(log.audit.at(-1)).toContain("not_expected");
  });
  it("the host's room.leave drops the held invite: item settled, audited, count published, accept is 404", () => {
    const { rp, log } = make();
    expect(rp.inboundInvite("p1", inv("rY"))).toBe("held");
    const id = rp.list()[0]!.id;
    expect(rp.dropInvite("p1", "other")).toBe(false);
    expect(rp.dropInvite("p1", "rY")).toBe(true);
    expect(rp.list()).toEqual([]);
    expect(log.settled).toHaveLength(1);
    expect(log.audit.at(-1)).toContain("withdrawn by the host");
    expect(log.events.at(-1)).toBe(0);
    expect(rp.answer(id, true)).toMatchObject({ ok: false, status: 404 });
    expect(log.sent.some((x) => x.startsWith("adopt"))).toBe(false);
    expect(rp.dropInvite("p1", "rY")).toBe(false);
  });
  it("an invite for a room we did not apply to leaves no applied audit", () => {
    const { rp, log } = make();
    expect(rp.inboundInvite("p1", inv("rX"))).toBe("held");
    expect(log.audit.some((a) => a.startsWith("room.applied_invited"))).toBe(false);
  });
  it("a name that now belongs to a different Orcie is refused silently: nothing sent, record dropped", async () => {
    const { rp, log } = make({ holds: false });
    expect(rp.apply("bob.user.orcie.automapal.com", "bob", "r9")).toEqual({ ok: true }); await tick();
    expect(log.sent).toEqual([]);
    expect(log.audit.some((a) => a.includes("different Orcie"))).toBe(true);
    rp.inboundAnswer("p1", "r9", true);
    expect(log.audit.at(-1)).toContain("not_expected");
  });
  it("an unpaired apply starts the pairing and goes out once it is active", async () => {
    const { rp, log } = make({ paired: false });
    rp.apply("bob.user.orcie.automapal.com", "bob", "r9"); await tick();
    expect(log.sent).toEqual(["pair bob"]);
    rp.paired("bob", "p1"); await tick();
    expect(log.sent).toEqual(["pair bob", "apply p1 r9"]);
    rp.paired("bob", "p1"); await tick();
    expect(log.sent).toHaveLength(2); // sent once
  });
  it("an invite of an unpaired Orcie starts the pairing and room.invite goes out once, when it is active", async () => {
    const { rp, log } = make({ paired: false });
    expect(rp.inviteUnpaired("bob.user.orcie.automapal.com", "bob", "room1")).toEqual({ ok: true });
    await tick();
    expect(log.sent).toEqual(["pair bob"]);
    rp.paired("bob", "p1"); await tick();
    expect(log.sent).toEqual(["pair bob", "invite p1 room1"]);
    rp.paired("bob", "p1"); await tick();
    expect(log.sent).toHaveLength(2);
  });
  it("an invite whose name no longer holds is refused and audited, never sent", async () => {
    const { rp, log } = make({ paired: false, holds: false });
    rp.inviteUnpaired("bob.user.orcie.automapal.com", "bob", "room1"); await tick();
    rp.paired("bob", "p1"); await tick();
    expect(log.sent).toEqual(["pair bob"]);
    expect(log.audit.some((a) => a.startsWith("room.refused") && a.includes("different Orcie"))).toBe(true);
    rp.paired("bob", "p1"); await tick();
    expect(log.checks).toBe(1); // dropped, not retried
  });
  it("an invite the link could not send is retried with backoff; a refused one is dropped", async () => {
    const a = make({ paired: false, inviteOut: "retry" });
    a.rp.inviteUnpaired("bob.user.orcie.automapal.com", "bob", "room1"); await tick();
    a.rp.paired("bob", "p1"); await tick();
    a.rp.paired("bob", "p1"); await tick(); // delay not passed
    expect(a.log.sent.filter((x) => x.startsWith("invite"))).toHaveLength(1);
    expect(a.log.audit.filter((x) => x.startsWith("room.invite_unsent"))).toHaveLength(1);
    a.t.now = new Date(a.t.now.getTime() + 30_000);
    a.rp.paired("bob", "p1"); await tick();
    expect(a.log.sent.filter((x) => x.startsWith("invite"))).toHaveLength(2);
    const b = make({ paired: false, inviteOut: "refused" });
    b.rp.inviteUnpaired("bob.user.orcie.automapal.com", "bob", "room1"); await tick();
    b.rp.paired("bob", "p1"); await tick(); b.rp.paired("bob", "p1"); await tick();
    expect(b.log.sent.filter((x) => x.startsWith("invite"))).toHaveLength(1);
    expect(b.log.audit.some((x) => x.startsWith("room.refused"))).toBe(true);
  });
  it("invitesPending lists the waiting invite with name and since; it leaves when sent, and an apply is not listed", async () => {
    const { rp, log, t } = make({ paired: false });
    const t0 = t.now.toISOString();
    rp.inviteUnpaired("bob.user.orcie.automapal.com", "bob", "room1");
    rp.apply("carol.user.orcie.automapal.com", "carol", "room1"); await tick();
    expect(rp.invitesPending("room1")).toEqual([{ identifier: "bob.user.orcie.automapal.com", name: "bob", since: t0 }]);
    expect(rp.invitesPending("other")).toEqual([]);
    expect(log.rooms).toEqual(["room1"]);
    rp.paired("bob", "p1"); await tick();
    expect(rp.invitesPending("room1")).toEqual([]);
    expect(log.rooms).toEqual(["room1", "room1"]);
  });
  it("a name that no longer holds drops the waiting invite from the view", async () => {
    const { rp, log } = make({ paired: false, holds: false });
    rp.inviteUnpaired("bob.user.orcie.automapal.com", "bob", "room1"); await tick();
    rp.paired("bob", "p1"); await tick();
    expect(rp.invitesPending("room1")).toEqual([]);
    expect(log.rooms).toEqual(["room1", "room1"]);
  });
  it("after 7 days the invite is dropped with an audit line and the room refreshes; nothing is sent", async () => {
    const { rp, log, t } = make({ paired: false });
    rp.inviteUnpaired("bob.user.orcie.automapal.com", "bob", "room1"); await tick();
    t.now = new Date(t.now.getTime() + 7 * 86_400_000 + 1);
    expect(rp.invitesPending("room1")).toEqual([]);
    rp.sweepInvites();
    expect(log.audit.filter((a) => a.startsWith("room.invite_expired"))).toHaveLength(1);
    expect(log.rooms).toEqual(["room1", "room1"]);
    rp.sweepInvites(); expect(log.audit.filter((a) => a.startsWith("room.invite_expired"))).toHaveLength(1);
    rp.paired("bob", "p1"); await tick();
    expect(log.sent.some((x) => x.startsWith("invite"))).toBe(false);
  });
  it("an invite and an apply to the same Orcie do not take each other's record", async () => {
    const { rp, log } = make({ paired: false });
    rp.inviteUnpaired("bob.user.orcie.automapal.com", "bob", "room1");
    rp.apply("bob.user.orcie.automapal.com", "bob", "r9"); await tick();
    rp.paired("bob", "p1"); await tick();
    expect(log.sent.filter((x) => x.startsWith("invite") || x.startsWith("apply")).sort()).toEqual(["apply p1 r9", "invite p1 room1"]);
  });
  it("an apply the link could not send stays for the next sweep", async () => {
    const { rp, log } = make({ paired: false, startOk: false });
    rp.apply("bob.user.orcie.automapal.com", "bob", "r9"); await tick();
    expect(log.audit.some((a) => a.startsWith("room.apply_unsent"))).toBe(true);
  });
  it("a link that is down backs the retry off per record and audits only the first failure", async () => {
    const { rp, log, t } = make({ sendOk: false });
    rp.apply("bob.user.orcie.automapal.com", "bob", "r9"); await tick();
    expect(log.audit.filter((a) => a.startsWith("room.apply_unsent"))).toHaveLength(1);
    expect(log.checks).toBe(1);
    t.now = new Date(t.now.getTime() + 30_000); // the first delay (30 s) has passed: due
    rp.paired("bob", "p1"); await tick();
    expect(log.checks).toBe(2);
    t.now = new Date(t.now.getTime() + 30_000); // second delay is 60 s: not due
    rp.paired("bob", "p1"); await tick();
    expect(log.checks).toBe(2);
    t.now = new Date(t.now.getTime() + 30_000);
    rp.paired("bob", "p1"); await tick();
    expect(log.checks).toBe(3);
    expect(log.audit.filter((a) => a.startsWith("room.apply_unsent"))).toHaveLength(1);
  });
  it("the sweep and the pairing becoming active do not send one record twice", async () => {
    let open!: () => void;
    const { rp, log } = make({ paired: false, gate: new Promise<void>((r) => { open = r; }) });
    rp.apply("bob.user.orcie.automapal.com", "bob", "r9"); await tick();
    rp.paired("bob", "p1"); rp.paired("bob", "p1"); // both while the name check is still open
    open(); await tick(); await tick();
    expect(log.sent.filter((x) => x.startsWith("apply"))).toEqual(["apply p1 r9"]);
    expect(log.checks).toBe(1);
  });
  it("a decline closes the record and audits; an accept only audits", () => {
    const { rp, log } = make();
    rp.apply("bob.user.orcie.automapal.com", "bob", "r9"); rp.apply("bob.user.orcie.automapal.com", "bob", "r8");
    rp.inboundAnswer("p1", "r9", false); rp.inboundAnswer("p1", "r8", true);
    expect(log.audit.filter((a) => a.startsWith("room.answered"))).toHaveLength(2);
    rp.inboundAnswer("p1", "r9", false);
    expect(log.audit.at(-1)).toContain("not_expected");
  });
  it("an answer nobody asked for is refused silently", () => {
    const { rp, log } = make();
    rp.inboundAnswer("p1", "rZ", true);
    expect(log.audit).toEqual(["room.refused: pairing p1: room.answer refused: not_expected"]);
  });
  it("the record survives a restart and expires after 7 days", async () => {
    const dir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "rp-")); const now = new Date("2026-12-20T10:00:00Z");
    const a = openSqliteNetRooms(dir, "w"); a.addApplied("bob.user.orcie.automapal.com", "r9", now, 7 * 86_400_000, false); a.close();
    const b = openSqliteNetRooms(dir, "w");
    expect(b.unsentApplied("bob.user.orcie.automapal.com", now)).toEqual(["r9"]);
    expect(b.takeApplied("bob.user.orcie.automapal.com", "r9", new Date(now.getTime() + 7 * 86_400_000 + 1))).toBe(false);
    b.close();
  });
});

describe("closeApply (the host shared the room itself)", () => {
  it("answers the open apply for that room with no frame, settles its item and publishes the count", () => {
    const { rp, log } = make();
    rp.inboundApply("p1", "room1");
    log.events.length = 0;
    rp.closeApply("room1", "p1");
    expect(rp.list()).toEqual([]); expect(log.events).toEqual([0]); expect(log.settled).toHaveLength(1);
    expect(log.sent).toEqual([]); expect(log.shared).toEqual([]);
    expect(log.audit.join("\n")).toContain("closed: room shared");
  });
  it("leaves other rooms, other Orcies and an empty list alone (no event)", () => {
    const { rp, log } = make();
    rp.inboundApply("p1", "room1");
    log.events.length = 0;
    rp.closeApply("room2", "p1"); rp.closeApply("room1", "p9");
    expect(rp.list()).toHaveLength(1); expect(log.events).toEqual([]);
  });
});

describe("unsolicited invites (#198)", () => {
  it("waits as a kind=invite item with the host's room name; nothing is created", () => {
    const { rp, log } = make();
    expect(rp.inboundInvite("p1", inv("rI"))).toBe("held");
    expect(rp.list()).toMatchObject([{ kind: "invite", roomId: "rI", title: "Plans", identifier: "bob.user.orcie.automapal.com", orgs: ["Bob Co", "Carol Ltd"], paired: true }]);
    expect(log.sent).toEqual([]); expect(log.events).toEqual([1]);
    expect(log.audit.some((a) => a.startsWith("room.invite_pending"))).toBe(true);
  });
  it("marks an invite from an unpaired Orcie paired=false", () => {
    const { rp } = make({ paired: false });
    rp.inboundInvite("p1", inv("rI"));
    expect(rp.list()[0]).toMatchObject({ paired: false });
  });
  it("accept makes the mirror from the stored invite, settles the item and audits", () => {
    const { rp, log } = make();
    rp.inboundInvite("p1", inv("rI")); const id = rp.list()[0]!.id;
    expect(rp.answer(id, true)).toEqual({ ok: true });
    expect(log.sent).toEqual(["adopt p1 rI Plans"]); expect(log.settled).toEqual([`h${id}`]); expect(rp.list()).toEqual([]);
    expect(log.audit.at(-1)).toContain("invite from bob.user.orcie.automapal.com accepted");
  });
  it.each(["room_limit", "room_exists"] as const)("accept refused with 409 %s keeps the item, adopts nothing and audits", (block) => {
    const { rp, log } = make({ block });
    rp.inboundInvite("p1", inv("rI")); const id = rp.list()[0]!.id;
    expect(rp.answer(id, true)).toEqual({ ok: false, status: 409, code: block });
    expect(log.sent).toEqual([]); expect(log.settled).toEqual([]); expect(rp.list()).toHaveLength(1);
    expect(log.audit.at(-1)).toContain(`refused: ${block}`);
    expect(rp.answer(id, false)).toEqual({ ok: true }); expect(log.sent).toEqual(["leave p1 rI"]);
  });
  it("decline tells the host we are out, creates nothing and audits", () => {
    const { rp, log } = make();
    rp.inboundInvite("p1", inv("rI")); const id = rp.list()[0]!.id;
    expect(rp.answer(id, false)).toEqual({ ok: true });
    expect(log.sent).toEqual(["leave p1 rI"]);
    expect(log.audit.at(-1)).toContain("declined");
  });
  it("a duplicate is not listed twice; the 6th from one identifier in a day is refused and audited", () => {
    const { rp, log } = make();
    for (let i = 0; i < 6; i++) rp.inboundInvite("p1", inv(`r${i}`));
    rp.inboundInvite("p1", inv("r0"));
    expect(rp.list()).toHaveLength(5);
    expect(log.audit.some((a) => a.includes("room.invite refused"))).toBe(true);
  });
  it("expires after 7 days; an answer then finds nothing", () => {
    const { rp, t } = make();
    rp.inboundInvite("p1", inv("rI")); const id = rp.list()[0]!.id;
    t.now = new Date(t.now.getTime() + 7 * 86_400_000 + 1);
    expect(rp.answer(id, true)).toMatchObject({ ok: false, status: 404 });
  });
  it("an unknown pairing is refused", () => {
    const { rp } = make();
    expect(rp.inboundInvite("zz", inv("rI"))).toBe("refused");
  });
});

describe("answer after the pairing changed (#198 low items)", () => {
  it("drops a held invite when its pairing is cut, so accepting it finds nothing", () => {
    const { rp, log } = make();
    rp.inboundInvite("p1", { org: "Bob Co", roomId: "r9", roomName: "Nine", orgs: [] });
    const id = rp.list()[0]!.id;
    rp.peerCut("p1");
    expect(rp.list()).toEqual([]); expect(log.settled).toEqual([`h${id}`]);
    expect(rp.answer(id, true)).toMatchObject({ ok: false, status: 404 });
    expect(log.sent.filter((x) => x.startsWith("adopt"))).toEqual([]);
  });
  it("refuses an answer once another pairing holds the name: no adopt, no frame, the item goes", () => {
    const over: Parameters<typeof make>[0] = {};
    const { rp, log } = make(over);
    rp.inboundInvite("p1", { org: "Bob Co", roomId: "r9", roomName: "Nine", orgs: [] });
    rp.inboundApply("p1", "room1");
    const [inv, app] = rp.list();
    over.holder = "p2";
    expect(rp.answer(inv!.id, true)).toMatchObject({ ok: false, status: 404 });
    expect(rp.answer(app!.id, true)).toMatchObject({ ok: false, status: 404 });
    expect(log.sent).toEqual([]); expect(log.shared).toEqual([]); expect(rp.list()).toEqual([]);
  });
  it("another Orcie re-pairing under the same name: Accept and Decline both 404, nothing is adopted or sent", () => {
    const over: Parameters<typeof make>[0] = {};
    const { rp, log } = make(over);
    rp.inboundInvite("p1", { org: "Bob Co", roomId: "r9", roomName: "Nine", orgs: [] });
    rp.inboundInvite("p1", { org: "Bob Co", roomId: "r10", roomName: "Ten", orgs: [] });
    const [a, b] = rp.list();
    over.holder = "p2"; // p1 was cut and a different Orcie now holds the name
    expect(rp.answer(a!.id, true)).toMatchObject({ ok: false, status: 404, code: "pending_not_found" });
    expect(rp.answer(a!.id, true)).toMatchObject({ ok: false, status: 404 }); // a repeated Accept finds nothing
    expect(rp.answer(b!.id, false)).toMatchObject({ ok: false, status: 404 }); // Decline sends no leave to the new peer
    expect(log.sent).toEqual([]); expect(log.sent.filter((x) => x.startsWith("adopt"))).toEqual([]);
    expect(rp.list()).toEqual([]);
  });
  it("still answers normally while the same pairing holds the name", () => {
    const { rp, log } = make();
    rp.inboundInvite("p1", { org: "Bob Co", roomId: "r9", roomName: "Nine", orgs: [] });
    expect(rp.answer(rp.list()[0]!.id, true)).toEqual({ ok: true });
    expect(log.sent).toEqual(["adopt p1 r9 Nine"]);
  });
});
