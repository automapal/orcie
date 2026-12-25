// [automapal-orcie-be-3] #1017, D73 amendment: the server's check of a GitLab token for an agent with sudo, against a mocked
// GitLab API. Only a project or group token (a bot user's) with read/write_repository and read_api (api only when allowed) passes; a person's
// token, wider scopes, an expired or unknown token, an unreachable host or an answer that doesn't show enough all fail closed.
import { describe, expect, it } from "vitest";
import { checkGitlabToken, checkGitlabTokenDetail, createGitlabChecks } from "../../src/domain/gitlab-token-check.js";

const TOKEN = "glpat-CanaryGitlabToken_0123456789";
const NOW = Date.parse("2026-12-24T10:00:00Z");
type Route = { status?: number; body?: unknown; throws?: boolean; raw?: string };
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
    if (r.throws) throw new TypeError("fetch failed");
    return new Response(r.raw ?? JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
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
  it("fails closed on an unreachable host, a timeout, a redirect or a server error", async () => {
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { throws: true } }))).toBe("unreachable");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { status: 302 } }))).toBe("unreachable");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { status: 502 } }))).toBe("unreachable");
    const hang = (_u: string, init: RequestInit) => new Promise<Response>((_, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted"))));
    expect(await checkGitlabToken({ host: "gitlab.example.com", token: TOKEN, allowApi: false, fetch: hang, now: () => NOW, timeoutMs: 20 })).toBe("unreachable");
  });
  it("is unverified when GitLab's answers don't show enough: no self page, not JSON, no user id, no user, another user", async () => {
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { status: 403 } }))).toBe("unverified");
    expect(await run(gitlab({}))).toBe("unverified");
    expect(await run(gitlab({ "/api/v4/personal_access_tokens/self": { raw: "<html>" } }))).toBe("unverified");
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
  it("createGitlabChecks keeps the path with the result, for that token only", async () => {
    const g = gitlab({ "/api/v4/personal_access_tokens/self": { body: self() }, "/api/v4/users/42": { body: bot }, "/api/v4/projects/123": { body: { id: 123, path_with_namespace: "team/app" } } });
    const c = createGitlabChecks({ fetch: g.fetch, now: () => NOW });
    expect(c.path("v_1", "gitlab.com", TOKEN, false)).toBeUndefined();
    await c.check("v_1", "gitlab.com", TOKEN, false);
    expect(c.path("v_1", "gitlab.com", TOKEN, false)).toBe("team/app");
    expect(c.path("v_1", "gitlab.com", TOKEN + "x", false)).toBeUndefined();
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
