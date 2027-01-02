// #1633 gap 7 [automapal-orcie-be-2]: GET /api/people search (?q=) and paging (?limit=, ?cursor=), and PUT /api/people/access,
// one role for many people, all or nothing.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { comparePersonKey, decodePersonCursor, encodePersonCursor, peoplePage } from "../../src/domain/people-page.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let dir = "", srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string; id: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const json = async (r: Response) => r.json() as Promise<any>;
const sessionOf = async (cookie: string) => (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as any;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function login(as: unknown): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await sessionOf(cookie);
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
async function owner2fa(): Promise<S> {
  const o = await login({ as: "owner" });
  const e = await json(await call(o, "POST", "/api/2fa/enroll", {}));
  const r = await call(o, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) });
  expect([200, 204]).toContain(r.status);
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0] || o.cookie;
  return { cookie, csrf: (await sessionOf(cookie)).csrfToken, id: o.id };
}
/** The owner, room "Open" with echo, and the given people approved as members who may send, granted the room and echo. */
async function world(emails: string[]) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1633g7-")); dirs.push(dir);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await owner2fa();
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
  const ss: S[] = [];
  for (const email of emails) {
    const s = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${s.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${s.id}/access`, { role: "member", canSend: true, rooms: [room], agents: ["echo"] })).status).toBe(200);
    ss.push(s);
  }
  const list = async (q = "") => json(await call(owner, "GET", `/api/people${q}`));
  return { owner, room, ss, list };
}
async function stream(s: S) {
  const ac = new AbortController();
  let text = "";
  const r = await fetch(`${srv!.url}/api/events`, { headers: { cookie: s.cookie }, signal: ac.signal });
  expect(r.status).toBe(200);
  const rd = r.body!.getReader();
  void (async () => { for (;;) { const x = await rd.read(); if (x.done) break; text += Buffer.from(x.value).toString(); } })().catch(() => {});
  const of = (type: string) => text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)) as any).filter((e) => e.type === type);
  return { of, stop: () => ac.abort() };
}
const wait = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); };

describe("#1633 gap 7: people search and paging [automapal-orcie-be-2]", () => {
  it("without q, limit or cursor the answer is unchanged: everyone, owner first, no nextCursor", async () => {
    const w = await world(["ann@example.com", "bob@example.com"]);
    const body = await w.list();
    expect(Object.keys(body)).toEqual(["people"]);
    expect((body.people as any[]).map((p) => p.email)).toEqual([expect.anything(), "ann@example.com", "bob@example.com"]);
    expect(body.people[0].role).toBe("owner");
  });

  it("q is a case-insensitive prefix of the name or email, never an infix", async () => {
    const w = await world(["ann@example.com", "Annie@corp.example", "bob@example.com"]);
    expect(((await w.list("?q=ANN")).people as any[]).map((p) => p.email)).toEqual(["ann@example.com", "annie@corp.example"]);
    expect(((await w.list("?q=annie%40c")).people as any[]).map((p) => p.email)).toEqual(["annie@corp.example"]);
    expect((await w.list("?q=nn")).people).toEqual([]);
    expect((await w.list("?q=%20%20")).people).toHaveLength(4); // a blank q is no filter
  });

  it("limit and cursor page through the list in order, every person once, the last page without nextCursor", async () => {
    const w = await world(["p1@example.com", "p2@example.com", "p3@example.com", "p4@example.com", "p5@example.com"]);
    const all = ((await w.list()).people as any[]).map((p) => p.id);
    const seen: string[] = [];
    let cursor: string | undefined, pages = 0;
    do {
      const body = await w.list(`?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      expect(body.people.length).toBeLessThanOrEqual(2);
      seen.push(...(body.people as any[]).map((p) => p.id));
      cursor = body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(all);
    // q and paging together: only matches, paged
    const first = await w.list("?q=p&limit=3");
    expect((first.people as any[]).map((p) => p.email)).toEqual(["p1@example.com", "p2@example.com", "p3@example.com"]);
    const rest = await w.list(`?q=p&limit=3&cursor=${first.nextCursor}`);
    expect((rest.people as any[]).map((p) => p.email)).toEqual(["p4@example.com", "p5@example.com"]);
    expect(rest.nextCursor).toBeUndefined();
  });

  it("a bad limit, q or cursor answers 400", async () => {
    const w = await world([]);
    for (const [q, code] of [["?limit=0", "bad_limit"], ["?limit=201", "bad_limit"], ["?limit=x", "bad_limit"], ["?limit=2&cursor=!!", "bad_cursor"], [`?cursor=${encodePersonCursor([1, "t", "x"])}`, "bad_cursor"], [`?q=${"a".repeat(101)}`, "bad_query"]]) {
      const r = await call(w.owner, "GET", `/api/people${q}`);
      expect(r.status, q).toBe(400);
      expect((await json(r)).code, q).toBe(code);
    }
  });

  it("the cursor and query helpers", () => {
    expect(decodePersonCursor(encodePersonCursor([1, "2027-01-01T00:00:00.000Z", "p_1"]))).toEqual([1, "2027-01-01T00:00:00.000Z", "p_1"]);
    expect(decodePersonCursor(Buffer.from('["x","t","id"]').toString("base64url"))).toBeUndefined();
    expect(comparePersonKey([0, "b", "z"], [1, "a", "a"])).toBeLessThan(0);
    expect(comparePersonKey([1, "a", "z"], [1, "b", "a"])).toBeLessThan(0);
    expect(comparePersonKey([1, "a", "b"], [1, "a", "a"])).toBeGreaterThan(0);
    expect(peoplePage(new URLSearchParams(""))).toEqual({ ok: true });
    expect(peoplePage(new URLSearchParams("q=AB&limit=200"))).toEqual({ ok: true, q: "ab", limit: 200 });
  });
});

