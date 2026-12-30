// byo-agents §9.5 part 1 [automapal-orcie-be-4]: room policy as data, over real HTTP. Test 5: PATCH /api/rooms/:id {policy} is for
// the owner or a co-owner only (a member gets the owner routes' 404), the body is closed (unknown keys and out-of-range numbers are 400), and the change
// is audited as room.policy with the old and new values and no message text. Tests 2 and 8 for a bring-your-own agent: a post from
// someone the room's assign does not allow reaches its inbox with wakes:false, and so does an agent's post in a run that maxRounds holds. Part 2 tests 4, 6 and 7 follow. (Tests 1, 2, 3 and 8 for the router: routing.test.ts.)
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { EXTERNAL_LIMITS } from "@orcie/contract";
import { HELD_PREFIX, assignerCappedText } from "../../src/domain/room-policy.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const j = (r: Response) => r.json() as Promise<any>;
type S = { cookie: string; csrf: string };
const as = (s: S) => (method: string, path: string, body?: unknown) =>
  fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function boot(external = false) {
  dir = mkdtempSync(join(tmpdir(), "orcie-rpol-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, ...(external ? { external: { host: "127.0.0.1", port: 0 } } : {}) });
  const owner = await ownerSession(srv.url, dir, false);
  return as(owner);
}
async function member(call: ReturnType<typeof as>, rooms: string[]) {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  expect((await call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
  expect((await call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms, agents: [] })).status).toBe(200);
  return { call: as({ cookie, csrf: me.csrfToken }), id: me.personId as string };
}
const roomView = async (call: ReturnType<typeof as>, id: string) => ((await j(await call("GET", "/api/conversations"))).conversations as any[]).find((c) => c.id === id);

describe("byo §9.5 test 5: PATCH /api/rooms/:id {policy}", () => {
  it("owner only, closed body, audited with old and new and no message text; an empty policy is not shown", async () => {
    const call = await boot();
    const room = await j(await call("POST", "/api/rooms", { title: "Design", agentIds: [] }));
    expect((await call("POST", `/api/conversations/${room.id}/messages`, { text: "secret plans for tuesday", clientMessageId: "m1" })).status).toBeLessThan(300);
    expect((await roomView(call, room.id)).policy).toBeUndefined();

    // Closed body: unknown keys, wrong shapes and out-of-range numbers are refused, and nothing is stored or audited.
    for (const policy of [{ foo: 1 }, { maxRounds: 0 }, { maxRounds: 51 }, { maxRounds: 1.5 }, { stallMinutes: 0 }, { stallMinutes: 121 }, { stallMinutes: null }, { assign: "everyone" }, { assign: { people: [] } }, { assign: { people: [], agents: [], x: [] } }, { reportsTo: 3 }, [], "owners"]) {
      expect((await call("PATCH", `/api/rooms/${room.id}`, { policy })).status, JSON.stringify(policy)).toBe(400);
    }
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { maxRounds: 3 }, other: 1 })).status).toBe(400);
    expect((await roomView(call, room.id)).policy).toBeUndefined();
    expect(((await j(await call("GET", "/api/audit"))).entries as any[]).filter((e) => e.kind === "room.policy")).toEqual([]);

    // The owner sets it; the room shows it.
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { assign: "owners", maxRounds: 3 } })).status).toBe(200);
    expect((await roomView(call, room.id)).policy).toEqual({ assign: "owners", maxRounds: 3 });
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { maxRounds: null, stallMinutes: 10 } })).status).toBe(200);
    expect((await roomView(call, room.id)).policy).toEqual({ maxRounds: null, stallMinutes: 10 });
    // A title change alone leaves the policy and the audit alone.
    expect((await call("PATCH", `/api/rooms/${room.id}`, { title: "Design 2" })).status).toBe(200);
    expect((await roomView(call, room.id)).policy).toEqual({ maxRounds: null, stallMinutes: 10 });

    const audits = ((await j(await call("GET", "/api/audit"))).entries as any[]).filter((e) => e.kind === "room.policy");
    expect(audits).toHaveLength(2);
    const details = audits.map((e) => JSON.parse(e.detail)).sort((a, b) => (a.old && Object.keys(a.old).length) - (b.old && Object.keys(b.old).length));
    expect(details[0]).toEqual({ room: room.id, old: {}, new: { assign: "owners", maxRounds: 3 } });
    expect(details[1]).toEqual({ room: room.id, old: { assign: "owners", maxRounds: 3 }, new: { maxRounds: null, stallMinutes: 10 } });
    expect(JSON.stringify(audits)).not.toMatch(/secret|tuesday/);

    // Clearing it ({}) behaves like no policy: not shown.
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: {} })).status).toBe(200);
    expect((await roomView(call, room.id)).policy).toBeUndefined();

    // A member in the room cannot set it: refused with the 404 every owner route gives a member (no oracle for room ids).
    const mia = await member(call, [room.id]);
    expect((await mia.call("PATCH", `/api/rooms/${room.id}`, { policy: { assign: "anyone" } })).status).toBe(404);
    expect((await roomView(call, room.id)).policy).toBeUndefined();
    expect(((await j(await call("GET", "/api/audit"))).entries as any[]).filter((e) => e.kind === "room.policy")).toHaveLength(3);
  });
});

