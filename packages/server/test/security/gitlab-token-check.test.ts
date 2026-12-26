// [automapal-orcie-be-3] #1017, D73 amendment: the server's check of a GitLab token for an agent with sudo, against a mocked
// GitLab API. Only a project or group token (a bot user's) with read/write_repository and read_api (api only when allowed) passes; a person's
// token, wider scopes, an expired or unknown token, an unreachable host or an answer that doesn't show enough all fail closed.
import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { isCodeHost } from "@orcie/contract";
import { checkGitlabToken, checkGitlabTokenDetail, createGitlabChecks, noAnswerOf, parseGitlabPaths } from "../../src/domain/gitlab-token-check.js";
import { selfSignedCert } from "../../src/adapters/peer-identity.js";

const TOKEN = "glpat-CanaryGitlabToken_0123456789";
const NOW = Date.parse("2026-12-24T10:00:00Z");
/** throws: fetch fails (true), or with Node's cause (e.g. { code: "SELF_SIGNED_CERT_IN_CHAIN" }), as undici gives it. */
type Route = { status?: number; body?: unknown; throws?: boolean | { code?: string; message?: string; cause?: unknown }; raw?: string; headers?: Record<string, string> };
type Seen = { url: string; token: string | undefined; redirect: RequestRedirect | undefined };

/** A fake GitLab: answers by path; anything not listed is a 404. Records what was asked and with which token. */
function gitlab(routes: Record<string, Route | ((token: string | undefined) => Route)>) {
  const seen: Seen[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const h = new Headers(init.headers);
    const token = h.get("private-token") ?? undefined;
    seen.push({ url, token, redirect: init.redirect });
    const u = new URL(url);
    const r0 = routes[u.pathname];
    const r = typeof r0 === "function" ? r0(token) : r0;
    if (!r) return new Response("{}", { status: 404 });
    if (r.throws) throw new TypeError("fetch failed", r.throws === true ? {} : { cause: Object.assign(new Error(r.throws.message ?? ""), r.throws) });
    const status = r.status ?? 200;
    return new Response(status >= 300 && status < 400 ? null : r.raw ?? JSON.stringify(r.body ?? {}), { status, ...(r.headers ? { headers: r.headers } : {}) });
  };
  return { fetch, seen };
}

const self = (over: Record<string, unknown> = {}) => ({ id: 7, name: "orcie", revoked: false, active: true, scopes: ["read_repository", "write_repository"], user_id: 42, expires_at: "2027-06-01", ...over });
const bot = { id: 42, username: "project_123_bot_0f9e8d7c6b5a", bot: true };
const person = { id: 42, username: "ada", bot: false };
const run = (g: ReturnType<typeof gitlab>, allowApi = false, host = "gitlab.example.com") => checkGitlabToken({ host, token: TOKEN, allowApi, fetch: g.fetch, now: () => NOW, timeoutMs: 200 });

