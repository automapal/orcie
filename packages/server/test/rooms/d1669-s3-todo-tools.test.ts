// #1669 slice 3 [automapal-orcie-be-4]: the built-in agent tools assign_todo, list_todo_recipients, check_todo and withdraw_todo
// (docs/design/d1669-personal-todos.md §2, §10.3). They call the same to-do service as /x/v1/todos; A is the latest human sender in the
// turn, and a turn with none has no A (d1669 §3). Driven by scripted turns of the built-in agent "echo".
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TODO_TOOL_TEXT } from "@orcie/contract";
import { TOOLS } from "@orcie/agent/tools";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { HOST_TOOLS } from "../../src/adapters/host-hook.js";
import { HOST_MCP_TOOLS } from "../../src/adapters/host-mcp-tools.js";
import { createToolHandlers, type TodoTools } from "../../src/domain/agent-tools.js";
import type { ToolContext } from "../../src/ports.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

const NAMES = ["list_todo_recipients", "assign_todo", "check_todo", "withdraw_todo"] as const;

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string; id: string };
type R = { name: string; ok: boolean; out: string };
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
async function owner2fa(): Promise<S> {
  const o = await login({ as: "owner" });
  const e = await json(await call(o, "POST", "/api/2fa/enroll", {}));
  const r = await call(o, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) });
  expect([200, 204]).toContain(r.status);
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0] || o.cookie;
  return { cookie, csrf: (await sessionOf(cookie)).csrfToken, id: o.id };
}

