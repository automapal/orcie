// #1669 [automapal-orcie-be]: the §9 tests of docs/design/d1669-personal-todos.md. Slice 1 landed them as `it.fails`; slice 2
// (the checks, idempotency, actions, withdrawal, expiry sweep and the result message) turns every one into `it`.
// Driven through the external listener (/x/v1/todos), which has the same checks as the agent tools (slice 3). On-behalf-of (A) for an
// external agent is the sender of the latest human message in its open claim; with no open claim, A is the person who registered the
// agent (its owner). Check 2 always runs on A, so not claiming cannot skip it (the lead's decision on #1677).
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TODO_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteTodos } from "../../src/adapters/sqlite-todos.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const DAY = 86_400_000;

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string; id: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const json = async (r: Response) => r.json() as Promise<any>;
const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { authorization: `Bearer ${token()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const sessionOf = async (cookie: string) => json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
async function login(as: unknown): Promise<S> {
  const r = await ctl("POST", "/api/test/login", as);
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await sessionOf(cookie);
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const x = (tok: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${srv!.externalUrl}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tok}`, ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
let n = 0;
const say = async (s: S, conv: string, text: string) => {
  expect((await call(s, "POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `m${++n}` })).status).toBeLessThan(300);
  await srv!.idle();
};

async function owner2fa(): Promise<S> {
  const o = await login({ as: "owner" });
  const e = await json(await call(o, "POST", "/api/2fa/enroll", {}));
  const r = await call(o, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) });
  expect([200, 204]).toContain(r.status);
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0] || o.cookie;
  return { cookie, csrf: (await sessionOf(cookie)).csrfToken, id: o.id };
}

/**
 * The owner; room "Plans" and room "Other", both with echo and the external agent "far"; and people:
 * mia (member, may send, Plans), vic (viewer, Plans), ola (member, Other only), pen (pending), rex (approved for Plans, then removed).
 */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1669-"));
  // Sessions outlive the expiry tests' clock advance (maxAgeDays plus a day), so a 401 cannot stand in for the 409.
  const life = (TODO_LIMITS.maxAgeDays + 30) * DAY;
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, external: { host: "127.0.0.1", port: 0 }, sessionIdleMs: life, sessionMaxMs: life });
  const owner = await owner2fa();
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Plans", agentIds: ["echo"] }))).id as string;
  const other = (await json(await call(owner, "POST", "/api/rooms", { title: "Other", agentIds: ["echo"] }))).id as string;
  const hired = await json(await call(owner, "POST", "/api/agents/external", { name: "far" }));
  const ext = hired.agent.id as string, tok = hired.token as string;
  for (const r of [room, other]) expect((await call(owner, "POST", `/api/rooms/${r}/members`, { agentId: ext })).status).toBe(200);
  const person = async (email: string, access?: { role: "member" | "viewer"; canSend: boolean; rooms: string[] }) => {
    const p = await login({ as: "person", email });
    if (access) {
      expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
      expect((await call(owner, "PUT", `/api/people/${p.id}/access`, { ...access, agents: ["echo"] })).status).toBe(200);
    }
    return p;
  };
  const mia = await person("mia@example.test", { role: "member", canSend: true, rooms: [room] });
  const vic = await person("vic@example.test", { role: "viewer", canSend: false, rooms: [room] });
  const ola = await person("ola@example.test", { role: "member", canSend: true, rooms: [other] });
  const pen = await person("pen@example.test");
  const rex = await person("rex@example.test", { role: "member", canSend: true, rooms: [room] });
  expect((await call(owner, "PATCH", `/api/people/${rex.id}`, { state: "disabled" })).status).toBe(200);
  return { owner, room, other, ext, tok, mia, vic, ola, pen, rex };
}
type W = Awaited<ReturnType<typeof world>>;

