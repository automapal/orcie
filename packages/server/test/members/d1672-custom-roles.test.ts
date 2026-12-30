// #1672 slice 4 [automapal-orcie-be-3] (docs/design/d1672-policies.md §12 item 4, #1633 item A): custom roles. POST/DELETE
// /api/roles, a base level (member/viewer) for each, custom roles in the group map, and the default role for new members.
// Built-in roles can't be deleted. Every case here fails on main: the routes and the customRole field don't exist there.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { canSend } from "../../src/domain/stream-filter.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { createRequire } from "node:module";
import { groupRoleDecision, highestMapped } from "../../src/domain/group-roles.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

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
/** The owner with two-step sign-in set up and passed (the policy writes need it). */
async function owner2fa(): Promise<S> {
  const o = await login({ as: "owner" });
  const e = await json(await call(o, "POST", "/api/2fa/enroll", {}));
  const r = await call(o, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) });
  expect([200, 204]).toContain(r.status);
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0] || o.cookie;
  return { cookie, csrf: (await sessionOf(cookie)).csrfToken, id: o.id };
}

/** An owner (two-step passed); room "Open" (echo) granted to Mia and room "Back" not; agents B and C; Mia a member who may send. */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1672s4-")); dirs.push(dir);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await owner2fa();
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
  const back = (await json(await call(owner, "POST", "/api/rooms", { title: "Back", agentIds: ["echo"] }))).id as string;
  const B = (await json(await call(owner, "POST", "/api/agents", { name: "Bea", providerId: "fake" }))).id as string;
  const C = (await json(await call(owner, "POST", "/api/agents", { name: "Cal", providerId: "fake" }))).id as string;
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
  const audit = async () => JSON.stringify(await json(await call(owner, "GET", "/api/audit?limit=200")));
  const add = (principal: string, effect: string, perm: string, resource: string) => call(owner, "POST", "/api/policies", { principal, effect, perm, resource });
  const set = async (principal: string, effect: string, perm: string, resource: string) => {
    const r = await add(principal, effect, perm, resource);
    expect(r.status).toBe(201);
    return (await json(r)).id as string;
  };
  return { owner, mia, room, back, B, C, audit, add, set };
}
const limits = (s: S, aid: string) => call(s, "PUT", `/api/agents/${aid}/limits`, { dailyTokens: 2000 });
async function stream(s: S) {
  const ac = new AbortController();
  let text = "";
  const r = await fetch(`${srv!.url}/api/events`, { headers: { cookie: s.cookie }, signal: ac.signal });
  expect(r.status).toBe(200);
  const rd = r.body!.getReader();
  void (async () => { for (;;) { const x = await rd.read(); if (x.done) break; text += Buffer.from(x.value).toString(); } })().catch(() => {});
  const events = () => text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)) as any);
  return { events, of: (type: string) => events().filter((e) => e.type === type), stop: () => ac.abort() };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); expect(ok()).toBe(true); };
const settle = () => new Promise((r) => setTimeout(r, 150));

const people = async (s: S) => (await json(await call(s, "GET", "/api/people"))).people as any[];
const ops = { name: "ops", label: "Operations", base: "member" };

describe("#1672 slice 4 role routes need two-step", () => {
  it("without two-step POST/DELETE /api/roles and PUT default-role answer 403 2fa_setup_required; GET default-role answers", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1672s4-")); dirs.push(dir);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const plain = await login({ as: "owner" });
    for (const [m, p, body] of [["POST", "/api/roles", ops], ["DELETE", "/api/roles/ops"], ["PUT", "/api/settings/default-role", { role: "member" }]] as const) {
      const r = await call(plain, m, p, body);
      expect(r.status).toBe(403);
      expect((await json(r)).code).toBe("2fa_setup_required");
    }
    expect(await json(await call(plain, "GET", "/api/settings/default-role"))).toEqual({ role: "viewer" });
    expect(JSON.stringify(await json(await call(plain, "GET", "/api/audit?limit=50")))).toContain("needs_2fa");
  });
});