describe("byo §9.5 tests 2 and 8 for a bring-your-own agent", () => {
  it("a post from someone assign does not allow reaches the inbox with wakes:false; an allowed one wakes", async () => {
    const call = await boot(true);
    const hired = await j(await call("POST", "/api/agents/external", { name: "Cody" }));
    expect((await call("PATCH", `/api/agents/${hired.agent.id}`, { sharedRooms: true })).status).toBe(200);
    const room = await j(await call("POST", "/api/rooms", { title: "Build", agentIds: [hired.agent.id] }));
    const inbox = async () => {
      const r = await j(await fetch(`${srv!.externalUrl}/inbox`, { headers: { authorization: `Bearer ${hired.token}` } }));
      return (r.conversations as any[]).find((c) => c.conversationId === room.id);
    };

    const post = async (text: string, n: number) => { expect((await call("POST", `/api/conversations/${room.id}/messages`, { text, clientMessageId: `m${n}` })).status).toBeLessThan(300); await srv!.idle(); };

    // A list naming nobody: the owner's post is delivered and wakes nobody (an owner is allowed under a list only when listed).
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { assign: { people: [], agents: [] } } })).status).toBe(200);
    await post("@Cody build it", 1);
    const first = await inbox();
    expect(first.messages.map((m: any) => m.text)).toContain("@Cody build it");
    expect(first.wakes).toBe(false);
    // "owners": the next post wakes it.
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { assign: "owners" } })).status).toBe(200);
    await post("@Cody now build it", 2);
    const second = await inbox();
    expect(second.messages.map((m: any) => m.text)).toContain("@Cody now build it");
    expect(second.wakes).toBe(true);
  });
});