/** A person's turn: they post in the room, and the external agent claims it (so the person is A). Returns the claim id. */
async function turnOf(w: W, s: S, text: string, conv = w.room): Promise<string> {
  await say(s, conv, text);
  const c = await json(await x(w.tok, "POST", "/claim", { conversationId: conv }));
  expect(c.claimId).toEqual(expect.any(String));
  return c.claimId as string;
}
const assign = (w: W, body: object, headers?: Record<string, string>) => x(w.tok, "POST", "/todos", { conversationId: w.room, ...body }, headers);
const queue = async (s: S) => (await json(await call(s, "GET", "/api/todos"))).todos as any[];
const audit = async (w: W, kind: string) => (await json(await call(w.owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ agentId?: string; detail: string }>;
const roomMsgs = async (w: W, conv = w.room) => (await json(await call(w.owner, "GET", `/api/conversations/${conv}/messages`))).messages as any[];
const resultMsgs = async (w: W, id: string) => (await roomMsgs(w)).filter((m) => m.senderRole === "system" && String(m.text).startsWith(`To-do ${id} `));
const check = async (w: W, id: string) => (await json(await x(w.tok, "GET", `/todos/${id}`))).todo;
const day = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
/** Expect a refusal with its code, and nothing stored. */
async function refused(w: W, r: Response, status: number, code: string) {
  expect(r.status).toBe(status);
  expect((await json(r)).code).toBe(code);
  expect(await audit(w, "todo.open")).toEqual([]);
  for (const p of [w.mia, w.vic, w.ola]) expect(await queue(p)).toEqual([]);
}
/** Mia asks; the agent assigns her a to-do on her behalf. */
async function assigned(w: W, extra: object = {}) {
  const claimId = await turnOf(w, w.mia, "please ask me to review the MR");
  const r = await assign(w, { recipientId: w.mia.id, title: "Review the MR", action: "Review and merge the MR", links: [{ label: "MR", url: "https://git.example.test/mr/1" }], ...extra });
  expect(r.status).toBe(200);
  const b = await json(r);
  expect(b).toMatchObject({ todoId: expect.stringMatching(/^td_/), state: "open" });
  // The turn ends, so the next turnOf can claim again.
  expect((await x(w.tok, "POST", "/ack", { conversationId: w.room, claimId })).status).toBe(200);
  return b.todoId as string;
}
const act = (s: S, id: string, action: "complete" | "rework" | "reject", note?: string) => call(s, "POST", `/api/todos/${id}/${action}`, note !== undefined ? { note } : {});
/** The external agent's inbox items for the room's system messages naming the to-do. */
const inboxResults = async (w: W, id: string) => {
  const inbox = await json(await x(w.tok, "GET", "/inbox"));
  return (inbox.conversations as any[]).filter((c) => c.conversationId === w.room).flatMap((c) => c.messages as any[])
    .filter((m) => m.senderRole === "system" && String(m.text).includes(id));
};

describe("#1669 harness (passes today)", () => {
  it("builds the world: the agent is in both rooms, mia may post, rex is removed, pen is pending", async () => {
    const w = await world();
    const people = (await json(await call(w.owner, "GET", "/api/people"))).people as any[];
    const state = (id: string) => people.find((p) => p.id === id)?.state;
    expect([state(w.mia.id), state(w.vic.id), state(w.pen.id), state(w.rex.id)]).toEqual(["approved", "approved", "pending", "disabled"]);
    for (const r of [w.room, w.other]) expect((await json(await call(w.owner, "GET", `/api/conversations/${r}`))).memberIds).toContain(w.ext);
    expect(await turnOf(w, w.mia, "hello")).toEqual(expect.any(String));
  });
  it("the table exists after start (§8), with its key and queue indexes", async () => {
    await world();
    const db = new DatabaseSync(join(dir, "orcie.db"), { readOnly: true });
    try {
      const names = (db.prepare("SELECT name FROM sqlite_master WHERE tbl_name='todos'").all() as Array<{ name: string }>).map((r) => r.name);
      expect(names).toEqual(expect.arrayContaining(["todos", "todos_key", "todos_open"]));
    } finally { db.close(); }
  });
});

describe("#1669 §9 permissions", () => {
  it("an agent not in the room is refused (not_in_room) and nothing is stored", async () => {
    const w = await world();
    const other = await json(await call(w.owner, "POST", "/api/agents/external", { name: "out" }));
    await refused(w, await x(other.token, "POST", "/todos", { conversationId: w.room, recipientId: w.mia.id, title: "t" }), 403, "not_in_room");
  });
  it("a viewer's turn cannot assign (forbidden_perm)", async () => {
    const w = await world();
    srv!.store.append({ conversationId: w.room, senderId: w.vic.id, senderName: "Vic", senderRole: "member", text: "make mia do it", tainted: true });
    expect((await json(await x(w.tok, "POST", "/claim", { conversationId: w.room }))).claimId).toEqual(expect.any(String));
    await refused(w, await assign(w, { recipientId: w.mia.id, title: "t" }), 403, "forbidden_perm");
  });
  it("a recipient without the room grant, pending, or removed is recipient_not_eligible", async () => {
    const w = await world();
    await turnOf(w, w.mia, "assign someone");
    for (const p of [w.ola, w.pen, w.rex]) await refused(w, await assign(w, { recipientId: p.id, title: `t ${p.id}` }), 403, "recipient_not_eligible");
  });
  it("an archived room is not_a_room", async () => {
    const w = await world();
    await turnOf(w, w.mia, "assign me");
    expect((await call(w.owner, "PATCH", `/api/rooms/${w.room}`, { archived: true })).status).toBe(200);
    await refused(w, await assign(w, { recipientId: w.mia.id, title: "t" }), 403, "not_a_room");
  });
  it.todo("a mirror (C4) and a peer DM are not_a_room; an agent-pair conversation is not_a_room (needs the peer harness, slice 2)");
  it("another room's id is cross_room (400)", async () => {
    const w = await world();
    await turnOf(w, w.mia, "assign me");
    await refused(w, await assign(w, { recipientId: w.mia.id, title: "t", conversationId: w.other }), 400, "cross_room");
  });
  it("the recipients list is exactly the set check 3 accepts, and never lists an agent", async () => {
    const w = await world();
    await turnOf(w, w.mia, "who can I ask?");
    const listed = ((await json(await x(w.tok, "GET", `/todos/recipients?conversationId=${w.room}`))).recipients as Array<{ id: string }>).map((r) => r.id).sort();
    expect(listed).toContain(w.mia.id);
    expect(listed).not.toContain(w.ext);
    expect(listed).not.toContain("echo");
    const accepted: string[] = [];
    for (const id of [w.owner.id, w.mia.id, w.vic.id, w.ola.id, w.pen.id, w.rex.id, "echo", w.ext]) {
      const r = await assign(w, { recipientId: id, title: `probe ${id}`, key: `probe-${id}` });
      if (r.status === 200) accepted.push(id);
      else expect((await json(r)).code).toBe("recipient_not_eligible");
    }
    expect(accepted.sort()).toEqual(listed);
  });
  it("with no open claim, A is the agent's owner (who registered it): check 2 runs on them and the card names them", async () => {
    const w = await world();
    const r = await assign(w, { recipientId: w.mia.id, title: "Weekly check" });
    expect(r.status).toBe(200);
    const card = (await queue(w.mia))[0];
    expect(card).toMatchObject({ title: "Weekly check", source: { conversationId: w.room, roomTitle: "Plans", agentId: w.ext, onBehalfOf: { id: w.owner.id } } });
  });
  it("A is the sender of the latest human message in the claim: a viewer's message last is forbidden_perm", async () => {
    const w = await world();
    await say(w.mia, w.room, "mia asks first");
    srv!.store.append({ conversationId: w.room, senderId: w.vic.id, senderName: "Vic", senderRole: "member", text: "vic asks last", tainted: true });
    expect((await json(await x(w.tok, "POST", "/claim", { conversationId: w.room }))).claimId).toEqual(expect.any(String));
    await refused(w, await assign(w, { recipientId: w.mia.id, title: "t" }), 403, "forbidden_perm");
  });
  it("A is the sender of the latest human message in the claim: a member's message last assigns on her behalf", async () => {
    const w = await world();
    srv!.store.append({ conversationId: w.room, senderId: w.vic.id, senderName: "Vic", senderRole: "member", text: "vic asks first", tainted: true });
    await turnOf(w, w.mia, "mia asks last"); // echo's reply after it is not a human message, so A stays mia
    expect((await assign(w, { recipientId: w.mia.id, title: "Review" })).status).toBe(200);
    expect((await queue(w.mia))[0].source.onBehalfOf).toMatchObject({ id: w.mia.id });
  });
  it("a due date past maxAgeDays is bad_due; today + maxAgeDays is accepted", async () => {
    const w = await world();
    await turnOf(w, w.mia, "assign me");
    await refused(w, await assign(w, { recipientId: w.mia.id, title: "late", due: day(TODO_LIMITS.maxAgeDays + 1) }), 400, "bad_due");
    expect((await assign(w, { recipientId: w.mia.id, title: "ok", due: day(TODO_LIMITS.maxAgeDays) })).status).toBe(200);
  });
});

describe("#1669 §9 requester changes", () => {
  it("removing A withdraws A's open to-dos and wakes the agent", async () => {
    const w = await world();
    const id = await assigned(w);
    // Mia (A) also assigned one to vic, so the queue left behind is not only A's own.
    const c2 = await turnOf(w, w.mia, "and ask vic");
    const forVic = (await json(await assign(w, { recipientId: w.vic.id, title: "Read the notes" }))).todoId as string;
    expect((await x(w.tok, "POST", "/ack", { conversationId: w.room, claimId: c2 })).status).toBe(200);
    expect((await call(w.owner, "PATCH", `/api/people/${w.mia.id}`, { state: "disabled" })).status).toBe(200);
    await srv!.idle();
    for (const t of [id, forVic]) expect(await check(w, t)).toMatchObject({ state: "withdrawn", handledBy: "system" });
    expect(await queue(w.vic)).toEqual([]);
    expect((await inboxResults(w, forVic)).length).toBe(1);
  });
  // D3667 slice 2 [automapal-orcie-be-2] (lead ruling #9607): role permissions are fixed, so A loses posting by the access PUT.
  it("A losing posting leaves the to-do open and refuses a new assign on A's behalf (forbidden_perm)", async () => {
    const w = await world();
    const id = await assigned(w, { recipientId: w.vic.id });
    await turnOf(w, w.mia, "one more for vic");
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: false, rooms: [w.room], agents: ["echo"] })).status).toBe(200);
    await srv!.idle();
    expect(await check(w, id)).toMatchObject({ state: "open" });
    const r = await assign(w, { recipientId: w.vic.id, title: "another" });
    expect(r.status).toBe(403);
    expect((await json(r)).code).toBe("forbidden_perm");
  });
});

