// #1672 acceptance audit [automapal-orcie-be-3] (issue #1672 acceptance criteria; docs/design/d1672-policies.md §5, §8, §10,
// §11): the criteria the slice tests left uncovered, checked end to end.
// D3667 slice 2 [automapal-orcie-be-2] (lead ruling #9607): the Policy API is retired (410), so each criterion is checked under the
// fixed owner/member model: room.manage is being a room owner, agent.configure is owner-only, and losing a room stands in for a
// room.post deny. The retired policy write keeps its 410 check here.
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
  /** D3667 §2: the space owner makes (or stops making) a person a room owner of `rid`. */
  const roomOwner = async (rid: string, pid: string, on = true) => expect((await call(owner, on ? "PUT" : "DELETE", `/api/rooms/${rid}/admins/${pid}`)).status).toBe(204);
  /** D3667 §3: the person keeps only rooms `rooms` (the stand-in for a room.post deny). */
  const keepRooms = async (pid: string, rooms: string[]) => expect((await call(owner, "PUT", `/api/people/${pid}/access`, { role: "member", canSend: true, rooms })).status).toBe(200);
  const audit = async (kind: string) => (await j(await call(owner, "GET", `/api/audit?kind=${kind}&limit=200`))).entries as Array<{ at: string; detail: string }>;
  return { owner, X, Y, B, C, person, add, roomOwner, keepRooms, audit };
}
const limits = (s: S, aid: string) => call(s, "PUT", `/api/agents/${aid}/limits`, { dailyTokens: 2000 });
const addPerson = (s: S, rid: string, personId: string) => call(s, "POST", `/api/rooms/${rid}/members`, { personId });
const ok = (r: Response) => expect(r.status, `${r.status}`).toBeLessThan(300);

describe("#1672 acceptance: room.manage on room X only (criterion 4, D3667 §2 room owners)", () => {
  it("a room owner of X adds people to X and appoints its room owners; room Y, which they also read, answers 403 forbidden_perm", async () => {
    const w = await world();
    const rae = await w.person("rae@example.com", [w.X, w.Y]);
    const pat = await w.person("pat@example.com", [w.X, w.Y]);
    const sam = await w.person("sam@example.com", []);
    const quin = await w.person("quin@example.com", []);
    // before: neither room
    for (const rid of [w.X, w.Y]) expect((await addPerson(rae, rid, sam.id)).status).toBe(403);
    await w.roomOwner(w.X, rae.id);
    ok(await addPerson(rae, w.X, sam.id));
    ok(await call(rae, "PUT", `/api/rooms/${w.X}/admins/${pat.id}`));
    for (const r of [await addPerson(rae, w.Y, quin.id), await call(rae, "PUT", `/api/rooms/${w.Y}/admins/${pat.id}`)]) {
      expect(r.status).toBe(403);
      expect(await j(r)).toMatchObject({ code: "forbidden_perm", perm: "room.manage", resource: `room:${w.Y}` });
    }
  });
});

describe("#1672 acceptance: agent.configure (criterion 5, D3667 §2: owner-only)", () => {
  it("the policy write that added up grants is retired (410), and no member configures any agent", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    const r = await w.add(`person:${mia.id}`, "allow", "agent.configure", `agent:${w.B}`);
    expect(r.status).toBe(410);
    expect(await j(r)).toMatchObject({ code: "retired" });
    for (const aid of [w.B, w.C]) expect([403, 404]).toContain((await limits(mia, aid)).status);
    expect((await limits(w.owner, w.B)).status).toBe(200);
  });
});