describe("byo §9.5 tests 3 and 8 for a bring-your-own agent: maxRounds", () => {
  it("an agent's post in a run that holds reaches the inbox with wakes:false (the hold line does not); a person's next post wakes it", async () => {
    const call = await boot(true);
    const hire = async (name: string) => {
      const h = await j(await call("POST", "/api/agents/external", { name }));
      expect((await call("PATCH", `/api/agents/${h.agent.id}`, { sharedRooms: true })).status).toBe(200);
      return h as { agent: { id: string }; token: string };
    };
    const cody = await hire("Cody"), dex = await hire("Dex");
    const room = await j(await call("POST", "/api/rooms", { title: "Build", agentIds: [cody.agent.id, dex.agent.id] }));
    const x = (h: { token: string }, path: string, body?: unknown) => fetch(`${srv!.externalUrl}${path}`, {
      method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", authorization: `Bearer ${h.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const inbox = async (h: { token: string }) => ((await j(await x(h, "/inbox"))).conversations as any[]).find((c) => c.conversationId === room.id);
    const claim = async (h: { token: string }) => { const r = await x(h, "/claim", { conversationId: room.id }); expect(r.status).toBe(200); return (await j(r)).claimId as string; };

    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { maxRounds: 1 } })).status).toBe(200);
    expect((await call("POST", `/api/conversations/${room.id}/messages`, { text: "@Dex go", clientMessageId: "m1" })).status).toBeLessThan(300);
    await srv!.idle();
    // Cody reads the owner's post, so only what Dex posts next is unseen for it.
    expect((await x(cody, "/ack", { conversationId: room.id, claimId: await claim(cody) })).status).toBe(200);
    expect((await x(dex, "/reply", { conversationId: room.id, text: "@Cody over to you", claimId: await claim(dex) })).status).toBe(200);
    await srv!.idle();

    // One agent-only turn with maxRounds 1: the run holds, so Dex's post wakes nobody.
    const held = await inbox(cody);
    expect(held.messages.map((m: any) => m.text)).toContain("@Cody over to you");
    // The hold line is posted in the room, but like every "system" line it is not in the inbox.
    const all = (await j(await call("GET", `/api/conversations/${room.id}/messages`))).messages as any[];
    expect(all.filter((m) => m.senderRole === "system" && m.text.startsWith(HELD_PREFIX))).toHaveLength(1);
    expect(held.messages.some((m: any) => m.senderRole === "system")).toBe(false);
    expect(held.wakes).toBe(false);
    // A person's next post resumes the room: it wakes Cody, with the held posts still unseen beside it.
    expect((await call("POST", `/api/conversations/${room.id}/messages`, { text: "carry on", clientMessageId: "m2" })).status).toBeLessThan(300);
    await srv!.idle();
    const resumed = await inbox(cody);
    expect(resumed.messages.map((m: any) => m.text)).toEqual(expect.arrayContaining(["@Cody over to you", "carry on"]));
    expect(resumed.wakes).toBe(true);
  });

  it("the flags are read with the policy: cleared, the same unseen held post wakes", async () => {
    const call = await boot(true);
    const hire = async (name: string) => {
      const h = await j(await call("POST", "/api/agents/external", { name }));
      expect((await call("PATCH", `/api/agents/${h.agent.id}`, { sharedRooms: true })).status).toBe(200);
      return h as { agent: { id: string }; token: string };
    };
    const cody = await hire("Cody"), dex = await hire("Dex");
    const room = await j(await call("POST", "/api/rooms", { title: "Build", agentIds: [cody.agent.id, dex.agent.id] }));
    const x = (h: { token: string }, path: string, body?: unknown) => fetch(`${srv!.externalUrl}${path}`, {
      method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", authorization: `Bearer ${h.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const inbox = async (h: { token: string }) => ((await j(await x(h, "/inbox"))).conversations as any[]).find((c) => c.conversationId === room.id);
    const claim = async (h: { token: string }) => { const r = await x(h, "/claim", { conversationId: room.id }); expect(r.status).toBe(200); return (await j(r)).claimId as string; };
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { maxRounds: 1 } })).status).toBe(200);
    expect((await call("POST", `/api/conversations/${room.id}/messages`, { text: "@Dex go", clientMessageId: "m1" })).status).toBeLessThan(300);
    await srv!.idle();
    expect((await x(cody, "/ack", { conversationId: room.id, claimId: await claim(cody) })).status).toBe(200);
    expect((await x(dex, "/reply", { conversationId: room.id, text: "@Cody over to you", claimId: await claim(dex) })).status).toBe(200);
    await srv!.idle();
    expect((await inbox(cody)).wakes).toBe(false);
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: {} })).status).toBe(200);
    expect((await inbox(cody)).wakes).toBe(true);
  });
});

describe("byo §9.5: recentWithNotices", () => {
  it("returns the last messages before a seq, oldest first, system lines included (recentBefore leaves them out)", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-rpol-"));
    const store = openSqliteStore(dir, { now: () => new Date("2026-12-30T12:00:00Z") }, "w"), delivery = openSqliteDelivery(dir, "w");
    try {
      const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
      const room = store.createRoom({ title: "Ops", agentIds: [ada.id] });
      if (room === "no-agent") throw new Error("no room");
      const add = (senderRole: "owner" | "agent" | "system", text: string) => store.append({ conversationId: room.id, senderId: senderRole === "agent" ? ada.id : senderRole, senderName: senderRole, senderRole, text });
      add("owner", "go"); add("agent", "a1"); add("system", "line"); add("agent", "a2");
      const all = delivery.recentWithNotices!(room.id, Number.MAX_SAFE_INTEGER, 10).filter((m) => ["go", "a1", "line", "a2"].includes(m.text));
      const plain = (ms: Array<{ senderRole: string; text: string }>) => ms.map(({ senderRole, text }) => ({ senderRole, text }));
      expect(plain(all)).toEqual([{ senderRole: "owner", text: "go" }, { senderRole: "agent", text: "a1" }, { senderRole: "system", text: "line" }, { senderRole: "agent", text: "a2" }]);
      const last2 = delivery.recentWithNotices!(room.id, Number.MAX_SAFE_INTEGER, 2);
      expect(plain(last2)).toEqual([{ senderRole: "system", text: "line" }, { senderRole: "agent", text: "a2" }]);
      // §9.5 assigner wake [automapal-orcie-be-4]: each row carries its seq and sender too.
      expect(last2[1]).toMatchObject({ senderId: ada.id, seq: expect.any(Number) });
      expect(last2[0]!.seq! < last2[1]!.seq!).toBe(true);
    } finally { delivery.close(); store.close?.(); }
  });
});