describe("#1669 §9 not an approval", () => {
  it("use_approval with a to-do id is refused: ids are request numbers", async () => {
    const w = await world();
    // Assigned with no claim (A is the owner), so echo never answers a member's turn and is not tainted: the refusal below is
    // the id check, not the taint gate.
    const r = await assign(w, { recipientId: w.mia.id, title: "Review the MR", action: "Review and merge the MR" });
    expect(r.status).toBe(200);
    const id = (await json(r)).todoId as string;
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools: [{ name: "use_approval", args: { id, action: "Review and merge the MR" } }] }] });
    await say(w.owner, "dm-echo", "go");
    const [res] = (await json(await ctl("GET", "/api/test/turns"))).turns.at(-1).toolResults as Array<{ ok: boolean; out: string }>;
    expect(res).toMatchObject({ ok: false });
    expect(res!.out).toBe("id must be a request number");
  });
  it("completing a to-do leaves grants, roles, role_perms_off and shares byte-for-byte unchanged", async () => {
    const w = await world();
    const id = await assigned(w);
    const snapshot = () => {
      const db = new DatabaseSync(join(dir, "orcie.db"), { readOnly: true });
      try {
        const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE '%grant%' OR name LIKE '%role%' OR name LIKE '%share%' OR name LIKE 'people%') ORDER BY name").all() as Array<{ name: string }>).map((t) => t.name);
        expect(tables).toContain("role_perms_off");
        return JSON.stringify(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}" ORDER BY 1`).all()]));
      } finally { db.close(); }
    };
    const before = snapshot();
    expect((await act(w.mia, id, "complete", "merged")).status).toBe(200);
    await srv!.idle();
    expect(snapshot()).toBe(before);
  });
});