describe("#1633 gap 7: PUT /api/people/access [automapal-orcie-be-2]", () => {
  // D3667 slice 2 [automapal-orcie-be-2]: the space roles are owner and member only, so the one role left to set is member.
  it("sets one role for many, keeps their rooms, agents and send, audited, one policy.changed each", async () => {
    const w = await world(["ann@example.com", "bob@example.com", "cat@example.com"]);
    const [ann, bob, cat] = w.ss as [S, S, S];
    const os = await stream(w.owner), as = await stream(ann);
    try {
      const r = await call(w.owner, "PUT", "/api/people/access", { ids: [ann.id, bob.id, ann.id], role: "member" });
      expect(r.status).toBe(200);
      expect((await json(r)).people).toEqual([{ id: ann.id, role: "member", canSend: true }, { id: bob.id, role: "member", canSend: true }]);
      await wait(() => os.of("policy.changed").length >= 2 && as.of("policy.changed").length >= 1);
      expect(os.of("policy.changed").map((e) => e.personId)).toEqual([ann.id, bob.id]);
      expect(as.of("policy.changed").map((e) => e.personId)).toEqual([ann.id]);
    } finally { os.stop(); as.stop(); }
    const people = (await w.list()).people as any[];
    const byId = (id: string) => people.find((p) => p.id === id);
    expect(byId(ann.id)).toMatchObject({ role: "member", canSend: true, grants: { rooms: [w.room], agents: ["echo"] } });
    expect(byId(cat.id)).toMatchObject({ role: "member", canSend: true });
    expect((await sessionOf(ann.cookie)).role).toBe("member");
    const audit = JSON.stringify(await json(await call(w.owner, "GET", "/api/audit?limit=200")));
    expect(audit).toContain(`${bob.id}: role member, canSend true, 1 room(s), 1 agent(s) (bulk)`);
  });

  it("the old role \"viewer\" is taken as member; a custom role name is refused", async () => {
    const w = await world(["ann@example.com"]);
    const ann = w.ss[0]!;
    const r = await call(w.owner, "PUT", "/api/people/access", { ids: [ann.id], role: "viewer" });
    expect(r.status).toBe(200);
    expect((await json(r)).people).toEqual([{ id: ann.id, role: "member", canSend: true }]);
    expect((await call(w.owner, "POST", "/api/roles", { name: "ops", label: "Operations", base: "member" })).status).toBe(410);
    const ops = await call(w.owner, "PUT", "/api/people/access", { ids: [ann.id], role: "ops" });
    expect(ops.status).toBe(400);
    expect((await json(ops)).code).toBe("unknown_role");
  });

  it("all or nothing: an unknown id, an owner or an unknown role changes no one", async () => {
    const w = await world(["ann@example.com", "bob@example.com"]);
    const [ann, bob] = w.ss as [S, S];
    const before = JSON.stringify((await w.list()).people);
    const unknown = await call(w.owner, "PUT", "/api/people/access", { ids: [ann.id, "nobody", bob.id], role: "viewer" });
    expect(unknown.status).toBe(404);
    expect(await json(unknown)).toMatchObject({ code: "unknown_person", ids: ["nobody"] });
    const owner = await call(w.owner, "PUT", "/api/people/access", { ids: [ann.id, w.owner.id], role: "viewer" });
    expect(owner.status).toBe(409);
    expect(await json(owner)).toMatchObject({ code: "owner_record", ids: [w.owner.id] });
    const role = await call(w.owner, "PUT", "/api/people/access", { ids: [ann.id], role: "ops" });
    expect(role.status).toBe(400);
    expect((await json(role)).code).toBe("unknown_role");
    for (const body of [{ ids: [], role: "viewer" }, { ids: [ann.id] }, { ids: [ann.id], role: "viewer", canSend: true }, { ids: "x", role: "viewer" }, { ids: Array.from({ length: 501 }, (_, i) => `p${i}`), role: "viewer" }]) {
      expect((await call(w.owner, "PUT", "/api/people/access", body)).status).toBe(400);
    }
    expect(JSON.stringify((await w.list()).people)).toBe(before);
  });

  it("a member can't use it: the owner gate answers the unknown-route 404 and nothing changes", async () => {
    const w = await world(["ann@example.com", "bob@example.com"]);
    const r = await call(w.ss[0]!, "PUT", "/api/people/access", { ids: [w.ss[1]!.id], role: "viewer" });
    expect(r.status).toBe(404);
    expect(((await w.list()).people as any[]).find((p) => p.id === w.ss[1]!.id)).toMatchObject({ role: "member", canSend: true });
  });
});
