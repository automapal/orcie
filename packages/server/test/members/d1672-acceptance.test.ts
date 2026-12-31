// #1672 acceptance audit [automapal-orcie-be-3] (issue #1672 acceptance criteria; docs/design/d1672-policies.md §5, §8, §10,
// §11): the criteria the slice tests left uncovered, checked end to end through the Policy API. The two gaps the audit found
// (a revoke drops queued work, the policy.set line names who) are fixed and tested as plain `it`s.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { M1_ROUTES } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { PLUGIN_ROUTES } from "../../src/adapters/plugin-routes.js";
import { ownerSession } from "../../test-support/browser-auth.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string; id: string };
const j = async (r: Response) => r.json() as Promise<any>;
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const call = (s: { cookie: string; csrf: string }, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

/** An owner past two-step; rooms X and Y (echo); agents B and C; members from `person`. */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1672acc-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const o = await ownerSession(srv.url, dir, true);
  const owner: S = { ...o, id: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie: o.cookie } }))).personId };
  const room = async (title: string) => (await j(await call(owner, "POST", "/api/rooms", { title, agentIds: ["echo"] }))).id as string;
  const X = await room("X"), Y = await room("Y");
  const agent = async (name: string) => (await j(await call(owner, "POST", "/api/agents", { name, providerId: "fake" }))).id as string;
  const B = await agent("Bea"), C = await agent("Cal");
  const person = async (email: string, rooms: string[]): Promise<S> => {
    const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "person", email }) });
    const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
    expect((await call(owner, "PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms })).status).toBe(200);
    return { cookie, csrf: me.csrfToken, id: me.personId };
  };
  const add = (principal: string, effect: string, perm: string, resource: string) => call(owner, "POST", "/api/policies", { principal, effect, perm, resource });
  const set = async (principal: string, effect: string, perm: string, resource: string) => {
    const r = await add(principal, effect, perm, resource);
    expect(r.status).toBe(201);
    return (await j(r)).id as string;
  };
  const revoke = async (id: string) => expect((await call(owner, "DELETE", `/api/policies/${id}`)).status).toBe(204);
  const audit = async (kind: string) => (await j(await call(owner, "GET", `/api/audit?kind=${kind}&limit=200`))).entries as Array<{ at: string; detail: string }>;
  return { owner, X, Y, B, C, person, add, set, revoke, audit };
}
const limits = (s: S, aid: string) => call(s, "PUT", `/api/agents/${aid}/limits`, { dailyTokens: 2000 });
const addPerson = (s: S, rid: string, personId: string) => call(s, "POST", `/api/rooms/${rid}/members`, { personId });
const ok = (r: Response) => expect(r.status, `${r.status}`).toBeLessThan(300);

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
/** Waits up to `ms` for `cond`; answers how long it took, or Infinity. */
const within = async (ms: number, cond: () => boolean) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (cond()) return Date.now() - t0; await new Promise((r) => setTimeout(r, 20)); }
  return cond() ? Date.now() - t0 : Infinity;
};

describe("#1672 acceptance: room.manage on room X only (criterion 4)", () => {
  it("an allow on X lets a member add people to X and appoint its admins; room Y, which they also read, answers 403 forbidden_perm", async () => {
    const w = await world();
    const rae = await w.person("rae@example.com", [w.X, w.Y]);
    const pat = await w.person("pat@example.com", [w.X, w.Y]);
    const sam = await w.person("sam@example.com", []);
    const quin = await w.person("quin@example.com", []);
    // before: neither room
    for (const rid of [w.X, w.Y]) expect((await addPerson(rae, rid, sam.id)).status).toBe(403);
    await w.set(`person:${rae.id}`, "allow", "room.manage", `room:${w.X}`);
    ok(await addPerson(rae, w.X, sam.id));
    ok(await call(rae, "PUT", `/api/rooms/${w.X}/admins/${pat.id}`));
    for (const r of [await addPerson(rae, w.Y, quin.id), await call(rae, "PUT", `/api/rooms/${w.Y}/admins/${pat.id}`)]) {
      expect(r.status).toBe(403);
      expect(await j(r)).toMatchObject({ code: "forbidden_perm", perm: "room.manage", resource: `room:${w.Y}` });
    }
    // the per-resource answer the web's "no UI" reads (/api/access/me): room.manage on X, not on Y
    const me = async (rid: string) => JSON.stringify(await j(await call(rae, "GET", `/api/access/me?resource=room:${rid}`)));
    expect(await me(w.X)).toContain("room.manage");
    expect(await me(w.Y)).not.toContain("room.manage");
  });
});