describe("#1672 acceptance: hard limits (criterion 8)", () => {
  it("no policy can be written, for a platform verb or any other; a member still can't reach keys, sign-in, plugins, people or audit", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    for (const perm of ["settings.billing", "settings.plugins", "settings.signin", "people.view", "people.manage", "people.signout", "vault.use", "audit.view", "room.manage", "agent.configure"]) {
      expect((await w.add(`person:${mia.id}`, "allow", perm, "*")).status, perm).toBe(410);
    }
    expect([403, 404]).toContain((await call(mia, "GET", "/api/vault")).status);
    expect([403, 404]).toContain((await call(mia, "PUT", "/api/providers/fake", { apiKey: "x" })).status);
    expect([403, 404]).toContain((await call(mia, "GET", "/api/providers")).status);
    expect([403, 404]).toContain((await call(mia, "GET", "/api/conversations/dm-echo/messages")).status);
    expect([403, 404, 410]).toContain((await call(mia, "POST", "/api/policies", { principal: `person:${mia.id}`, effect: "allow", perm: "vault.use", resource: "*" })).status);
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
  it("demoting a room owner of X: their next add to X is 403 forbidden_perm", async () => {
    const w = await world();
    const rae = await w.person("rae@example.com", [w.X]);
    const sam = await w.person("sam@example.com", []);
    const quin = await w.person("quin@example.com", []);
    await w.roomOwner(w.X, rae.id);
    ok(await addPerson(rae, w.X, sam.id));
    await w.roomOwner(w.X, rae.id, false);
    const r = await addPerson(rae, w.X, quin.id);
    expect(r.status).toBe(403);
    expect(await j(r)).toMatchObject({ code: "forbidden_perm", perm: "room.manage", resource: `room:${w.X}` });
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
  it("losing room X drops the member's message still queued for the paused agent (not answered on resume)", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    expect((await call(w.owner, "POST", "/api/agents/echo/pause", {})).status).toBe(200);
    expect((await call(mia, "POST", `/api/conversations/${w.X}/messages`, { text: "queued while paused", clientMessageId: "q1" })).status).toBe(201);
    await srv!.idle();
    const replies = async () => ((await j(await call(w.owner, "GET", `/api/conversations/${w.X}/messages`))).messages as unknown[]).filter((m) => JSON.stringify(m).includes("echo") && !JSON.stringify(m).includes(mia.id));
    const n = (await replies()).length;
    await w.keepRooms(mia.id, [w.Y]);
    expect((await call(w.owner, "POST", "/api/agents/echo/resume", {})).status).toBe(200);
    await srv!.idle();
    expect((await replies()).length).toBe(n);
    // D3667 §5: no agent was taken away, so no "no longer shared" line
    expect(JSON.stringify(await j(await call(w.owner, "GET", `/api/conversations/${w.X}/messages`)))).not.toContain("no longer shared");
  });

  it("one member losing X keeps another member's later queued post: it is still answered on resume", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    const ned = await w.person("ned@example.com", [w.X]);
    expect((await call(w.owner, "POST", "/api/agents/echo/pause", {})).status).toBe(200);
    expect((await call(mia, "POST", `/api/conversations/${w.X}/messages`, { text: "from mia", clientMessageId: "q1" })).status).toBe(201);
    expect((await call(ned, "POST", `/api/conversations/${w.X}/messages`, { text: "from ned", clientMessageId: "q2" })).status).toBe(201);
    await srv!.idle();
    await w.keepRooms(mia.id, [w.Y]);
    expect((await call(w.owner, "POST", "/api/agents/echo/resume", {})).status).toBe(200);
    await srv!.idle();
    const texts = ((await j(await call(w.owner, "GET", `/api/conversations/${w.X}/messages`))).messages as Array<{ senderId: string; text: string }>).filter((m) => m.senderId === "echo").map((m) => m.text);
    expect(texts.join("\n")).toContain("from ned");
  });
});

describe("#1672 acceptance: permission changes in the audit log, who, what, when (criterion 10)", () => {
  it("each room-owner change leaves one room.admin line with what changed, who made it, and when", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com", [w.X]);
    const t0 = Date.now() - 1000;
    await w.roomOwner(w.X, mia.id);
    await w.roomOwner(w.X, mia.id, false);
    const lines = (await w.audit("room.admin")).filter((l) => l.detail.includes(mia.id));
    expect(lines.map((l) => l.detail).sort()).toEqual([`+${mia.id} ${w.X} (by ${w.owner.id})`, `-${mia.id} ${w.X} (by ${w.owner.id})`]);
    for (const l of lines) expect(Date.parse(l.at)).toBeGreaterThanOrEqual(t0);
  });
});
