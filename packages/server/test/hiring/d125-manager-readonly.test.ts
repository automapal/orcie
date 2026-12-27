// #1317 item 1 (lead #347): a D125 manager reads the reminders, promises, tasks and activity of the agents they manage, filtered
// to those agents in SQL (so paging and limits stay right). Another person's agent answers 404, as does every list for a member
// who manages nobody; both are audited owner.refused. Every write on these lists stays owner-only. [automapal-orcie-be-3]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteActivity } from "../../src/adapters/sqlite-activity.js";
import { openSqliteReminders } from "../../src/adapters/sqlite-reminders.js";
import { openSqliteTasks } from "../../src/adapters/sqlite-tasks.js";
import { openSqliteUsage } from "../../src/adapters/sqlite-usage.js";

let srv: RunningServer | undefined; let dir = "";
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function login(as: unknown): Promise<S & { id: string }> {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}

/** Each route, the key of its list in the body, and how to read the agent of a row. */
const LISTS = [["/api/reminders", "reminders"], ["/api/promises", "promises"], ["/api/tasks", "tasks"], ["/api/activity", "entries"]] as const;

/** Mia manages echo; Zed is another agent with newer rows of every kind; Nia is a member who manages nobody. */
async function setup(opts: { miaCanSend?: boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d125-ro-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await login({ as: "owner" });
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Team", agentIds: ["echo"] }))).id as string;
  const member = async (email: string, canSend: boolean) => {
    const p = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${p.id}/access`, { role: "member", canSend, rooms: [room] })).status).toBe(200);
    return p;
  };
  const mia = await member("mia@example.com", opts.miaCanSend ?? true);
  const nia = await member("nia@example.com", true);
  const first = await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id } });
  const confirmAgents = first.status === 409 ? ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id) : undefined;
  if (confirmAgents) expect((await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id }, confirmAgents })).status).toBe(200);
  const other = (await json(await call(owner, "POST", "/api/agents", { name: "Zed", providerId: "fake" }))).id as string;
  // echo's rows first, then Zed's, so Zed's are the newest of every kind (a filter applied after LIMIT would show none of echo's).
  const now = Date.now(), later = new Date(now + 86_400_000);
  const r = openSqliteReminders(dir, "default"), t = openSqliteTasks(dir, "default"), a = openSqliteActivity(dir, "default");
  let n = 0;
  for (const agentId of ["echo", other]) {
    const at = new Date(now + ++n * 1000);
    expect(r.addReminder(agentId, `note ${agentId}`, later, at)).not.toBe("limit");
    expect(r.addPromise(agentId, `promise ${agentId}`, later, at)).not.toBe("limit");
    expect(t.add({ agentId, source: "user", title: `task ${agentId}`, text: "t", dueAt: later, held: false }, at)).not.toBe("limit");
    a.start({ callId: `c${n}`, turnId: `t${n}`, agentId, conversationId: room, tool: "remember", summary: `call ${agentId}` }, at);
  }
  r.close(); t.close?.(); a.close();
  const agentsOf = async (s: S, path: string, key: string) => {
    const res = await call(s, "GET", path);
    expect(`${path} ${res.status}`).toBe(`${path} 200`);
    return [...new Set(((await json(res))[key] as Array<{ agentId: string }>).map((x) => x.agentId))].sort();
  };
  const refused = async () => ((await json(await call(owner, "GET", "/api/audit?kind=owner.refused"))).entries as Array<{ agentId?: string; detail: string }>).reverse();
  return { owner, mia, nia, room, other, agentsOf, refused };
}

describe("#1317 item 1: a manager reads their managed agents' reminders, promises, tasks and activity", () => {
  it("each list holds the managed agent's rows only, even when another agent's rows are newer (limit 1); the owner sees both", async () => {
    const { owner, mia, other, agentsOf } = await setup();
    for (const [path, key] of LISTS) {
      expect(await agentsOf(owner, path, key)).toEqual([other, "echo"].sort());
      expect(await agentsOf(mia, path, key)).toEqual(["echo"]);
      expect(await agentsOf(mia, `${path}?agentId=echo`, key)).toEqual(["echo"]);
    }
    expect(await agentsOf(mia, "/api/activity?limit=1", "entries")).toEqual(["echo"]);
    expect(await agentsOf(mia, "/api/reminders?state=all", "reminders")).toEqual(["echo"]);
    expect(await agentsOf(mia, "/api/promises?state=all", "promises")).toEqual(["echo"]);
    expect(await agentsOf(mia, "/api/tasks?state=queued", "tasks")).toEqual(["echo"]);
  });

  it("a read-only manager (canSend off) reads the lists too", async () => {
    const { mia, agentsOf } = await setup({ miaCanSend: false });
    for (const [path, key] of LISTS) expect(await agentsOf(mia, path, key)).toEqual(["echo"]);
  });

  it("another person's agent, or an unknown one, answers 404 on every list, audited owner.refused", async () => {
    const { mia, other, refused } = await setup();
    for (const [path] of LISTS) {
      for (const agentId of [other, "nobody"]) {
        const res = await call(mia, "GET", `${path}?agentId=${agentId}`);
        expect(`${path}?agentId=${agentId} ${res.status} ${await res.text()}`).toBe(`${path}?agentId=${agentId} 404 {"error":"not_found"}`);
        expect((await refused()).at(-1)).toMatchObject({ agentId, detail: `GET ${path} (not managed)` });
      }
    }
  });

  it("a member who manages nobody gets 404 on every list, audited owner.refused", async () => {
    const { nia, refused } = await setup();
    for (const [path] of LISTS) {
      const res = await call(nia, "GET", path);
      expect(`${path} ${res.status} ${await res.text()}`).toBe(`${path} 404 {"error":"not_found"}`);
      expect((await refused()).at(-1)).toMatchObject({ detail: `GET ${path} (not managed)` });
    }
  });

  it("activity and reminders from a conversation the manager can't see stay hidden (owner DM, ungranted room); a granted room's and an unbound reminder show (lead #5892)", async () => {
    const { owner, mia } = await setup();
    const dm = (await json(await call(owner, "GET", "/api/agents"))).agents.find((x: { id: string }) => x.id === "echo").dmId as string;
    const hidden = (await json(await call(owner, "POST", "/api/rooms", { title: "Private", agentIds: ["echo"] }))).id as string;
    const now = Date.now(), later = new Date(now + 86_400_000);
    const r = openSqliteReminders(dir, "default"), a = openSqliteActivity(dir, "default");
    // The hidden rows are the newest, so a filter applied after LIMIT would show nothing at limit 1.
    for (const [i, cid] of [dm, hidden].entries()) {
      const at = new Date(now + 10_000 + i * 1000);
      expect(r.addReminder("echo", `secret ${cid}`, later, at, cid)).not.toBe("limit");
      a.start({ callId: `h${i}`, turnId: `th${i}`, agentId: "echo", conversationId: cid, tool: "remember", summary: `secret ${cid}` }, at);
      a.attachReply(`th${i}`, 7);
    }
    r.close(); a.close();
    const entries = (await json(await call(mia, "GET", "/api/activity"))).entries as Array<{ summary: string; conversationId: string }>;
    expect(entries.map((e) => e.summary)).toEqual(["call echo"]);
    expect((await json(await call(mia, "GET", "/api/activity?limit=1"))).entries.map((e: { summary: string }) => e.summary)).toEqual(["call echo"]);
    for (const cid of [dm, hidden]) {
      expect((await json(await call(mia, "GET", `/api/activity?conversationId=${cid}`))).entries).toEqual([]);
      expect((await json(await call(mia, "GET", `/api/activity?conversationId=${cid}&replySeq=7`))).entries).toEqual([]);
    }
    for (const q of ["", "?state=all"]) expect((await json(await call(mia, "GET", `/api/reminders${q}`))).reminders.map((x: { note: string }) => x.note)).toEqual(["note echo"]);
    // The owner still sees every row.
    expect((await json(await call(owner, "GET", "/api/activity?agentId=echo"))).entries).toHaveLength(3);
    expect((await json(await call(owner, "GET", "/api/reminders?agentId=echo"))).reminders).toHaveLength(3);
  });

  it("other writes stay owner-only: a manager's reminder cancel, task create, approve and retry answer 404 and change nothing", async () => {
    const { owner, mia } = await setup();
    const rem = (await json(await call(mia, "GET", "/api/reminders"))).reminders[0].id as string;
    const task = (await json(await call(mia, "GET", "/api/tasks"))).tasks[0].id as string;
    for (const [m, path, body] of [["DELETE", `/api/reminders/${rem}`, undefined], ["POST", "/api/tasks", { agentId: "echo", title: "x", text: "x" }],
      ["POST", `/api/tasks/${task}/approve`, {}], ["POST", `/api/tasks/${task}/retry`, {}]] as const) {
      const res = await call(mia, m, path, body);
      expect(`${m} ${path} ${res.status}`).toBe(`${m} ${path} 404`);
    }
    expect((await json(await call(owner, "GET", "/api/reminders?agentId=echo"))).reminders.map((x: { id: string }) => x.id)).toEqual([rem]);
    expect((await json(await call(owner, "GET", "/api/tasks?agentId=echo"))).tasks).toMatchObject([{ id: task, state: "queued", cancelled: false }]);
  });
});

// #1317 decision 3 and Usage (lead #349) [automapal-orcie-be-3]: a manager cancels a managed agent's task (create, approve and retry
// stay the owner's), and reads Usage counted over the managed agents' rows only.
describe("#1317 decision 3: a manager cancels a managed agent's task", () => {
  const taskOf = async (s: S, agentId: string) => (await json(await call(s, "GET", `/api/tasks?agentId=${agentId}`))).tasks[0] as { id: string; state: string; cancelled: boolean };

  it("the manager cancels echo's task; it is blocked, cancelled and audited task.cancel", async () => {
    const { owner, mia } = await setup();
    const task = (await taskOf(owner, "echo")).id;
    const res = await call(mia, "POST", `/api/tasks/${task}/cancel`, {});
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ id: task, agentId: "echo", cancelled: true, state: "blocked" });
    expect(await taskOf(owner, "echo")).toMatchObject({ id: task, cancelled: true });
    const audit = (await json(await call(owner, "GET", "/api/audit?kind=task.cancel"))).entries as Array<{ agentId?: string; detail: string }>;
    expect(audit.some((e) => e.agentId === "echo" && e.detail === task)).toBe(true);
  });

  it("another person's agent's task, or an unknown one, answers 404 audited owner.refused and stays queued", async () => {
    const { owner, mia, other, refused } = await setup();
    const task = (await taskOf(owner, other)).id;
    for (const [id, agentId] of [[task, other], ["t-000000000000", undefined]] as const) {
      const res = await call(mia, "POST", `/api/tasks/${id}/cancel`, {});
      expect(`${res.status} ${await res.text()}`).toBe(`404 {"error":"not_found"}`);
      const last = (await refused()).at(-1)!;
      expect(last.detail).toBe("POST /api/tasks/:id/cancel (not managed)");
      expect(last.agentId).toBe(agentId);
    }
    expect(await taskOf(owner, other)).toMatchObject({ id: task, state: "queued", cancelled: false });
  });

  it("a member who manages nobody gets 404, and a read-only manager 403 cannot_send; both audited, nothing changes", async () => {
    const { owner, nia, refused } = await setup();
    const task = (await taskOf(owner, "echo")).id;
    expect((await call(nia, "POST", `/api/tasks/${task}/cancel`, {})).status).toBe(404);
    expect((await refused()).at(-1)).toMatchObject({ agentId: "echo", detail: "POST /api/tasks/:id/cancel (not managed)" });
    await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true });
    const ro = await setup({ miaCanSend: false });
    const t2 = (await taskOf(ro.owner, "echo")).id;
    const res = await call(ro.mia, "POST", `/api/tasks/${t2}/cancel`, {});
    expect(`${res.status} ${(await json(res)).error}`).toBe("403 cannot_send");
    expect((await ro.refused()).at(-1)).toMatchObject({ agentId: "echo", detail: "POST /api/tasks/:id/cancel (cannot send)" });
    expect(await taskOf(ro.owner, "echo")).toMatchObject({ id: t2, state: "queued", cancelled: false });
  });
});

describe("#1317: Usage for a manager, read-only and over their managed agents only", () => {
  const seed = (agents: string[], person: string) => {
    const u = openSqliteUsage(dir, "default"), day = new Date().toISOString().slice(0, 10);
    for (const agentId of agents) u.add({ day, personKey: person, agentId, providerId: "fake", model: "m", turns: 2, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 5, estTurns: 0 });
    u.close();
  };

  it("the manager's Usage holds echo's rows only; the owner's holds both", async () => {
    const { owner, mia, other } = await setup();
    seed(["echo", other], owner.id);
    const agentsIn = async (s: S) => {
      const res = await call(s, "GET", "/api/usage?range=today");
      expect(res.status).toBe(200);
      const v = await json(res);
      return { agents: (v.agents as Array<{ key: string }>).map((a) => a.key).sort(), pairs: (v.pairs as Array<{ agent: string }>).map((p) => p.agent).sort() };
    };
    expect(await agentsIn(owner)).toEqual({ agents: [other, "echo"].sort(), pairs: [other, "echo"].sort() });
    expect(await agentsIn(mia)).toEqual({ agents: ["echo"], pairs: ["echo"] });
  });

  it("a member who manages nobody gets 404, audited owner.refused; a bad range is still 400", async () => {
    const { nia, mia, refused } = await setup();
    const res = await call(nia, "GET", "/api/usage");
    expect(`${res.status} ${await res.text()}`).toBe(`404 {"error":"not_found"}`);
    expect((await refused()).at(-1)).toMatchObject({ detail: "GET /api/usage (not managed)" });
    expect((await call(mia, "GET", "/api/usage?range=year")).status).toBe(400);
  });
});
