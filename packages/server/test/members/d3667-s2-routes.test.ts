// D3667 slice 2 [automapal-orcie-be-2] (docs/design/d3667-workspace-permissions.md §1.6, §3, §4): a room member's invite waits
// for a room owner, who approves or declines it; the inviter may cancel it; a room owner's invite adds the person at once.
// Remove from space signs the person out, passes rooms they alone owned to the remover, cancels their invites and deletes them.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

type S = { cookie: string; csrf: string };
type P = S & { id: string };
const j = (r: Response) => r.json() as Promise<any>;

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d3667s2r-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d3667s2rk-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), external: { host: "127.0.0.1", port: 0 } });
  const owner = await ownerSession(srv.url, dir, true);
  const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const person = async (email: string, rooms: string[] = [], role = "member"): Promise<P> => {
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    const csrf = ((await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))) as { csrfToken: string }).csrfToken;
    const id = ((await j(await call(owner, "GET", "/api/people"))).people as Array<{ id: string; email: string }>).find((p) => p.email === email)!.id;
    expect((await call(owner, "POST", `/api/people/${id}/approve`, { role, canSend: true, rooms })).status).toBe(200);
    return { cookie, csrf, id };
  };
  const room = async () => (await j(await call(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [] }))).id as string;
  const sees = async (s: S, ops: string) => ((await j(await call(s, "GET", "/api/conversations"))).conversations as Array<{ id: string }>).some((c) => c.id === ops);
  const audit = async (kind: string) => ((await j(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
  const invites = async (s: S, ops: string) => (await j(await call(s, "GET", `/api/rooms/${ops}/invites`))).invites as Array<{ id: string; personId: string; invitedBy: string; name: string; invitedByName: string }>;
  return { owner, call, person, room, sees, audit, invites };
}

describe("D3667 slice 2: room invites wait for a room owner", () => {
  it("Rae, a room member, invites Pat; Ben can't see the waiting list; Sam, a room owner, approves and Pat joins", async () => {
    const { owner, call, person, room, sees, audit, invites } = await boot();
    const ops = await room();
    const rae = await person("rae@example.com", [ops]), ben = await person("ben@example.com", [ops]), sam = await person("sam@example.com", [ops]);
    const pat = await person("pat@example.com");
    expect((await call(owner, "PUT", `/api/rooms/${ops}/admins/${sam.id}`)).status).toBe(204);

    const sent = await call(rae, "POST", `/api/rooms/${ops}/invites`, { personId: pat.id });
    const { invite } = await j(sent);
    expect([sent.status, invite.personId, invite.invitedBy]).toEqual([202, pat.id, rae.id]);
    // Inviting again keeps the one waiting invite.
    expect((await j(await call(ben, "POST", `/api/rooms/${ops}/invites`, { personId: pat.id }))).invite.id).toBe(invite.id);
    expect(await sees(pat, ops)).toBe(false);
    expect((await audit("room.invite")).sort()).toEqual([`${pat.id} ${ops} (by ${rae.id})`, `${pat.id} ${ops} (by ${ben.id})`].sort());

    const refused = await call(ben, "GET", `/api/rooms/${ops}/invites`);
    expect([refused.status, (await j(refused)).code]).toEqual([403, "forbidden_perm"]);
    expect((await call(ben, "POST", `/api/rooms/${ops}/invites/${invite.id}/approve`)).status).toBe(403);
    const waiting = await invites(sam, ops);
    expect(waiting.map((i) => [i.id, i.personId, i.invitedBy])).toEqual([[invite.id, pat.id, rae.id]]);
    expect(waiting.every((i) => typeof i.name === "string" && typeof i.invitedByName === "string")).toBe(true);

    const ok = await call(sam, "POST", `/api/rooms/${ops}/invites/${invite.id}/approve`);
    expect(ok.status).toBe(200);
    expect(await sees(pat, ops)).toBe(true);
    expect(await invites(owner, ops)).toEqual([]);
    expect(await audit("room.invite_approved")).toEqual([`${pat.id} ${ops} (invited by ${rae.id}, approved by ${sam.id})`]);
    // Once in, a new invite of Pat is refused.
    expect((await call(rae, "POST", `/api/rooms/${ops}/invites`, { personId: pat.id })).status).toBe(409);
  });

  it("a room owner declines, the inviter cancels, someone else can't; a room owner's own invite adds at once", async () => {
    const { owner, call, person, room, sees, audit, invites } = await boot();
    const ops = await room();
    const rae = await person("rae@example.com", [ops]), ben = await person("ben@example.com", [ops]);
    const pat = await person("pat@example.com"), kai = await person("kai@example.com");

    const a = (await j(await call(rae, "POST", `/api/rooms/${ops}/invites`, { personId: pat.id }))).invite;
    expect((await call(ben, "DELETE", `/api/rooms/${ops}/invites/${a.id}`)).status).toBe(403);
    expect((await call(rae, "DELETE", `/api/rooms/${ops}/invites/${a.id}`)).status).toBe(204);
    expect(await audit("room.invite_cancelled")).toEqual([`${pat.id} ${ops} (by ${rae.id})`]);

    const b = (await j(await call(rae, "POST", `/api/rooms/${ops}/invites`, { personId: kai.id }))).invite;
    expect((await call(owner, "DELETE", `/api/rooms/${ops}/invites/${b.id}`)).status).toBe(204);
    expect((await call(owner, "DELETE", `/api/rooms/${ops}/invites/${b.id}`)).status).toBe(404);
    expect(await audit("room.invite_declined")).toEqual([`${kai.id} ${ops} (by owner)`]);
    expect([await sees(pat, ops), await sees(kai, ops), await invites(owner, ops)]).toEqual([false, false, []]);

    // The space owner is a room owner everywhere: the invite adds Pat now.
    const direct = await call(owner, "POST", `/api/rooms/${ops}/invites`, { personId: pat.id });
    expect(direct.status).toBe(200);
    expect(await sees(pat, ops)).toBe(true);
  });

  it("someone outside the room can't invite into it, and the body is checked", async () => {
    const { call, person, room } = await boot();
    const ops = await room();
    const rae = await person("rae@example.com", [ops]), kai = await person("kai@example.com"), pat = await person("pat@example.com");
    expect((await call(kai, "POST", `/api/rooms/${ops}/invites`, { personId: pat.id })).status).toBe(404);
    expect((await call(kai, "GET", `/api/rooms/${ops}/invites`)).status).toBe(404);
    expect((await call(rae, "POST", `/api/rooms/${ops}/invites`, { personId: pat.id, extra: 1 })).status).toBe(400);
    expect((await call(rae, "POST", `/api/rooms/${ops}/invites`, { personId: "nobody" })).status).toBe(404);
    expect((await call(rae, "POST", `/api/rooms/${ops}/invites`, { personId: "owner" })).status).toBe(404);
  });
});

describe("D3667 slice 2: Remove from space", () => {
  it("signs Rae out, passes the room Rae alone owned to the remover, cancels her invites and deletes her", async () => {
    const { owner, call, person, room, audit, invites } = await boot();
    const ops = await room(), dev = await room();
    const rae = await person("rae@example.com", [ops, dev]), pat = await person("pat@example.com"), kai = await person("kai@example.com");
    // Rae alone owns #ops (the owner steps down); she is one of two room owners of #dev.
    expect((await call(owner, "PUT", `/api/rooms/${ops}/admins/${rae.id}`)).status).toBe(204);
    expect((await call(owner, "DELETE", `/api/rooms/${ops}/admins/owner`)).status).toBe(204);
    expect((await call(owner, "PUT", `/api/rooms/${dev}/admins/${rae.id}`)).status).toBe(204);
    const admins = async (rid: string) => ((await j(await call(owner, "GET", `/api/rooms/${rid}/admins`))).admins as Array<{ personId: string }>).map((a) => a.personId);
    expect(await admins(ops)).toEqual([rae.id]);
    // Rae's invite into #dev waits while she is a plain member there; then she becomes a room owner of #dev too.
    expect((await call(owner, "DELETE", `/api/rooms/${dev}/admins/${rae.id}`)).status).toBe(204);
    expect((await call(rae, "POST", `/api/rooms/${dev}/invites`, { personId: pat.id })).status).toBe(202);
    expect((await call(owner, "PUT", `/api/rooms/${dev}/admins/${rae.id}`)).status).toBe(204);

    // Members can't remove people; the first owner can't be removed.
    expect((await call(kai, "DELETE", `/api/people/${rae.id}`)).status).toBe(404);
    expect((await call(owner, "DELETE", "/api/people/owner")).status).toBe(409);

    expect((await call(owner, "DELETE", `/api/people/${rae.id}`)).status).toBe(204);
    expect((await fetch(`${srv!.url}/api/session`, { headers: { cookie: rae.cookie } })).status).not.toBe(200);
    expect(((await j(await call(owner, "GET", "/api/people"))).people as Array<{ id: string }>).map((p) => p.id)).not.toContain(rae.id);
    expect(await admins(ops)).toEqual(["owner"]);
    expect(await admins(dev)).toEqual(["owner"]);
    expect(await invites(owner, dev)).toEqual([]);
    expect(await audit("person.removed")).toEqual([`${rae.id} (member) by owner; 1 room(s) passed to owner; 1 invite(s) cancelled`]);
    expect((await call(owner, "DELETE", `/api/people/${rae.id}`)).status).toBe(404);
  });

  // §7 D (lead #9632): owners are equal; only the first owner can't be removed or demoted.
  it("an owner can't remove themself or the first owner, but any owner may demote or remove a co-owner (§7 D)", async () => {
    const { owner, call } = await boot();
    const sidOf = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const who = async (cookie: string): Promise<S> => ({ cookie, csrf: (await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))).csrfToken });
    const coOwner = async (email: string): Promise<P> => {
      const link = await call(owner, "POST", "/api/invite-links", { role: "owner" });
      const t = ((await j(link)).url as string).split("/join/")[1]!;
      const joined = await fetch(`${srv!.url}/api/join/${t}/password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "correct horse battery" }) });
      expect(joined.status).toBe(201);
      const held = await who(sidOf(joined));
      const key = base32Decode((await j(await call(held, "POST", "/api/2fa/enroll", {}))).secret);
      const conf = await call(held, "POST", "/api/2fa/confirm", { code: codeAt(key, Math.floor(Date.now() / 30_000)) });
      expect(conf.status).toBe(200);
      const id = ((await j(await call(owner, "GET", "/api/people"))).people as Array<{ id: string; email: string }>).find((p) => p.email === email)!.id;
      return { ...(await who(sidOf(conf))), id };
    };
    const sam = await coOwner("sam@example.com"), ivy = await coOwner("ivy@example.com"), zed = await coOwner("zed@example.com");
    const self = await call(sam, "DELETE", `/api/people/${sam.id}`);
    expect([self.status, (await j(self)).code]).toEqual([409, "self"]);
    const first = await call(sam, "DELETE", "/api/people/owner");
    expect([first.status, (await j(first)).code]).toEqual([409, "owner_record"]);
    expect((await call(sam, "PUT", "/api/people/owner/access", { role: "member", canSend: false, rooms: [] })).status).toBe(409);
    expect((await call(sam, "PUT", `/api/people/${zed.id}/access`, { role: "member", canSend: false, rooms: [] })).status).toBe(200);
    expect((await call(sam, "DELETE", `/api/people/${ivy.id}`)).status).toBe(204);
    const left = ((await j(await call(owner, "GET", "/api/people"))).people as Array<{ id: string; role: string }>);
    expect(left.find((p) => p.id === ivy.id)).toBeUndefined();
    expect(left.find((p) => p.id === zed.id)?.role).toBe("member");
  });
});

describe("D3667 slice 2: two fixed space roles", () => {
  it("lists owner and member only, shows the built-in member rows, and every retired write answers 410", async () => {
    const { owner, call } = await boot();
    const roles = await j(await call(owner, "GET", "/api/roles"));
    expect([roles.roles.map((r: { role: string }) => r.role).sort(), roles.custom, roles.defaultRole]).toEqual([["member", "owner"], [], "member"]);
    expect((await j(await call(owner, "GET", "/api/settings/default-role"))).role).toBe("member");
    const rows = (await j(await call(owner, "GET", "/api/policies"))).policies as Array<{ principal: string; builtin: boolean }>;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.principal === "role:member" && r.builtin)).toBe(true);
    const retired: Array<[string, string, unknown?]> = [
      ["POST", "/api/roles", { name: "ops", label: "Ops", base: "member" }],
      ["DELETE", "/api/roles/ops"],
      ["PUT", "/api/roles/member", { label: "M" }],
      ["PUT", "/api/settings/default-role", { role: "member" }],
      ["POST", "/api/policies", { principal: "role:member", effect: "allow", perm: "agent.talk", resource: "*" }],
      ["DELETE", "/api/policies/p1"],
      ["PUT", "/api/agents/a1/sharing", { people: [], rooms: [], workspace: null }],
    ];
    for (const [m, path, body] of retired) {
      const r = await call(owner, m, path, body);
      expect([`${m} ${path}`, r.status, await j(r)]).toEqual([`${m} ${path}`, 410, { error: "retired", code: "retired" }]);
    }
  });
});
