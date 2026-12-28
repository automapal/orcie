// #1633 [automapal-orcie-be-4] (d1632-signin-plugins.md §5): role → permission keys. Defaults match today's access, the owner
// may remove keys and add back only keys within the role's ceiling, the gate answers 403 forbidden_perm, and edits are audited.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { M1_ROUTES, PERMISSION_KEYS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { MEMBER_REACHABLE } from "../../src/domain/member-reach.js";
import { ROLE_DEFAULTS, rolePerms } from "../../src/domain/role-perms.js";
import { canSend } from "../../src/domain/stream-filter.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

let dir = "", srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string; id: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const boot = async () => { srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); };
const sessionOf = async (cookie: string) => (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as any;
async function login(as: unknown): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await sessionOf(cookie);
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => r.json() as Promise<any>;

/** The owner with two-step sign-in set up and passed (editing roles needs it). */
async function owner2fa(): Promise<S> {
  const o = await login({ as: "owner" });
  const e = await json(await call(o, "POST", "/api/2fa/enroll", {}));
  const r = await call(o, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) });
  expect([200, 204]).toContain(r.status);
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0] || o.cookie;
  return { cookie, csrf: (await sessionOf(cookie)).csrfToken, id: o.id };
}

/** An owner, a granted room with agent "echo", and one approved person with the given role who may send. */
async function world(role: "member" | "viewer" = "member", canSend = true) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1633-")); dirs.push(dir);
  await boot();
  const owner = await owner2fa();
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role, canSend, rooms: [room], agents: ["echo"] })).status).toBe(200);
  return { owner, mia, room };
}
const auditText = async (owner: S) => JSON.stringify(await json(await call(owner, "GET", "/api/audit?limit=200")));

describe("#1633 route table", () => {
  it("every route a member or viewer can reach names the key it needs", () => {
    const byKey = new Map(M1_ROUTES.map((r) => [`${r.method} ${r.pattern}`, r]));
    expect(MEMBER_REACHABLE.size).toBeGreaterThan(0);
    for (const k of MEMBER_REACHABLE) {
      expect(byKey.has(k), `${k} is in the contract`).toBe(true);
      expect(byKey.get(k)?.perm, `${k} has a perm`).toBeDefined();
    }
  });
  it("member and viewer defaults hold no owner-only key, and viewer's are within member's", () => {
    expect(ROLE_DEFAULTS.member).toEqual(["rooms.read", "rooms.post", "agents.view", "agents.manage"]);
    expect(ROLE_DEFAULTS.viewer).toEqual(["rooms.read", "agents.view"]);
  });
});

describe("#1633 stored as keys turned off (D1632 §5a)", () => {
  it("only removed keys are stored; a key the store never saw stays on, unknown stored keys are ignored", () => {
    const off: Record<string, string[]> = { member: ["agents.manage", "no.such.key"], viewer: [] };
    const r = rolePerms({ off: (role) => off[role] ?? [], setOff: (role, keys) => { off[role] = [...keys]; } });
    expect(r.current("member")).toEqual(["rooms.read", "rooms.post", "agents.view"]);
    expect(r.removed("member", "agents.manage")).toBe(true);
    expect(r.removed("viewer", "rooms.post")).toBe(false); // outside the ceiling: left to the access checks
    expect(r.of("owner")).toEqual([...PERMISSION_KEYS]);
    expect(r.of("stranger")).toEqual([]);
    expect(r.update("member", ["rooms.read"], new Date())).toMatchObject({ ok: true, after: ["rooms.read"] });
    expect(off["member"]).toEqual(["rooms.post", "agents.view", "agents.manage"]);
  });
});

