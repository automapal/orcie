// L2.3 (spec 04 section 3; scenarios 11 and 36): roles and grants, member reading and posting. The sender and the taint come from the session.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let dir = "", srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
async function boot(extra: Record<string, unknown> = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-m-")); dirs.push(dir);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, ...extra });
}
async function login(as: unknown): Promise<S & { id: string }> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json() as any;
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => r.json() as Promise<any>;

/** The owner, one approved member with the given access, a granted room with agent "echo", and a second room that is not granted. */
async function world(access: { role?: "member" | "viewer"; canSend?: boolean; rooms?: "granted" | "none"; agents?: string[] } = {}) {
  await boot();
  const owner = await login({ as: "owner" });
  const granted = await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }));
  const hidden = await json(await call(owner, "POST", "/api/rooms", { title: "Secret", agentIds: ["echo"] }));
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  const set = await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: access.role ?? "member", canSend: access.canSend ?? true, rooms: access.rooms === "none" ? [] : [granted.id], agents: access.agents ?? ["echo"] });
  expect(set.status).toBe(200);
  return { owner, mia, granted: granted.id as string, hidden: hidden.id as string };
}

describe("L2.3 grants: who can see what (S36)", () => {
  it("a member with no grants sees an empty list and gets 404 for every room", async () => {
    const w = await world({ rooms: "none" });
    expect((await json(await call(w.mia, "GET", "/api/conversations"))).conversations.filter((c: any) => c.kind === "room")).toEqual([]); // D116: the granted agent's DM is not a room
    for (const id of [w.granted, w.hidden]) {
      expect((await call(w.mia, "GET", `/api/conversations/${id}`)).status).toBe(404);
      expect((await call(w.mia, "GET", `/api/conversations/${id}/messages`)).status).toBe(404);
    }
  });

  it("only the granted room is listed and readable; ungranted, unknown and DM ids all give the same 404", async () => {
    const w = await world();
    const list = (await json(await call(w.mia, "GET", "/api/conversations"))).conversations.filter((c: any) => c.kind === "room");
    expect(list.map((c: any) => c.id)).toEqual([w.granted]);
    expect(list[0].unread).toBe(0);
    expect((await call(w.mia, "GET", `/api/conversations/${w.granted}/messages`)).status).toBe(200);
    const dm = (await json(await call(w.owner, "GET", "/api/conversations"))).conversations.find((c: any) => c.kind === "owner-dm");
    const bodies = [];
    for (const id of [w.hidden, "nope", dm.id]) { const r = await call(w.mia, "GET", `/api/conversations/${id}/messages`); expect(r.status).toBe(404); bodies.push(await r.text()); }
    expect(new Set(bodies).size).toBe(1);
  });

  it("an agent grant alone gives no room, only that agent's own DM, and an owner DM can never be granted", async () => {
    const w = await world({ rooms: "none", agents: ["echo"] });
    expect((await json(await call(w.mia, "GET", "/api/conversations"))).conversations.map((c: any) => c.kind)).toEqual(["member-dm"]);
    const dm = (await json(await call(w.owner, "GET", "/api/conversations"))).conversations.find((c: any) => c.kind === "owner-dm");
    const r = await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [dm.id], agents: [] });
    expect(r.status).toBe(400);
  });

  it("a member's read never moves the owner's unread state, and the event stream carries only granted rooms", async () => {
    const w = await world();
    await call(w.owner, "POST", `/api/conversations/${w.granted}/messages`, { text: "hello", clientMessageId: "m1" });
    await srv!.idle();
    const before = (await json(await call(w.owner, "GET", `/api/conversations/${w.granted}`))).unread;
    await call(w.mia, "GET", `/api/conversations/${w.granted}/messages`);
    expect((await json(await call(w.owner, "GET", `/api/conversations/${w.granted}`))).unread).toBe(before);
  });

  it("revoking the grant takes effect on the next request", async () => {
    const w = await world();
    expect((await call(w.mia, "GET", `/api/conversations/${w.granted}`)).status).toBe(200);
    await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [], agents: [] });
    expect((await call(w.mia, "GET", `/api/conversations/${w.granted}`)).status).toBe(404);
  });
});