describe("#1672 slice 4 custom roles (§12 item 4)", () => {
  it("POST /api/roles makes a role with a base; built-in, bad and taken names are refused; GET /api/roles lists it", async () => {
    const w = await world();
    const made = await call(w.owner, "POST", "/api/roles", { ...ops, label: "  Operations " });
    expect(made.status).toBe(201);
    expect(await json(made)).toEqual(ops);
    for (const name of ["member", "viewer", "owner"]) {
      const r = await call(w.owner, "POST", "/api/roles", { ...ops, name });
      expect(r.status).toBe(409);
      expect((await json(r)).code).toBe("builtin_role");
    }
    for (const bad of [{ ...ops, name: "X" }, { ...ops, name: "a" }, { ...ops, name: "qa", base: "owner" }, { ...ops, name: "qa", label: "" }, { ...ops, name: "qa", label: "a\u0007" }, { ...ops, name: "qa", extra: 1 }, { name: "qa", label: "QA" }]) {
      expect((await call(w.owner, "POST", "/api/roles", bad)).status).toBe(400);
    }
    expect((await call(w.owner, "POST", "/api/roles", ops)).status).toBe(409);
    expect([403, 404]).toContain((await call(w.mia, "POST", "/api/roles", { ...ops, name: "qa" })).status);
    const roles = await json(await call(w.owner, "GET", "/api/roles"));
    expect(roles.custom).toEqual([ops]);
    expect(roles.defaultRole).toBe("viewer");
    expect(await w.audit()).toContain('"kind":"role.create","detail":"ops base=member"');
  });

  it("a person given a custom role holds its base; a policy on role:<custom> applies to them and not to plain members", async () => {
    const w = await world();
    expect((await call(w.owner, "POST", "/api/roles", ops)).status).toBe(201);
    const bad = await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "nope", canSend: true, rooms: [w.room] });
    expect(bad.status).toBe(400);
    expect((await w.add("role:nope", "allow", "agent.configure", `agent:${w.B}`)).status).toBe(400);
    await w.set("role:ops", "allow", "agent.configure", `agent:${w.B}`);
    expect((await limits(w.mia, w.B)).status).toBe(404); // a plain member: the ops policy isn't hers
    const r = await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "ops", canSend: true, rooms: [w.room] });
    expect(r.status).toBe(200);
    expect(await json(r)).toMatchObject({ role: "member", customRole: "ops", canSend: true });
    expect((await people(w.owner)).find((p) => p.id === w.mia.id)).toMatchObject({ role: "member", customRole: "ops" });
    expect((await limits(w.mia, w.B)).status).toBe(200);
    expect((await limits(w.mia, w.C)).status).toBe(403);
    // a role:member policy doesn't reach a custom-role holder: the custom role is the role policies see
    await w.set("role:member", "deny", "agent.configure", `agent:${w.B}`);
    expect((await limits(w.mia, w.B)).status).toBe(200);
    // a viewer-based role can't send
    expect((await call(w.owner, "POST", "/api/roles", { name: "audit", label: "Auditors", base: "viewer" })).status).toBe(201);
    const v = await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "audit", canSend: true, rooms: [w.room] });
    expect(v.status).toBe(200);
    expect(await json(v)).toMatchObject({ role: "viewer", customRole: "audit", canSend: false });
    expect((await limits(w.mia, w.B)).status).toBe(404);
  });

  it("DELETE: built-in roles can't be deleted; a role in use or the default answers 409; deleting drops its policies, audited", async () => {
    const w = await world();
    for (const name of ["member", "viewer", "owner"]) {
      const r = await call(w.owner, "DELETE", `/api/roles/${name}`);
      expect(r.status).toBe(409);
      expect((await json(r)).code).toBe("builtin_role");
    }
    expect((await call(w.owner, "DELETE", "/api/roles/nope")).status).toBe(404);
    expect((await call(w.owner, "POST", "/api/roles", ops)).status).toBe(201);
    const pol = await w.set("role:ops", "allow", "agent.configure", `agent:${w.B}`);
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "ops", canSend: true, rooms: [w.room] })).status).toBe(200);
    const used = await call(w.owner, "DELETE", "/api/roles/ops");
    expect(used.status).toBe(409);
    expect(await json(used)).toMatchObject({ code: "role_in_use", people: [w.mia.id] });
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [w.room] })).status).toBe(200);
    expect((await call(w.owner, "PUT", "/api/settings/default-role", { role: "ops" })).status).toBe(200);
    const dflt = await call(w.owner, "DELETE", "/api/roles/ops");
    expect(dflt.status).toBe(409);
    expect((await json(dflt)).code).toBe("default_role");
    expect((await call(w.owner, "PUT", "/api/settings/default-role", { role: "viewer" })).status).toBe(200);
    expect((await call(w.mia, "DELETE", "/api/roles/ops")).status).not.toBe(204);
    expect((await call(w.owner, "DELETE", "/api/roles/ops")).status).toBe(204);
    expect((await json(await call(w.owner, "GET", "/api/roles"))).custom).toEqual([]);
    expect(JSON.stringify(await json(await call(w.owner, "GET", "/api/policies")))).not.toContain(pol);
    const a = await w.audit();
    expect(a).toContain('"kind":"role.delete","detail":"ops"');
    expect(a).toContain(`"kind":"policy.set","detail":"-allow agent.configure agent:${w.B} role:ops"`);
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "ops", canSend: true, rooms: [w.room] })).status).toBe(400);
  });

  // #1672 slice 4 [automapal-orcie-be-3] (d1672 §8, lead review item 3): DELETE drops the role's policies, so it must tell the
  // streams. This fails if the publish in DELETE /api/roles/:role is dropped; a refused DELETE publishes nothing.
  it("DELETE /api/roles/:role sends policy.changed for the role with a newer version; a refused DELETE sends none", async () => {
    const w = await world();
    expect((await call(w.owner, "POST", "/api/roles", ops)).status).toBe(201);
    await w.set("role:ops", "allow", "agent.configure", `agent:${w.B}`);
    const own = await stream(w.owner), mia = await stream(w.mia);
    try {
      await settle();
      const opsChanged = () => own.of("policy.changed").filter((e) => e.role === "ops");
      const before = opsChanged().length;
      const version = Math.max(0, ...own.of("policy.changed").map((e) => e.version as number));
      expect((await call(w.owner, "PUT", "/api/settings/default-role", { role: "ops" })).status).toBe(200);
      expect((await call(w.owner, "DELETE", "/api/roles/ops")).status).toBe(409); // the default
      expect((await call(w.owner, "DELETE", "/api/roles/member")).status).toBe(409); // built-in
      expect((await call(w.owner, "PUT", "/api/settings/default-role", { role: "viewer" })).status).toBe(200);
      await settle();
      expect(opsChanged().length).toBe(before);
      expect((await call(w.owner, "DELETE", "/api/roles/ops")).status).toBe(204);
      await until(() => opsChanged().length === before + 1);
      const ev = opsChanged().at(-1)!;
      expect(ev).toMatchObject({ type: "policy.changed", role: "ops" });
      expect(ev.version).toBeGreaterThan(version);
      expect(mia.of("policy.changed").filter((e) => e.role === "ops")).toEqual([]); // Mia never held ops
    } finally { own.stop(); mia.stop(); }
  });

  it("the default role: GET/PUT; owner and unknown roles refused; an approve with no role takes it", async () => {
    const w = await world();
    expect(await json(await call(w.owner, "GET", "/api/settings/default-role"))).toEqual({ role: "viewer" });
    for (const role of ["owner", "nope"]) {
      const r = await call(w.owner, "PUT", "/api/settings/default-role", { role });
      expect(r.status).toBe(400);
      expect((await json(r)).code).toBe("unknown_role");
    }
    expect((await call(w.owner, "PUT", "/api/settings/default-role", { role: "member", x: 1 })).status).toBe(400);
    expect((await call(w.owner, "POST", "/api/roles", ops)).status).toBe(201);
    const put = await call(w.owner, "PUT", "/api/settings/default-role", { role: "ops" });
    expect(put.status).toBe(200);
    expect(await json(put)).toEqual({ role: "ops" });
    expect(await json(await call(w.owner, "GET", "/api/settings/default-role"))).toEqual({ role: "ops" });
    expect(await w.audit()).toContain('"kind":"role.default","detail":"viewer→ops"');
    const ned = await login({ as: "person", email: "ned@example.com" });
    const ok = await call(w.owner, "POST", `/api/people/${ned.id}/approve`, {});
    expect(ok.status).toBe(200);
    expect(await json(ok)).toMatchObject({ role: "member", customRole: "ops" });
    const ivy = await login({ as: "person", email: "ivy@example.com" });
    expect(await json(await call(w.owner, "POST", `/api/people/${ivy.id}/approve`, { role: "viewer" }))).toMatchObject({ role: "viewer" });
    expect((await people(w.owner)).find((p) => p.id === ivy.id).customRole).toBeUndefined();
  });

  it("the group map takes a custom role and refuses an unknown one", async () => {
    const w = await world();
    const src = ((await json(await call(w.owner, "GET", "/api/settings/signin"))).sources as any[])[0];
    expect(src).toBeDefined();
    const bad = await call(w.owner, "PUT", `/api/settings/signin/${src.id}/groups`, { groups: [{ group: "Ops", role: "ops" }] });
    expect(bad.status).toBe(400);
    expect(await json(bad)).toMatchObject({ code: "unknown_role", detail: "ops" });
    expect((await call(w.owner, "POST", "/api/roles", ops)).status).toBe(201);
    expect((await call(w.owner, "PUT", `/api/settings/signin/${src.id}/groups`, { groups: [{ group: "Ops", role: "ops" }] })).status).toBe(200);
    const used = await call(w.owner, "DELETE", "/api/roles/ops");
    expect(used.status).toBe(409);
    expect(await json(used)).toMatchObject({ code: "role_in_use", people: [], groups: [{ source: src.id, group: "Ops" }] });
  });
});

