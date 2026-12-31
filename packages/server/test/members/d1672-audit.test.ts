// #1672 acceptance audit [automapal-orcie-be] (lead #613; docs/design/d1672-policies.md §11, §12): tests for criteria that had
// none. The ones that pass pin behaviour that is met; the `it.fails` ones mark a gap on main, name who owns the fix, and turn
// red once it lands (then drop `.fails`).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { evaluate, type Subject } from "../../src/domain/policies.js";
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
/** The owner with two-step sign-in passed (policy writes need it). */
async function owner2fa(): Promise<S> {
  const o = await login({ as: "owner" });
  const e = await json(await call(o, "POST", "/api/2fa/enroll", {}));
  const r = await call(o, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) });
  expect([200, 204]).toContain(r.status);
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0] || o.cookie;
  return { cookie, csrf: (await sessionOf(cookie)).csrfToken, id: o.id };
}

/** An owner; rooms X and Y (echo), both granted to members Mia and Nia; agents B and C, managed by nobody. */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1672a-")); dirs.push(dir);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await owner2fa();
  const X = (await json(await call(owner, "POST", "/api/rooms", { title: "Xray", agentIds: ["echo"] }))).id as string;
  const Y = (await json(await call(owner, "POST", "/api/rooms", { title: "Yankee", agentIds: ["echo"] }))).id as string;
  const B = (await json(await call(owner, "POST", "/api/agents", { name: "Bea", providerId: "fake" }))).id as string;
  const C = (await json(await call(owner, "POST", "/api/agents", { name: "Cal", providerId: "fake" }))).id as string;
  const member = async (email: string) => {
    const p = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${p.id}/access`, { role: "member", canSend: true, rooms: [X, Y] })).status).toBe(200);
    return p;
  };
  const mia = await member("mia@example.com");
  const nia = await member("nia@example.com");
  const allow = async (principal: string, perm: string, resource: string) => {
    const r = await call(owner, "POST", "/api/policies", { principal, effect: "allow", perm, resource });
    expect(r.status).toBe(201);
    return (await json(r)).id as string;
  };
  return { owner, mia, nia, X, Y, B, C, allow };
}
const limits = (s: S, aid: string) => call(s, "PUT", `/api/agents/${aid}/limits`, { dailyTokens: 2000 });

describe("#1672 audit: criterion 4, room.manage on room X only (API)", () => {
  it("an allow on X lets the member appoint an admin of X; Y, which she reads, answers 403 forbidden_perm; canManage follows", async () => {
    const w = await world();
    await w.allow(`person:${w.mia.id}`, "room.manage", `room:${w.X}`);
    expect((await call(w.mia, "PUT", `/api/rooms/${w.X}/admins/${w.nia.id}`)).status).toBe(204);
    const y = await call(w.mia, "PUT", `/api/rooms/${w.Y}/admins/${w.nia.id}`);
    expect(y.status).toBe(403);
    expect(await json(y)).toMatchObject({ code: "forbidden_perm", perm: "room.manage", resource: `room:${w.Y}` });
    expect((await json(await call(w.mia, "GET", `/api/rooms/${w.X}/admins`))).canManage).toBe(true);
    expect((await json(await call(w.mia, "GET", `/api/rooms/${w.Y}/admins`))).canManage).toBe(false);
  });
});

describe("#1672 audit: criterion 9, revoke at once", () => {
  it("revoking room.manage on a room the member still reads answers 403 on her next request", async () => {
    const w = await world();
    const id = await w.allow(`person:${w.mia.id}`, "room.manage", `room:${w.X}`);
    expect((await call(w.mia, "PUT", `/api/rooms/${w.X}/admins/${w.nia.id}`)).status).toBe(204);
    expect((await call(w.owner, "DELETE", `/api/policies/${id}`)).status).toBe(204);
    const r = await call(w.mia, "DELETE", `/api/rooms/${w.X}/admins/${w.nia.id}`);
    expect(r.status).toBe(403);
    expect(await json(r)).toMatchObject({ code: "forbidden_perm", perm: "room.manage" });
  });
});

describe("#1672 audit: criterion 5, effective permissions are the union", () => {
  it("a role allow on B and a person allow on C: the member configures both; a member without the person row only B", async () => {
    const w = await world();
    await w.allow("role:member", "agent.configure", `agent:${w.B}`);
    await w.allow(`person:${w.mia.id}`, "agent.configure", `agent:${w.C}`);
    expect((await limits(w.mia, w.B)).status).toBe(200);
    expect((await limits(w.mia, w.C)).status).toBe(200);
    expect((await limits(w.nia, w.B)).status).toBe(200);
    const c = await limits(w.nia, w.C); // she holds the verb (on B), so §13 answers 403, as evaluator test line 100
    expect(c.status).toBe(403);
    expect(await json(c)).toMatchObject({ code: "forbidden_perm", perm: "agent.configure", resource: `agent:${w.C}` });
  });

  // Gap: group principals are "later (#1632)" in the design (§2) and the evaluator ignores group rows (d1672-evaluator.test.ts:106),
  // so criterion 5's "group" target is not met. Fix: automapal-orcie-be-3 (policy evaluator), with automapal-orcie-be-4 (#1632
  // sign-in plugin group membership on the subject).
  it.fails("a group allow reaches a person in that group", () => {
    const inEng = { id: "p1", role: "member", approved: true, canPost: true, grantedRooms: [], grantedAgents: [], managedAgents: [], groups: ["acme--main:eng"] } as Subject;
    const rows = [{ principalKind: "group", principalId: "acme--main:eng", effect: "allow", perm: "agent.run", resource: "agent:z" }];
    expect(evaluate(rows, inEng, "agent.run", { kind: "agent", id: "z" }).ok).toBe(true);
  });
});

describe("#1672 audit: criterion 3, agent.configure on B only reaches the web's managed list", () => {
  // Gap: GET /api/org lists only D125-managed agents (managedBy), so an agent.configure policy never shows B as editable in the
  // web; this is the server half of fe-2's GAP_ORG in packages/e2e/tests/d1672-access-e2e.spec.ts. Fix: automapal-orcie-be-3.
  it.fails("GET /api/org lists B for a member allowed agent.configure on B, and not C", async () => {
    const w = await world();
    await w.allow(`person:${w.mia.id}`, "agent.configure", `agent:${w.B}`);
    const ids = ((await json(await call(w.mia, "GET", "/api/org"))).agents as Array<{ id: string }>).map((a) => a.id);
    expect(ids).toContain(w.B);
    expect(ids).not.toContain(w.C);
  });
});