// byo-agents §9.5 part 2 test 4 [automapal-orcie-be-4]: reportsTo. A report_status from work in room A posts one system line in
// the set DM, not in A; null or absent stores it only; the target is checked on save (an agent's DM or a live room you can read).
describe("byo §9.5 test 4: reportsTo", () => {
  const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
    method, headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const lines = async (call: ReturnType<typeof as>, cid: string) => ((await j(await call("GET", `/api/conversations/${cid}/messages`))).messages as any[]);
  const reportFrom = async (call: ReturnType<typeof as>, room: string, text: string, n: number) => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "on it", tools: [{ name: "report_status", args: { text } }] }] });
    expect((await call("POST", `/api/conversations/${room}/messages`, { text: "@echo go", clientMessageId: `r${n}` })).status).toBeLessThan(300);
    await srv!.idle();
    await ctl("POST", "/api/test/clock", { advanceMs: 61_000 });
    return ((await j(await ctl("GET", "/api/test/turns"))).turns as any[]).at(-1).toolResults as Array<{ ok: boolean; out: string }>;
  };
  const reports = (ms: any[]) => ms.filter((m) => m.senderRole === "system" && /reports from/.test(m.text));

  it("posts in the set DM, not in the room; null or absent posts nothing; a bad target is refused on save", async () => {
    const call = await boot();
    const a = await j(await call("POST", "/api/rooms", { title: "Build", agentIds: ["echo"] }));
    const b = await j(await call("POST", "/api/rooms", { title: "Status", agentIds: ["echo"] }));

    // Absent: stored only, as before.
    expect((await reportFrom(call, a.id, "first pass", 1))[0]).toMatchObject({ ok: true, out: "saved" });
    expect(reports(await lines(call, a.id))).toEqual([]);
    expect(reports(await lines(call, "dm-echo"))).toEqual([]);

    // Set to the agent's DM: one system line there, none in A.
    expect((await call("PATCH", `/api/rooms/${a.id}`, { policy: { reportsTo: "dm-echo" } })).status).toBe(200);
    expect((await reportFrom(call, a.id, "tests green", 2))[0]!.ok).toBe(true);
    const dm = reports(await lines(call, "dm-echo"));
    expect(dm).toHaveLength(1);
    expect(dm[0].text).toBe("echo reports from Build: tests green");
    expect(dm[0]).toMatchObject({ noticeReason: "room.status_report", noticeParams: { name: "echo", room: "Build", noted: 1 } });
    expect(reports(await lines(call, a.id))).toEqual([]);

    // Another room works as well; a report from B (no policy) goes nowhere.
    expect((await call("PATCH", `/api/rooms/${a.id}`, { policy: { reportsTo: b.id } })).status).toBe(200);
    await reportFrom(call, a.id, "half done", 3);
    expect(reports(await lines(call, b.id)).map((m) => m.text)).toEqual(["echo reports from Build: half done"]);
    await reportFrom(call, b.id, "from b", 4);
    expect(reports(await lines(call, "dm-echo"))).toHaveLength(1);
    expect(reports(await lines(call, b.id))).toHaveLength(1);

    // Null: stored only again. The room itself as the target is the same as null.
    for (const reportsTo of [null, a.id]) {
      expect((await call("PATCH", `/api/rooms/${a.id}`, { policy: { reportsTo } })).status).toBe(200);
      await reportFrom(call, a.id, `quiet ${reportsTo}`, reportsTo ? 6 : 5);
    }
    expect(reports(await lines(call, a.id))).toEqual([]);
    expect(reports(await lines(call, b.id))).toHaveLength(1);

    // A target that does not exist, or an archived room, is refused with the code, and nothing changes.
    expect((await call("PATCH", `/api/rooms/${b.id}`, { archived: true })).status).toBe(200);
    for (const reportsTo of ["nope-123", b.id]) {
      const r = await call("PATCH", `/api/rooms/${a.id}`, { policy: { reportsTo } });
      expect(r.status, reportsTo).toBe(400);
      expect((await j(r)).code).toBe("bad_reports_to");
    }
    expect((await roomView(call, a.id)).policy).toEqual({ reportsTo: a.id });
  });

  it("a target archived after it was set: the report is stored and posted nowhere", async () => {
    const call = await boot();
    const a = await j(await call("POST", "/api/rooms", { title: "Build", agentIds: ["echo"] }));
    const b = await j(await call("POST", "/api/rooms", { title: "Status", agentIds: ["echo"] }));
    expect((await call("PATCH", `/api/rooms/${a.id}`, { policy: { reportsTo: b.id } })).status).toBe(200);
    expect((await call("PATCH", `/api/rooms/${b.id}`, { archived: true })).status).toBe(200);
    expect((await reportFrom(call, a.id, "late", 1))[0]).toMatchObject({ ok: true, out: "saved" });
    expect(reports(await lines(call, b.id))).toEqual([]);
    expect(reports(await lines(call, a.id))).toEqual([]);
  });
});