describe("#1672 slice 4 domain", () => {
  it("policy.changed for a custom role goes to its holders (roleNameNow); perms.changed still uses the base", () => {
    const v = (name: string | undefined, base: string) => ({ role: "member" as const, personId: "mia", roleNow: () => base, roleNameNow: () => name, canSeeConversation: () => true, sharesAgent: () => true });
    expect(canSend(v("ops", "member"), { type: "policy.changed", version: 1, role: "ops" } as any)).toBe(true);
    expect(canSend(v("ops", "member"), { type: "policy.changed", version: 1, role: "member" } as any)).toBe(false);
    expect(canSend(v(undefined, "member"), { type: "policy.changed", version: 1, role: "member" } as any)).toBe(true);
  });

  it("the group map ranks a custom role by its base and skips a role that no longer exists", () => {
    const baseOf = (n: string) => (({ member: "member", viewer: "viewer", ops: "member", audit: "viewer" }) as Record<string, "member" | "viewer">)[n];
    const map = [{ group: "A", role: "audit" }, { group: "G", role: "gone" }, { group: "O", role: "ops" }];
    expect(highestMapped(["A", "O"], map, baseOf)).toBe("ops");
    expect(highestMapped(["A", "G"], map, baseOf)).toBe("audit");
    expect(highestMapped(["G"], map, baseOf)).toBeNull();
    const p = { role: "member" as const, state: "approved" };
    expect(groupRoleDecision(p, ["O"], map, baseOf)).toEqual({ kind: "set", from: "member", to: "ops" });
    expect(groupRoleDecision({ ...p, customRole: "ops" }, ["O"], map, baseOf)).toEqual({ kind: "skip" });
    expect(groupRoleDecision({ ...p, admitRole: "gone" }, ["X"], map, baseOf)).toEqual({ kind: "skip" });
  });

  it("a group-map table made with the member/viewer CHECK is rebuilt: old rows kept, a custom role stored, owner still refused", () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-1672s4-")); dirs.push(d);
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const old = new DatabaseSync(join(d, "orcie.db"));
    old.exec(`CREATE TABLE signin_group_roles (workspace_id TEXT NOT NULL, source_id TEXT NOT NULL, grp TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('member','viewer')), updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, source_id, grp));
      INSERT INTO signin_group_roles VALUES ('w', 'google', 'Staff', 'member', '2026-01-01T00:00:00.000Z');`);
    old.close();
    const st = openSqliteSigninSources(d, "w");
    expect(st.groupRoles("google")).toEqual([{ group: "Staff", role: "member" }]);
    st.setGroupRoles("google", [{ group: "Ops", role: "ops" }], new Date());
    expect(st.groupRoles("google")).toEqual([{ group: "Ops", role: "ops" }]);
    expect(() => st.setGroupRoles("google", [{ group: "O", role: "owner" }], new Date())).toThrow();
    expect(st.groupRoles("google")).toEqual([{ group: "Ops", role: "ops" }]);
    st.close();
  });
});
