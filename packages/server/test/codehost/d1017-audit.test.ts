// #1017 acceptance audit [automapal-orcie-frontend]: one test per box of issue 1017's acceptance list (GitLab code-host tokens: the
// D73 amendment, host[:port], oauth2, the Passwords page, the agent-side refusal, tests and spec), on main as it stands. A box main
// meets is a plain test; a gap would be `it.fails` with its reason in the title (none found). The server runs with a fake GitLab
// (startServer's gitlabFetch) at https://git.corp.internal:8443; any other host is unreachable. Tokens are canaries.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CODE_HOST_GITLAB_ACCOUNT, GITLAB_SUDO_SCOPES, codeHostDefaultAccount, isCodeHost } from "@orcie/contract";
import { credentialHost, refusalMessage } from "../../../agent/src/git-credential.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const ROOT = join(__dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const j = (r: Response) => r.json() as Promise<any>;

const BOT = "glpat-CanaryD1017BotToken_0123456789";
const PERSON = "glpat-CanaryD1017PersonToken_0123456789";
const API = "glpat-CanaryD1017ApiToken_0123456789";
const HOST = "git.corp.internal:8443";

function fakeGitlab() {
  const tokens: Record<string, { scopes: string[]; user: Record<string, unknown> }> = {
    [BOT]: { scopes: ["read_repository", "write_repository", "read_api"], user: { id: 42, username: "project_7_bot_a1b2c3", bot: true } },
    [PERSON]: { scopes: ["write_repository", "read_api"], user: { id: 43, username: "ada", bot: false } },
    [API]: { scopes: ["api", "write_repository"], user: { id: 44, username: "group_3_bot_d4e5f6", bot: true } },
  };
  return async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    if (u.host !== HOST) throw new TypeError("fetch failed");
    const t = tokens[new Headers(init.headers).get("private-token") ?? ""];
    if (!t) return new Response("{}", { status: 401 });
    if (u.pathname === "/api/v4/personal_access_tokens/self") return Response.json({ id: 1, active: true, revoked: false, scopes: t.scopes, user_id: t.user["id"], expires_at: null });
    if (u.pathname === "/api/v4/user") return t.scopes.some((x) => x === "read_api" || x === "api") ? Response.json(t.user) : new Response("{}", { status: 403 });
    return new Response("{}", { status: 404 });
  };
}

let dir: string; let keyDir: string; let srv: RunningServer;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d1017-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d1017-key-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), gitlabFetch: fakeGitlab() });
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
  expect((await call(s, "POST", `/api/conversations/${a.dmId}/messages`, { text: `go ${++n}`, clientMessageId: `d1017-${n}` })).status).toBeLessThan(300);
  await srv.idle();
  return (await turns()).find((x) => x.seq > before && x.agentId === a.id).toolResults[0] as { ok: boolean; out: string };
}
async function hire(s: S, name: string, sudo: boolean) {
  const r = await call(s, "POST", "/api/agents", { name, providerId: "fake" }); expect(r.status).toBe(201);
  const a = await j(r); expect((await call(s, "PUT", `/api/agents/${a.id}/sudo`, { on: sudo })).status).toBe(200); return a;
}
async function create(s: S, name: string, secret: string, host = HOST) {
  const r = await call(s, "POST", "/api/vault", { kind: "code_host", service: name, host, secret, access: "write" });
  expect(r.status).toBe(201); return j(r);
}
const grant = (s: S, id: string, agentIds: string[]) => call(s, "PUT", `/api/vault/${id}/grants`, { agentIds });