describe("#1672 acceptance: policies on a role and on a person add up (criterion 5)", () => {
  it("a role:member allow on B and a person allow on C: the person holds both, another member only B; removing the role row leaves C", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    const ned = await w.person("ned@example.com", [w.X]);
    const roleRow = await w.set("role:member", "allow", "agent.configure", `agent:${w.B}`);
    await w.set(`person:${mia.id}`, "allow", "agent.configure", `agent:${w.C}`);
    expect((await limits(mia, w.B)).status).toBe(200);
    expect((await limits(mia, w.C)).status).toBe(200);
    expect((await limits(ned, w.B)).status).toBe(200);
    expect([403, 404]).toContain((await limits(ned, w.C)).status);
    await w.revoke(roleRow);
    expect([403, 404]).toContain((await limits(mia, w.B)).status);
    expect((await limits(mia, w.C)).status).toBe(200);
  });
});

describe("#1672 acceptance: hard limits (criterion 8)", () => {
  it("no policy names a platform key, sign-in, plugin, people or audit verb; a member allowed every grantable verb on `*` still can't reach them", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    for (const perm of ["settings.billing", "settings.plugins", "settings.signin", "people.view", "people.manage", "people.signout", "vault.use", "audit.view"]) {
      const r = await w.add(`person:${mia.id}`, "allow", perm, "*");
      expect(r.status, perm).toBe(400);
      expect((await j(r)).code, perm).toBe("outside_ceiling");
    }
    for (const perm of ["room.read", "room.post", "room.manage", "agent.view", "agent.configure", "agent.run", "agent.talk", "agent.execute"]) await w.set(`person:${mia.id}`, "allow", perm, "*");
    expect([403, 404]).toContain((await call(mia, "GET", "/api/vault")).status);
    expect([403, 404]).toContain((await call(mia, "PUT", "/api/providers/fake", { apiKey: "x" })).status);
    expect([403, 404]).toContain((await call(mia, "GET", "/api/providers")).status);
    expect([403, 404]).toContain((await call(mia, "GET", "/api/conversations/dm-echo/messages")).status);
    expect([403, 404]).toContain((await call(mia, "POST", "/api/policies", { principal: `person:${mia.id}`, effect: "allow", perm: "vault.use", resource: "*" })).status);
    expect([403, 404]).toContain((await call(mia, "GET", "/api/audit")).status);
  });

  it("plugins can't write policies: no plugin route reaches /api/policies or /api/roles, and both stay owner-only core routes", () => {
    for (const r of PLUGIN_ROUTES) expect(r.pattern.startsWith("/plugins/:id/"), r.pattern).toBe(true);
    const policyRoutes = M1_ROUTES.filter((r) => r.pattern.startsWith("/api/policies") || r.pattern.startsWith("/api/roles"));
    expect(policyRoutes.length).toBeGreaterThanOrEqual(7);
    for (const r of policyRoutes) expect(r.access, `${r.method} ${r.pattern}`).toBe("owner");
  });
});