/** The owner; room "Plans" with echo; mia (member, may send) and vic (viewer) in Plans; ola (member) in "Other" only. */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1669s3-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await owner2fa();
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Plans", agentIds: ["echo"] }))).id as string;
  const other = (await json(await call(owner, "POST", "/api/rooms", { title: "Other", agentIds: [] }))).id as string;
  const person = async (email: string, access: { role: "member" | "viewer"; canSend: boolean; rooms: string[] }) => {
    const p = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${p.id}/access`, { ...access, agents: ["echo"] })).status).toBe(200);
    return p;
  };
  const mia = await person("mia@example.test", { role: "member", canSend: true, rooms: [room] });
  const vic = await person("vic@example.test", { role: "viewer", canSend: false, rooms: [room] });
  const ola = await person("ola@example.test", { role: "member", canSend: true, rooms: [other] });
  return { owner, room, other, mia, vic, ola };
}
type W = Awaited<ReturnType<typeof world>>;
let n = 0;
/** One scripted turn (at most 5 calls, the test script's limit) started by `s` posting in `conv`; returns the turn's tool results. */
async function turn(s: S, conv: string, tools: Array<{ name: string; args: unknown }>): Promise<R[]> {
  expect((await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools }] })).status).toBe(200);
  expect((await call(s, "POST", `/api/conversations/${conv}/messages`, { text: `go ${++n}`, clientMessageId: `m${n}` })).status).toBeLessThan(300);
  await srv!.idle();
  return (await json(await ctl("GET", "/api/test/turns"))).turns.at(-1).toolResults as R[];
}
const queue = async (s: S) => (await json(await call(s, "GET", "/api/todos"))).todos as any[];
const refusedWith = (r: R | undefined, code: string) => { expect(r).toMatchObject({ ok: false }); expect(r!.out).toContain(code); };

describe("#1669 slice 3: the to-do tools are offered with the contract's text", () => {
  it("each agent tool carries TODO_TOOL_TEXT, and the host MCP lists offer the four", () => {
    for (const name of NAMES) {
      const t = TOOLS.find((x) => x.name === name);
      expect(t, name).toBeDefined();
      expect(t!.description.startsWith(TODO_TOOL_TEXT)).toBe(true);
      expect(HOST_TOOLS).toContain(`mcp__orcie__${name}`);
      const h = HOST_MCP_TOOLS.find((x) => x.name === name);
      expect(h, name).toBeDefined();
      expect(h!.description).toBe(t!.description);
      expect(h!.inputSchema).toEqual(t!.inputSchema);
    }
  });
});

describe("#1669 slice 3: the built-in tools call the to-do service", () => {
  it("a member's turn: list recipients, assign on her behalf, check, withdraw; a second withdraw is todo_closed", async () => {
    const w = await world();
    const [list, asg] = await turn(w.mia, w.room, [
      { name: "list_todo_recipients", args: {} },
      { name: "assign_todo", args: { recipientId: w.mia.id, title: "Review the MR", action: "Review and merge", links: [{ label: "MR", url: "https://git.example.test/mr/1" }], key: "k1" } },
    ]);
    expect(list).toMatchObject({ ok: true });
    const ids = (JSON.parse(list!.out).recipients as Array<{ id: string }>).map((r) => r.id).sort();
    expect(ids).toEqual([w.owner.id, w.mia.id, w.vic.id].sort());
    expect(asg).toMatchObject({ ok: true });
    const { todoId, state } = JSON.parse(asg!.out);
    expect(todoId).toMatch(/^td_/);
    expect(state).toBe("open");
    const q = await queue(w.mia);
    expect(q.map((t) => t.id)).toEqual([todoId]);
    expect(q[0]).toMatchObject({ title: "Review the MR", source: { agentId: "echo", onBehalfOf: { id: w.mia.id } } });

    // The same key again is the same to-do, not a second one.
    const [again, chk] = await turn(w.mia, w.room, [
      { name: "assign_todo", args: { recipientId: w.mia.id, title: "Review the MR", key: "k1" } },
      { name: "check_todo", args: { todoId } },
    ]);
    expect(JSON.parse(again!.out)).toEqual({ todoId, state: "open" });
    expect(JSON.parse(chk!.out).todo).toMatchObject({ id: todoId, state: "open" });
    expect(await queue(w.mia)).toHaveLength(1);

    const [wd, wd2, chk2] = await turn(w.owner, w.room, [
      { name: "withdraw_todo", args: { todoId } }, { name: "withdraw_todo", args: { todoId } }, { name: "check_todo", args: { todoId } },
    ]);
    expect(wd).toMatchObject({ ok: true });
    expect(JSON.parse(wd!.out).todo).toMatchObject({ id: todoId, state: "withdrawn" });
    refusedWith(wd2, "todo_closed");
    expect(JSON.parse(chk2!.out).todo).toMatchObject({ state: "withdrawn" });
    expect(await queue(w.mia)).toEqual([]);
  });

  it("refusals come back with their codes and store nothing", async () => {
    const w = await world();
    const r = await turn(w.mia, w.room, [
      { name: "assign_todo", args: { recipientId: w.ola.id, title: "Not in this room" } },
      { name: "assign_todo", args: { recipientId: w.mia.id, title: "Elsewhere", conversationId: w.other } },
      { name: "assign_todo", args: { recipientId: w.mia.id, title: "Bad link", links: [{ label: "x", url: "http://plain.example.test" }] } },
      { name: "assign_todo", args: { recipientId: w.mia.id, title: "Bad due", due: "2001-01-01" } },
      { name: "assign_todo", args: { recipientId: w.mia.id, title: "t".repeat(121) } },
    ]);
    r.push(...await turn(w.mia, w.room, [
      { name: "assign_todo", args: { recipientId: w.mia.id, title: "Mine", agentId: "echo" } },
      { name: "list_todo_recipients", args: { conversationId: w.other } },
      { name: "check_todo", args: { todoId: "td_nope" } },
      { name: "withdraw_todo", args: { todoId: "td_nope" } },
    ]));
    const codes = ["recipient_not_eligible", "cross_room", "bad_link", "bad_due", "too_long", "unexpected argument", "cross_room", "not_found", "not_found"];
    expect(r).toHaveLength(codes.length);
    r.forEach((x, i) => refusedWith(x, codes[i]!));
    for (const p of [w.mia, w.vic, w.ola, w.owner]) expect(await queue(p)).toEqual([]);
  });

  it("check 2 runs on the person behind the turn: a viewer's message makes A the viewer, so forbidden_perm", async () => {
    const w = await world();
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools: [{ name: "assign_todo", args: { recipientId: w.mia.id, title: "From vic" } }] }] });
    expect((await call(w.owner, "POST", "/api/pause", {})).status).toBe(200);
    srv!.store.append({ conversationId: w.room, senderId: w.vic.id, senderName: "Vic", senderRole: "member", text: "ask mia to do it" });
    expect((await call(w.owner, "POST", "/api/resume", {})).status).toBe(200);
    await srv!.idle();
    const [r] = (await json(await ctl("GET", "/api/test/turns"))).turns.at(-1).toolResults as R[];
    refusedWith(r, "forbidden_perm");
    expect(await queue(w.mia)).toEqual([]);
  });

  // [automapal-orcie-be-4] #7715: d1669 §3, a turn with no human line serves nobody. Check 2 is skipped and the card has no
  // "on behalf of"; there is no fallback to whoever hired the agent or to the owner.
  it("a turn with no human line assigns with no on-behalf-of", async () => {
    const w = await world();
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools: [{ name: "assign_todo", args: { recipientId: w.mia.id, title: "Weekly check" } }] }] });
    expect((await call(w.owner, "POST", "/api/pause", {})).status).toBe(200);
    srv!.store.append({ conversationId: w.room, senderId: "bea", senderName: "Bea", senderRole: "agent", text: "@echo weekly check" });
    expect((await call(w.owner, "POST", "/api/resume", {})).status).toBe(200);
    await srv!.idle();
    const [r] = (await json(await ctl("GET", "/api/test/turns"))).turns.at(-1).toolResults as R[];
    expect(r).toMatchObject({ name: "assign_todo", ok: true });
    const q = await queue(w.mia);
    expect(q.map((t) => t.id)).toEqual([JSON.parse(r!.out).todoId]);
    expect(q[0].source).toMatchObject({ agentId: "echo" });
    expect(q[0].source).not.toHaveProperty("onBehalfOf");
    const [chk] = await turn(w.mia, w.room, [{ name: "check_todo", args: { todoId: q[0].id } }]);
    expect(JSON.parse(chk!.out).todo.source).not.toHaveProperty("onBehalfOf");
  });

  // [automapal-orcie-be-4] #7720: d1669 §2, the tools are refused in a member DM. The router's restricted-turn list refuses them
  // first; the handler's own ctx.memberDm check is the second layer, pinned by the next test.
  it("a member DM with the agent: all four tools are refused and nothing is stored", async () => {
    const w = await world();
    const dms = (await json(await call(w.mia, "GET", "/api/conversations"))).conversations as Array<{ id: string; kind: string }>;
    const dm = dms.find((c) => c.kind === "member-dm")?.id;
    expect(dm).toBeDefined();
    const r = await turn(w.mia, dm!, [
      { name: "list_todo_recipients", args: { conversationId: w.room } },
      { name: "assign_todo", args: { recipientId: w.mia.id, title: "From the DM", conversationId: w.room } },
      { name: "check_todo", args: { todoId: "td_nope" } },
      { name: "withdraw_todo", args: { todoId: "td_nope" } },
    ]);
    expect(r).toHaveLength(4);
    r.forEach((x) => refusedWith(x, "not available in this conversation"));
    expect(await queue(w.mia)).toEqual([]);
  });

  it("the handler itself refuses the four in a member DM, before the to-do service is called", async () => {
    const calls: string[] = [];
    const todos: TodoTools = { call: (_ctx, name) => { calls.push(name); return "{}"; } };
    const u = undefined;
    const tools = createToolHandlers({} as never, { now: () => new Date() } as never, u, u, u, u, u, u, u, u, u, u, u, u, u, u, todos);
    const ctx = (memberDm: boolean) => ({ agentId: "echo", conversationId: "c1", tainted: false, ...(memberDm ? { memberDm } : {}) }) as ToolContext;
    for (const name of NAMES) await expect(tools(ctx(true))(name, {})).rejects.toThrow("not available in this conversation");
    expect(calls).toEqual([]);
    for (const name of NAMES) await tools(ctx(false))(name, {});
    expect(calls).toEqual([...NAMES]);
  });

  it("check_todo and withdraw_todo are the assigner's only: another agent's to-do reads as not_found", async () => {
    const w = await world();
    const [asg] = await turn(w.mia, w.room, [{ name: "assign_todo", args: { recipientId: w.mia.id, title: "Echo's" } }]);
    const { todoId } = JSON.parse(asg!.out);
    expect((await call(w.owner, "POST", "/api/agents", { name: "Bea", providerId: "fake" })).status).toBeLessThan(300);
    const beaRoom = (await json(await call(w.owner, "POST", "/api/rooms", { title: "Bea's", agentIds: ["bea"] }))).id as string;
    const [chk, wd] = await turn(w.owner, beaRoom, [{ name: "check_todo", args: { todoId } }, { name: "withdraw_todo", args: { todoId } }]);
    refusedWith(chk, "not_found");
    refusedWith(wd, "not_found");
    expect((await json(await ctl("GET", "/api/test/turns"))).turns.at(-1).agentId).toBe("bea");
    expect(await queue(w.mia)).toHaveLength(1);
  });
});