describe("#1633 role perms over HTTP", () => {
  it("GET /api/session lists perms: every key for the owner, the defaults for member and viewer", async () => {
    const w = await world("member");
    expect((await sessionOf(w.owner.cookie)).perms).toEqual([...PERMISSION_KEYS]);
    expect((await sessionOf(w.mia.cookie)).perms).toEqual(["rooms.read", "rooms.post", "agents.view", "agents.manage"]);
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "viewer", canSend: false, rooms: [w.room], agents: ["echo"] })).status).toBe(200);
    expect((await sessionOf(w.mia.cookie)).perms).toEqual(["rooms.read", "agents.view"]);
  });

  it("GET /api/roles lists owner (fixed), member and viewer; a member gets 404", async () => {
    const w = await world();
    const r = await json(await call(w.owner, "GET", "/api/roles"));
    expect(r.roles).toEqual([
      { role: "owner", perms: [...PERMISSION_KEYS], ceiling: [...PERMISSION_KEYS], fixed: true },
      { role: "member", perms: ROLE_DEFAULTS.member, ceiling: ROLE_DEFAULTS.member, fixed: false },
      { role: "viewer", perms: ROLE_DEFAULTS.viewer, ceiling: ROLE_DEFAULTS.viewer, fixed: false },
    ]);
    expect((await call(w.mia, "GET", "/api/roles")).status).toBe(404);
    expect((await call(w.mia, "PUT", "/api/roles/member", { perms: [] })).status).toBe(404);
  });

  it("removing rooms.post refuses a member's post with forbidden_perm, audited; adding it back lets it through", async () => {
    const w = await world();
    let n = 0;
    const post = () => call(w.mia, "POST", `/api/conversations/${w.room}/messages`, { text: "hi", clientMessageId: `m${++n}` });
    expect((await post()).status).toBeLessThan(300);
    const put = await call(w.owner, "PUT", "/api/roles/member", { perms: ["rooms.read", "agents.view", "agents.manage"] });
    expect(put.status).toBe(200);
    expect(await json(put)).toEqual({ role: "member", perms: ["rooms.read", "agents.view", "agents.manage"], ceiling: ROLE_DEFAULTS.member, fixed: false });
    const r = await post();
    expect(r.status).toBe(403);
    expect(await json(r)).toEqual({ error: "forbidden_perm", code: "forbidden_perm", perm: "rooms.post" });
    expect((await sessionOf(w.mia.cookie)).perms).toEqual(["rooms.read", "agents.view", "agents.manage"]);
    const audit = await auditText(w.owner);
    expect(audit).toContain("roles.set");
    expect(audit).toContain("member -rooms.post");
    expect(audit).toContain("POST /api/conversations/:id/messages (no rooms.post)");
    expect((await call(w.owner, "PUT", "/api/roles/member", { perms: ROLE_DEFAULTS.member })).status).toBe(200);
    expect(await auditText(w.owner)).toContain("member +rooms.post");
    expect((await post()).status).toBeLessThan(300);
  });

  it("removing rooms.read hides the room list from a viewer; agents.view gates the org chart", async () => {
    const w = await world("viewer", false);
    expect((await call(w.mia, "GET", "/api/conversations")).status).toBe(200);
    expect((await call(w.owner, "PUT", "/api/roles/viewer", { perms: ["agents.view"] })).status).toBe(200);
    const r = await call(w.mia, "GET", "/api/conversations");
    expect(r.status).toBe(403);
    expect((await json(r)).perm).toBe("rooms.read");
    expect((await call(w.mia, "GET", "/api/org")).status).toBe(200);
    expect((await call(w.owner, "PUT", "/api/roles/viewer", { perms: [] })).status).toBe(200);
    expect((await json(await call(w.mia, "GET", "/api/org"))).perm).toBe("agents.view");
    // The owner is never gated.
    expect((await call(w.owner, "GET", "/api/conversations")).status).toBe(200);
  });

  it("defaults change nothing: a viewer's post is still cannot_send, not forbidden_perm", async () => {
    const w = await world("viewer", false);
    const r = await call(w.mia, "POST", `/api/conversations/${w.room}/messages`, { text: "hi", clientMessageId: "v1" });
    expect(r.status).toBe(403);
    expect((await json(r)).code).not.toBe("forbidden_perm");
  });

  it("refuses keys outside the ceiling, the owner role, unknown keys and extra fields; nothing is stored", async () => {
    const w = await world();
    const bad = async (role: string, body: unknown, code: string) => {
      const r = await call(w.owner, "PUT", `/api/roles/${role}`, body);
      expect(r.status, `${role} ${JSON.stringify(body)}`).toBe(400);
      expect((await json(r)).error).toBe(code);
    };
    await bad("viewer", { perms: ["rooms.read", "rooms.post"] }, "outside_ceiling");
    await bad("member", { perms: ["rooms.read", "people.manage"] }, "outside_ceiling");
    await bad("owner", { perms: [] }, "fixed_role");
    expect((await call(w.owner, "PUT", "/api/roles/admin", { perms: [] })).status).toBe(404); // no such role
    await bad("member", { perms: ["rooms.nope"] }, "bad_request");
    await bad("member", { perms: [], extra: 1 }, "bad_request");
    await bad("member", { perms: "rooms.read" }, "bad_request");
    const roles = (await json(await call(w.owner, "GET", "/api/roles"))).roles;
    expect(roles[1].perms).toEqual(ROLE_DEFAULTS.member);
    expect(roles[2].perms).toEqual(ROLE_DEFAULTS.viewer);
  });

  it("editing roles needs the owner's second step", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1633-")); dirs.push(dir);
    await boot();
    const o = await login({ as: "owner" });
    const r = await call(o, "PUT", "/api/roles/member", { perms: [] });
    expect(r.status).toBe(403);
    expect((await json(r)).code).toBe("2fa_setup_required");
    expect((await json(await call(o, "GET", "/api/roles"))).roles[1].perms).toEqual(ROLE_DEFAULTS.member);
  });

  it("edits survive a restart", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", "/api/roles/member", { perms: ["rooms.read"] })).status).toBe(200);
    await srv!.stop(); srv = undefined;
    await boot();
    const mia = await login({ as: "person", email: "mia@example.com" });
    expect((await sessionOf(mia.cookie)).perms).toEqual(["rooms.read"]);
  });
});