describe("checkGitlabToken (D73 amendment)", () => {
  it("passes a project token's bot with repository scopes, asking only https://<host>/api/v4, never following a redirect", async () => {
    const g = gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: bot } });
    expect(await run(g, false, "git.corp.internal:8443")).toBe("ok");
    expect(g.seen.every((s) => s.url.startsWith("https://git.corp.internal:8443/api/v4/") && s.redirect === "manual")).toBe(true);
  });
  it("passes a group token's bot found through /user, and the old bot name with no suffix", async () => {
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { body: self({ scopes: ["read_repository"] }) }, "/api/v4/user": { body: { id: 42, username: "group_9_bot_abc123", bot: true } } }))).toBe("ok");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: { id: 42, username: "project_5_bot", bot: true } } }))).toBe("ok");
  });
  it("asks the public user page without the token when the token may not read users", async () => {
    const g = gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/user": { status: 403 }, "/api/v4/users/42": (t) => (t ? { status: 403 } : { body: bot }) });
    expect(await run(g)).toBe("ok");
    expect(g.seen.filter((s) => s.url.endsWith("/users/42")).at(-1)).toMatchObject({ url: "https://gitlab.example.com/api/v4/users/42", token: undefined });
  });
  it("passes a repository token with read_api, which GitLab needs for /user and /users/:id (lead #4530), without api allowed", async () => {
    // Like GitLab: /personal_access_tokens/self takes any scope; /user and /users/:id need read_api (or api), and this server
    // hides user pages from a request that isn't signed in.
    const withReadApi = (scopes: string[]) => {
      const users = (t: string | undefined): Route => (t && scopes.includes("read_api") ? { body: bot } : { status: t ? 403 : 404 });
      return gitlab({ "/api/v4/personal_access_tokens/self": { body: self({ scopes }) }, "/api/v4/user": users, "/api/v4/users/42": users });
    };
    expect(await run(withReadApi(["read_repository", "write_repository", "read_api"]))).toBe("ok");
    expect(await run(withReadApi(["read_repository", "read_api"]))).toBe("ok");
    expect(await run(withReadApi(["read_repository", "write_repository"]))).toBe("unverified");
  });
  it("refuses a person's token (personal), and a bot that isn't a project or group token's (a service account)", async () => {
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/user": { body: person } }))).toBe("personal");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: person } }))).toBe("personal");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: { id: 42, username: "service_account_group_1", bot: true } } }))).toBe("personal");
  });
  it("refuses scopes wider than the repository ones, api unless the owner allowed it, and fine-grained scopes", async () => {
    const withScopes = (scopes: string[], extra: Record<string, unknown> = {}) => gitlab({ "/api/v4/personal_access_tokens/self": { body: self({ scopes, ...extra }) }, "/api/v4/users/42": { body: bot } });
    expect(await run(withScopes(["read_repository", "read_user"]))).toBe("scopes");
    expect(await run(withScopes(["read_api", "read_registry"]))).toBe("scopes");
    expect(await run(withScopes(["write_repository", "sudo"]), true)).toBe("scopes");
    expect(await run(withScopes(["api", "write_repository"]))).toBe("scopes");
    expect(await run(withScopes(["api", "write_repository"]), true)).toBe("ok");
    expect(await run(withScopes(["read_repository"], { granular_scopes: [{ project: 1 }] }))).toBe("scopes");
    expect(await run(withScopes([]))).toBe("unverified");
  });
  it("refuses a revoked, inactive or expired token, and one GitLab doesn't know", async () => {
    const one = (b: unknown, status = 200) => run(gitlab({ "/api/v4/personal_access_tokens/self": { body: b, status }, "/api/v4/users/42": { body: bot } }));
    expect(await one(self({ revoked: true }))).toBe("inactive");
    expect(await one(self({ active: false }))).toBe("inactive");
    expect(await one(self({ expires_at: "2026-12-23" }))).toBe("inactive");
    expect(await one(self({ expires_at: "2026-12-24" }))).toBe("ok"); // valid through its last day
    expect(await one(self({ expires_at: null }))).toBe("ok");
    expect(await one(self({ expires_at: "soon" }))).toBe("unverified");
    expect(await one({}, 401)).toBe("rejected");
  });
  // Author: automapal-orcie-be-2
  it("names an expired or revoked token from GitLab's own 401 (#190), and keeps an unknown one rejected", async () => {
    const at401 = (body: unknown) => run(gitlab({ "/api/v4/personal_access_tokens/self": { status: 401, body } }));
    expect(await at401({ error: "invalid_token", error_description: "Token has expired." })).toBe("inactive");
    expect(await at401({ error: "invalid_token", error_description: "Token has been revoked." })).toBe("inactive");
    expect(await at401({ error: "invalid_token", error_description: "Token was revoked. You have to re-authorize from the user." })).toBe("inactive");
    expect(await at401({ error: "invalid_token", error_description: "Token is invalid." })).toBe("rejected");
    expect(await at401({ message: "401 Unauthorized" })).toBe("rejected");
    expect(await at401({ message: "Token has expired." })).toBe("rejected"); // only GitLab's invalid_token answer says so
  });
  it("fails closed on an unreachable host, a timeout or a server error", async () => {
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { throws: true } }))).toBe("unreachable");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { throws: { code: "ENOTFOUND" } } }))).toBe("unreachable");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { throws: { code: "ECONNREFUSED" } } }))).toBe("unreachable");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { status: 502 } }))).toBe("unreachable");
    const hang = (_u: string, init: RequestInit) => new Promise<Response>((_, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted"))));
    expect(await checkGitlabToken({ host: "gitlab.example.com", token: TOKEN, allowApi: false, fetch: hang, now: () => NOW, timeoutMs: 20 })).toBe("unreachable");
  });
  it("is unverified when GitLab's answers don't show enough: no self page, not JSON, no user id, no user, another user", async () => {
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { status: 403 } }))).toBe("unverified");
    expect(await run(gitlab({}))).toBe("unverified");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { body: self({ user_id: "42" }) }, "/api/v4/users/42": { body: bot } }))).toBe("unverified");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { body: self() } }))).toBe("unverified");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: { ...bot, id: 43 } } }))).toBe("unverified");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: { id: 42, username: "x" } } }))).toBe("unverified");
  });
});