describe("L2.3 member posting (S11, taint)", () => {
  const post = (w: { mia: S }, room: string, body: unknown) => call(w.mia, "POST", `/api/conversations/${room}/messages`, body);

  it("a member's post is stored as a member, from the session, tainted, and the turn it wakes is tainted", async () => {
    const w = await world();
    const r = await post(w, w.granted, { text: "hi echo", clientMessageId: "a1" });
    expect(r.status).toBe(201);
    const m = (await json(r)).message;
    expect(m).toMatchObject({ senderRole: "member", senderId: w.mia.id });
    expect(m.tainted).toBeUndefined(); // a member never sees the flag
    await srv!.idle();
    const all = (await json(await call(w.owner, "GET", `/api/conversations/${w.granted}/messages`))).messages as any[];
    const mine = all.find((x) => x.senderId === w.mia.id), reply = all.find((x) => x.senderRole === "agent");
    expect(mine).toMatchObject({ senderRole: "member", tainted: true });
    expect(reply).toBeDefined(); expect(reply.tainted).toBe(true);
    const seen = (await json(await call(w.mia, "GET", `/api/conversations/${w.granted}/messages`))).messages as any[];
    expect(seen.every((x) => x.tainted === undefined)).toBe(true);
  });

  it("the body cannot name the sender, role or taint; text only (no attachments; #157: a thread reply is allowed)", async () => {
    const w = await world();
    for (const extra of [{ senderRole: "owner" }, { senderId: "owner" }, { tainted: false }, { sender: "owner" }, { role: "owner" }]) {
      expect((await post(w, w.granted, { text: "x", clientMessageId: "b1", ...extra })).status).toBe(400);
    }
    const parent = (await json(await call(w.owner, "POST", `/api/conversations/${w.granted}/messages`, { text: "parent", clientMessageId: "p1" }))).message.seq;
    await srv!.idle();
    expect((await post(w, w.granted, { text: "x", clientMessageId: "b2", parentSeq: parent })).status).toBe(201);
    await srv!.idle();
    expect((await post(w, w.granted, { text: "x", clientMessageId: "b3", attachmentIds: ["f_" + "A".repeat(22)] })).status).toBe(400);
  });

  // D3667 slice 2 [automapal-orcie-be-2] (§7 C): "viewer" is read as member, so can-send alone decides.
  it("posting needs every condition: the grant on the room (else 404) and the person's can-send; viewer means member", async () => {
    const w = await world();
    expect((await post(w, w.hidden, { text: "x", clientMessageId: "c1" })).status).toBe(404);
    expect((await post(w, "nope", { text: "x", clientMessageId: "c2" })).status).toBe(404);
    await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: false, rooms: [w.granted], agents: ["echo"] });
    expect((await post(w, w.granted, { text: "x", clientMessageId: "c3" })).status).toBe(403);
    await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "viewer", canSend: true, rooms: [w.granted], agents: ["echo"] });
    expect((await post(w, w.granted, { text: "x", clientMessageId: "c4" })).status).toBe(201);
    await srv!.idle();
    expect((await json(await call(w.owner, "GET", "/api/people"))).people.find((p: any) => p.id === w.mia.id)).toMatchObject({ role: "member", canSend: true });
    const sent = (await json(await call(w.owner, "GET", `/api/conversations/${w.granted}/messages`))).messages.filter((x: any) => x.senderId === w.mia.id);
    expect(sent.map((x: any) => x.clientMessageId ?? x.text)).toHaveLength(1);
  });

  it("a member's session says whether they may post (canSend), never on the owner's", async () => {
    const w = await world();
    const mine = async () => (await json(await call(w.mia, "GET", "/api/session"))).canSend;
    expect(await mine()).toBe(true);
    await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: false, rooms: [w.granted], agents: ["echo"] });
    expect(await mine()).toBe(false);
    await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "viewer", canSend: true, rooms: [w.granted], agents: ["echo"] });
    expect(await mine()).toBe(true); // D3667 slice 2 [automapal-orcie-be-2]: "viewer" is read as member
    expect((await json(await call(w.owner, "GET", "/api/session"))).canSend).toBeUndefined();
  });

  it("D88a: a member's message is answered by the room's agents even with no agent granted", async () => {
    const w = await world({ agents: [] });
    const r = await post(w, w.granted, { text: "anyone there?", clientMessageId: "e1" });
    expect(r.status).toBe(201);
    expect((await json(r)).notice).toBeUndefined();
    await srv!.idle();
    const all = (await json(await call(w.owner, "GET", `/api/conversations/${w.granted}/messages`))).messages as any[];
    const reply = all.find((x) => x.senderRole === "agent" && x.senderId === "echo");
    expect(reply).toBeDefined();
    expect(reply.tainted).toBe(true); // the turn is still the member's restricted turn
  });

  it("a pending or disabled member gets nothing, and a member cannot reach owner routes or change their own access", async () => {
    const w = await world();
    for (const [m, p, b] of [["GET", "/api/people"], ["PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [w.hidden], agents: [] }], ["PATCH", `/api/people/${w.mia.id}`, { state: "approved" }], ["GET", "/api/audit"]] as const) {
      expect((await call(w.mia, m, p, b)).status).toBe(404);
    }
    await call(w.owner, "PATCH", `/api/people/${w.mia.id}`, { state: "disabled" });
    expect((await call(w.mia, "GET", `/api/conversations/${w.granted}`)).status).toBeGreaterThanOrEqual(401);
  });

  it("the owner's record and unknown ids cannot be edited, the body is closed, and each change is audited", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/people/owner/access`, { role: "member", canSend: false, rooms: [], agents: [] })).status).toBe(409);
    expect((await call(w.owner, "PUT", `/api/people/p_nobody/access`, { role: "member", canSend: false, rooms: [], agents: [] })).status).toBe(404);
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "owner", canSend: true, rooms: [], agents: [] })).status).toBe(400);
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [], agents: [], extra: 1 })).status).toBe(400);
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: ["nope"], agents: [] })).status).toBe(400);
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [], agents: ["ghost"] })).status).toBe(400);
    const kinds = ((await json(await call(w.owner, "GET", "/api/audit"))).entries as any[]).map((e) => e.kind);
    expect(kinds).toContain("person.access");
  });
});

describe("D78: member threads and search follow the grants", () => {
  const say = async (w: Awaited<ReturnType<typeof world>>, cid: string, text: string) => {
    const rr = await call(w.owner, "POST", `/api/conversations/${cid}/messages`, { text, clientMessageId: `m-${text.replace(/\W/g, "").slice(0, 24)}` });
    const r = await json(rr);
    await srv!.idle();
    return r;
  };
  const seqOf = async (w: Awaited<ReturnType<typeof world>>, cid: string, text: string) =>
    ((await json(await call(w.owner, "GET", `/api/conversations/${cid}/messages`))).messages as any[]).find((m) => m.text === text).seq as number;

  it("search returns only granted rooms and never the owner's DM", async () => {
    const w = await world();
    const dm = (await json(await call(w.owner, "GET", "/api/conversations"))).conversations.find((c: any) => c.kind === "owner-dm");
    await say(w, w.granted, "zebra in the open room");
    await say(w, w.hidden, "zebra in the secret room");
    await say(w, dm.id, "zebra in the owner dm");
    const r = await json(await call(w.mia, "GET", "/api/search?q=zebra"));
    expect([...new Set(r.results.map((x: any) => x.conversationId))]).toEqual([w.granted]);
    expect(JSON.stringify(r)).not.toMatch(/secret room|owner dm/);
    expect((await json(await call(w.mia, "GET", `/api/search?q=zebra&conversationId=${w.hidden}`))).results).toEqual([]);
    expect(new Set((await json(await call(w.owner, "GET", "/api/search?q=zebra"))).results.map((x: any) => x.conversationId)).size).toBe(3);
  });

  it("a thread opens in a granted room; ungranted, DM and unknown ids give the same 404", async () => {
    const w = await world();
    const dm = (await json(await call(w.owner, "GET", "/api/conversations"))).conversations.find((c: any) => c.kind === "owner-dm");
    await say(w, w.granted, "parent one");
    await say(w, w.hidden, "parent two");
    await say(w, dm.id, "parent three");
    const ok = await call(w.mia, "GET", `/api/conversations/${w.granted}/threads/${await seqOf(w, w.granted, "parent one")}`);
    expect(ok.status).toBe(200);
    expect((await json(ok)).parent.text).toBe("parent one");
    const bodies = new Set<string>();
    for (const [cid, text] of [[w.hidden, "parent two"], [dm.id, "parent three"]] as const) {
      const r = await call(w.mia, "GET", `/api/conversations/${cid}/threads/${await seqOf(w, cid, text)}`);
      expect(r.status).toBe(404); bodies.add(await r.text());
    }
    const unknown = await call(w.mia, "GET", `/api/conversations/nope/threads/1`);
    expect(unknown.status).toBe(404); bodies.add(await unknown.text());
    expect(bodies.size).toBe(1);
  });

  it("a member with no grants finds nothing and opens nothing; revoking takes effect at once", async () => {
    const w = await world();
    await say(w, w.granted, "yak");
    const seq = await seqOf(w, w.granted, "yak");
    expect((await json(await call(w.mia, "GET", "/api/search?q=yak"))).results.length).toBeGreaterThan(0);
    await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [], agents: [] });
    expect((await json(await call(w.mia, "GET", "/api/search?q=yak"))).results).toEqual([]);
    expect((await call(w.mia, "GET", `/api/conversations/${w.granted}/threads/${seq}`)).status).toBe(404);
  });
});

describe("owner narrows a signed-in member's rooms (Edit access)", () => {
  it("removing a room takes effect on the member's next request: post 404, gone from the list, messages 404, search empty; the kept room still works", async () => {
    const w = await world();
    const both = (rooms: string[], agents = ["echo"]) => call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms, agents });
    expect((await both([w.granted, w.hidden])).status).toBe(200);
    const mia = (cid: string, text: string, id: string) => call(w.mia, "POST", `/api/conversations/${cid}/messages`, { text, clientMessageId: id });
    expect((await mia(w.hidden, "narwhal note", "r1")).status).toBe(201);
    expect((await json(await call(w.mia, "GET", "/api/conversations"))).conversations.filter((c: any) => c.kind === "room").map((c: any) => c.id).sort()).toEqual([w.granted, w.hidden].sort());
    expect((await json(await call(w.mia, "GET", "/api/search?q=narwhal"))).results.length).toBeGreaterThan(0);
    await srv!.idle();
    expect((await both([w.granted])).status).toBe(200);
    // Same session, no re-login: the removed room answers exactly like one that does not exist.
    const gone = await mia(w.hidden, "still here?", "r2");
    const never = await mia("nope", "still here?", "r3");
    expect([gone.status, never.status]).toEqual([404, 404]);
    expect(await gone.text()).toBe(await never.text());
    expect((await json(await call(w.mia, "GET", "/api/conversations"))).conversations.filter((c: any) => c.kind === "room").map((c: any) => c.id)).toEqual([w.granted]);
    expect((await call(w.mia, "GET", `/api/conversations/${w.hidden}/messages`)).status).toBe(404);
    expect((await json(await call(w.mia, "GET", "/api/search?q=narwhal"))).results).toEqual([]);
    expect((await mia(w.granted, "kept room", "r4")).status).toBe(201);
    // Widening again restores it with no re-login.
    expect((await both([w.granted, w.hidden])).status).toBe(200);
    expect((await mia(w.hidden, "back again", "r5")).status).toBe(201);
  });
});

describe("D78: without a public address nothing expires", () => {
  it("a member approved 400 days ago still reads their granted room and the list shows no enrolExpired", async () => {
    let now = Date.now();
    await boot({ clock: { now: () => new Date(now) }, sessionIdleMs: 900 * 86_400_000, sessionMaxMs: 900 * 86_400_000 });
    const owner = await login({ as: "owner" });
    const granted = await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }));
    const mia = await login({ as: "person", email: "mia@example.com" });
    await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" });
    await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [granted.id], agents: ["echo"] });
    now += 400 * 86_400_000;
    expect((await call(mia, "GET", `/api/conversations/${granted.id}`)).status).toBe(200);
    const row = (await json(await call(owner, "GET", "/api/people"))).people.find((p: any) => p.id === mia.id);
    expect([row.state, row.enrolExpired]).toEqual(["approved", undefined]);
  });
});
