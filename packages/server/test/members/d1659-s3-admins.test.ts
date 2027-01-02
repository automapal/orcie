// #1659 slice 3 [automapal-orcie-be-4] (docs/design/d1659-agent-sharing.md §6, §10, §14): room admins. Rewritten for D3667 slice 2
// [automapal-orcie-be-2]: the admins are the room owners, sharing is retired and stored policy rows are not read. The creator, the people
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
  const admin = (s: S, ops: string, pid: string, method: "PUT" | "DELETE" = "PUT") => call(s, method, `/api/rooms/${ops}/admins/${pid}`);
  const addPerson = (s: S, ops: string, personId: string) => call(s, "POST", `/api/rooms/${ops}/members`, { personId });
  const sees = async (s: S, ops: string) => ((await j(await call(s, "GET", "/api/conversations"))).conversations as Array<{ id: string }>).some((c) => c.id === ops);
  const audit = async (kind: string) => ((await j(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
  return { owner, call, person, ada, room, admin, addPerson, sees, audit };
}

describe("#1659 slice 3: room admins", () => {
  // D3667 slice 2 [automapal-orcie-be-2] (§2, §5): the admins are the room owners, and the sharing write answers 410.
  it("Rae, a room owner of #ops, can't share Ada: the sharing write is retired (D3667 §5)", async () => {
    const { owner, call, person, ada, room, admin, audit } = await boot();
    const ops = await room();
    const rae = await person("rae@example.com", [ops]), ben = await person("ben@example.com", [ops]);
    expect((await admin(owner, ops, rae.id)).status).toBe(204);
    expect(await audit("room.admin")).toEqual([`+${rae.id} ${ops} (by owner)`]);
    const put = await call(rae, "PUT", `/api/agents/${ada.id}/sharing`, { people: [{ id: ben.id, ...g(true, true, true) }], rooms: [], workspace: null });
    expect([put.status, await j(put)]).toEqual([410, { error: "retired", code: "retired" }]);
  });

  // Gap for D3667 slice 3 (§1.4, members see and talk to every agent): Ben, a member who reads #ops, can't talk to Ada yet, so
  // Rae's add is still refused with agent_not_shared. Slice 3 turns this on.
  it.fails("Rae, a room owner of #ops, adds and removes Ada with no sharing (gap: D3667 slice 3)", async () => {
    const { owner, call, person, ada, room, admin, audit } = await boot();
    const ops = await room();
    const rae = await person("rae@example.com", [ops]);
    await person("ben@example.com", [ops]);
    expect((await admin(owner, ops, rae.id)).status).toBe(204);
    expect((await call(rae, "POST", `/api/rooms/${ops}/members`, { agentId: ada.id })).status).toBe(200);
    expect(await audit("room.member")).toContain(`+${ada.id} ${ops} (by ${rae.id})`);
    expect((await call(rae, "DELETE", `/api/rooms/${ops}/members/${ada.id}`)).status).toBe(204);
    expect(await audit("room.member")).toContain(`-${ada.id} ${ops} (by ${rae.id})`);
  });

  it("Rae appoints Sam, Sam adds a person; a room owner demotes the creator; non-admins are refused", async () => {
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

    // D3667 §7 C: an approval that asks for viewer makes a member, who can be a room owner.
    expect((await admin(rae, ops, vic.id)).status).toBe(204);
    expect((await admin(rae, ops, vic.id, "DELETE")).status).toBe(204);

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

    // D3667 §2: the creator is a room owner like any other, so Rae, a room owner, may demote them.
    expect((await admin(rae, ops, "owner", "DELETE")).status).toBe(204);
    expect((await j(await call(ben, "GET", `/api/rooms/${ops}/admins`))).admins.map((a: { personId: string }) => a.personId)).toEqual([rae.id, sam.id]);

    // Rae removes Sam as admin; Sam is then refused. Rae removes Pat from the room.
    expect((await admin(rae, ops, sam.id, "DELETE")).status).toBe(204);
    expect(await audit("room.admin")).toContain(`-${sam.id} ${ops} (by ${rae.id})`);
    expect((await admin(sam, ops, ben.id)).status).toBe(403);
    expect((await call(rae, "DELETE", `/api/rooms/${ops}/members/${pat.id}`)).status).toBe(204);
    expect(await sees(pat, ops)).toBe(false);
    expect(await audit("room.member")).toContain(`-${pat.id} ${ops} (by ${rae.id})`);
  });

  // D3667 slice 2 [automapal-orcie-be-2] (§5): stored policy rows are archived and no longer read. A deny row written after the
  // move changes nothing: Rae stays a room owner and manages #ops.
  it("a stored room.manage deny on #ops is not read: Rae, a room owner, still appoints and adds a person (D3667 §5)", async () => {
    const { owner, call, person, room, admin, addPerson } = await boot();
    const ops = await room();
    const rae = await person("rae@example.com", [ops]), sam = await person("sam@example.com", [ops]), pat = await person("pat@example.com");
    expect((await admin(owner, ops, rae.id)).status).toBe(204);
    const d = new DatabaseSync(join(dir, "orcie.db"));
    try {
      d.exec("PRAGMA busy_timeout = 5000");
      d.prepare("INSERT INTO policies VALUES ('default',?,?,?,?,?,?,'test',?)").run("deny-rae", "person", rae.id, "deny", "room.manage", `room:${ops}`, Date.now());
      d.exec("INSERT INTO policy_version VALUES ('default', 1) ON CONFLICT(workspace_id) DO UPDATE SET version=version+1");
    } finally { d.close(); }
    expect((await j(await call(rae, "GET", `/api/rooms/${ops}/admins`))).canManage).toBe(true);
    for (const r of [await admin(rae, ops, sam.id), await admin(rae, ops, sam.id, "DELETE")]) expect(r.status).toBe(204);
    expect((await addPerson(rae, ops, pat.id)).status).toBe(200);
  });

  // D3667 slice 2 [automapal-orcie-be-2] (§5): with sharing retired, no agent in a room blocks adding a person to it, and stored
  // person or group rows on the agent are not read.
  it("adding a person to a room with an agent goes through; stored share and group rows are not read (D3667 §5)", async () => {
    const { owner, person, ada, room, addPerson, sees } = await boot();
    const ops = await room([ada.id]);
    const ben = await person("ben@example.com", [ops]), pat = await person("pat@example.com"), kai = await person("kai@example.com");
    expect((await addPerson(owner, ops, pat.id)).status).toBe(200);
    expect(await sees(pat, ops)).toBe(true);
    const d = new DatabaseSync(join(dir, "orcie.db"));
    try {
      d.exec("PRAGMA busy_timeout = 5000");
      const ins = d.prepare("INSERT INTO policies VALUES ('default',?,?,?,?,?,?,'test',?)");
      for (const perm of ["agent.view", "agent.talk"]) {
        ins.run(`ben-${perm}`, "person", ben.id, "allow", perm, `agent:${ada.id}`, Date.now());
        ins.run(`grp-${perm}`, "group", "src1:eng", "allow", perm, `agent:${ada.id}`, Date.now());
      }
      d.exec("INSERT INTO policy_version VALUES ('default', 1) ON CONFLICT(workspace_id) DO UPDATE SET version=version+1");
    } finally { d.close(); }
    expect((await addPerson(owner, ops, kai.id)).status).toBe(200);
    expect(await sees(kai, ops)).toBe(true);
  });
});