describe("#1669 §9 dedupe", () => {
  it("the same key twice is one row and one card; the Idempotency-Key header and the key argument are one key", async () => {
    const w = await world();
    await turnOf(w, w.mia, "assign me");
    const a = await json(await assign(w, { recipientId: w.mia.id, title: "First", key: "k1" }));
    const b = await json(await assign(w, { recipientId: w.mia.id, title: "Second, same key" }, { "idempotency-key": "k1" }));
    const c = await json(await assign(w, { recipientId: w.mia.id, title: "Third, same key", key: "k1" }));
    expect(a.todoId).toMatch(/^td_/);
    expect([b.todoId, c.todoId]).toEqual([a.todoId, a.todoId]);
    expect((await queue(w.mia)).map((t) => t.title)).toEqual(["First"]);
    expect((await audit(w, "todo.open")).length).toBe(1);
  });
  it("a double complete is one result and one wake; the second answers 409 todo_closed with the card", async () => {
    const w = await world();
    const id = await assigned(w);
    expect((await act(w.mia, id, "complete")).status).toBe(200);
    const again = await act(w.mia, id, "complete");
    expect(again.status).toBe(409);
    expect(await json(again)).toMatchObject({ code: "todo_closed", todo: { id, state: "done", handledBy: w.mia.id } });
    await srv!.idle();
    expect((await resultMsgs(w, id)).length).toBe(1);
    expect((await audit(w, "todo.done")).length).toBe(1);
  });
});

