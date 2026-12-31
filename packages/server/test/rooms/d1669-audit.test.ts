// #1669 acceptance audit [automapal-orcie-be-2] (lead #568; docs/design/d1669-personal-todos.md). One test per acceptance
// criterion in issue 1669. A plain `it` is a criterion main meets; `it.fails` marks a gap, with its reason in the title.
// Gaps on this base: none. The web card (criterion 3) is in apps/web (Todos.tsx, #1719); its rendering is tested there and in
// packages/e2e, so here it is only checked to exist with each field and action.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as contract from "@orcie/contract";
import { TOOLS } from "@orcie/agent/tools";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string; id: string };
type R = { name: string; ok: boolean; out: string };
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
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
  expect((await call(s, "POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `a${++n}` })).status).toBeLessThan(300);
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

/** The owner; rooms "Plans" and "Other", both with echo and the external agent "far"; mia (member, Plans), vic (viewer, Plans), ola (member, Other), pen (pending). */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1669a-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, external: { host: "127.0.0.1", port: 0 } });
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
  return { owner, room, other, ext, tok, mia, vic, ola, pen };
}
type W = Awaited<ReturnType<typeof world>>;

/** A person's turn for the external agent: they post, it claims (so they are A). Returns the claim id. */
async function turnOf(w: W, s: S, text: string): Promise<string> {
  await say(s, w.room, text);
  const c = await json(await x(w.tok, "POST", "/claim", { conversationId: w.room }));
  expect(c.claimId).toEqual(expect.any(String));
  return c.claimId as string;
}
/** One scripted turn of echo, started by `s` posting in `conv`; returns its tool results. */
async function echoTurn(s: S, conv: string, tools: Array<{ name: string; args: unknown }>): Promise<R[]> {
  expect((await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools }] })).status).toBe(200);
  await say(s, conv, `go ${n}`);
  return (await json(await ctl("GET", "/api/test/turns"))).turns.at(-1).toolResults as R[];
}
const assign = (w: W, body: object, headers?: Record<string, string>) => x(w.tok, "POST", "/todos", { conversationId: w.room, ...body }, headers);
const queue = async (s: S) => (await json(await call(s, "GET", "/api/todos"))).todos as any[];
const check = async (w: W, id: string) => (await json(await x(w.tok, "GET", `/todos/${id}`))).todo;
const act = (s: S, id: string, action: "complete" | "rework" | "reject", note?: string) => call(s, "POST", `/api/todos/${id}/${action}`, note !== undefined ? { note } : {});
const codeOf = async (r: Response) => ({ status: r.status, code: (await json(r)).code });
const inboxResults = async (w: W, id: string) => {
  const inbox = await json(await x(w.tok, "GET", "/inbox"));
  return (inbox.conversations as any[]).filter((c) => c.conversationId === w.room).flatMap((c) => c.messages as any[])
    .filter((m) => m.senderRole === "system" && m.meta?.todoId === id);
};
const day = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

