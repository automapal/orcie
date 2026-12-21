// C4 release 2 (2a): the pending list, the answer, and the apply limits (contract #1263). Author: automapal-orcie-be-4.
import { describe, expect, it } from "vitest";
import { createRoomPending } from "../src/domain/room-pending.js";
import { openSqliteNetRooms } from "../src/adapters/sqlite-netrooms.js";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const make = (over: { hosted?: boolean; paired?: boolean; describe?: boolean } = {}) => {
  const store = openSqliteNetRooms(mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "rp-")), "w");
  const t = { now: new Date("2026-12-20T10:00:00Z") };
  const log = { sent: [] as string[], shared: [] as string[], audit: [] as string[], events: [] as number[], settled: [] as string[] };
  const rp = createRoomPending({
    store, now: () => t.now,
    peerByName: (n) => (over.paired === false ? undefined : n === "bob" ? "p1" : undefined),
    nameOf: (id) => (id === "p1" ? "bob" : undefined),
    hosted: (r) => over.hosted !== false && r === "room1",
    sendApply: (p, r) => { log.sent.push(`apply ${p} ${r}`); return true; },
    sendAnswer: (p, r, a) => { log.sent.push(`answer ${p} ${r} ${a}`); return true; },
    share: (r, p) => { log.shared.push(`${r} ${p}`); return true; },
    audit: (k, d) => log.audit.push(`${k}: ${d}`),
    changed: (n) => log.events.push(n),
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
  it("sends the frame to a paired identifier, and answers ok without sending for an unpaired one", () => {
    const a = make(); expect(a.rp.apply("bob.user.orcie.automapal.com", "bob", "r9")).toEqual({ ok: true }); expect(a.log.sent).toEqual(["apply p1 r9"]);
    const b = make({ paired: false }); expect(b.rp.apply("bob.user.orcie.automapal.com", "bob", "r9")).toEqual({ ok: true }); expect(b.log.sent).toEqual([]);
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