describe("checkGitlabTokenDetail: the token's project or group path (#1704)", () => {
  const detail = (g: ReturnType<typeof gitlab>) => checkGitlabTokenDetail({ host: "gitlab.example.com", token: TOKEN, allowApi: false, fetch: g.fetch, now: () => NOW, timeoutMs: 200 });
  it("a project token: /projects/:id's path_with_namespace, lower case, asked with the token", async () => {
    const g = gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: bot }, "/api/v4/projects/123": { body: { id: 123, path_with_namespace: "Team/Sub/App" } } });
    expect(await detail(g)).toEqual({ outcome: "ok", path: "team/sub/app" });
    expect(g.seen.find((s) => s.url.endsWith("/projects/123"))).toMatchObject({ token: TOKEN, redirect: "manual" });
  });
  it("a group token: /groups/:id's full_path, asked without the token when the token can't read it", async () => {
    const g = gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: { id: 42, username: "group_9_bot_abc", bot: true } },
      "/api/v4/groups/9": (t) => (t ? { status: 403 } : { body: { id: 9, full_path: "team/sub" } }) });
    expect(await detail(g)).toEqual({ outcome: "ok", path: "team/sub" });
  });
  it("no path, still ok, when GitLab doesn't show one: not found, another id, not a plain path; never for a refused token", async () => {
    const base = { "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: bot } };
    expect(await detail(gitlab(base))).toEqual({ outcome: "ok" });
    expect(await detail(gitlab({ ...base, "/api/v4/projects/123": { body: { id: 124, path_with_namespace: "team/app" } } }))).toEqual({ outcome: "ok" });
    expect(await detail(gitlab({ ...base, "/api/v4/projects/123": { body: { id: 123, path_with_namespace: "../etc" } } }))).toEqual({ outcome: "ok" });
    expect(await detail(gitlab({ ...base, "/api/v4/users/42": { body: person }, "/api/v4/projects/123": { body: { id: 123, path_with_namespace: "team/app" } } }))).toEqual({ outcome: "personal" });
  });
  it("#1264: a bot token refused only for its scopes keeps its path; still \"scopes\" for a person or an unknown user", async () => {
    const wide = { "/api/v4/personal_access_tokens/self": { body: self({ scopes: ["api"] }) }, "/api/v4/projects/123": { body: { id: 123, path_with_namespace: "Team/App" } } };
    expect(await detail(gitlab({ ...wide, "/api/v4/users/42": { body: bot } }))).toEqual({ outcome: "scopes", path: "team/app" });
    expect(await detail(gitlab({ ...wide, "/api/v4/personal_access_tokens/self": { body: self({ granular_scopes: [{ project: 1 }] }) }, "/api/v4/users/42": { body: bot } }))).toEqual({ outcome: "scopes", path: "team/app" });
    expect(await detail(gitlab({ ...wide, "/api/v4/users/42": { body: person } }))).toEqual({ outcome: "scopes" });
    expect(await detail(gitlab(wide))).toEqual({ outcome: "scopes" });
    expect(await detail(gitlab({ ...wide, "/api/v4/personal_access_tokens/self": { body: self({ scopes: ["api"], user_id: undefined }) } }))).toEqual({ outcome: "scopes" });
    const c = createGitlabChecks({ fetch: gitlab({ ...wide, "/api/v4/users/42": { body: bot } }).fetch, now: () => NOW });
    expect(await c.check("v_1", "gitlab.com", TOKEN, false)).toBe("scopes");
    expect(c.path("v_1", "gitlab.com", TOKEN, false)).toBe("team/app");
  });
  it("createGitlabChecks keeps the path with the result, for that token only", async () => {
    const g = gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: bot }, "/api/v4/projects/123": { body: { id: 123, path_with_namespace: "team/app" } } });
    const c = createGitlabChecks({ fetch: g.fetch, now: () => NOW });
    expect(c.path("v_1", "gitlab.com", TOKEN, false)).toBeUndefined();
    await c.check("v_1", "gitlab.com", TOKEN, false);
    expect(c.path("v_1", "gitlab.com", TOKEN, false)).toBe("team/app");
    expect(c.path("v_1", "gitlab.com", TOKEN + "x", false)).toBeUndefined();
  });
});