describe("#1669 acceptance audit", () => {
  it("1. ask_owner is unchanged; a separate to-do call takes a stable member id; agents list the room's eligible recipients", async () => {
    const ask = TOOLS.find((t) => t.name === "ask_owner")!;
    expect(Object.keys((ask.inputSchema as { properties: object }).properties)).not.toContain("recipientId");
    expect(ask.description).not.toMatch(/to-?do/i);
    for (const name of ["assign_todo", "list_todo_recipients", "check_todo", "withdraw_todo"]) expect(TOOLS.map((t) => t.name)).toContain(name);
    expect(Object.keys((TOOLS.find((t) => t.name === "assign_todo")!.inputSchema as { properties: object }).properties)).toContain("recipientId");

    const w = await world();
    // ask_owner still goes to the owner's requests, and makes no to-do.
    expect((await ctl("POST", "/api/test/script", { replies: [{ text: "asking", tools: [{ name: "ask_owner", args: { kind: "decision", title: "Which colour?", options: ["Red", "Blue"] } }] }] })).status).toBe(200);
    await say(w.owner, "dm-echo", "ask me");
    expect(((await json(await call(w.owner, "GET", "/api/requests"))).requests as any[]).map((r) => r.title)).toContain("Which colour?");
    for (const p of [w.owner, w.mia]) expect(await queue(p)).toEqual([]);

    // Recipients are this room's people by their person ids (the ids of /api/people), never an agent and never another room's.
    const ids = ((await json(await call(w.owner, "GET", "/api/people"))).people as Array<{ id: string }>).map((p) => p.id);
    const [list] = await echoTurn(w.mia, w.room, [{ name: "list_todo_recipients", args: {} }]);
    const builtIn = (JSON.parse(list!.out).recipients as Array<{ id: string }>).map((r) => r.id).sort();
    expect(builtIn).toEqual([w.owner.id, w.mia.id, w.vic.id].sort());
    const external = ((await json(await x(w.tok, "GET", `/todos/recipients?conversationId=${w.room}`))).recipients as Array<{ id: string }>).map((r) => r.id).sort();
    expect(external).toEqual(builtIn);
    for (const id of builtIn) expect(ids).toContain(id);
  });

  it("2. the server checks assigner, recipient and room; same room only; a to-do is no approval and grants nothing", async () => {
    const w = await world();
    const out = await json(await call(w.owner, "POST", "/api/agents/external", { name: "out" }));
    expect(await codeOf(await x(out.token, "POST", "/todos", { conversationId: w.room, recipientId: w.mia.id, title: "t" }))).toEqual({ status: 403, code: "not_in_room" });
    // Not an approval: use_approval refuses a to-do id. Assigned with no claim (A is the owner) so echo has answered no member
    // and is not tainted: the refusal is the id check, not the taint gate.
    const r = await assign(w, { recipientId: w.mia.id, title: "Review the MR" });
    expect(r.status).toBe(200);
    const id = (await json(r)).todoId as string;
    const [use] = await echoTurn(w.owner, "dm-echo", [{ name: "use_approval", args: { id, action: "Review the MR" } }]);
    expect(use).toMatchObject({ ok: false, out: "id must be a request number" });
    const claim = await turnOf(w, w.mia, "assign someone");
    // The recipient must be an active person who sees the room.
    for (const p of [w.ola, w.pen]) expect(await codeOf(await assign(w, { recipientId: p.id, title: `t ${p.id}` }))).toEqual({ status: 403, code: "recipient_not_eligible" });
    expect(await codeOf(await assign(w, { recipientId: "echo", title: "agent" }))).toEqual({ status: 403, code: "recipient_not_eligible" });
    // Phase 1: same room only.
    expect(await codeOf(await assign(w, { recipientId: w.vic.id, title: "t", conversationId: w.other }))).toEqual({ status: 400, code: "cross_room" });
    expect((await x(w.tok, "POST", "/ack", { conversationId: w.room, claimId: claim })).status).toBe(200);
    // A viewer's turn may not assign.
    srv!.store.append({ conversationId: w.room, senderId: w.vic.id, senderName: "Vic", senderRole: "member", text: "make mia do it", tainted: true });
    const vclaim = (await json(await x(w.tok, "POST", "/claim", { conversationId: w.room }))).claimId as string;
    expect(await codeOf(await assign(w, { recipientId: w.vic.id, title: "t" }))).toEqual({ status: 403, code: "forbidden_perm" });
    expect((await x(w.tok, "POST", "/ack", { conversationId: w.room, claimId: vclaim })).status).toBe(200);
    for (const p of [w.vic, w.ola]) expect(await queue(p)).toEqual([]);
    expect((await queue(w.mia)).map((t) => t.id)).toEqual([id]);

    // Completing it changes no access.
    const access = async () => JSON.stringify([await json(await call(w.owner, "GET", "/api/people")), await json(await call(w.owner, "GET", "/api/roles"))]);
    const before = await access();
    expect((await act(w.mia, id, "complete")).status).toBe(200);
    await srv!.idle();
    expect(await access()).toBe(before);
  });

  it("3. B's card shows source, description, action, links and due; complete/rework/reject with a note reach the assigner by id and wake it", async () => {
    const w = await world();
    const claim = await turnOf(w, w.mia, "ask vic to review the MR");
    const due = day(3);
    const r = await assign(w, { recipientId: w.vic.id, title: "Review the MR", body: "The build is green.", action: "Review and merge the MR", links: [{ label: "MR", url: "https://git.example.test/mr/1" }], due, key: "k" });
    expect(r.status).toBe(200);
    const id = (await json(r)).todoId as string;
    expect((await x(w.tok, "POST", "/ack", { conversationId: w.room, claimId: claim })).status).toBe(200);
    const [card] = await queue(w.vic);
    expect(card).toMatchObject({
      id, state: "open", recipientId: w.vic.id, title: "Review the MR", body: "The build is green.", action: "Review and merge the MR",
      links: [{ label: "MR", url: "https://git.example.test/mr/1" }], due: expect.stringContaining(due),
      source: { conversationId: w.room, roomTitle: "Plans", agentId: w.ext, agentName: "far", onBehalfOf: { id: w.mia.id } },
    });
    // The web shows each field and the three actions with a note.
    const web = src("apps/web/src/Todos.tsx");
    for (const t of ["todo-room", "todo-agent", "todo-behalf", "todo-title", "todo-body", "todo-action", "todo-link", "todo-due", "todo-note", "todo-done", "todo-rework", "todo-reject"]) expect(web, t).toContain(t);
    expect(existsSync(join(ROOT, "packages/e2e/tests/fe2-1669-todos-ui.spec.ts"))).toBe(true);

    // External assigner: the result is in its /x/v1 inbox, by id, with the note.
    expect((await act(w.vic, id, "rework", "Fix the test first")).status).toBe(200);
    await srv!.idle();
    const [seen] = await inboxResults(w, id);
    expect(seen).toMatchObject({ meta: { todoId: id, state: "rework" }, tainted: true });
    expect(seen.text).toContain("Fix the test first");

    // Built-in assigner: echo is woken in the room with the result.
    const [asg] = await echoTurn(w.mia, w.room, [{ name: "assign_todo", args: { recipientId: w.mia.id, title: "Check the figure" } }]);
    const mine = JSON.parse(asg!.out).todoId as string;
    const turns = async () => (await json(await ctl("GET", "/api/test/turns"))).turns as Array<{ agentId: string; prompt: string }>;
    const before = (await turns()).length;
    expect((await act(w.mia, mine, "reject", "Not mine")).status).toBe(200);
    await srv!.idle();
    const woken = (await turns()).slice(before);
    expect(woken.map((t) => t.agentId)).toEqual(["echo"]);
    expect(woken[0]!.prompt).toContain(mine);
  });

  it("4. idempotent by key; handled or withdrawn items leave the queue with who and when; losing the room withdraws it", async () => {
    const w = await world();
    const claim = await turnOf(w, w.mia, "ask me twice");
    const a = await json(await assign(w, { recipientId: w.mia.id, title: "Review the MR", key: "same" }));
    const b = await json(await assign(w, { recipientId: w.mia.id, title: "Review the MR again" }, { "idempotency-key": "same" }));
    expect(b).toEqual(a);
    expect((await queue(w.mia)).map((t) => t.id)).toEqual([a.todoId]);
    expect((await x(w.tok, "POST", "/ack", { conversationId: w.room, claimId: claim })).status).toBe(200);

    expect((await act(w.mia, a.todoId, "complete")).status).toBe(200);
    expect((await act(w.mia, a.todoId, "complete")).status).toBe(409);
    await srv!.idle();
    expect(await queue(w.mia)).toEqual([]);
    expect(await check(w, a.todoId)).toMatchObject({ state: "done", handledBy: w.mia.id, handledAt: expect.any(String) });
    expect(await inboxResults(w, a.todoId)).toHaveLength(1);

    const wd = (await json(await assign(w, { recipientId: w.mia.id, title: "Taken back" }))).todoId as string;
    expect((await x(w.tok, "POST", `/todos/${wd}/withdraw`, {})).status).toBe(200);
    expect(await queue(w.mia)).toEqual([]);

    const lost = (await json(await assign(w, { recipientId: w.mia.id, title: "Lost room" }))).todoId as string;
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [w.other], agents: ["echo"] })).status).toBe(200);
    await srv!.idle();
    expect(await check(w, lost)).toMatchObject({ state: "withdrawn", handledBy: "system", handledAt: expect.any(String) });
    expect(await queue(w.mia)).toEqual([]);
    expect(await codeOf(await act(w.mia, lost, "complete"))).toEqual({ status: 403, code: "recipient_not_eligible" });
  });

  it("5. the contract is in packages/contract, the docs cover it for agents in en and zh-CN, and tests cover checks, dedupe and revocation", () => {
    expect(contract.TODO_STATES).toEqual(["open", "done", "rework", "rejected", "withdrawn", "expired"]);
    expect(contract.TODO_ACTIONS).toEqual({ complete: "done", rework: "rework", reject: "rejected" });
    expect(contract.TODO_TOOL_TEXT).toEqual(expect.any(String));
    for (const f of ["docs/guide/todos.md", "docs/guide/todos.zh-CN.md"]) {
      const d = src(f);
      for (const k of ["assign_todo", "list_todo_recipients", "/api/todos"]) expect(d, `${f} ${k}`).toContain(k);
    }
    for (const f of ["docs/ops/external-agents-protocol.md", "docs/ops/external-agents-protocol.zh-CN.md"]) {
      const d = src(f);
      for (const k of ["POST /x/v1/todos", "GET /x/v1/todos/recipients", "GET /x/v1/todos/:id", "POST /x/v1/todos/:id/withdraw", "Idempotency-Key", "meta"]) expect(d, `${f} ${k}`).toContain(k);
    }
    expect(existsSync(join(ROOT, "docs/design/d1669-personal-todos.md"))).toBe(true);
    const tests = src("packages/server/test/rooms/d1669-todos.test.ts");
    for (const k of ["#1669 §9 permissions", "#1669 §9 dedupe", "#1669 §9 revocation"]) expect(tests).toContain(k);
  });
});
