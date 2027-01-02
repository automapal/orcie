// #1633 acceptance audit [automapal-orcie-be-2]: one test per acceptance criterion of issue 1633 on main 15f00164. A criterion
// that holds is a plain test; one that doesn't is it.fails with the reason in its title, so the file passes today and turns red
// (the it.fails "passes") the day the gap is closed: flip it to it() then.
//
// Gaps found (7, search, paging and bulk roles, is closed; 9 closed with the D3667 guide rewrite, Q201 [automapal-orcie-be]):
//   6. No company admin role: the people/settings/vault permissions are owner-only ceilings, so no policy can let a non-owner
//      manage members or roles (POST /api/policies answers 400 outside_ceiling).
//   9. Both guides (docs/guide/roles.md and roles.zh-CN.md) still send owners to a "Settings → People → Roles" key editor
//      that #1783 removed from the web (RolesSection.tsx is gone; only Roles & policies is left).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_KEYS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { highestMapped } from "../../src/domain/group-roles.js";
import { ROLE_DEFAULTS } from "../../src/domain/role-perms.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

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
/** The owner with two-step sign-in set up and passed (role and policy writes need it). */
async function owner2fa(): Promise<S> {
  const o = await login({ as: "owner" });
  const e = await json(await call(o, "POST", "/api/2fa/enroll", {}));
  const r = await call(o, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) });
  expect([200, 204]).toContain(r.status);
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0] || o.cookie;
  return { cookie, csrf: (await sessionOf(cookie)).csrfToken, id: o.id };
}
/** An owner (two-step passed), room "Open" with echo, and Mia: approved, the given role, may send, granted the room. */
async function world(role: "member" | "viewer" = "member") {
  dir = mkdtempSync(join(tmpdir(), "orcie-1633a-")); dirs.push(dir);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await owner2fa();
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role, canSend: role === "member", rooms: [room], agents: ["echo"] })).status).toBe(200);
  let n = 0;
  const post = (s: S) => call(s, "POST", `/api/conversations/${room}/messages`, { text: "hi", clientMessageId: `m${++n}` });
  const audit = async () => JSON.stringify(await json(await call(owner, "GET", "/api/audit?limit=200")));
  return { owner, mia, room, post, audit };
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
const OWNER_ONLY = ["people.view", "people.manage", "vault.use", "settings.signin", "audit.view"];