// Owner #1674: a self-hosted GitLab. Each way it can fail says why, and what the owner can do; it still fails closed, and the
// token only ever goes to https://<host>[<path>]/api/v4.
describe("checkGitlabToken: a self-hosted GitLab (owner #1674)", () => {
  const SELF = "/api/v4/personal_access_tokens/self";
  it("names an untrusted certificate (a private CA or self-signed), as Node's error says it", async () => {
    for (const code of ["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID"])
      expect(await run(gitlab({ [SELF]: { throws: { code } } }))).toBe("certificate");
  });
  it("names a port that speaks plain http, and never retries over http", async () => {
    const g = gitlab({ [SELF]: { throws: { code: "ERR_SSL_WRONG_VERSION_NUMBER" } } });
    expect(await run(g)).toBe("no_https");
    expect(g.seen.map((s) => s.url)).toEqual(["https://gitlab.example.com/api/v4/personal_access_tokens/self"]);
    expect(await run(gitlab({ [SELF]: { throws: { code: "EPROTO", message: "ssl3_get_record:wrong version number" } } }))).toBe("no_https");
    // Any other TLS handshake failure (e.g. a server with only old TLS) is not "plain http" (lead #409).
    expect(await run(gitlab({ [SELF]: { throws: { code: "EPROTO", message: "tlsv1 alert protocol version" } } }))).toBe("unreachable");
  });
  it("names a proxy that refused the tunnel (Node's env proxy), but a proxy that is down is unreachable", async () => {
    const refused = { code: 0 as unknown as string, message: "Request was cancelled.", cause: Object.assign(new Error("Proxy response (407) !== 200 when HTTP Tunneling"), { code: "UND_ERR_ABORTED" }) };
    expect(await run(gitlab({ [SELF]: { throws: refused } }))).toBe("proxy");
    expect(noAnswerOf(new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:3128"), { code: "ECONNREFUSED" }) }))).toBe("unreachable");
  });
  it("names a redirect (to https, or a sign-in page) and never follows it", async () => {
    for (const location of ["https://gitlab.example.com/api/v4/personal_access_tokens/self", "https://sso.example.com/login?next=/api/v4", "/users/sign_in"]) {
      const g = gitlab({ [SELF]: { status: 302, headers: { location } } });
      expect(await run(g)).toBe("redirect");
      expect(g.seen).toHaveLength(1);
    }
    expect(await run(gitlab({ [SELF]: { status: 308, headers: { location: "https://gitlab.example.com/gitlab/api/v4/" } } }))).toBe("redirect");
  });
  it("names an answer that isn't GitLab's API: a sign-in page, or the site in front of a sub-path GitLab", async () => {
    expect(await run(gitlab({ [SELF]: { raw: "<html>sign in</html>" } }))).toBe("not_gitlab");
    expect(await run(gitlab({ [SELF]: { status: 401, raw: "<html>sign in</html>" } }))).toBe("not_gitlab");
    expect(await run(gitlab({ [SELF]: { status: 404, raw: "<!DOCTYPE html><h1>Not Found</h1>" } }))).toBe("not_gitlab");
    expect(await run(gitlab({ [SELF]: { status: 200, raw: "[]" } }))).toBe("not_gitlab");
    // GitLab's own answers are JSON objects: these keep their meaning.
    expect(await run(gitlab({ [SELF]: { status: 401, body: { message: "401 Unauthorized" } } }))).toBe("rejected");
    expect(await run(gitlab({ [SELF]: { status: 404, body: { message: "404 Not Found" } } }))).toBe("unverified");
  });
  it("asks GitLab under its sub-path, only ever over https at the same host", async () => {
    const routes = { "/gitlab/api/v4/personal_access_tokens/self": { body: self() }, "/gitlab/api/v4/users/42": { body: bot } };
    const g = gitlab(routes);
    expect(await checkGitlabToken({ host: "git.example.com", path: "/gitlab", token: TOKEN, allowApi: false, fetch: g.fetch, now: () => NOW, timeoutMs: 200 })).toBe("ok");
    expect(g.seen.every((s) => s.url.startsWith("https://git.example.com/gitlab/api/v4/"))).toBe(true);
    const c = createGitlabChecks({ fetch: gitlab(routes).fetch, now: () => NOW, paths: parseGitlabPaths("git.example.com=/gitlab/", isCodeHost) });
    expect(await c.check("v_1", "git.example.com", TOKEN, false)).toBe("ok");
    for (const path of ["gitlab", "/a/../b", "//evil.example.com", "/x?y", "/x@y", "/x#y"])
      expect(await checkGitlabToken({ host: "git.example.com", path, token: TOKEN, allowApi: false, fetch: g.fetch, now: () => NOW })).toBe("unverified");
  });
  it("reads ORCIE_GITLAB_PATHS, and refuses a bad pair rather than ask the wrong address", () => {
    expect([...parseGitlabPaths("git.example.com=/gitlab, 10.1.2.3:8443=/code/gl", isCodeHost)]).toEqual([["git.example.com", "/gitlab"], ["10.1.2.3:8443", "/code/gl"]]);
    expect(parseGitlabPaths(undefined, isCodeHost).size).toBe(0);
    for (const bad of ["git.example.com", "=/gitlab", "git.example.com=gitlab", "http://git.example.com=/gitlab", "git.example.com=/../x", "git.example.com=//x"])
      expect(() => parseGitlabPaths(bad, isCodeHost)).toThrow(/ORCIE_GITLAB_PATHS/);
  });
  it("without the sub-path set, the same GitLab fails closed (GitLab's 404 at /api/v4 is unverified)", async () => {
    const routes = { "/gitlab/api/v4/personal_access_tokens/self": { body: self() }, "/gitlab/api/v4/users/42": { body: bot } };
    expect(await createGitlabChecks({ fetch: gitlab(routes).fetch, now: () => NOW, paths: new Map([["git.example.com", "/gitlab"]]) }).check("v_1", "git.example.com", TOKEN, false)).toBe("ok");
    expect(await createGitlabChecks({ fetch: gitlab(routes).fetch, now: () => NOW }).check("v_1", "git.example.com", TOKEN, false)).toBe("unverified");
  });
});

// The same, with Node's own fetch against real sockets: what an owner's server would see.
describe("checkGitlabToken: real https and http servers (owner #1674)", () => {
  const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
  const close = (s: Server) => new Promise<void>((r) => s.close(() => r()));
  const realRun = (port: number) => checkGitlabToken({ host: `127.0.0.1:${port}`, token: TOKEN, allowApi: false, fetch: (u, i) => fetch(u, i), now: () => NOW, timeoutMs: 3000 });
  it("a self-signed certificate is \"certificate\", and the token never reaches the server", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    let asked = 0;
    const s = createHttpsServer({ key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: selfSignedCert(privateKey, publicKey) }, (_q, r) => { asked++; r.end("{}"); });
    try { expect(await realRun(await listen(s))).toBe("certificate"); expect(asked).toBe(0); } finally { await close(s); }
  });
  it("a plain http port is \"no_https\", and the token is never sent to it", async () => {
    const got: string[] = [];
    const s = createHttpServer((q, r) => { got.push(String(q.headers["private-token"] ?? "")); r.end("{}"); });
    try { expect(await realRun(await listen(s))).toBe("no_https"); expect(got).toEqual([]); } finally { await close(s); }
  });
});

describe("createGitlabChecks: the kept result", () => {
  const passing = () => gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: bot } });
  it("is pending until checked, holds for the TTL, and is pending again for another token, host or api choice", async () => {
    let now = NOW;
    const g = passing();
    const results: string[] = [];
    const c = createGitlabChecks({ fetch: g.fetch, now: () => now, ttlMs: 1000, onResult: (id, host, o) => results.push(`${id} ${host} ${o}`) });
    expect(c.status("v_1", "gitlab.com", TOKEN, false)).toBe("pending");
    expect(await c.check("v_1", "gitlab.com", TOKEN, false)).toBe("ok");
    expect(results).toEqual(["v_1 gitlab.com ok"]);
    expect(c.status("v_1", "gitlab.com", TOKEN, false)).toBe("ok");
    expect(c.status("v_1", "gitlab.com", TOKEN + "x", false)).toBe("pending");
    expect(c.status("v_1", "gitlab.example.com", TOKEN, false)).toBe("pending");
    expect(c.status("v_1", "gitlab.com", TOKEN, true)).toBe("pending");
    now += 1000;
    expect(c.status("v_1", "gitlab.com", TOKEN, false)).toBe("pending");
    c.forget("v_1");
    expect(c.status("v_1", "gitlab.com", TOKEN, false)).toBe("pending");
  });
  it("runs one check at a time per entry, and ensure starts one only when pending", async () => {
    const g = passing();
    const c = createGitlabChecks({ fetch: g.fetch, now: () => NOW });
    const [a, b] = [c.check("v_1", "gitlab.com", TOKEN, false), c.check("v_1", "gitlab.com", TOKEN, false)];
    expect(a).toBe(b);
    await a;
    const asked = g.seen.length;
    expect(c.ensure("v_1", "gitlab.com", TOKEN, false)).toBe("ok");
    expect(g.seen.length).toBe(asked);
    expect(c.ensure("v_2", "gitlab.com", TOKEN, false)).toBe("pending");
    await new Promise((r) => setTimeout(r, 20));
    expect(c.status("v_2", "gitlab.com", TOKEN, false)).toBe("ok");
  });
  it("never keeps the token itself", async () => {
    const c = createGitlabChecks({ fetch: passing().fetch, now: () => NOW });
    await c.check("v_1", "gitlab.com", TOKEN, false);
    expect(JSON.stringify(c)).not.toContain(TOKEN);
  });
});
