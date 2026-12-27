// [automapal-orcie-be-3] #1017, D73 amendment, through the real server with a fake GitLab (startServer's gitlabFetch): a GitLab
// code-host entry (host[:port], user name oauth2) goes to an agent with sudo only while the server's check of its token with that
// GitLab passed. The grant route waits for a check and says why it refuses; git's helper is told why at use; the owner's view shows
// the check; nothing ever holds the token.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const BOT = "glpat-CanaryGitlabBotToken_0123456789";
const PERSON = "glpat-CanaryGitlabPersonToken_0123456789";
const API = "glpat-CanaryGitlabApiToken_0123456789";
const HOST = "git.corp.internal:8443";
const j = (r: Response) => r.json() as Promise<any>;

/** A fake GitLab at https://git.corp.internal:8443 that knows three tokens; another host is unreachable. */
function fakeGitlab() {
  const asked: string[] = [];
  const tokens: Record<string, { scopes: string[]; user: Record<string, unknown> }> = {
    [BOT]: { scopes: ["read_repository", "write_repository", "read_api"], user: { id: 42, username: "project_7_bot_a1b2c3", bot: true } },
    [PERSON]: { scopes: ["write_repository", "read_api"], user: { id: 43, username: "ada", bot: false } },
    [API]: { scopes: ["api", "write_repository"], user: { id: 44, username: "group_3_bot_d4e5f6", bot: true } },
  };
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    asked.push(url);
    const u = new URL(url);
    if (u.host !== HOST) throw new TypeError("fetch failed");
    const t = tokens[new Headers(init.headers).get("private-token") ?? ""];
    if (!t) return new Response("{}", { status: 401 });
    if (u.pathname === "/api/v4/personal_access_tokens/self") return Response.json({ id: 1, active: true, revoked: false, scopes: t.scopes, user_id: t.user["id"], expires_at: null });
    // Like GitLab: /user needs read_api or api (self takes any scope).
    if (u.pathname === "/api/v4/user") return t.scopes.some((x) => x === "read_api" || x === "api") ? Response.json(t.user) : new Response("{}", { status: 403 });
    return new Response("{}", { status: 404 });
  };
  return { fetch, asked };
}