describe("#1017 acceptance audit", () => {
  it("1. D73 amendment: a project/group bot token with repository scopes passes; personal, wider scopes and an unreachable host are refused as token_scope with a reason; ARCHITECTURE records it", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const root = await hire(s, "dev-root", true);
    const bot = await create(s, "gl-bot", BOT);
    expect((await grant(s, bot.id, [root.id])).status).toBe(200);
    const checks = (await j(await call(s, "GET", "/api/audit?kind=codehost.check"))).entries as any[];
    expect(checks.map((r) => r.detail)).toContain(`${bot.id} ${HOST} ok`);
    const person = await create(s, "gl-person", PERSON);
    const r = await grant(s, person.id, [root.id]);
    expect([r.status, await j(r)]).toEqual([400, { error: "bad_request", code: "token_scope", reason: "personal" }]);
    const api = await create(s, "gl-api", API);
    expect(await j(await grant(s, api.id, [root.id]))).toMatchObject({ code: "token_scope", reason: "scopes" });
    expect((await call(s, "PATCH", `/api/vault/${api.id}`, { allowApi: true })).status).toBe(200);
    expect((await grant(s, api.id, [root.id])).status).toBe(200);
    const far = await create(s, "gl-far", BOT, "10.0.0.5:8443");
    expect(await j(await grant(s, far.id, [root.id]))).toMatchObject({ code: "token_scope", reason: "unreachable" });
    expect(GITLAB_SUDO_SCOPES).not.toContain("api");
    const arch = read("docs/ARCHITECTURE.md");
    expect(arch).toMatch(/Amended for GitLab[^\n]*#1017/);
    expect(arch).toContain("personal_access_tokens/self");
  });

  it("2. host[:port] and IPv4 for code_host entries; the helper matches host plus port; contract and proto say so, with contract tests", () => {
    for (const h of ["gitlab.com", HOST, "10.0.0.5", "10.0.0.5:8443"]) expect(isCodeHost(h), h).toBe(true);
    for (const h of ["1.2.3", "300.1.1.1", "host.example:0", "host.example:65536", "https://gitlab.com", "Git.Example.com"]) expect(isCodeHost(h), h).toBe(false);
    expect(credentialHost({ protocol: "https", host: "Git.Corp.Internal:8443" })).toBe(HOST);
    expect(credentialHost({ protocol: "https", host: "10.0.0.5:8443" })).toBe("10.0.0.5:8443");
    expect(read("proto/orcie/v1/vault.proto")).toMatch(/port/);
    expect(read("packages/contract/test/code-host.test.ts")).toMatch(/8443/);
  });

  it("3. the account is oauth2 when none is given for a GitLab token", async () => {
    expect(CODE_HOST_GITLAB_ACCOUNT).toBe("oauth2");
    expect(codeHostDefaultAccount(BOT)).toBe("oauth2");
    const s = await ownerSession(srv.url, dir, true);
    expect(await create(s, "gl-bot", BOT)).toMatchObject({ host: HOST, account: "oauth2" });
  });

  it("4. the Passwords page has a GitLab option with the server field and the project-token guide, in en and zh-CN, with testids", () => {
    const page = read("apps/web/src/PasswordsPage.tsx");
    for (const id of ["codehost-kind-github", "codehost-kind-gitlab", "codehost-host-hint", "-allow-api", "vault-sudocheck-"]) expect(page, id).toContain(id);
    const keys = ["passwords.codehost.gitlab", "passwords.gitlab.guide", "passwords.gitlab.server", "passwords.gitlab.serverHint"];
    for (const lang of ["en", "zh-CN"]) {
      const m = JSON.parse(read(`apps/web/src/i18n/${lang}.json`)) as Record<string, string>;
      for (const k of keys) expect(m[k], `${lang} ${k}`).toBeTruthy();
      for (const w of ["Settings → Access tokens", "Developer", "write_repository"]) expect(m["passwords.gitlab.guide"], `${lang} guide`).toContain(w);
    }
    expect(read("docs/spec/08-clients-web-and-mobile.md")).toContain("codehost-kind-gitlab");
  });

  it("5. when git is refused, the turn says why: token_scope (with its reason), not granted, ambiguous", async () => {
    expect(refusalMessage(HOST, "token_scope:personal")).toMatch(/personal one; the owner must use a project or group access token/);
    expect(refusalMessage(HOST, "not_granted")).toMatch(/has not granted this agent/);
    expect(refusalMessage(HOST, "ambiguous", { entries: ["a", "b"] })).toMatch(/several code-host entries[^\n]*"a", "b"/);
    const s = await ownerSession(srv.url, dir, true);
    const root = await hire(s, "dev-root", true), plain = await hire(s, "dev-plain", false);
    const person = await create(s, "gl-person", PERSON);
    expect((await grant(s, person.id, [plain.id])).status).toBe(200);
    expect(await gitCredential(s, plain)).toMatchObject({ ok: true, out: "credential for oauth2" });
    expect(await gitCredential(s, root)).toMatchObject({ ok: false });
    expect((await call(s, "PUT", `/api/agents/${plain.id}/sudo`, { on: true })).status).toBe(200);
    expect(await gitCredential(s, plain)).toEqual({ name: "git_credential", ok: false, out: "no credential: token_scope:personal" });
  });

  it("6. scope-check units with a mocked GitLab, an e2e that saves and grants a GitLab entry, and the scenario in spec 07 §6", () => {
    for (const f of ["gitlab-token-check.test.ts", "code-host-gitlab.test.ts"]) expect(existsSync(join(ROOT, "packages/server/test/security", f)), f).toBe(true);
    const units = read("packages/server/test/security/gitlab-token-check.test.ts");
    for (const w of ["personal", "scopes", "unreachable"]) expect(units, w).toContain(w);
    const e2e = read("packages/e2e/tests/codehost-ui.spec.ts");
    expect(e2e).toContain("codehost-kind-gitlab");
    expect(e2e).toMatch(/GitLab token/);
    const spec = read("docs/spec/07-browser-files-apps-integrations.md");
    const s6 = spec.slice(spec.indexOf("## 6. Code-host credential"));
    expect(s6).toMatch(/\*\*GitLab \(D73 as amended, #1017\):\*\*/);
    expect(s6).toMatch(/\*Scenario:\* the owner saves a personal GitLab token/);
  });
});
