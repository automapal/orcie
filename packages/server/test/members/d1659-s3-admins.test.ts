// #1659 slice 3 [automapal-orcie-be-4] (docs/design/d1659-agent-sharing.md §6, §10, §14): room admins. The creator, the people
// appointed with (person, allow, room.manage, room:R), and the owners add and remove people and agents; adding either keeps
// every reader's reach to the room's agents. On main the admins routes 404 (members) or 501 (owner), and a member can't add a person.
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

type S = { cookie: string; csrf: string };
type P = S & { id: string };
const j = (r: Response) => r.json() as Promise<any>;
const g = (see: boolean, talk: boolean, execute: boolean) => ({ see, talk, execute });

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d1659s3-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d1659s3k-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), external: { host: "127.0.0.1", port: 0 } });
  const owner = await ownerSession(srv.url, dir, true);
  const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const person = async (email: string, rooms: string[] = [], role: "member" | "viewer" = "member"): Promise<P> => {
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    const csrf = ((await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))) as { csrfToken: string }).csrfToken;
    const id = ((await j(await call(owner, "GET", "/api/people"))).people as Array<{ id: string; email: string }>).find((p) => p.email === email)!.id;
    expect((await call(owner, "POST", `/api/people/${id}/approve`, { role, canSend: role === "member", rooms })).status).toBe(200);
    return { cookie, csrf, id };
  };
  const r = await call(owner, "POST", "/api/agents/external", { name: "Ada" });
  expect(r.status).toBe(201);
  const ada = { id: (await j(r)).agent.id as string };
  const room = async (agentIds: string[] = []) => (await j(await call(owner, "POST", "/api/rooms", { title: "Ops", agentIds }))).id as string;
  const share = (people: Array<{ id: string }>) => call(owner, "PUT", `/api/agents/${ada.id}/sharing`, { people: people.map((p) => ({ id: p.id, ...g(true, true, false) })), rooms: [], workspace: null });
  const admin = (s: S, ops: string, pid: string, method: "PUT" | "DELETE" = "PUT") => call(s, method, `/api/rooms/${ops}/admins/${pid}`);
  const addPerson = (s: S, ops: string, personId: string) => call(s, "POST", `/api/rooms/${ops}/members`, { personId });
  const sees = async (s: S, ops: string) => ((await j(await call(s, "GET", "/api/conversations"))).conversations as Array<{ id: string }>).some((c) => c.id === ops);
  const audit = async (kind: string) => ((await j(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
  return { owner, call, person, ada, room, share, admin, addPerson, sees, audit };
}

describe("#1659 slice 3: room admins", () => {
  it("Rae, an admin of #ops but not Ada's sharer, can't add Ada until every reader talks to her, nor share her", async () => {
    const { owner, call, person, ada, room, share, admin, audit } = await boot();
    const ops = await room();
    const rae = await person("rae@example.com", [ops]), ben = await person("ben@example.com", [ops]);
    expect((await admin(owner, ops, rae.id)).status).toBe(204);
    expect(await audit("room.admin")).toEqual([`+${rae.id} ${ops} (by owner)`]);
    // Rae can talk to Ada; Ben, who reads #ops, can't.
    expect((await share([rae])).status).toBe(204);

    const add = await call(rae, "POST", `/api/rooms/${ops}/members`, { agentId: ada.id });
    const body = await j(add);
    expect([add.status, body.code, body.members.length]).toEqual([403, "agent_not_shared", 1]);
    const put = await call(rae, "PUT", `/api/agents/${ada.id}/sharing`, { people: [{ id: ben.id, ...g(true, true, true) }], rooms: [], workspace: null });
    expect([put.status, (await j(put))]).toEqual([403, expect.objectContaining({ code: "forbidden_perm", perm: "agent.share" })]);

    // Once the owner shares Ada with Ben too, Rae's add goes through and is audited.
    expect((await share([rae, ben])).status).toBe(204);
    expect((await call(rae, "POST", `/api/rooms/${ops}/members`, { agentId: ada.id })).status).toBe(200);
    expect(await audit("room.member")).toContain(`+${ada.id} ${ops} (by ${rae.id})`);
    // Rae removes her again.
    expect((await call(rae, "DELETE", `/api/rooms/${ops}/members/${ada.id}`)).status).toBe(204);
    expect(await audit("room.member")).toContain(`-${ada.id} ${ops} (by ${rae.id})`);
  });

  it("Rae appoints Sam, Sam adds a person; only an owner removes the creator; non-admins are refused", async () => {
    const { owner, call, person, room, admin, addPerson, sees, audit } = await boot();
    const ops = await room();
    const rae = await person("rae@example.com", [ops]), sam = await person("sam@example.com", [ops]), ben = await person("ben@example.com", [ops]);
    const pat = await person("pat@example.com"), kai = await person("kai@example.com"), vic = await person("vic@example.com", [ops], "viewer");
    expect((await admin(owner, ops, rae.id)).status).toBe(204);
    expect((await admin(rae, ops, sam.id)).status).toBe(204);
    // Appointing twice writes and audits once.
    expect((await admin(rae, ops, sam.id)).status).toBe(204);
    expect(await audit("room.admin")).toEqual(expect.arrayContaining([`+${sam.id} ${ops} (by ${rae.id})`]));
    expect((await audit("room.admin")).filter((d) => d.startsWith(`+${sam.id}`))).toHaveLength(1);

    // Every reader lists the admins; only an admin may manage.
    const list = await j(await call(ben, "GET", `/api/rooms/${ops}/admins`));
    expect(list.canManage).toBe(false);
    expect(list.admins.map((a: { personId: string; creator: boolean }) => [a.personId, a.creator])).toEqual([["owner", true], [rae.id, false], [sam.id, false]]);
    expect(list.admins.every((a: { name: unknown }) => typeof a.name === "string")).toBe(true);
    expect((await j(await call(sam, "GET", `/api/rooms/${ops}/admins`))).canManage).toBe(true);
    expect((await call(kai, "GET", `/api/rooms/${ops}/admins`)).status).toBe(404);

    // Sam adds Pat, who then reads #ops.
    expect(await sees(pat, ops)).toBe(false);
    expect((await addPerson(sam, ops, pat.id)).status).toBe(200);
    expect(await sees(pat, ops)).toBe(true);
    expect(await audit("room.member")).toContain(`+${pat.id} ${ops} (by ${sam.id})`);

    // A viewer can't be an admin.
    const v = await admin(rae, ops, vic.id);
    expect([v.status, (await j(v)).code]).toEqual([400, "viewer_cannot_admin"]);

    // Ben reads #ops but isn't its admin: 403 on appointing and on adding a person (§14). Kai doesn't read it: 404.
    for (const r of [await admin(ben, ops, kai.id), await addPerson(ben, ops, kai.id)]) {
      expect(r.status).toBe(403);
      expect(await j(r)).toMatchObject({ code: "forbidden_perm", perm: "room.manage", resource: `room:${ops}` });
    }
    // A refused remove keeps the owner-only route's 404 (D125), and Pat stays.
    expect((await call(ben, "DELETE", `/api/rooms/${ops}/members/${pat.id}`)).status).toBe(404);
    expect(await sees(pat, ops)).toBe(true);
    expect((await admin(kai, ops, ben.id)).status).toBe(404);
    expect((await addPerson(kai, ops, ben.id)).status).toBe(404);

    // Rae can't remove the creator; an owner can.
    const c = await admin(rae, ops, "owner", "DELETE");
    expect([c.status, (await j(c)).code]).toEqual([409, "creator"]);
    expect((await admin(owner, ops, "owner", "DELETE")).status).toBe(204);
    expect((await j(await call(ben, "GET", `/api/rooms/${ops}/admins`))).admins.map((a: { personId: string }) => a.personId)).toEqual([rae.id, sam.id]);

    // Rae removes Sam as admin; Sam is then refused. Rae removes Pat from the room.
    expect((await admin(rae, ops, sam.id, "DELETE")).status).toBe(204);
    expect(await audit("room.admin")).toContain(`-${sam.id} ${ops} (by ${rae.id})`);
    expect((await admin(sam, ops, ben.id)).status).toBe(403);
    expect((await call(rae, "DELETE", `/api/rooms/${ops}/members/${pat.id}`)).status).toBe(204);
    expect(await sees(pat, ops)).toBe(false);
    expect(await audit("room.member")).toContain(`-${pat.id} ${ops} (by ${rae.id})`);
  });

  it("a room.manage deny on #ops beats Rae's appointment: 403 on appointing and adding a person, canManage false (lead #7854)", async () => {
    const { owner, call, person, room, admin, addPerson } = await boot();
    const ops = await room();
    const rae = await person("rae@example.com", [ops]), sam = await person("sam@example.com", [ops]), pat = await person("pat@example.com");
    expect((await admin(owner, ops, rae.id)).status).toBe(204);
    expect((await j(await call(rae, "GET", `/api/rooms/${ops}/admins`))).canManage).toBe(true);
    // The deny row is written as d1672-evaluator.test.ts does (no policy API yet); the server reads the rows per request.
    const d = new DatabaseSync(join(dir, "orcie.db"));
    try {
      d.exec("PRAGMA busy_timeout = 5000");
      d.prepare("INSERT INTO policies VALUES ('default',?,?,?,?,?,?,'test',?)").run("deny-rae", "person", rae.id, "deny", "room.manage", `room:${ops}`, Date.now());
      d.exec("INSERT INTO policy_version VALUES ('default', 1) ON CONFLICT(workspace_id) DO UPDATE SET version=version+1");
    } finally { d.close(); }
    for (const r of [await admin(rae, ops, sam.id), await admin(rae, ops, sam.id, "DELETE"), await addPerson(rae, ops, pat.id)]) {
      expect(r.status).toBe(403);
      expect(await j(r)).toMatchObject({ code: "forbidden_perm", perm: "room.manage", resource: `room:${ops}` });
    }
    expect((await j(await call(rae, "GET", `/api/rooms/${ops}/admins`))).canManage).toBe(false);
    // She is still listed (the allow row stays); an owner is never denied.
    expect((await j(await call(owner, "GET", `/api/rooms/${ops}/admins`))).admins.map((a: { personId: string }) => a.personId)).toContain(rae.id);
    expect((await addPerson(owner, ops, pat.id)).status).toBe(200);
  });

  it("adding a person to a room with a people-only-shared agent they can't talk to is 403 {agents}", async () => {
    const { owner, call, person, ada, room, share, addPerson, sees } = await boot();
    const ops = await room([ada.id]);
    const ben = await person("ben@example.com", [ops]), pat = await person("pat@example.com");
    expect((await share([ben])).status).toBe(204);

    const r = await addPerson(owner, ops, pat.id);
    expect([r.status, await j(r)]).toEqual([403, expect.objectContaining({ code: "agent_not_shared", agents: ["Ada"] })]);
    expect(await sees(pat, ops)).toBe(false);

    // A room share is not people-only: everyone who reads #ops reaches Ada, so the add goes through.
    expect((await call(owner, "PUT", `/api/agents/${ada.id}/sharing`, { people: [{ id: ben.id, ...g(true, true, false) }], rooms: [{ id: ops, ...g(true, true, false) }], workspace: null })).status).toBe(204);
    expect((await addPerson(owner, ops, pat.id)).status).toBe(200);
  });

  // Lead #8371 nit on #1851 [automapal-orcie-be]: shareIndex now holds group rows. A group names people as person rows do, so an
  // agent shared with people plus a group is still people-only, and adding someone outside both is refused.
  it("an agent shared with people plus a group still refuses a person who can't talk to it, 403 {agents}", async () => {
    const { owner, person, ada, room, share, addPerson, sees } = await boot();
    const ops = await room([ada.id]);
    const ben = await person("ben@example.com", [ops]), pat = await person("pat@example.com");
    expect((await share([ben])).status).toBe(204);
    // Group rows are written as the deny row above is (no group: route on this branch yet); Pat is in no group.
    const d = new DatabaseSync(join(dir, "orcie.db"));
    try {
      d.exec("PRAGMA busy_timeout = 5000");
      const ins = d.prepare("INSERT INTO policies VALUES ('default',?,?,?,?,?,?,'test',?)");
      for (const perm of ["agent.view", "agent.talk"]) ins.run(`grp-${perm}`, "group", "src1:eng", "allow", perm, `agent:${ada.id}`, Date.now());
      d.exec("INSERT INTO policy_version VALUES ('default', 1) ON CONFLICT(workspace_id) DO UPDATE SET version=version+1");
    } finally { d.close(); }

    const r = await addPerson(owner, ops, pat.id);
    expect([r.status, await j(r)]).toEqual([403, expect.objectContaining({ code: "agent_not_shared", agents: ["Ada"] })]);
    expect(await sees(pat, ops)).toBe(false);
  });
});