describe("a GitLab code-host token for an agent with sudo (#1017, D73 amendment)", () => {
  let dir: string; let keyDir: string; let srv: RunningServer; let gl: ReturnType<typeof fakeGitlab>;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-gl-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-gl-key-"));
    gl = fakeGitlab();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), gitlabFetch: gl.fetch });
  });
  afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

  type S = { cookie: string; csrf: string };
  const call = (s: S, method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const service = () => readFileSync(join(dir, "service-token"), "utf8").trim();
  const control = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${service()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: { authorization: `Bearer ${service()}` } }))).turns as any[];
  let n = 0;
  async function gitCredential(s: S, a: { id: string; dmId: string }, host = HOST) {
    const before = (await turns()).at(-1)?.seq ?? 0;
    expect((await control("/api/test/script", { replies: [{ text: "done", tools: [{ name: "git_credential", args: { host } }] }] })).status).toBe(200);
    expect((await call(s, "POST", `/api/conversations/${a.dmId}/messages`, { text: `go ${++n}`, clientMessageId: `gl-${n}` })).status).toBeLessThan(300);
    await srv.idle();
    return (await turns()).find((x) => x.seq > before && x.agentId === a.id).toolResults[0] as { ok: boolean; out: string };
  }
  const hire = async (s: S, name: string, sudo: boolean) => {
    const r = await call(s, "POST", "/api/agents", { name, providerId: "fake" }); expect(r.status).toBe(201);
    const a = await j(r); await call(s, "PUT", `/api/agents/${a.id}/sudo`, { on: sudo }); return a;
  };
  const create = async (s: S, service: string, secret: string, extra: Record<string, unknown> = {}) => {
    const r = await call(s, "POST", "/api/vault", { kind: "code_host", service, host: HOST, secret, access: "write", ...extra });
    expect(r.status).toBe(201); return j(r);
  };
  const viewOf = async (s: S, id: string) => (await j(await call(s, "GET", "/api/vault"))).entries.find((e: any) => e.id === id);
  const grant = (s: S, id: string, agentIds: string[]) => call(s, "PUT", `/api/vault/${id}/grants`, { agentIds });

  it("a project token's bot passes: granted to an agent with sudo, given to its git as oauth2, the check shown and audited", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const e = await create(s, "gl-bot", BOT);
    expect(e).toMatchObject({ host: HOST, account: "oauth2", allowApi: false });
    expect(["pending", "ok"]).toContain(e.sudoCheck);
    const root = await hire(s, "dev-root", true);
    expect((await grant(s, e.id, [root.id])).status).toBe(200);
    expect((await viewOf(s, e.id)).sudoCheck).toBe("ok");
    expect(await gitCredential(s, root)).toEqual({ name: "git_credential", ok: true, out: "credential for oauth2" });
    expect(gl.asked.every((u) => u.startsWith(`https://${HOST}/api/v4/`))).toBe(true);
    const checks = (await j(await call(s, "GET", "/api/audit?kind=codehost.check"))).entries as any[];
    expect(checks.map((r) => r.detail)).toContain(`${e.id} ${HOST} ok`);
    const uses = (await j(await call(s, "GET", "/api/audit?kind=codehost.use"))).entries as any[];
    expect(uses.map((r) => r.detail)).toContain(`${e.id} ${HOST} given write (sudo)`);
    expect(JSON.stringify([checks, uses, await j(await call(s, "GET", "/api/vault"))])).not.toContain(BOT);
  });

  it("a person's token is refused for an agent with sudo, with the reason at the grant and at use; an agent without sudo still gets it", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const e = await create(s, "gl-person", PERSON);
    const root = await hire(s, "dev-root", true), plain = await hire(s, "dev-plain", false);
    const r = await grant(s, e.id, [root.id]);
    expect([r.status, await j(r)]).toEqual([400, { error: "bad_request", code: "token_scope", reason: "personal" }]);
    expect((await viewOf(s, e.id))).toMatchObject({ grantedTo: [], sudoCheck: "personal" });
    expect((await grant(s, e.id, [plain.id])).status).toBe(200);
    expect(await gitCredential(s, plain)).toMatchObject({ ok: true });
    // sudo turned on later: refused at the next use, and git's helper is told why.
    expect((await call(s, "PUT", `/api/agents/${plain.id}/sudo`, { on: true })).status).toBe(200);
    expect(await gitCredential(s, plain)).toEqual({ name: "git_credential", ok: false, out: "no credential: token_scope:personal" });
  });

  it("the api scope passes only once the owner allows it; an unreachable GitLab fails closed", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const e = await create(s, "gl-api", API);
    const root = await hire(s, "dev-root", true);
    expect(await j(await grant(s, e.id, [root.id]))).toMatchObject({ code: "token_scope", reason: "scopes" });
    const p = await call(s, "PATCH", `/api/vault/${e.id}`, { allowApi: true });
    expect([p.status, (await j(p)).allowApi]).toEqual([200, true]);
    expect((await grant(s, e.id, [root.id])).status).toBe(200);
    expect(await gitCredential(s, root)).toMatchObject({ ok: true });
    expect((await call(s, "PATCH", `/api/vault/${e.id}`, { allowApi: "yes" })).status).toBe(400);
    const far = await create(s, "gl-far", BOT, { host: "10.0.0.5:8443" });
    expect(await j(await grant(s, far.id, [root.id]))).toMatchObject({ code: "token_scope", reason: "unreachable" });
  });

  it("allowApi is for code-host entries only, and a GitHub token still needs no check", async () => {
    const s = await ownerSession(srv.url, dir, true);
    expect((await call(s, "POST", "/api/vault", { service: "site", account: "a", secret: "a-long-password", url: "https://example.com/login", allowApi: true })).status).toBe(400);
    const gh = await j(await call(s, "POST", "/api/vault", { kind: "code_host", service: "gh", host: "github.com", secret: "github_pat_CanaryCodeHostToken_0123456789" }));
    expect(gh.account).toBe("x-access-token");
    expect(gh.sudoCheck).toBeUndefined();
    const root = await hire(s, "dev-root", true);
    expect((await grant(s, gh.id, [root.id])).status).toBe(200);
    expect(gl.asked).toEqual([]);
  });
});

