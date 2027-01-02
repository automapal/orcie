// #1672 slice 2 [automapal-orcie-be-3] (docs/design/d1672-policies.md §6, §7, §9, §12): the policy evaluator. Deny wins, the
// built-in defaults match today's access, the §5 ceilings hold whatever a row says, role_perms_off migrates once into role
// denies, and the member routes read their verb and resource from the route table.
// D3667 slice 2 [automapal-orcie-be-2] (lead RULING #9607): the evaluator stays as the engine behind the two fixed roles, so its
// unit tests stay; the §12 HTTP tests wrote stored policy rows, which the server no longer reads, and are gone.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { BUILTIN_DEFAULTS, evaluate, type Subject } from "../../src/domain/policies.js";

let dir = "", srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string; id: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const boot = async () => { srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); };
const newDir = () => { dir = mkdtempSync(join(tmpdir(), "orcie-1672-")); dirs.push(dir); };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function login(as: unknown): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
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
