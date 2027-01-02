// #1672 slice 2 [automapal-orcie-be-3] (docs/design/d1672-policies.md §6, §7, §9, §12): the policy evaluator. Deny wins, the
// built-in defaults match today's access, the §5 ceilings hold whatever a row says, role_perms_off migrates once into role
// denies, and the member routes read their verb and resource from the route table.
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { BUILTIN_DEFAULTS, evaluate, type Subject } from "../../src/domain/policies.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

let dir = "", srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string; id: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const boot = async () => { srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); };
const newDir = () => { dir = mkdtempSync(join(tmpdir(), "orcie-1672-")); dirs.push(dir); };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function login(as: unknown): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}

/** Writes policy rows straight into orcie.db and bumps the version, as slice 3's API will; the server reads them per request. */
function db() {
  const d = new DatabaseSync(join(dir, "orcie.db"));
  d.exec(`PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS policies (workspace_id TEXT NOT NULL, id TEXT NOT NULL, principal_kind TEXT NOT NULL, principal_id TEXT NOT NULL,
      effect TEXT NOT NULL, perm TEXT NOT NULL, resource TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, id), UNIQUE (workspace_id, principal_kind, principal_id, effect, perm, resource));
    CREATE TABLE IF NOT EXISTS policy_version (workspace_id TEXT PRIMARY KEY, version INTEGER NOT NULL);`);
  return d;
}
let seq = 0;
function policy(principal: string, effect: "allow" | "deny", perm: string, resource: string): string {
  const [kind, pid] = principal.split(":") as [string, string];
  const id = `t${++seq}`;
  const d = db();
  try {
    d.prepare("INSERT INTO policies VALUES ('default',?,?,?,?,?,?,'test',?)").run(id, kind, pid, effect, perm, resource, Date.now());
    d.exec("INSERT INTO policy_version VALUES ('default', 1) ON CONFLICT(workspace_id) DO UPDATE SET version=version+1");
  } finally { d.close(); }
  return id;
}
function revoke(id: string) {
  const d = db();
  try { d.prepare("DELETE FROM policies WHERE id=?").run(id); d.exec("UPDATE policy_version SET version=version+1"); } finally { d.close(); }
}

/** An owner; room "Open" (echo) granted to Mia and room "Back" not; agents B and C; Mia a member who may send. */
async function world(opts: { canSend?: boolean; manages?: string[] } = {}) {
  newDir();
  await boot();
  const owner = await login({ as: "owner" });
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
  const back = (await json(await call(owner, "POST", "/api/rooms", { title: "Back", agentIds: ["echo"] }))).id as string;
  const B = (await json(await call(owner, "POST", "/api/agents", { name: "Bea", providerId: "fake" }))).id as string;
  const C = (await json(await call(owner, "POST", "/api/agents", { name: "Cal", providerId: "fake" }))).id as string;
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: opts.canSend ?? true, rooms: [room] })).status).toBe(200);
  const ids: Record<string, string> = { B, C };
  for (const name of opts.manages ?? []) {
    const aid = ids[name]!;
    const first = await call(owner, "PATCH", `/api/agents/${aid}`, { org: { managerPerson: mia.id } });
    const confirmAgents = first.status === 409 ? ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id) : undefined;
    if (confirmAgents) expect((await call(owner, "PATCH", `/api/agents/${aid}`, { org: { managerPerson: mia.id }, confirmAgents })).status).toBe(200);
    else expect(first.status).toBe(200);
  }
  const audit = async () => JSON.stringify(await json(await call(owner, "GET", "/api/audit?limit=200")));
  return { owner, mia, room, back, B, C, audit };
}
const limits = (s: S, aid: string) => call(s, "PUT", `/api/agents/${aid}/limits`, { dailyTokens: 2000 });