// [automapal-orcie-be-4] Owner #1674: the project-token path end to end on a custom host with no port, with tokens that carry
// exactly read_repository + write_repository (no read_api). The fake GitLab answers like GitLab does: /personal_access_tokens/self
// takes any scope, /user and /users/:id with a token need read_api or api, and a user page without a token is shown only when the
// server's user pages are public (`publicUsers`).
const GL = "gitlab.example.test";
const PROJECT = "glpat-CanaryGitlabProjectToken_0123456789";
const GROUP = "glpat-CanaryGitlabGroupToken_0123456789";
const OWNER = "glpat-CanaryGitlabPersonalToken_0123456789";
function realisticGitlab(publicUsers: boolean) {
  const asked: { url: string; token: string | undefined }[] = [];
  const users: Record<number, Record<string, unknown>> = {
    51: { id: 51, username: "project_7_bot_a1b2c3", bot: true },
    52: { id: 52, username: "group_3_bot_d4e5f6", bot: true },
    53: { id: 53, username: "ada", bot: false },
  };
  const tokens: Record<string, { scopes: string[]; userId: number }> = {
    [PROJECT]: { scopes: ["read_repository", "write_repository"], userId: 51 },
    [GROUP]: { scopes: ["read_repository", "write_repository"], userId: 52 },
    [OWNER]: { scopes: ["read_repository", "write_repository"], userId: 53 },
  };
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const token = new Headers(init.headers).get("private-token") ?? undefined;
    asked.push({ url, token });
    const u = new URL(url);
    if (u.host !== GL) throw new TypeError("fetch failed");
    const t = token === undefined ? undefined : tokens[token];
    if (token !== undefined && !t) return new Response("{}", { status: 401 });
    const readsUsers = t ? t.scopes.some((x) => x === "read_api" || x === "api") : publicUsers;
    if (u.pathname === "/api/v4/personal_access_tokens/self" && t) return Response.json({ id: 9, name: "orcie", active: true, revoked: false, scopes: t.scopes, user_id: t.userId, expires_at: "2027-12-31" });
    if (u.pathname === "/api/v4/user" && t) return readsUsers ? Response.json(users[t.userId]) : new Response("{}", { status: 403 });
    const m = /^\/api\/v4\/users\/(\d+)$/.exec(u.pathname);
    if (m) return readsUsers && users[Number(m[1])] ? Response.json(users[Number(m[1])]) : new Response("{}", { status: t ? 403 : 404 });
    return new Response("{}", { status: 404 });
  };
  return { fetch, asked };
}