describe("#1669 §9 revocation", () => {
  it("removing B's room grant withdraws the to-do, empties B's queue, wakes the agent, and B's complete answers 403", async () => {
    const w = await world();
    const id = await assigned(w);
    expect((await queue(w.mia)).map((t) => t.id)).toEqual([id]);
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [w.other], agents: ["echo"] })).status).toBe(200);
    await srv!.idle();
    expect(await check(w, id)).toMatchObject({ state: "withdrawn", handledBy: "system" });
    expect(await queue(w.mia)).toEqual([]);
    expect((await inboxResults(w, id)).length).toBe(1);
    const r = await act(w.mia, id, "complete");
    expect(r.status).toBe(403);
    expect((await json(r)).code).toBe("recipient_not_eligible");
  });
  // D3667 slice 2 [automapal-orcie-be-2] (lead ruling #9607): a role's permissions can't change any more; the route answers 410
  // and B's to-do stays open.
  it("a role permission change answers 410 retired and leaves B's to-do open", async () => {
    const w = await world();
    const id = await assigned(w, { recipientId: w.vic.id });
    expect((await queue(w.vic)).map((t) => t.id)).toEqual([id]);
    const r = await call(w.owner, "PUT", "/api/roles/viewer", { perms: ["agents.view"] });
    expect(r.status).toBe(410);
    expect((await json(r)).code).toBe("retired");
    await srv!.idle();
    expect(await check(w, id)).toMatchObject({ state: "open" });
    expect((await queue(w.vic)).map((t) => t.id)).toEqual([id]);
  });
});