describe("#1672 evaluate (§6)", () => {
  const mia: Subject = { id: "p1", role: "member", approved: true, canPost: true, grantedRooms: ["r1"], grantedAgents: ["g1"], managedAgents: ["m1"] };
  const agent = (id: string) => ({ kind: "agent" as const, id });
  it("the built-in defaults are today's access, with no room.manage for member", () => {
    expect(evaluate([], mia, "room.read", { kind: "room", id: "r1" })).toEqual({ ok: true, reach: true });
    expect(evaluate([], mia, "room.read", { kind: "room", id: "r2" })).toMatchObject({ ok: false, reason: "no_allow", reach: false });
    expect(evaluate([], mia, "agent.configure", agent("m1")).ok).toBe(true);
    expect(evaluate([], mia, "agent.configure", agent("g1")).ok).toBe(false); // granted is list-only
    expect(evaluate([], mia, "agent.view", agent("g1")).ok).toBe(true);
    expect(BUILTIN_DEFAULTS.member.some((d) => d.perm === "room.manage")).toBe(false);
    const viewer = { ...mia, role: "viewer", canPost: false };
    expect(evaluate([], viewer, "room.post", { kind: "room", id: "r1" }).ok).toBe(false);
    expect(evaluate([], viewer, "agent.run", agent("m1")).ok).toBe(false);
  });
  it("deny wins over an allow and over the defaults; an allow widens; reach follows an allow", () => {
    const allowB = { principalKind: "person", principalId: "p1", effect: "allow", perm: "agent.configure", resource: "agent:b" };
    const denyAll = { principalKind: "role", principalId: "member", effect: "deny", perm: "agent.configure", resource: "*" };
    expect(evaluate([allowB], mia, "agent.configure", agent("b"))).toEqual({ ok: true, reach: true });
    expect(evaluate([allowB], mia, "agent.configure", agent("c"))).toMatchObject({ ok: false, reason: "no_allow", reach: true });
    expect(evaluate([allowB, denyAll], mia, "agent.configure", agent("b"))).toMatchObject({ ok: false, reason: "deny" });
    expect(evaluate([denyAll], mia, "agent.configure", agent("m1"))).toMatchObject({ ok: false, reason: "deny", reach: true });
    expect(evaluate([allowB], { ...mia, canPost: false }, "agent.configure", agent("b"))).toMatchObject({ ok: false, reason: "cannot_send" });
    expect(evaluate([allowB], { ...mia, approved: false }, "agent.configure", agent("b"))).toMatchObject({ ok: false, reason: "identity" });
  });
  it("ceilings: owner-only verbs, DMs and the owner role are never read; a group row reads only for its members", () => {
    const rows = [
      { principalKind: "person", principalId: "p1", effect: "allow", perm: "vault.use", resource: "*" },
      { principalKind: "person", principalId: "p1", effect: "allow", perm: "room.read", resource: "*" },
      { principalKind: "group", principalId: "eng", effect: "allow", perm: "agent.run", resource: "*" },
      { principalKind: "role", principalId: "owner", effect: "deny", perm: "room.read", resource: "*" },
    ];
    expect(evaluate(rows, mia, "vault.use" as never, { kind: "workspace", id: "default" })).toMatchObject({ ok: false, reason: "ceiling" });
    expect(evaluate(rows, mia, "room.read", { kind: "room", id: "dm-x", dm: true })).toMatchObject({ ok: false, reason: "ceiling", reach: false });
    expect(evaluate(rows, mia, "room.read", { kind: "room", id: "r9" }).ok).toBe(true);
    expect(evaluate(rows, mia, "agent.run", agent("z")).ok).toBe(false);
    expect(evaluate(rows, { ...mia, role: "owner" }, "room.read", { kind: "room", id: "r9" }).ok).toBe(true);
    expect(evaluate([{ principalKind: "person", principalId: "p1", effect: "allow", perm: "agent.run", resource: "room:r1" }], mia, "agent.run", agent("z")).ok).toBe(false); // resource must fit the verb
  });
  // #1672 criterion 5 [automapal-orcie-be-3] (d1672 §2): group rows apply to a subject whose groups name them.
  it("a group allow reaches only the subject in that group, and unions with role and person rows", () => {
    const eng = { principalKind: "group", principalId: "acme:eng", effect: "allow", perm: "agent.run", resource: "agent:z" };
    const inEng: Subject = { ...mia, groups: ["acme:ops", "acme:eng"] };
    expect(evaluate([eng], inEng, "agent.run", agent("z"))).toMatchObject({ ok: true });
    expect(evaluate([eng], { ...mia, groups: ["acme:ops"] }, "agent.run", agent("z"))).toMatchObject({ ok: false, reason: "no_allow", reach: false });
    expect(evaluate([eng], { ...mia, groups: ["other:eng"] }, "agent.run", agent("z")).ok).toBe(false); // the source is part of the id
    expect(evaluate([eng], mia, "agent.run", agent("z")).ok).toBe(false); // no groups: none apply
    expect(evaluate([eng], inEng, "agent.run", agent("y"))).toMatchObject({ ok: false, reason: "no_allow", reach: true });
    const roleY = { principalKind: "role", principalId: "member", effect: "allow", perm: "agent.run", resource: "agent:y" };
    const personX = { principalKind: "person", principalId: "p1", effect: "allow", perm: "agent.run", resource: "agent:x" };
    for (const id of ["x", "y", "z", "m1"]) expect(evaluate([eng, roleY, personX], inEng, "agent.run", agent(id)).ok).toBe(true);
    expect(evaluate([eng], { ...inEng, canPost: false }, "agent.run", agent("z"))).toMatchObject({ ok: false, reason: "cannot_send" });
    expect(evaluate([eng], { ...inEng, approved: false }, "agent.run", agent("z"))).toMatchObject({ ok: false, reason: "identity" });
  });
  it("deny wins across groups, roles and people", () => {
    const allow = (kind: string, id: string) => ({ principalKind: kind, principalId: id, effect: "allow", perm: "agent.run", resource: "agent:z" });
    const denyEng = { principalKind: "group", principalId: "acme:eng", effect: "deny", perm: "agent.run", resource: "*" };
    const inEng: Subject = { ...mia, groups: ["acme:eng"] };
    for (const a of [allow("person", "p1"), allow("role", "member"), allow("group", "acme:ops")]) {
      expect(evaluate([a, denyEng], { ...inEng, groups: ["acme:eng", "acme:ops"] }, "agent.run", agent("z"))).toMatchObject({ ok: false, reason: "deny", reach: true });
    }
    expect(evaluate([denyEng], inEng, "agent.run", agent("m1"))).toMatchObject({ ok: false, reason: "deny", reach: true }); // over a built-in default too
    expect(evaluate([denyEng], { ...mia, groups: ["acme:ops"] }, "agent.run", agent("m1")).ok).toBe(true); // not in the group: not denied
    const denyPerson = { principalKind: "person", principalId: "p1", effect: "deny", perm: "agent.run", resource: "agent:z" };
    expect(evaluate([allow("group", "acme:eng"), denyPerson], inEng, "agent.run", agent("z"))).toMatchObject({ ok: false, reason: "deny" });
  });
});