describe("owner #1674: project and group tokens for gitlab.example.test, end to end", () => {
  let dir: string; let keyDir: string; let srv: RunningServer; let gl: ReturnType<typeof realisticGitlab>;
  const start = async (publicUsers: boolean) => {
    gl = realisticGitlab(publicUsers);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), gitlabFetch: gl.fetch });
  };
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-gl2-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-gl2-key-")); });
  afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

  type S = { cookie: string; csrf: string };
  const call = (s: S, method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const service = () => readFileSync(join(dir, "service-token"), "utf8").trim();
  const control = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${service()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: { authorization: `Bearer ${service()}` } }))).turns as any[];
  let n = 0;
  /** git's helper asking the server for `host` in this agent's turn: the tool result git_credential gives the fake provider. */
  async function gitCredential(s: S, a: { id: string; dmId: string }, host: string) {
    const before = (await turns()).at(-1)?.seq ?? 0;
    expect((await control("/api/test/script", { replies: [{ text: "done", tools: [{ name: "git_credential", args: { host } }] }] })).status).toBe(200);
    expect((await call(s, "POST", `/api/conversations/${a.dmId}/messages`, { text: `go ${++n}`, clientMessageId: `gl2-${n}` })).status).toBeLessThan(300);
    await srv.idle();
    return (await turns()).find((x) => x.seq > before && x.agentId === a.id).toolResults[0] as { ok: boolean; out: string };
  }
  const hireSudo = async (s: S, name: string) => {
    const r = await call(s, "POST", "/api/agents", { name, providerId: "fake" }); expect(r.status).toBe(201);
    const a = await j(r); expect((await call(s, "PUT", `/api/agents/${a.id}/sudo`, { on: true })).status).toBe(200); return a;
  };
  const create = async (s: S, service: string, secret: string) => {
    const r = await call(s, "POST", "/api/vault", { kind: "code_host", service, host: GL, secret, access: "write" });
    expect(r.status).toBe(201); return j(r);
  };
  const grant = (s: S, id: string, agentIds: string[]) => call(s, "PUT", `/api/vault/${id}/grants`, { agentIds });

  it("a project_<id>_bot and a group_<id>_bot token pass, go to an agent with sudo as oauth2 for that host only; a personal token is refused personal", async () => {
    await start(true);
    const s = await ownerSession(srv.url, dir, true);
    const project = await create(s, "gl-project", PROJECT), group = await create(s, "gl-group", GROUP), personal = await create(s, "gl-personal", OWNER);
    expect([project.account, group.account]).toEqual(["oauth2", "oauth2"]);
    const p = await hireSudo(s, "dev-project"), g = await hireSudo(s, "dev-group");
    expect((await grant(s, project.id, [p.id])).status).toBe(200);
    expect((await grant(s, group.id, [g.id])).status).toBe(200);
    const view = (await j(await call(s, "GET", "/api/vault"))).entries as any[];
    expect(Object.fromEntries(view.map((e) => [e.service, e.sudoCheck]))).toEqual({ "gl-project": "ok", "gl-group": "ok", "gl-personal": "personal" });
    for (const a of [p, g]) {
      expect(await gitCredential(s, a, GL)).toEqual({ name: "git_credential", ok: true, out: "credential for oauth2" });
      // Only the entry's own host: another host, a subdomain, or the same name on another port get nothing.
      for (const other of ["gitlab.example.org", `api.${GL}`, `${GL}:8443`, "github.com"])
        expect(await gitCredential(s, a, other)).toEqual({ name: "git_credential", ok: false, out: "no credential: not_granted" });
    }
    const r = await grant(s, personal.id, [p.id]);
    expect([r.status, await j(r)]).toEqual([400, { error: "bad_request", code: "token_scope", reason: "personal" }]);
    // The check asked only that GitLab's API, and a token went only with the token's own requests (never to another host).
    expect(gl.asked.length).toBeGreaterThan(0);
    expect(gl.asked.every((x) => x.url.startsWith(`https://${GL}/api/v4/`))).toBe(true);
    const uses = ((await j(await call(s, "GET", "/api/audit?kind=codehost.use"))).entries as any[]).map((x) => x.detail);
    expect(uses).toEqual(expect.arrayContaining([`${project.id} ${GL} given write (sudo)`, `${group.id} ${GL} given write (sudo)`, `gitlab.example.org refused not_granted`]));
    expect(JSON.stringify([uses, view])).not.toMatch(/glpat-/);
  });

  it("on a GitLab whose user pages are not public, a token without read_api can't be shown to be a bot: refused unverified, never given", async () => {
    await start(false);
    const s = await ownerSession(srv.url, dir, true);
    const project = await create(s, "gl-project", PROJECT), personal = await create(s, "gl-personal", OWNER);
    const a = await hireSudo(s, "dev-root");
    expect(await j(await grant(s, project.id, [a.id]))).toMatchObject({ code: "token_scope", reason: "unverified" });
    expect(await j(await grant(s, personal.id, [a.id]))).toMatchObject({ code: "token_scope", reason: "unverified" });
  });
});
