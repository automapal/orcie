// #1672 slice 3 [automapal-orcie-be-3] (docs/design/d1672-policies.md §8, §10, §11, §12 item 3): the Policy API. Owner-only
// writes behind two-step, each audited as policy.set; policy.changed on the stream; GET /api/access and /api/access/me; the
// /api/roles shim also sends policy.changed. §11's must-fail cases for this slice are here, through the API.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { canSend } from "../../src/domain/stream-filter.js";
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
async function world(o: { google?: boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1672s3-")); dirs.push(dir);
  // #1672 criterion 5 [automapal-orcie-be-3]: Google set up, so `group:google:<group>` names a known sign-in source
  if (o.google) { const c = openFileCredentials(dir, "default"); c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue"); }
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
/** A scoped owner (D153) holding only `agents`: an invite link, a password, two-step. */
async function scopedOwner(owner: S, agents: string[]): Promise<S> {
  const link = { role: "owner", ownerScope: { agents, orgNodes: [], vault: [] } };
  const ask = await call(owner, "POST", "/api/invite-links", link); // D153: a scope that gains agents is confirmed first
  expect(ask.status).toBe(409);
  const made = await call(owner, "POST", "/api/invite-links", { ...link, confirmScope: ((await json(ask)).agents as Array<{ id: string }>).map((a) => a.id) });
  expect(made.status).toBe(201);
  const t = String((await json(made)).url).split("/join/")[1]!;
  const joined = await fetch(`${srv!.url}/api/join/${t}/password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "max@example.com", password: "correct horse battery" }) });
  expect(joined.status).toBe(201);
  const sid = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const held = { cookie: sid(joined), csrf: (await sessionOf(sid(joined))).csrfToken, id: "" };
  const en = await json(await call(held, "POST", "/api/2fa/enroll", {}));
  const conf = await call(held, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(en.secret), Math.floor(Date.now() / 30_000)) });
  expect(conf.status).toBe(200);
  const cookie = sid(conf) || held.cookie, me = await sessionOf(cookie);
  return { cookie, csrf: me.csrfToken, id: me.personId };
}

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

describe("#1672 slice 3 policy.changed filter", () => {
  const member = (personId: string, role: string | undefined) => ({ role: "member" as const, personId, roleNow: () => role, canSeeConversation: () => true, sharesAgent: () => true });
  it("goes to owners, to the person it names, or to the holders of the role it names", () => {
    const toMia = { type: "policy.changed", version: 3, personId: "mia" };
    const toMembers = { type: "policy.changed", version: 4, role: "member" };
    expect(canSend({ role: "owner", personId: "o" }, toMia)).toBe(true);
    expect(canSend(member("mia", "member"), toMia)).toBe(true);
    expect(canSend(member("vic", "member"), toMia)).toBe(false);
    expect(canSend(member("vic", "member"), toMembers)).toBe(true);
    expect(canSend(member("vic", "viewer"), toMembers)).toBe(false);
    expect(canSend(member("vic", undefined), toMembers)).toBe(false);
    expect(canSend(member("vic", "member"), { type: "policy.changed", version: 5 })).toBe(false);
  });
});

describe("#1672 criterion 5 POST /api/policies with a group principal (d1672 §2) [automapal-orcie-be-3]", () => {
  const g = "group:google:eng@example.com";
  it("stores, lists, filters, audits and removes a group row; the same row again is 409", async () => {
    const w = await world({ google: true });
    const r = await w.add(g, "allow", "agent.configure", `agent:${w.B}`);
    expect(r.status).toBe(201);
    const made = await json(r);
    expect(made).toMatchObject({ principal: g, effect: "allow", perm: "agent.configure", resource: `agent:${w.B}` });
    expect((await json(await call(w.owner, "GET", `/api/policies?principal=${encodeURIComponent(g)}`))).policies.map((p: any) => p.id)).toEqual([made.id]);
    expect((await w.add(g, "allow", "agent.configure", `agent:${w.B}`)).status).toBe(409);
    const deny = await w.set(g, "deny", "room.post", `room:${w.room}`); // a deny row is a group's too
    expect((await call(w.owner, "DELETE", `/api/policies/${made.id}`)).status).toBe(204);
    expect((await call(w.owner, "DELETE", `/api/policies/${deny}`)).status).toBe(204);
    const a = await w.audit();
    expect(a).toContain(`+allow agent.configure agent:${w.B} ${g}`);
    expect(a).toContain(`-deny room.post room:${w.room} ${g}`);
  });

  it("the ceilings still hold for a group row", async () => {
    const w = await world({ google: true });
    for (const [perm, resource] of [["vault.use", "*"], ["audit.view", "*"], ["agent.share", `agent:${w.B}`], ["room.read", "room:dm-echo"]] as const) {
      const r = await w.add(g, "allow", perm, resource);
      expect(r.status, perm).toBe(400);
      expect((await json(r)).code, perm).toBe("outside_ceiling");
    }
  });

  it("a group of a sign-in source the workspace does not know is 400; one nobody is in yet is a valid row", async () => {
    const w = await world();
    const r = await w.add(g, "allow", "agent.configure", `agent:${w.B}`); // Google is not set up here
    expect(r.status).toBe(400);
    expect(await json(r)).toMatchObject({ code: "bad_request", detail: "unknown sign-in source" });
    expect((await w.add("group:acme--sso:eng", "allow", "agent.view", "*")).status).toBe(400);
    expect((await w.add("group:password:anyone", "allow", "agent.view", "*")).status).toBe(201); // a known source
  });
});

describe("#1672 slice 3 Policy API (§8)", () => {
  it("§11: without two-step every policy route answers 403 2fa_setup_required, audited", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1672s3-")); dirs.push(dir);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const plain = await login({ as: "owner" }); // two-step not set up yet
    for (const [m, p, body] of [["GET", "/api/policies"], ["POST", "/api/policies", { principal: "role:member", effect: "allow", perm: "agent.view", resource: "*" }], ["DELETE", "/api/policies/x"]] as const) {
      const r = await call(plain, m, p, body);
      expect(r.status, `${m} ${p}`).toBe(403);
      expect(await json(r)).toEqual({ error: "2fa_setup_required", code: "2fa_setup_required" });
    }
    const a = JSON.stringify(await json(await call(plain, "GET", "/api/audit?limit=200")));
    expect(a).toContain("POST /api/policies needs_2fa");
    expect(a).toContain("DELETE /api/policies/:id needs_2fa");
    await srv.stop(); srv = undefined;
    const w = await world();
    expect((await call(w.mia, "GET", "/api/policies")).status).toBe(404); // owner routes: a member is not told they exist
  });

  it("lists the built-in rows and the stored ones; a write bumps the version; a delete removes it; each write leaves its audit line", async () => {
    const w = await world();
    const first = await json(await call(w.owner, "GET", "/api/policies"));
    expect(first.policies).toContainEqual({ principal: "role:member", effect: "allow", perm: "room.read", resource: "room:granted", builtin: true });
    expect(first.policies.some((p: any) => p.principal === "role:viewer")).toBe(false); // D3667 slice 1 (Q192) [automapal-orcie-fe]: no built-in viewer rows on the wire
    expect(first.policies.every((p: any) => p.builtin)).toBe(true);
    const r = await w.add(`person:${w.mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    expect(r.status).toBe(201);
    const made = await json(r);
    expect(made).toMatchObject({ principal: `person:${w.mia.id}`, effect: "allow", perm: "agent.configure", resource: `agent:${w.B}` });
    expect(typeof made.id).toBe("string");
    const after = await json(await call(w.owner, "GET", "/api/policies"));
    expect(after.version).toBeGreaterThan(first.version);
    expect(after.policies).toContainEqual(expect.objectContaining({ id: made.id, principal: `person:${w.mia.id}` }));
    const mine = await json(await call(w.owner, "GET", `/api/policies?principal=person:${w.mia.id}`));
    expect(mine.policies.map((p: any) => p.id)).toEqual([made.id]);
    expect((await json(await call(w.owner, "GET", `/api/policies?resource=agent:${w.C}`))).policies).toEqual([]);
    // the same row again is a conflict, not a second row
    const dup = await w.add(`person:${w.mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    expect(dup.status).toBe(409);
    expect((await json(dup)).code).toBe("exists");
    expect((await call(w.owner, "DELETE", `/api/policies/${made.id}`)).status).toBe(204);
    expect((await call(w.owner, "DELETE", `/api/policies/${made.id}`)).status).toBe(404);
    expect((await json(await call(w.owner, "GET", "/api/policies"))).policies.some((p: any) => p.id === made.id)).toBe(false);
    const a = await w.audit();
    expect(a).toContain(`policy.set`);
    expect(a).toContain(`+allow agent.configure agent:${w.B} person:${w.mia.id}`);
    expect(a).toContain(`-allow agent.configure agent:${w.B} person:${w.mia.id}`);
  });

  it("§11: refuses what a policy may not say: 400 bad_request, outside_ceiling, fixed_role", async () => {
    const w = await world();
    const code = async (r: Response, status: number) => { expect(r.status).toBe(status); return (await json(r)).code as string; };
    const p = `person:${w.mia.id}`;
    expect(await code(await w.add(p, "allow", "agent.run", "todo:x"), 400)).toBe("bad_request"); // route-only kind
    expect(await code(await w.add(p, "allow", "agent.run", `room:${w.room}`), 400)).toBe("bad_request"); // resource must fit the verb
    expect(await code(await w.add(p, "maybe", "agent.run", "*"), 400)).toBe("bad_request");
    expect(await code(await w.add(p, "allow", "agent.fly", "*"), 400)).toBe("bad_request");
    expect(await code(await w.add("nobody", "allow", "agent.run", "*"), 400)).toBe("bad_request");
    // #1672 criterion 5 [automapal-orcie-be-3]: a group principal is `group:<sourceId>:<group>`; one without its source is refused
    expect(await code(await w.add("group:eng@example.com", "allow", "agent.run", "*"), 400)).toBe("bad_request");
    expect(await code(await w.add("group:google:", "allow", "agent.run", "*"), 400)).toBe("bad_request");
    expect(await code(await call(w.owner, "POST", "/api/policies", { principal: p, effect: "allow", perm: "agent.run", resource: "*", extra: 1 }), 400)).toBe("bad_request");
    expect(await code(await w.add(p, "allow", "vault.use", "*"), 400)).toBe("outside_ceiling");
    expect(await code(await w.add(p, "allow", "audit.view", "*"), 400)).toBe("outside_ceiling");
    expect(await code(await w.add(p, "allow", "agent.share", `agent:${w.B}`), 400)).toBe("outside_ceiling"); // implicit only
    expect(await code(await w.add(p, "allow", "room.read", "room:dm-echo"), 400)).toBe("outside_ceiling"); // a DM is never a policy's
    expect(await code(await w.add("role:owner", "deny", "room.read", "*"), 400)).toBe("fixed_role");
    expect(await code(await w.add(`person:${w.owner.id}`, "deny", "room.read", "*"), 400)).toBe("fixed_role");
    expect((await json(await call(w.owner, "GET", "/api/policies"))).policies.every((x: any) => x.builtin)).toBe(true);
  });

  it("§11: an allow on B sets B's limits, C answers 403; deny wins; revoking takes effect on the next request", async () => {
    const w = await world();
    expect((await limits(w.mia, w.B)).status).toBe(404);
    const allow = await w.set(`person:${w.mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    expect((await limits(w.mia, w.B)).status).toBe(200);
    const c = await limits(w.mia, w.C);
    expect(c.status).toBe(403);
    expect(await json(c)).toMatchObject({ code: "forbidden_perm", perm: "agent.configure", resource: `agent:${w.C}` });
    const deny = await w.set("role:member", "deny", "agent.configure", "*");
    expect((await limits(w.mia, w.B)).status).toBe(403);
    expect((await call(w.owner, "DELETE", `/api/policies/${deny}`)).status).toBe(204);
    expect((await limits(w.mia, w.B)).status).toBe(200);
    expect((await call(w.owner, "DELETE", `/api/policies/${allow}`)).status).toBe(204);
    expect((await limits(w.mia, w.B)).status).toBe(404); // back to today's answer: not told B exists
  });

  // #1672 GAP_ORG [automapal-orcie-be-2]: agent.configure by policy alone (no D125 link) makes the agent one the member edits in the web.
  it("§11: an allow on B lists B (not C) in GET /api/org and lets the member edit B's profile; revoking drops it on the next request", async () => {
    const w = await world();
    const org = async () => ((await json(await call(w.mia, "GET", "/api/org"))).agents as Array<{ id: string }>).map((a) => a.id);
    const edit = (aid: string) => call(w.mia, "PATCH", `/api/org/agents/${aid}`, { role: "Helper" });
    expect(await org()).toEqual([]);
    expect((await edit(w.B)).status).toBe(404);
    const allow = await w.set(`person:${w.mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    expect(await org()).toEqual([w.B]);
    const ok = await edit(w.B);
    expect(ok.status).toBe(200);
    expect(await json(ok)).toMatchObject({ id: w.B, role: "Helper" });
    expect((await edit(w.C)).status).toBe(404);
    const deny = await w.set("role:member", "deny", "agent.configure", "*");
    expect(await org()).toEqual([]);
    expect((await edit(w.B)).status).toBe(404);
    expect((await call(w.owner, "DELETE", `/api/policies/${deny}`)).status).toBe(204);
    expect(await org()).toEqual([w.B]);
    expect((await call(w.owner, "DELETE", `/api/policies/${allow}`)).status).toBe(204);
    expect(await org()).toEqual([]);
    expect((await edit(w.B)).status).toBe(404);
    // The owner reaches every agent by other routes; /api/org stays the member's list.
    expect((await json(await call(w.owner, "GET", "/api/org"))).agents).toEqual([]);
  });

  // #1672 (lead #8168) [automapal-orcie-be-2]: managerEligible bounds the policy path as it bounds D125. An allow on `*` lists the
  // worker agents only: never HR, a host agent, a connected agent or one kept out of shared rooms. Each policy-only agent is marked
  // viaPolicy. #1824 [automapal-orcie-be]: the browser, GET /api/requests and hire reach this same set (d1824-configure-routes).
  it("§11: an allow agent.configure on `*` lists workers only, each marked viaPolicy; a D125 agent is not marked", async () => {
    const w = await world();
    const mk = async (name: string) => (await json(await call(w.owner, "POST", "/api/agents", { name, providerId: "fake" }))).id as string;
    const H = await mk("Hal"), K = await mk("Kit"), N = await mk("Ned"), D = await mk("Dee"), R = await mk("Rae");
    expect((await call(w.owner, "PATCH", `/api/agents/${N}`, { sharedRooms: false })).status).toBe(200);
    expect((await call(w.owner, "PATCH", `/api/agents/${D}`, { org: { managerPerson: w.mia.id }, confirmAgents: [D] })).status).toBe(200); // D125 (§ manager_confirm)
    await w.set(`person:${w.mia.id}`, "allow", "agent.configure", "*");
    const all = (await json(await call(w.owner, "GET", "/api/agents"))).agents as Array<{ id: string; role: string }>;
    // A host and a connected agent can't be made through the API without a Mac or a link, and this world has no HR agent:
    // set the provider and the role in the store.
    await srv!.stop();
    const db = new DatabaseSync(join(dir, "orcie.db"));
    for (const [p, aid] of [["host", H], ["connected", K]] as const) expect(db.prepare("UPDATE agents SET provider_id = ? WHERE id = ?").run(p, aid).changes).toBe(1);
    expect(db.prepare("UPDATE agents SET role = 'hr' WHERE id = ?").run(R).changes).toBe(1);
    db.close();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const mia = await login({ as: "person", email: "mia@example.com" });
    expect(mia.id).toBe(w.mia.id);
    const org = (await json(await call(mia, "GET", "/api/org"))).agents as Array<{ id: string; viaPolicy?: boolean }>;
    const ids = org.map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining([w.B, w.C, D]));
    for (const x of [R, H, K, N]) expect(ids).not.toContain(x);
    expect(ids).toEqual(all.filter((a) => a.role === "worker" && ![R, H, K, N].includes(a.id)).map((a) => a.id).sort((a, b) => (a === D ? -1 : b === D ? 1 : 0)));
    expect(org.find((a) => a.id === D)).not.toHaveProperty("viaPolicy");
    for (const a of org.filter((x) => x.id !== D)) expect(a.viaPolicy).toBe(true);
    // GET /api/requests answers for Mia (not 404); #1824 [automapal-orcie-be]: it lists this same set (d1824-configure-routes).
    expect((await call(mia, "GET", "/api/requests?state=open")).status).toBe(200);
  });

  it("§11: room.read on `*` reads a room not granted but never a DM", async () => {
    const w = await world();
    expect((await call(w.mia, "GET", `/api/conversations/${w.back}/messages`)).status).toBe(404);
    await w.set(`person:${w.mia.id}`, "allow", "room.read", "*");
    expect((await call(w.mia, "GET", `/api/conversations/${w.back}/messages`)).status).toBe(200);
    expect((await call(w.mia, "GET", "/api/conversations/dm-echo/messages")).status).toBe(404);
  });
});

describe("#1672 slice 3 policy.changed and the stream (§8, §11)", () => {
  it("a write reaches the person it names and the owners; revoking agent.view stops B's events on the open stream", async () => {
    const w = await world();
    const vic = await login({ as: "person", email: "vic@example.com" });
    expect((await call(w.owner, "PATCH", `/api/people/${vic.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/people/${vic.id}/access`, { role: "member", canSend: true, rooms: [w.room] })).status).toBe(200);
    const mia = await stream(w.mia), vics = await stream(vic), own = await stream(w.owner);
    const agentEvent = () => (srv!.store as any).publishEvent({ type: "agent", agentId: w.B, status: "idle", workingIn: [] });
    const bEvents = (s: Awaited<ReturnType<typeof stream>>) => s.of("agent").filter((e) => e.agentId === w.B).length;
    try {
      agentEvent();
      await until(() => bEvents(own) === 1);
      await settle();
      expect(bEvents(mia)).toBe(0); // B is in no room of hers
      const id = await w.set(`person:${w.mia.id}`, "allow", "agent.view", `agent:${w.B}`);
      await until(() => mia.of("policy.changed").length === 1);
      expect(mia.of("policy.changed")[0]).toMatchObject({ personId: w.mia.id });
      expect(typeof mia.of("policy.changed")[0].version).toBe("number");
      await until(() => own.of("policy.changed").length === 1);
      agentEvent();
      await until(() => bEvents(mia) === 1);
      expect((await call(w.owner, "DELETE", `/api/policies/${id}`)).status).toBe(204);
      await until(() => mia.of("policy.changed").length === 2);
      agentEvent();
      await until(() => bEvents(own) === 3);
      await settle();
      expect(bEvents(mia)).toBe(1);
      expect(vics.of("policy.changed")).toEqual([]); // named Mia, not Vic
      expect(bEvents(vics)).toBe(0);
      // a role row goes to that role's holders
      await w.set("role:member", "deny", "room.post", `room:${w.back}`);
      await until(() => vics.of("policy.changed").length === 1);
      expect(vics.of("policy.changed")[0]).toMatchObject({ role: "member" });
    } finally { mia.stop(); vics.stop(); own.stop(); }
  });

  it("the /api/roles shim also sends policy.changed to the role's streams (perms.changed stays)", async () => {
    const w = await world();
    const mia = await stream(w.mia);
    try {
      expect((await call(w.owner, "PUT", "/api/roles/member", { perms: ["rooms.read", "agents.view"] })).status).toBe(200);
      await until(() => mia.of("policy.changed").length === 1 && mia.of("perms.changed").length === 1);
      expect(mia.of("policy.changed")[0]).toMatchObject({ role: "member" });
      expect((await json(await call(w.owner, "GET", "/api/policies"))).policies).toContainEqual(expect.objectContaining({ principal: "role:member", effect: "deny", perm: "agent.configure", resource: "*" }));
    } finally { mia.stop(); }
  });
});

describe("#1672 slice 3 GET /api/access (§8)", () => {
  it("the owner reads who may do what on an agent and why; a member needs agent.configure there; others 404", async () => {
    const w = await world();
    const q = (s: S, resource: string) => call(s, "GET", `/api/access?resource=${encodeURIComponent(resource)}`);
    expect((await q(w.mia, `agent:${w.B}`)).status).toBe(404);
    const id = await w.set(`person:${w.mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    const rows = (await json(await q(w.owner, `agent:${w.B}`))).rows as any[];
    expect(rows).toContainEqual({ principal: "role:owner", name: "Owner", perm: "agent.configure", effect: "allow", via: "owner" });
    expect(rows).toContainEqual(expect.objectContaining({ principal: `person:${w.mia.id}`, perm: "agent.configure", effect: "allow", via: "person", policyId: id }));
    expect(rows.some((r) => r.principal === `person:${w.mia.id}` && r.perm === "agent.run")).toBe(false);
    expect(rows.some((r) => r.perm === "vault.use" || r.perm === "agent.share")).toBe(false);
    // the member who may configure B may read B's access
    expect((await q(w.mia, `agent:${w.B}`)).status).toBe(200);
    expect((await q(w.mia, `agent:${w.C}`)).status).toBe(404);
    // a deny shows as a deny row with its policy
    const deny = await w.set("role:member", "deny", "agent.configure", "*");
    const rows2 = (await json(await q(w.owner, `agent:${w.B}`))).rows as any[];
    expect(rows2).toContainEqual(expect.objectContaining({ principal: `person:${w.mia.id}`, perm: "agent.configure", effect: "deny", policyId: deny }));
    // rooms: a granted room reads through her scope
    const roomRows = (await json(await q(w.owner, `room:${w.room}`))).rows as any[];
    expect(roomRows).toContainEqual(expect.objectContaining({ principal: `person:${w.mia.id}`, perm: "room.read", effect: "allow", via: "scope" }));
    expect((await q(w.owner, "agent:nope")).status).toBe(404);
    expect((await q(w.owner, "todo:x")).status).toBe(400);
    expect((await q(w.owner, "room:dm-echo")).status).toBe(404); // a DM has no access table
  });

  it("/api/access/me lists the caller's own verbs on a resource", async () => {
    const w = await world();
    const raw = (s: S, resource: string) => call(s, "GET", `/api/access/me?resource=${encodeURIComponent(resource)}`);
    const me = async (s: S, resource: string) => (await json(await raw(s, resource))).perms as string[];
    // #7892 item 1: what the caller cannot reach answers 404, the same as what does not exist
    expect((await raw(w.mia, `agent:${w.B}`)).status).toBe(404);
    expect((await raw(w.mia, "agent:nope")).status).toBe(404);
    expect((await raw(w.mia, `room:${w.back}`)).status).toBe(404); // a room she cannot read
    expect((await raw(w.mia, "room:nope")).status).toBe(404);
    expect((await raw(w.mia, "room:dm-echo")).status).toBe(404);
    await w.set(`person:${w.mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    expect(await me(w.mia, `agent:${w.B}`)).toEqual(["agent.configure"]);
    expect(await me(w.mia, `room:${w.room}`)).toEqual(["room.read", "room.post"]);
    expect((await me(w.owner, `agent:${w.B}`))).toContain("agent.share");
    expect(await me(w.owner, `room:${w.back}`)).toContain("room.read");
    expect((await call(w.mia, "GET", "/api/access/me?resource=todo:x")).status).toBe(400);
  });

  it("#7892 item 2: a scoped owner reads access only inside their scope; an agent or room outside it answers 404", async () => {
    const w = await world();
    const max = await scopedOwner(w.owner, [w.B]);
    const q = (path: string, resource: string) => call(max, "GET", `${path}?resource=${encodeURIComponent(resource)}`);
    expect((await q("/api/access", `agent:${w.B}`)).status).toBe(200);
    expect((await q("/api/access/me", `agent:${w.B}`)).status).toBe(200);
    for (const path of ["/api/access", "/api/access/me"]) {
      expect((await q(path, `agent:${w.C}`)).status, `${path} C`).toBe(404); // outside the scope: not told C exists
      expect((await q(path, "agent:nope")).status, `${path} nope`).toBe(404);
      expect((await q(path, `room:${w.back}`)).status, `${path} back`).toBe(404); // echo's room, echo not in the scope
    }
  });
});