describe("#1672 acceptance: revoking takes effect at once (criterion 9)", () => {
  it("revoking room.manage on X: the next request is 403, and the member's open stream gets policy.changed within 5 s", async () => {
    const w = await world();
    const rae = await w.person("rae@example.com", [w.X]);
    const sam = await w.person("sam@example.com", []);
    const quin = await w.person("quin@example.com", []);
    const row = await w.set(`person:${rae.id}`, "allow", "room.manage", `room:${w.X}`);
    ok(await addPerson(rae, w.X, sam.id));
    const s = await stream(rae);
    try {
      const before = s.of("policy.changed").length;
      await w.revoke(row);
      const r = await addPerson(rae, w.X, quin.id);
      expect(r.status).toBe(403);
      expect(await j(r)).toMatchObject({ code: "forbidden_perm", perm: "room.manage", resource: `room:${w.X}` });
      expect(await within(5000, () => s.of("policy.changed").length > before)).toBeLessThan(5000);
      expect(s.of("policy.changed").at(-1)).toMatchObject({ personId: rae.id });
    } finally { s.stop(); }
  });

  it("control: a member's message queued for a paused agent is answered once the agent resumes", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    expect((await call(w.owner, "POST", "/api/agents/echo/pause", {})).status).toBe(200);
    expect((await call(mia, "POST", `/api/conversations/${w.X}/messages`, { text: "queued while paused", clientMessageId: "q1" })).status).toBe(201);
    await srv!.idle();
    const replies = async () => ((await j(await call(w.owner, "GET", `/api/conversations/${w.X}/messages`))).messages as unknown[]).filter((m) => JSON.stringify(m).includes("echo") && !JSON.stringify(m).includes(mia.id));
    const n = (await replies()).length;
    expect((await call(w.owner, "POST", "/api/agents/echo/resume", {})).status).toBe(200);
    await srv!.idle();
    expect((await replies()).length).toBeGreaterThan(n);
  });

  // d1659 §9 step 2: a revoked principal's queued work is dropped (was a gap in the audit; fixed in revokeSnapshot).
  it("a room.post deny on X drops the member's message still queued for the paused agent (not answered on resume)", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    expect((await call(w.owner, "POST", "/api/agents/echo/pause", {})).status).toBe(200);
    expect((await call(mia, "POST", `/api/conversations/${w.X}/messages`, { text: "queued while paused", clientMessageId: "q1" })).status).toBe(201);
    await srv!.idle();
    const replies = async () => ((await j(await call(w.owner, "GET", `/api/conversations/${w.X}/messages`))).messages as unknown[]).filter((m) => JSON.stringify(m).includes("echo") && !JSON.stringify(m).includes(mia.id));
    const n = (await replies()).length;
    await w.set(`person:${mia.id}`, "deny", "room.post", `room:${w.X}`);
    expect((await call(w.owner, "POST", "/api/agents/echo/resume", {})).status).toBe(200);
    await srv!.idle();
    expect((await replies()).length).toBe(n);
    // echo is still shared with her: no "no longer shared" line
    expect(JSON.stringify(await j(await call(w.owner, "GET", `/api/conversations/${w.X}/messages`)))).not.toContain("no longer shared");
  });

  it("a room.post deny on one member keeps another member's later queued post: it is still answered on resume", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    const ned = await w.person("ned@example.com", [w.X]);
    expect((await call(w.owner, "POST", "/api/agents/echo/pause", {})).status).toBe(200);
    expect((await call(mia, "POST", `/api/conversations/${w.X}/messages`, { text: "from mia", clientMessageId: "q1" })).status).toBe(201);
    expect((await call(ned, "POST", `/api/conversations/${w.X}/messages`, { text: "from ned", clientMessageId: "q2" })).status).toBe(201);
    await srv!.idle();
    await w.set(`person:${mia.id}`, "deny", "room.post", `room:${w.X}`);
    expect((await call(w.owner, "POST", "/api/agents/echo/resume", {})).status).toBe(200);
    await srv!.idle();
    const texts = ((await j(await call(w.owner, "GET", `/api/conversations/${w.X}/messages`))).messages as Array<{ senderId: string; text: string }>).filter((m) => m.senderId === "echo").map((m) => m.text);
    expect(texts.join("\n")).toContain("from ned");
  });
});

describe("#1672 acceptance: policy changes in the audit log, who, what, when (criterion 10)", () => {
  it("each policy write leaves one policy.set line with what changed and when", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    const t0 = Date.now() - 1000;
    const id = await w.set(`person:${mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    await w.revoke(id);
    const lines = await w.audit("policy.set");
    expect(lines.map((l) => l.detail)).toEqual(expect.arrayContaining([
      expect.stringContaining(`+allow agent.configure agent:${w.B} person:${mia.id}`),
      expect.stringContaining(`-allow agent.configure agent:${w.B} person:${mia.id}`),
    ]));
    for (const l of lines) expect(Date.parse(l.at)).toBeGreaterThanOrEqual(t0);
  });

  // Like the share and room-admin lines, the policy.set line carries "(by <person>)" (was a gap in the audit).
  it("the policy.set line names who made the change", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    await w.set(`person:${mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    const line = (await w.audit("policy.set")).find((l) => l.detail.includes(`agent:${w.B}`))!;
    expect(line.detail).toMatch(new RegExp(`\\(by (owner|${w.owner.id})\\)`));
  });
});