// byo-agents §9.5 part 2 test 6 [automapal-orcie-be-4]: the stall guard. An open claim with no progress for the room's
// stallMinutes (default 5) is marked stalled once: the card and GET /claims/:id say so, and one system line goes to reportsTo
// (or the room). A renewal alone is not progress; one that changes waiting is. The claim stays open; a step clears the mark.
describe("byo §9.5 test 6: the stall guard", () => {
  it("marks a claim with no progress once, posts one line to reportsTo or the room, and a step clears it", async () => {
    const call = await boot(true);
    const h = await j(await call("POST", "/api/agents/external", { name: "Cody" })) as { agent: { id: string; dmId: string }; token: string };
    expect((await call("PATCH", `/api/agents/${h.agent.id}`, { sharedRooms: true })).status).toBe(200);
    const build = await j(await call("POST", "/api/rooms", { title: "Build", agentIds: [h.agent.id] }));
    const fast = await j(await call("POST", "/api/rooms", { title: "Fast", agentIds: [h.agent.id] }));
    expect((await call("PATCH", `/api/rooms/${build.id}`, { policy: { reportsTo: h.agent.dmId } })).status).toBe(200);
    expect((await call("PATCH", `/api/rooms/${fast.id}`, { policy: { stallMinutes: 2 } })).status).toBe(200);
    const x = (path: string, body?: unknown) => fetch(`${srv!.externalUrl}${path}`, {
      method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", authorization: `Bearer ${h.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const ctl = (body: unknown) => fetch(`${srv!.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify(body) });
    const typing: any[] = [];
    srv!.store.onEvent((_id, json) => { const e = JSON.parse(json); if (e.type === "typing") typing.push(e); });
    const card = (cid: string) => typing.filter((e) => e.conversationId === cid).at(-1);
    const stalls = async (cid: string) => ((await j(await call("GET", `/api/conversations/${cid}/messages`))).messages as any[])
      .filter((m) => m.senderRole === "system" && m.noticeReason === "claim.stalled");
    const claim = async (cid: string, n: number) => {
      expect((await call("POST", `/api/conversations/${cid}/messages`, { text: "@Cody build it", clientMessageId: `s${n}` })).status).toBeLessThan(300);
      await srv!.idle();
      const r = await x("/claim", { conversationId: cid });
      expect(r.status).toBe(200);
      return (await j(r)).claimId as string;
    };
    const b = await claim(build.id, 1), f = await claim(fast.id, 2);
    const renew = async (cid: string, claimId: string, waiting?: string) =>
      expect((await x("/working", { conversationId: cid, on: true, claimId, ...(waiting ? { waiting } : {}) })).status).toBe(200);
    const view = async (claimId: string) => j(await x(`/claims/${claimId}`));
    const minute = async (fWaiting?: string) => { await ctl({ advanceMs: 60_000 }); await renew(build.id, b); await renew(fast.id, f, fWaiting); };

    await minute("session"); // t1: F changes waiting, which is progress; B renews only
    expect(card(fast.id)).toMatchObject({ claimId: f, waiting: "session", progressAt: expect.any(String) });
    await minute("session"); // t2: the same waiting again changes nothing
    expect(await stalls(fast.id)).toEqual([]);
    await minute("session"); // t3: two minutes since F's last progress
    const fLines = await stalls(fast.id);
    expect(fLines).toHaveLength(1);
    expect(fLines[0]).toMatchObject({ text: "Cody has made no progress for 2 min in Fast", noticeParams: { name: "Cody", minutes: 2, room: "Fast" } });
    expect(await view(f)).toMatchObject({ claimId: f, state: "waiting_session", stalled: true });
    expect(card(fast.id)).toMatchObject({ claimId: f, stalled: true });
    await minute("session"); // t4: B is at four minutes of the default five
    expect(await view(b)).not.toHaveProperty("stalled");
    expect(card(build.id)).not.toHaveProperty("stalled");
    expect(await stalls(h.agent.dmId)).toEqual([]);
    await minute("session"); // t5: B stalls; its line goes to reportsTo, not to Build
    const bLines = await stalls(h.agent.dmId);
    expect(bLines).toHaveLength(1);
    expect(bLines[0]).toMatchObject({ text: "Cody has made no progress for 5 min in Build", noticeParams: { name: "Cody", minutes: 5, room: "Build" } });
    expect(await stalls(build.id)).toEqual([]);
    expect(await view(b)).toMatchObject({ claimId: b, state: "open", stalled: true });
    expect(card(build.id)).toMatchObject({ claimId: b, on: true, stalled: true });

    // Two more minutes: still one line each, and renewals keep the mark on the card. The claims stay open.
    await minute("session"); await minute("session");
    expect(await stalls(h.agent.dmId)).toHaveLength(1);
    expect(await stalls(fast.id)).toHaveLength(1);
    expect(card(build.id)).toMatchObject({ stalled: true });
    expect(card(fast.id)).toMatchObject({ stalled: true });

    // A step on B clears its mark; F stays stalled.
    expect((await x("/progress", { conversationId: build.id, claimId: b, step: "reading", status: "running" })).status).toBe(200);
    expect(await view(b)).not.toHaveProperty("stalled");
    expect(card(build.id)).toMatchObject({ claimId: b, step: "reading" });
    expect(card(build.id)).not.toHaveProperty("stalled");
    expect(await view(f)).toMatchObject({ stalled: true });
    // And B's fresh progress counts from the step: one minute later it is not stalled again.
    await minute("session");
    expect(await view(b)).not.toHaveProperty("stalled");
    expect(await stalls(h.agent.dmId)).toHaveLength(1);
  });

  it("a paused agent's open claim is not marked stalled: it was stopped, not stuck", async () => {
    const call = await boot(true);
    const h = await j(await call("POST", "/api/agents/external", { name: "Cody" })) as { agent: { id: string; dmId: string }; token: string };
    expect((await call("PATCH", `/api/agents/${h.agent.id}`, { sharedRooms: true })).status).toBe(200);
    const room = await j(await call("POST", "/api/rooms", { title: "Build", agentIds: [h.agent.id] }));
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { stallMinutes: 2 } })).status).toBe(200);
    const x = (path: string, body?: unknown) => fetch(`${srv!.externalUrl}${path}`, {
      method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", authorization: `Bearer ${h.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const ctl = (body: unknown) => fetch(`${srv!.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify(body) });
    const stalls = async () => ((await j(await call("GET", `/api/conversations/${room.id}/messages`))).messages as any[])
      .filter((m) => m.senderRole === "system" && m.noticeReason === "claim.stalled");
    expect((await call("POST", `/api/conversations/${room.id}/messages`, { text: "@Cody build it", clientMessageId: "p1" })).status).toBeLessThan(300);
    await srv!.idle();
    const id = (await j(await x("/claim", { conversationId: room.id }))).claimId as string;
    expect((await call("POST", `/api/agents/${h.agent.id}/pause`, {})).status).toBe(200);
    // Three minutes, past stallMinutes 2 and inside the claim's ttl: the claim is still open, and the sweep (run by each clock move) skips it.
    for (let i = 0; i < 3; i++) expect((await ctl({ advanceMs: 60_000 })).status).toBe(200);
    expect(await stalls()).toEqual([]);
    expect(await j(await x(`/claims/${id}`))).toMatchObject({ claimId: id, state: "open" });
    expect(await j(await x(`/claims/${id}`))).not.toHaveProperty("stalled");
  });
});