describe("#1633 acceptance audit [automapal-orcie-be-2]", () => {
  it("1. a permission table per role, with defaults that keep today's owner/member behaviour", async () => {
    const w = await world("member");
    const roles = (await json(await call(w.owner, "GET", "/api/roles"))).roles as any[];
    expect(roles.map((r) => r.role)).toEqual(["owner", "member", "viewer"]);
    expect(roles[0]).toMatchObject({ role: "owner", perms: [...PERMISSION_KEYS], fixed: true });
    expect(roles[1]).toMatchObject({ role: "member", perms: [...ROLE_DEFAULTS.member], fixed: false });
    expect(roles[2]).toMatchObject({ role: "viewer", perms: [...ROLE_DEFAULTS.viewer], fixed: false });
    for (const k of OWNER_ONLY) expect(ROLE_DEFAULTS.member).not.toContain(k);
    // today's behaviour: the owner holds every key, a member posts in their room and lists it
    expect((await sessionOf(w.owner.cookie)).perms).toEqual([...PERMISSION_KEYS]);
    expect((await sessionOf(w.mia.cookie)).perms).toEqual([...ROLE_DEFAULTS.member]);
    expect((await w.post(w.mia)).status).toBeLessThan(300);
    expect((await call(w.mia, "GET", "/api/conversations")).status).toBe(200);
  });

  it("2. the owner edits a role's permissions in Settings (Roles & policies on People), saved and audited", async () => {
    const w = await world("member");
    const put = await call(w.owner, "PUT", "/api/roles/member", { perms: ["rooms.read", "agents.view", "agents.manage"] });
    expect(put.status).toBe(200);
    expect((await json(await call(w.owner, "GET", "/api/roles"))).roles[1].perms).toEqual(["rooms.read", "agents.view", "agents.manage"]);
    const pol = await call(w.owner, "POST", "/api/policies", { principal: "role:member", effect: "deny", perm: "room.post", resource: `room:${w.room}` });
    expect(pol.status).toBe(201);
    expect(await w.audit()).toContain("member -rooms.post");
    // the web editor: People renders Roles & policies, which writes policies and roles through the API
    expect(src("apps/web/src/PeoplePage.tsx")).toContain("<RolesPoliciesSection");
    const sec = src("apps/web/src/RolesPoliciesSection.tsx");
    for (const call of ["api.addPolicy", "api.deletePolicy", "api.createRole"]) expect(sec).toContain(call);
  });

  it("3. a member gets 403 from the API for what their role lacks, and the menu for it is hidden", async () => {
    const w = await world("member");
    expect((await call(w.owner, "PUT", "/api/roles/member", { perms: ["rooms.read", "agents.manage"] })).status).toBe(200);
    const p = await w.post(w.mia);
    expect(p.status).toBe(403);
    expect(await json(p)).toMatchObject({ code: "forbidden_perm", perm: "rooms.post" });
    const org = await call(w.mia, "GET", "/api/org");
    expect(org.status).toBe(403);
    expect((await json(org)).perm).toBe("agents.view");
    const perms = (await sessionOf(w.mia.cookie)).perms as string[];
    expect(perms).not.toContain("agents.view");
    for (const k of OWNER_ONLY) expect(perms).not.toContain(k);
    // the web hides each area from the same session keys
    const gates = src("apps/web/src/permGates.ts"), app = src("apps/web/src/App.tsx");
    expect(gates).toContain('agents: permitted(perms, "agents.view")');
    expect(gates).toContain('people: permitted(perms, "people.view")');
    expect(app).toContain("onOpenOrg={gates.agents ? openOrg : undefined}");
    expect(app).toContain("!gates.people");
  });

  it("4. a plugin, the sign-in group map included, can only assign roles that exist, never add permissions", async () => {
    const w = await world("member");
    const srcId = ((await json(await call(w.owner, "GET", "/api/settings/signin"))).sources as any[])[0].id as string;
    const bad = await call(w.owner, "PUT", `/api/settings/signin/${srcId}/groups`, { groups: [{ group: "Ops", role: "ops" }] });
    expect(bad.status).toBe(400);
    expect((await json(bad)).code).toBe("unknown_role");
    expect((await call(w.owner, "PUT", `/api/settings/signin/${srcId}/groups`, { groups: [{ group: "Staff", role: "member" }] })).status).toBe(200);
    // a mapping to a role that is gone is skipped, never made up
    expect(highestMapped(["Ops"], [{ group: "Ops", role: "ops" }])).toBeNull();
    // a sign-in reply that names a role or permissions is refused
    expect(src("packages/server/src/adapters/plugin-routes.ts")).toMatch(/ROLE_CLAIMS = \["role", "roles", "perms", "permissions"\]/);
    // plugins get no route that writes roles or policies
    expect((await json(await call(w.owner, "GET", "/api/roles"))).roles[1].perms).toEqual([...ROLE_DEFAULTS.member]);
  });

  it("5. custom roles with permissions one at a time and a default role for new people; built-in roles can't be deleted", async () => {
    const w = await world("member");
    expect((await call(w.owner, "POST", "/api/roles", { name: "ops", label: "Operations", base: "member" })).status).toBe(201);
    expect((await call(w.owner, "POST", "/api/policies", { principal: "role:ops", effect: "allow", perm: "room.read", resource: `room:${w.room}` })).status).toBe(201);
    expect((await call(w.owner, "POST", "/api/policies", { principal: "role:ops", effect: "allow", perm: "room.post", resource: `room:${w.room}` })).status).toBe(201);
    expect((await json(await call(w.owner, "GET", "/api/policies?principal=role:ops"))).policies.filter((p: any) => !p.builtin)).toHaveLength(2);
    for (const name of ["owner", "member", "viewer"]) {
      const r = await call(w.owner, "DELETE", `/api/roles/${name}`);
      expect(r.status).toBe(409);
      expect((await json(r)).code).toBe("builtin_role");
    }
    expect(await json(await call(w.owner, "GET", "/api/settings/default-role"))).toEqual({ role: "viewer" });
    expect((await call(w.owner, "PUT", "/api/settings/default-role", { role: "ops" })).status).toBe(200);
    const ned = await login({ as: "person", email: "ned@example.com" });
    expect(await json(await call(w.owner, "POST", `/api/people/${ned.id}/approve`, {}))).toMatchObject({ role: "member", customRole: "ops" });
  });

  it.fails("6. GAP: no company admin role; people.manage and the other owner areas are owner-only ceilings no policy can grant", async () => {
    const w = await world("member");
    expect((await call(w.owner, "POST", "/api/roles", { name: "admin", label: "Company admin", base: "member" })).status).toBe(201);
    // what must never be given holds today: a policy can't name a DM or grant the vault
    expect((await call(w.owner, "POST", "/api/policies", { principal: "role:admin", effect: "allow", perm: "vault.use", resource: "*" })).status).toBe(400);
    // the gap: managing members can't be given either, so no one but an owner can be a company admin
    const r = await call(w.owner, "POST", "/api/policies", { principal: "role:admin", effect: "allow", perm: "people.manage", resource: "*" });
    expect(r.status).toBe(201);
  });

  it("7. with 100+ members GET /api/people searches and pages, and PUT /api/people/access sets one role for many", async () => {
    const w = await world("member");
    for (let i = 0; i < 100; i++) await login({ as: "person", email: `p${String(i).padStart(3, "0")}@example.com` });
    const all = (await json(await call(w.owner, "GET", "/api/people"))).people as any[];
    expect(all.length).toBeGreaterThan(100);
    const page = (await json(await call(w.owner, "GET", "/api/people?q=p04&limit=5"))).people as any[];
    expect(page.length).toBeLessThanOrEqual(5);
    expect(page.every((p) => String(p.email).startsWith("p04"))).toBe(true);
    const bulk = await call(w.owner, "PUT", "/api/people/access", { ids: all.filter((p) => p.role !== "owner").slice(0, 3).map((p) => p.id), role: "viewer" });
    expect(bulk.status).toBe(200);
    expect(((await json(bulk)).people as any[]).map((p) => p.role)).toEqual(["viewer", "viewer", "viewer"]);
  });

  it("8. one permission drives the menu and the API; revoking makes the next request 403 and reaches open pages within 5 s", async () => {
    const w = await world("member");
    const s = await stream(w.mia);
    try {
      expect((await call(w.mia, "GET", "/api/org")).status).toBe(200);
      const t0 = Date.now();
      expect((await call(w.owner, "PUT", "/api/roles/member", { perms: ["rooms.read", "rooms.post", "agents.manage"] })).status).toBe(200);
      const next = await call(w.mia, "GET", "/api/org");
      expect(next.status).toBe(403);
      expect((await json(next)).perm).toBe("agents.view");
      for (let i = 0; i < 250 && s.of("perms.changed").length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      expect(Date.now() - t0).toBeLessThan(5000);
      expect(s.of("perms.changed")).toHaveLength(1);
      expect(s.of("perms.changed")[0]).toMatchObject({ role: "member", perms: ["rooms.read", "rooms.post", "agents.manage"] });
      expect((await sessionOf(w.mia.cookie)).perms).toEqual(["rooms.read", "rooms.post", "agents.manage"]);
    } finally { s.stop(); }
    // the open page swaps its keys from the event, and its gates read those keys
    expect(src("apps/web/src/App.tsx")).toMatch(/ev\.type === "perms\.changed"\) \{ const p = parsePerms\(ev\.perms\); if \(p\) setPerms/);
    expect(src("apps/web/src/App.tsx")).toContain("const gates = shellGates(perms);");
  });

  // Q201 [automapal-orcie-be]: the guides now describe D3667's two roles (owner, member) and room owners, with no key editor.
  it("9. the en and zh-CN guides describe owner, member and room owner, and no longer send owners to a key editor", () => {
    const en = src("docs/guide/roles.md"), zh = src("docs/guide/roles.zh-CN.md");
    expect(en).toContain("[简体中文](roles.zh-CN.md)");
    expect(zh).toContain("[English](roles.md)");
    for (const s of ["**Owner**", "**Member**", "**Room owner**", "Waiting for approval", "Remove from space"]) expect(en).toContain(s);
    for (const s of ["**所有者**", "**成员**", "**房间所有者**", "等待批准", "从空间移除"]) expect(zh).toContain(s);
    for (const d of [en, zh]) for (const s of ["POST /api/policies", "/api/settings/default-role", "outside_ceiling"]) expect(d).not.toContain(s);
    expect(en).not.toContain("**Settings → People → Roles** still shows the older permission keys");
    expect(zh).not.toContain("**设置 → 人员 → 角色** 仍为**成员**和**查看者**显示旧的权限键");
  });
});
