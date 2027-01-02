// Q187 (owner #3659/#3661) [automapal-orcie-fe-2]: DELETE /api/people/:id removes a person for good. Owner only, never yourself,
// never the first owner's record and never the last owner. Every sign-in ends, their grants, policy rows (person:<id>) and DM cap
// go, they leave the People list, and their past lines stay, shown as "Removed person".
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

type S = { cookie: string; csrf: string; id: string };
const sidOf = (r: Response) => (r.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)) ?? "").split(";")[0]!;
const csrfOf = async (cookie: string) => ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
async function login(as: Record<string, string>): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify(as) });
  const cookie = sidOf(r);
  const me = (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string; personId: string };
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const json = async (r: Response) => r.json() as Promise<any>;
/** Passes the second step for `s` (policies and co-owners need it) and returns the new sign-in. */
async function twoStep(s: S): Promise<S> {
  const e = await json(await call(s, "POST", "/api/2fa/enroll", {}));
  const r = await call(s, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) });
  expect(r.status).toBe(200);
  const cookie = sidOf(r) || s.cookie;
  return { cookie, csrf: await csrfOf(cookie), id: s.id };
}
const alive = async (s: S) => (await fetch(`${srv!.url}/api/session`, { headers: { cookie: s.cookie } })).status;

async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-q187-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await twoStep(await login({ as: "owner" }));
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
  const member = async (email: string) => {
    const m = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${m.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${m.id}/access`, { role: "member", canSend: true, rooms: [room], agents: ["echo"] })).status).toBe(200);
    return m;
  };
  const people = async () => (await json(await call(owner, "GET", "/api/people"))).people as Array<{ id: string }>;
  const audit = async () => (await json(await call(owner, "GET", "/api/audit?limit=200"))).entries as Array<{ kind: string; detail?: string }>;
  return { owner, room, member, people, audit };
}

describe("Q187 DELETE /api/people/:id", { timeout: 60_000 }, () => {
  it("removes a member: 204, every sign-in ends, grants, policy rows and DM cap go, off the list, past lines read \"Removed person\", audited", async () => {
    const w = await world();
    const mia = await w.member("mia@example.com");
    const second = await login({ as: "person", email: "mia@example.com" });
    expect((await call(mia, "POST", `/api/conversations/${w.room}/messages`, { text: "hello from mia", clientMessageId: "q187a" })).status).toBe(201);
    await srv!.idle();
    const pol = await call(w.owner, "POST", "/api/policies", { principal: `person:${mia.id}`, effect: "allow", perm: "agent.configure", resource: "agent:echo" });
    expect(pol.status).toBe(201);
    const before = openSqlitePeople(dir, "default", new Date());
    try { expect(before.grants(mia.id).rooms).toEqual([w.room]); } finally { (before as { close?: () => void }).close?.(); }

    const r = await call(w.owner, "DELETE", `/api/people/${mia.id}`);
    expect(r.status).toBe(204);
    expect(await alive(mia)).toBe(401);
    expect(await alive(second)).toBe(401);
    expect((await w.people()).map((p) => p.id)).not.toContain(mia.id);
    expect((await json(await call(w.owner, "GET", `/api/policies?principal=${encodeURIComponent(`person:${mia.id}`)}`))).policies).toEqual([]);
    const after = openSqlitePeople(dir, "default", new Date());
    try {
      expect(after.get(mia.id)).toBeUndefined();
      expect(after.grants(mia.id)).toEqual({ rooms: [], agents: [] });
      expect(after.list().map((x) => x.id)).not.toContain(mia.id); // the DM cap lives on this row, so it went with it
    } finally { (after as { close?: () => void }).close?.(); }
    // the past line stays, under "Removed person"; the owner's own lines keep their name
    const msgs = (await json(await call(w.owner, "GET", `/api/conversations/${w.room}/messages`))).messages as Array<{ senderId: string; senderName: string; text: string }>;
    const line = msgs.find((m) => m.text === "hello from mia");
    expect(line).toMatchObject({ senderId: mia.id, senderName: "Removed person", senderCode: "removed_person" }); // Q202: the web translates the code
    expect(msgs.filter((m) => m.senderId !== mia.id).some((m) => "senderCode" in m)).toBe(false);
    // Q202 [automapal-orcie-fe-2] (lead #9625): search names the hit the same way, and the real name never comes back
    const found = await call(w.owner, "GET", `/api/search?q=${encodeURIComponent("hello from mia")}`);
    expect(found.status).toBe(200);
    const hits = (await json(found)).results as Array<{ senderId: string; senderName: string }>;
    expect(hits.find((h) => h.senderId === mia.id)).toMatchObject({ senderName: "Removed person", senderCode: "removed_person" });
    expect(hits.filter((h) => h.senderId === mia.id).map((h) => h.senderName)).not.toContain("mia"); // test sign-in names her "mia"
    const kinds = await w.audit();
    expect(kinds.filter((e) => e.kind === "person.removed").map((e) => e.detail)).toEqual([`${mia.id} (member) by owner`]);
    expect(kinds.some((e) => e.kind === "policy.set" && e.detail?.includes(`person:${mia.id}`) && e.detail.startsWith("-allow"))).toBe(true);
    // gone means gone: a second DELETE is 404, and signing in again makes a new pending person with a new id
    expect((await call(w.owner, "DELETE", `/api/people/${mia.id}`)).status).toBe(404);
  });

  it("refuses: yourself 409, the first owner's record 409, a co-owner removing a co-owner 403, a member 404, an unknown id 404", async () => {
    const w = await world();
    const mia = await w.member("mia@example.com");
    const bo = await w.member("bo@example.com"), cy = await w.member("cy@example.com");
    expect((await call(mia, "DELETE", `/api/people/${bo.id}`)).status).toBe(404); // an owner route: members get 404
    expect((await call(w.owner, "DELETE", "/api/people/nobody")).status).toBe(404);
    const self = await call(w.owner, "DELETE", "/api/people/owner");
    expect(self.status).toBe(409);
    expect(await self.text()).toMatch(/"code":"self"/);
    const p = openSqlitePeople(dir, "default", new Date());
    try { expect(p.makeOwner(bo.id)).toBe(true); expect(p.makeOwner(cy.id)).toBe(true); } finally { (p as { close?: () => void }).close?.(); }
    const bo2 = await twoStep(bo);
    const rec = await call(bo2, "DELETE", "/api/people/owner");
    expect(rec.status).toBe(409);
    expect(await rec.text()).toMatch(/"code":"owner_record"/);
    const co = await call(bo2, "DELETE", `/api/people/${cy.id}`);
    expect(co.status).toBe(403);
    expect(await co.text()).toMatch(/"code":"first_owner_only"/);
    expect((await call(bo2, "DELETE", `/api/people/${bo.id}`)).status).toBe(409); // not yourself, co-owner too
    // the first owner may remove a co-owner; a co-owner may remove a member
    expect((await call(w.owner, "DELETE", `/api/people/${cy.id}`)).status).toBe(204);
    expect((await call(bo2, "DELETE", `/api/people/${mia.id}`)).status).toBe(204);
    expect((await w.people()).map((x) => x.id).sort()).toEqual(["owner", bo.id].sort());
  });

  it("D3667 §3: rooms they created pass to the owner removing them; their DMs stay for owners, archived (posting 409), and leave ownerDmsOf", async () => {
    const w = await world();
    const mia = await w.member("mia@example.com");
    const bo = await w.member("bo@example.com");
    const p = openSqlitePeople(dir, "default", new Date());
    try { expect(p.makeOwner(bo.id)).toBe(true); } finally { (p as { close?: () => void }).close?.(); }
    const bo2 = await twoStep(bo);
    const made = await call(bo2, "POST", "/api/rooms", { title: "Bo's room", agentIds: ["echo"] });
    expect(made.status).toBe(201);
    const boRoom = (await json(made)).id as string;
    const convs = async (s: S) => (await json(await call(s, "GET", "/api/conversations"))).conversations as Array<{ id: string; kind: string; archived?: boolean; member?: { name: string; code?: string } }>;
    const boDm = (await convs(bo2)).find((c) => c.kind === "owner-dm" && c.id.endsWith(bo.id))?.id;
    expect(boDm).toBeDefined();
    expect((await convs(w.owner)).map((c) => c.id)).not.toContain(boDm); // D115: a co-owner's DM is their own while they are here
    const miaDm = (await convs(w.owner)).find((c) => c.kind === "member-dm" && c.member?.name !== undefined && c.id.startsWith("dm-echo-m-"))?.id;
    expect(miaDm).toBeDefined();
    expect((await json(await call(w.owner, "GET", `/api/rooms/${boRoom}/admins`))).admins.map((a: { personId: string }) => a.personId)).toEqual([bo.id]);

    expect((await call(w.owner, "DELETE", `/api/people/${bo.id}`)).status).toBe(204);
    expect((await call(w.owner, "DELETE", `/api/people/${mia.id}`)).status).toBe(204);
    const admins = (await json(await call(w.owner, "GET", `/api/rooms/${boRoom}/admins`))).admins as Array<{ personId: string; creator: boolean }>;
    expect(admins).toEqual([expect.objectContaining({ personId: "owner", creator: true })]);
    const after = await convs(w.owner);
    expect(after.find((c) => c.id === boDm)).toMatchObject({ archived: true }); // now readable by the owners, read-only
    expect(after.find((c) => c.id === miaDm)).toMatchObject({ archived: true, member: { name: "Removed person", code: "removed_person" } }); // Q202
    expect((await call(w.owner, "GET", `/api/conversations/${boDm}/messages`)).status).toBe(200);
    for (const cid of [boDm, miaDm]) expect((await call(w.owner, "POST", `/api/conversations/${cid}/messages`, { text: "still there?", clientMessageId: `q187-${cid}` })).status).toBe(409);
    expect(after.find((c) => c.id === w.room)?.archived).not.toBe(true); // rooms are not archived
    const kinds = await w.audit();
    expect(kinds.filter((e) => e.kind === "room.admin").map((e) => e.detail)).toEqual(expect.arrayContaining([`-${bo.id} ${boRoom} (by owner)`, `+owner ${boRoom} (by owner)`]));
  });
});