// byo-agents §9.5 part 2 test 7 [automapal-orcie-be-4]: the assigner wake. A worker's reply on a claim another agent started wakes
// that agent without naming it, even where the room's assign leaves the worker out. The wake counts toward maxRounds. With
// maxRounds null, EXTERNAL_LIMITS.assignerWakes (10) such wakes in a row are allowed: the next is wakes:false, one system line says
// so, and a person's post starts the count again. Work a person assigned wakes no agent this way.
describe("byo §9.5 test 7: the assigner wake", () => {
  const setup = async () => {
    const call = await boot(true);
    const ownerId = (await j(await call("GET", "/api/session"))).personId as string;
    const hire = async (name: string) => {
      const h = await j(await call("POST", "/api/agents/external", { name }));
      expect((await call("PATCH", `/api/agents/${h.agent.id}`, { sharedRooms: true })).status).toBe(200);
      return h as { agent: { id: string }; token: string };
    };
    const ada = await hire("Ada"), will = await hire("Will");
    const room = await j(await call("POST", "/api/rooms", { title: "Build", agentIds: [ada.agent.id, will.agent.id] }));
    const x = (h: { token: string }, path: string, body?: unknown) => fetch(`${srv!.externalUrl}${path}`, {
      method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", authorization: `Bearer ${h.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const inbox = async (h: { token: string }) => ((await j(await x(h, "/inbox"))).conversations as any[]).find((c) => c.conversationId === room.id);
    const claim = async (h: { token: string }) => { const r = await x(h, "/claim", { conversationId: room.id }); expect(r.status).toBe(200); return (await j(r)).claimId as string; };
    const reply = async (h: { token: string }, text: string) => {
      expect((await x(h, "/reply", { conversationId: room.id, text, claimId: await claim(h) })).status).toBe(200);
      await srv!.idle();
    };
    let n = 0;
    const post = async (text: string) => {
      expect((await call("POST", `/api/conversations/${room.id}/messages`, { text, clientMessageId: `t7-${++n}` })).status).toBeLessThan(300);
      await srv!.idle();
    };
    const capLines = async () => ((await j(await call("GET", `/api/conversations/${room.id}/messages`))).messages as any[])
      .filter((m) => m.senderRole === "system" && m.noticeReason === "room.assigner_wakes_capped");
    // Only the owner and Ada may start work: Will's posts wake nobody under the ordinary rules.
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { assign: { people: [ownerId], agents: [ada.agent.id] } } })).status).toBe(200);
    return { call, room, ada, will, inbox, reply, post, capLines };
  };

  it("a worker's un-named reply on the assigner's claim wakes it, past assign; a reply that names it follows the usual rules", async () => {
    const { ada, will, inbox, reply, post, capLines } = await setup();
    await post("@Ada plan the build");
    await reply(ada, "@Will build the parser");
    await reply(will, "parser done");
    const woke = await inbox(ada);
    expect(woke.messages.map((m: any) => m.text)).toEqual(["parser done"]);
    expect(woke.wakes).toBe(true);
    // Naming the assigner: the ordinary rules, and assign leaves Will out.
    await reply(ada, "@Will now the lexer");
    await reply(will, "@Ada lexer done");
    expect((await inbox(ada)).wakes).toBe(false);
    expect(await capLines()).toEqual([]);
  });

  it("the wake counts toward maxRounds: with maxRounds 2 the worker's reply is held and does not wake the assigner", async () => {
    const { call, room, ada, will, inbox, reply, post } = await setup();
    const policy = (await j(await call("GET", "/api/conversations"))).conversations.find((c: any) => c.id === room.id).policy;
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { ...policy, maxRounds: 2 } })).status).toBe(200);
    await post("@Ada plan the build");
    await reply(ada, "@Will build the parser");
    await reply(will, "parser done");
    const held = await inbox(ada);
    expect(held.messages.map((m: any) => m.text)).toEqual(["parser done"]);
    expect(held.wakes).toBe(false);
    const all = (await j(await call("GET", `/api/conversations/${room.id}/messages`))).messages as any[];
    // No hold line: the router posts it only for a post that would start a turn, and under assign Will's starts none there.
    expect(all.filter((m) => m.senderRole === "system" && m.text.startsWith(HELD_PREFIX))).toEqual([]);
    expect(all.some((m) => m.noticeReason === "room.assigner_wakes_capped")).toBe(false);
    // With maxRounds 3 the same reply is round 2 of 3, and it wakes Ada.
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { ...policy, maxRounds: 3 } })).status).toBe(200);
    expect((await inbox(ada)).wakes).toBe(true);
  });

  it(`with maxRounds null, ${EXTERNAL_LIMITS.assignerWakes} wakes in a row: the next is wakes:false with one line; a person's post resets it`, async () => {
    expect(EXTERNAL_LIMITS.assignerWakes).toBe(10);
    const { ada, will, inbox, reply, post, capLines } = await setup();
    await post("@Ada plan the build");
    for (let i = 1; i <= 10; i++) {
      await reply(ada, `@Will step ${i}`);
      await reply(will, `step ${i} done`);
      expect((await inbox(ada)).wakes, `reply ${i}`).toBe(true);
    }
    expect(await capLines()).toEqual([]);
    await reply(ada, "@Will step 11");
    await reply(will, "step 11 done");
    expect((await inbox(ada)).wakes).toBe(false);
    const lines = await capLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ text: assignerCappedText(10), noticeParams: { count: 10 } });
    // Still capped, and still one line.
    await reply(ada, "@Will step 12");
    await reply(will, "step 12 done");
    expect((await inbox(ada)).wakes).toBe(false);
    expect(await capLines()).toHaveLength(1);
    // A person posts: the count starts again.
    await post("@Ada keep going");
    await reply(ada, "@Will step 13");
    await reply(will, "step 13 done");
    expect((await inbox(ada)).wakes).toBe(true);
    expect(await capLines()).toHaveLength(1);
  });

  it("with maxRounds set, the assigner wake is never capped: maxRounds alone bounds the run", async () => {
    const { call, room, ada, will, inbox, reply, post, capLines } = await setup();
    const policy = (await j(await call("GET", "/api/conversations"))).conversations.find((c: any) => c.id === room.id).policy;
    // 11 rounds are 22 agent posts in a row: under maxRounds 30 none is held, so only the assigner cap could stop the 11th.
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { ...policy, maxRounds: 30 } })).status).toBe(200);
    await post("@Ada plan the build");
    for (let i = 1; i <= EXTERNAL_LIMITS.assignerWakes + 1; i++) {
      await reply(ada, `@Will step ${i}`);
      await reply(will, `step ${i} done`);
      expect((await inbox(ada)).wakes, `reply ${i}`).toBe(true);
    }
    expect(await capLines()).toEqual([]);
  });

  it("an agent's post that assign does not allow is not the assigner: under assign owners, the worker's reply does not wake it", async () => {
    const { call, room, ada, will, inbox, reply, post, capLines } = await setup();
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { assign: "owners" } })).status).toBe(200);
    await post("@Ada plan the build");
    // Ada names Will, but under owners an agent's post starts no work: the owner's post is what Will's claim started from.
    await reply(ada, "@Will build the parser");
    await reply(will, "parser done");
    const quiet = await inbox(ada);
    expect(quiet.messages.map((m: any) => m.text)).toEqual(["parser done"]);
    expect(quiet.wakes).toBe(false);
    expect(await capLines()).toEqual([]);
  });

  it("a held agent post is not the assigner: the claim started from the person's post, so the reply does not wake the agent", async () => {
    const { call, room, ada, will, inbox, reply, post } = await setup();
    const policy = (await j(await call("GET", "/api/conversations"))).conversations.find((c: any) => c.id === room.id).policy;
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { ...policy, maxRounds: 1 } })).status).toBe(200);
    await post("@Ada plan the build");
    // Round 1 of 1: Ada's post is held, so Will's claim skips it and takes the owner's post as its start.
    await reply(ada, "@Will build the parser");
    await reply(will, "parser done");
    // Lift the hold: Will's reply is no longer held, and with no assigner on the claim, assign leaves Will out.
    expect((await call("PATCH", `/api/rooms/${room.id}`, { policy: { ...policy, maxRounds: 10 } })).status).toBe(200);
    const quiet = await inbox(ada);
    expect(quiet.messages.map((m: any) => m.text)).toEqual(["parser done"]);
    expect(quiet.wakes).toBe(false);
  });

  it("work a person assigned wakes no agent: the worker's reply follows the usual rules", async () => {
    const { ada, will, inbox, reply, post, capLines } = await setup();
    // Ada reads everything first, so only Will's reply is unseen for it.
    await post("@Will build the parser");
    await reply(ada, "NO_REPLY");
    await reply(will, "parser done");
    const quiet = await inbox(ada);
    expect(quiet.messages.map((m: any) => m.text)).toEqual(["parser done"]);
    expect(quiet.wakes).toBe(false);
    expect(await capLines()).toEqual([]);
  });
});