describe("#1669 §9 expiry", () => {
  it("past maxAgeDays: 409 before the sweep, then expired by system, out of the queue, audited, the assigner woken once", async () => {
    const w = await world();
    const id = await assigned(w);
    const echoBefore = (await roomMsgs(w)).filter((m) => m.senderId === "echo").length;
    expect((await ctl("POST", "/api/test/clock", { advanceMs: TODO_LIMITS.maxAgeDays * DAY + 60_000 })).status).toBe(200);
    const r = await act(w.mia, id, "complete");
    expect(r.status).toBe(409);
    expect((await json(r)).code).toBe("todo_closed");
    await srv!.idle();
    expect(await check(w, id)).toMatchObject({ state: "expired", handledBy: "system" });
    expect(await queue(w.mia)).toEqual([]);
    expect((await audit(w, "todo.expired")).map((e) => e.detail)).toEqual([expect.stringContaining(id)]);
    expect((await resultMsgs(w, id)).length).toBe(1);
    // A second sweep posts nothing, and echo (also in the room) was not woken.
    expect((await ctl("POST", "/api/test/clock", { advanceMs: DAY })).status).toBe(200);
    await srv!.idle();
    expect((await resultMsgs(w, id)).length).toBe(1);
    expect((await roomMsgs(w)).filter((m) => m.senderId === "echo").length).toBe(echoBefore);
  });
  it("a to-do one minute short of maxAgeDays stays open", async () => {
    const w = await world();
    const id = await assigned(w);
    expect((await ctl("POST", "/api/test/clock", { advanceMs: TODO_LIMITS.maxAgeDays * DAY - 60_000 })).status).toBe(200);
    await srv!.idle();
    expect(await check(w, id)).toMatchObject({ state: "open" });
    expect((await queue(w.mia)).map((t) => t.id)).toEqual([id]);
  });
});

describe("#1669 §9 delivery", () => {
  it("complete posts one tainted system result in the room; the external agent finds it in its inbox; echo is not woken", async () => {
    const w = await world();
    const id = await assigned(w);
    const echoBefore = (await roomMsgs(w)).filter((m) => m.senderId === "echo").length;
    expect((await act(w.mia, id, "complete", "Merged it")).status).toBe(200);
    await srv!.idle();
    const [msg] = await resultMsgs(w, id);
    expect(msg).toMatchObject({ senderRole: "system", tainted: true, meta: { todoId: id, state: "done" } });
    expect(msg.text).toContain("\"Merged it\"");
    const seen = await inboxResults(w, id);
    expect(seen).toEqual([expect.objectContaining({ senderRole: "system", tainted: true })]);
    expect((await roomMsgs(w)).filter((m) => m.senderId === "echo").length).toBe(echoBefore);
  });
  it("a result with no note is not tainted, and rework and reject are delivered with their state", async () => {
    const w = await world();
    const a = await assigned(w, { key: "a" });
    const b = await assigned(w, { key: "b", title: "Second" });
    expect((await act(w.mia, a, "rework")).status).toBe(200);
    expect((await act(w.mia, b, "reject")).status).toBe(200);
    await srv!.idle();
    expect((await resultMsgs(w, a))[0]).toMatchObject({ meta: { todoId: a, state: "rework" } });
    expect((await resultMsgs(w, a))[0].tainted).toBeFalsy();
    expect((await resultMsgs(w, b))[0]).toMatchObject({ meta: { todoId: b, state: "rejected" } });
  });
});