/** An open GET /api/events stream; `events()` are the data frames so far, `stop()` closes it. */
async function stream(s: S) {
  const ac = new AbortController();
  let text = "";
  const r = await fetch(`${srv!.url}/api/events`, { headers: { cookie: s.cookie }, signal: ac.signal });
  expect(r.status).toBe(200);
  const rd = r.body!.getReader();
  void (async () => { for (;;) { const x = await rd.read(); if (x.done) break; text += Buffer.from(x.value).toString(); } })().catch(() => {});
  const events = () => text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)) as any);
  return { ac, events, perms: () => events().filter((e) => e.type === "perms.changed").map(({ role, perms }) => ({ role, perms })), stop: () => ac.abort() };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); expect(ok()).toBe(true); };
const settle = () => new Promise((r) => setTimeout(r, 150));

describe("#1633 perms.changed (D1632 §5a)", () => {
  it("goes only to people who hold the role now, never to an owner", () => {
    const member = (role: string | undefined) => ({ role: "member" as const, roleNow: () => role, canSeeConversation: () => true, sharesAgent: () => true });
    const ev = { type: "perms.changed", role: "member", perms: ["rooms.read"] };
    expect(canSend(member("member"), ev)).toBe(true);
    expect(canSend(member("viewer"), ev)).toBe(false);
    expect(canSend(member(undefined), ev)).toBe(false); // not approved (any more)
    expect(canSend({ role: "owner", personId: "owner" }, ev)).toBe(false);
  });

  it("a save reaches that role's open sessions only, and their perms swap without a reload", async () => {
    const w = await world("member");
    const vic = await login({ as: "person", email: "vic@example.com" });
    expect((await call(w.owner, "PATCH", `/api/people/${vic.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/people/${vic.id}/access`, { role: "viewer", canSend: false, rooms: [w.room], agents: ["echo"] })).status).toBe(200);
    const mia = await stream(w.mia), vics = await stream(vic), own = await stream(w.owner);
    try {
      expect((await call(w.owner, "PUT", "/api/roles/member", { perms: ["rooms.read", "agents.view"] })).status).toBe(200);
      await until(() => mia.perms().length === 1);
      expect(mia.perms()).toEqual([{ role: "member", perms: ["rooms.read", "agents.view"] }]);
      // the event's set is what the session now lists
      expect((await sessionOf(w.mia.cookie)).perms).toEqual(mia.perms()[0]?.perms);
      // a save that changes nothing sends nothing
      expect((await call(w.owner, "PUT", "/api/roles/member", { perms: ["rooms.read", "agents.view"] })).status).toBe(200);
      expect((await call(w.owner, "PUT", "/api/roles/viewer", { perms: ["rooms.read"] })).status).toBe(200);
      await until(() => vics.perms().length === 1);
      await settle();
      expect(vics.perms()).toEqual([{ role: "viewer", perms: ["rooms.read"] }]);
      expect(mia.perms()).toHaveLength(1);
      expect(own.perms()).toEqual([]);
      // the role is read when the event is sent: mia, moved to viewer, gets the viewer role's next save
      expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "viewer", canSend: false, rooms: [w.room], agents: ["echo"] })).status).toBe(200);
      expect((await call(w.owner, "PUT", "/api/roles/viewer", { perms: ["rooms.read", "agents.view"] })).status).toBe(200);
      await until(() => mia.perms().length === 2);
      expect(mia.perms()[1]).toEqual({ role: "viewer", perms: ["rooms.read", "agents.view"] });
      expect((await call(w.owner, "PUT", "/api/roles/member", { perms: ROLE_DEFAULTS.member })).status).toBe(200);
      await settle();
      expect(mia.perms()).toHaveLength(2);
      expect(own.perms()).toEqual([]);
    } finally { mia.stop(); vics.stop(); own.stop(); }
  });
});