describe("#1672 §12 over HTTP", () => {
  it("1: an agent.configure allow on B lets a member set B's limits; C answers 403 forbidden_perm naming the verb", async () => {
    const w = await world();
    expect((await limits(w.mia, w.B)).status).toBe(404); // nothing yet: today's answer
    policy(`person:${w.mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    expect((await limits(w.mia, w.B)).status).toBe(200);
    const r = await limits(w.mia, w.C);
    expect(r.status).toBe(403);
    expect(await json(r)).toEqual({ error: "forbidden_perm", code: "forbidden_perm", perm: "agent.configure", resource: `agent:${w.C}` });
    expect(await w.audit()).toContain(`PUT /api/agents/:id/limits (no perm agent.configure agent:${w.C})`);
  });

  it("2: deny wins: a manager of B and C denied agent.run on B can pause C, not B", async () => {
    const w = await world({ manages: ["B", "C"] });
    policy(`person:${w.mia.id}`, "deny", "agent.run", `agent:${w.B}`);
    const r = await call(w.mia, "POST", `/api/agents/${w.B}/pause`, {});
    expect(r.status).toBe(403);
    expect(await json(r)).toMatchObject({ code: "forbidden_perm", perm: "agent.run", resource: `agent:${w.B}` });
    expect((await call(w.mia, "POST", `/api/agents/${w.C}/pause`, {})).status).toBe(200);
    // a role deny on `*` covers every managed agent; the same manager still configures (another verb)
    policy("role:member", "deny", "agent.run", "*");
    expect((await call(w.mia, "POST", `/api/agents/${w.C}/resume`, {})).status).toBe(403);
    expect((await limits(w.mia, w.C)).status).toBe(200);
  });

  it("3: revoking the allow takes effect on the next request", async () => {
    const w = await world();
    const id = policy(`person:${w.mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    expect((await limits(w.mia, w.B)).status).toBe(200);
    revoke(id);
    expect((await limits(w.mia, w.B)).status).toBe(404);
  });

  it("4: room.read on `*` reads a room not granted; a DM stays out of reach; a room deny hides a granted room", async () => {
    const w = await world();
    expect((await call(w.mia, "GET", `/api/conversations/${w.back}/messages`)).status).toBe(404);
    policy(`person:${w.mia.id}`, "allow", "room.read", "*");
    expect((await call(w.mia, "GET", `/api/conversations/${w.back}/messages`)).status).toBe(200);
    expect(((await json(await call(w.mia, "GET", "/api/conversations"))).conversations as Array<{ id: string }>).map((c) => c.id)).toContain(w.back);
    expect((await call(w.mia, "GET", "/api/conversations/dm-echo/messages")).status).toBe(404);
    // posting is another verb: the read allow does not let her post in the room she was not granted
    expect((await call(w.mia, "POST", `/api/conversations/${w.back}/messages`, { text: "hi", clientMessageId: "x1" })).status).toBeGreaterThanOrEqual(400);
    policy(`person:${w.mia.id}`, "deny", "room.read", `room:${w.room}`);
    expect((await call(w.mia, "GET", `/api/conversations/${w.room}/messages`)).status).toBe(404);
  });

  it("5: role_perms_off migrates once into role denies on `*`; the old table stays, unwritten", async () => {
    newDir();
    mkdirSync(dir, { recursive: true });
    const d = new DatabaseSync(join(dir, "orcie.db"));
    d.exec(`CREATE TABLE role_perms_off (workspace_id TEXT NOT NULL, role TEXT NOT NULL, perm TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, role, perm));
      INSERT INTO role_perms_off VALUES ('default','member','agents.manage','2026-12-01T00:00:00Z'), ('default','viewer','rooms.read','2026-12-01T00:00:00Z');`);
    d.close();
    await boot();
    const rows = () => {
      const x = new DatabaseSync(join(dir, "orcie.db"));
      try {
        return {
          denies: (x.prepare("SELECT principal_kind k, principal_id p, effect e, perm, resource r, created_by c FROM policies ORDER BY principal_id, perm").all() as any[]).map((r) => `${r.k}:${r.p} ${r.e} ${r.perm} ${r.r} ${r.c}`),
          version: (x.prepare("SELECT version FROM policy_version WHERE workspace_id='default'").get() as any)?.version,
          off: (x.prepare("SELECT COUNT(*) n FROM role_perms_off").get() as any).n,
        };
      } finally { x.close(); }
    };
    expect(rows()).toEqual({
      denies: ["role:member deny agent.configure * migration", "role:member deny agent.run * migration", "role:member deny agent.share * migration", "role:member deny room.manage * migration", "role:viewer deny room.read * migration"],
      version: 1, off: 2,
    });
    const owner = await login({ as: "owner" });
    const roles = (await json(await call(owner, "GET", "/api/roles"))).roles;
    expect(roles[1].perms).toEqual(["rooms.read", "rooms.post", "agents.view"]);
    expect(roles).toHaveLength(2); // D3667 slice 1 (Q192) [automapal-orcie-fe]: the viewer deny migrates, but viewer is not on the wire
    await srv!.stop(); srv = undefined;
    await boot();
    expect(rows()).toMatchObject({ version: 1, off: 2 });
    expect(rows().denies).toHaveLength(5); // agents.manage also covers agent.share since #1659 slice 1
  });

  it("6: adding an agent to a room: a granted room and a managed agent as today; room.manage deny 403; agent.configure allow adds an unmanaged agent", async () => {
    const w = await world({ manages: ["B"] });
    const add = (room: string, agentId: string) => call(w.mia, "POST", `/api/rooms/${room}/agents`, { agentId });
    expect((await add(w.room, w.B)).status).toBe(201);
    expect((await add(w.back, w.B)).status).toBe(404); // not granted: unchanged
    expect((await add(w.room, w.C)).status).toBe(404); // not managed: unchanged
    policy(`person:${w.mia.id}`, "allow", "agent.configure", `agent:${w.C}`);
    expect((await add(w.room, w.C)).status).toBe(201);
    policy(`person:${w.mia.id}`, "deny", "room.manage", `room:${w.room}`);
    const r = await add(w.room, w.B);
    expect(r.status).toBe(403);
    expect(await json(r)).toMatchObject({ code: "forbidden_perm", perm: "room.manage", resource: `room:${w.room}` });
  });

  it("7: an agent.run allow on an unmanaged agent reaches its requests and task cancel", async () => {
    const w = await world();
    await ctl("POST", "/api/test/script", { replies: [{ text: "asking", tools: [{ name: "ask_owner", args: { kind: "decision", title: "Which?", options: ["A", "B"] } }] }] });
    const dmB = ((await json(await call(w.owner, "GET", "/api/agents"))).agents as Array<{ id: string; dmId: string }>).find((a) => a.id === w.B)!.dmId;
    expect((await call(w.owner, "POST", `/api/conversations/${dmB}/messages`, { text: "ask", clientMessageId: "q1" })).status).toBe(201);
    await srv!.idle();
    const req = ((await json(await call(w.owner, "GET", "/api/requests?state=all"))).requests as Array<{ id: number; agentId: string }>).find((r) => r.agentId === w.B)!.id;
    const task = async (aid: string) => (await json(await call(w.owner, "POST", "/api/tasks", { agentId: aid, title: "t", text: "do it", dueAt: "2099-01-01T00:00:00Z" }))).id ?? "";
    const tB = await task(w.B), tC = await task(w.C);
    expect((await call(w.mia, "POST", `/api/requests/${req}/dismiss`, {})).status).toBe(404);
    expect((await call(w.mia, "POST", `/api/tasks/${tB}/cancel`, {})).status).toBe(404);
    policy(`person:${w.mia.id}`, "allow", "agent.run", `agent:${w.B}`);
    expect((await call(w.mia, "POST", `/api/tasks/${tB}/cancel`, {})).status).toBe(200);
    const c = await call(w.mia, "POST", `/api/tasks/${tC}/cancel`, {});
    expect(c.status).toBe(403);
    expect(await json(c)).toMatchObject({ code: "forbidden_perm", perm: "agent.run", resource: `agent:${w.C}` });
    expect((await call(w.mia, "POST", `/api/requests/${req}/dismiss`, {})).status).toBe(200);
  });

  it("8: canSend off refuses an allowed agent.configure with cannot_send", async () => {
    const w = await world({ canSend: false });
    policy(`person:${w.mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    const r = await limits(w.mia, w.B);
    expect(r.status).toBe(403);
    expect((await json(r)).code).toBe("cannot_send");
  });
});

// #1672 slice 2 [automapal-orcie-be-3] (lead #7792): canSee over many conversations reads the agents (and walks the D125 chart)
// once per pass, so the lists stay O(conversations + agents): the reads per request do not grow with the conversations.
describe("#1672 canSee cost", () => {
  it("a manager's lists read the agents a fixed number of times, however many rooms they see", async () => {
    const w = await world({ manages: ["B", "C"] });
    const rooms = [w.room];
    const grow = async (n: number) => {
      for (let i = 0; i < n; i++) rooms.push((await json(await call(w.owner, "POST", "/api/rooms", { title: `R${rooms.length}`, agentIds: ["echo"] }))).id);
      expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms })).status).toBe(200);
    };
    const store = srv!.store as { agents: () => unknown };
    const real = store.agents.bind(store);
    let reads = 0;
    store.agents = () => { reads++; return real(); };
    // The server's own timers (the 3 s provider poll, the 5 s reminder tick) also read the agents, and under load one can land
    // inside a request and add to its count. Background reads only ever add, so the fewest reads over a few tries is the request's own cost.
    const cost = async () => {
      const out: number[] = [];
      for (const path of ["/api/reminders", "/api/activity", "/api/conversations"]) {
        let least = Infinity;
        for (let i = 0; i < 5; i++) {
          reads = 0;
          if (i === 0) setImmediate(() => store.agents()); // a stray timer read inside the first try, as the timers do under load
          const r = await call(w.mia, "GET", path);
          expect(r.status).toBe(200);
          await r.arrayBuffer();
          least = Math.min(least, reads);
        }
        out.push(least);
      }
      return out;
    };
    await grow(3);
    await cost(); // the member DMs are made on the first list
    const few = await cost();
    await grow(40);
    const many = await cost();
    expect((await json(await call(w.mia, "GET", "/api/conversations"))).conversations.length).toBeGreaterThanOrEqual(44);
    expect(many).toEqual(few);
    expect(many).toEqual([2, 2, 2]); // one read for the request's own check (the manager set, the member DMs), one for the whole pass
  });
});