// #1669 (#7458) [automapal-orcie-be]: a scoped owner (D153) gets their own to-dos like their notifications: the four routes are in
// SCOPED_OPEN_ROUTES, and the handler only ever reads and acts on the caller's own to-dos.
const PW = "correct horse battery";
/**
 * A scoped co-owner "max" whose scope lists echo; room "Near" holds only echo, so max sees it. An external agent is never in a
 * scope (D153), so max can never read a room it is in: slice 2's only assigner (/x/v1). Max's row is seeded in the table, as
 * slice 3's assign_todo by echo would make it.
 */
async function scopedWorld() {
  const w = await world();
  const ask = { role: "owner", ownerScope: { agents: ["echo"], orgNodes: [], vault: [] } };
  let made = await call(w.owner, "POST", "/api/invite-links", ask);
  if (made.status === 409) made = await call(w.owner, "POST", "/api/invite-links", { ...ask, confirmScope: ((await json(made)).agents as Array<{ id: string }>).map((a) => a.id) });
  expect(made.status).toBe(201);
  const t = String((await json(made)).url).split("/join/")[1]!;
  const joined = await fetch(`${srv!.url}/api/join/${t}/password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "max@example.test", password: PW }) });
  expect(joined.status).toBe(201);
  const sid = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const held: S = { cookie: sid(joined), csrf: (await sessionOf(sid(joined))).csrfToken, id: "" };
  const en = await json(await call(held, "POST", "/api/2fa/enroll", {}));
  const conf = await call(held, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(en.secret), Math.floor(Date.now() / 30_000)) });
  expect(conf.status).toBe(200);
  const me = await sessionOf(sid(conf));
  const max: S = { cookie: sid(conf), csrf: me.csrfToken, id: me.personId };
  const near = (await json(await call(w.owner, "POST", "/api/rooms", { title: "Near", agentIds: ["echo"] }))).id as string;
  return { ...w, max, near };
}

describe("#1669 a scoped owner's to-dos (D153)", () => {
  it("the to-do routes are open to a scoped owner, not 403 full_owner_only; an owner-only route still is", async () => {
    const w = await scopedWorld();
    for (const [method, path] of [["GET", "/api/todos"], ["POST", "/api/todos/td_x/complete"], ["POST", "/api/todos/td_x/rework"], ["POST", "/api/todos/td_x/reject"]] as const) {
      const r = await call(w.max, method, path, method === "POST" ? {} : undefined);
      expect(r.status, `${method} ${path}`).not.toBe(403);
    }
    const owned = await call(w.max, "GET", "/api/providers");
    expect(owned.status).toBe(403);
    expect((await json(owned)).code).toBe("full_owner_only");
  });
  it("a scoped owner lists and acts on only their own to-dos; another person's is not listed and is 404", async () => {
    const w = await scopedWorld();
    const todos = openSqliteTodos(dir, "default");
    const own = { todoId: "td_maxreview" };
    todos.insert({ workspace_id: "default", id: own.todoId, conversation_id: w.near, agent_id: "echo", on_behalf_of: w.owner.id, recipient_id: w.max.id,
      state: "open", title: "Max reviews", body: null, action: "Review it", links: null, due: null, idem_key: null, tainted: 0,
      created_at: new Date().toISOString(), handled_by: null, handled_at: null, note: null });
    todos.close();
    await turnOf(w, w.mia, "please ask me to review");
    const hers = await json(await x(w.tok, "POST", "/todos", { conversationId: w.room, recipientId: w.mia.id, title: "Mia reviews", action: "Review it", key: "h" }));
    expect(hers.todoId).toMatch(/^td_/);
    expect((await queue(w.max)).map((t) => t.id)).toEqual([own.todoId]);
    for (const a of ["complete", "rework", "reject"] as const) expect((await act(w.max, hers.todoId, a)).status).toBe(404);
    expect((await queue(w.mia)).map((t) => t.id)).toEqual([hers.todoId]);
    expect((await act(w.max, own.todoId, "complete")).status).toBe(200);
    expect(await queue(w.max)).toEqual([]);
  });
});
