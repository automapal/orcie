// D49 (request #7): OpenAI signs in only with the owner's ChatGPT account, by device code from any browser. No API-key route.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createOpenAIProvider, openaiProviderKeys } from "../../src/adapters/openai-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

/** Signs in as the owner; enrols 2FA (first time) or passes it, so a second session can be the same owner's on another device. */
let secret: Buffer | undefined; let step = Math.floor(Date.now() / 30_000);
async function passedSession(url: string, d: string) {
  const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(d, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  let cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrfOf = async () => (await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  const h = { "content-type": "application/json", cookie, "x-csrf-token": await csrfOf() };
  let r: Response;
  if (!secret) {
    const e = await (await fetch(`${url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json() as { secret: string };
    secret = base32Decode(e.secret);
    r = await fetch(`${url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(secret, step) }) });
  } else r = await fetch(`${url}/api/2fa/verify`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(secret, ++step) }) }); // a code not used yet
  if (r.status !== 200 && r.status !== 204) throw new Error(`2fa: ${r.status}`);
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
  return { cookie, csrf: await csrfOf() };
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const ACCESS = `eyJhbGciOiJub25lIn0.${b64({ exp: Math.floor(Date.now() / 1000) + 3600, "https://api.openai.com/auth": { chatgpt_account_id: "acct_123" } })}.sig0123456789`;
const REFRESH = "rt_secret_0123456789abcdef";
const USER_CODE = "WXYZ-1234";
/** The fake OpenAI: usercode, then the token poll answers `poll` (403 = still waiting), then the code exchange. */
let poll: number = 403; let usercode: number = 200; const calls: string[] = [];
const issuer = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  if (!u.startsWith("http://issuer.fake/")) return fetch(url, init);
  calls.push(u.replace("http://issuer.fake", ""));
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
  if (u.endsWith("/api/accounts/deviceauth/usercode")) return usercode === 200 ? json({ device_auth_id: "dev_abc", user_code: USER_CODE, interval: "0" }) : json({}, usercode);
  if (u.endsWith("/api/accounts/deviceauth/token")) return poll === 200 ? json({ authorization_code: "ac_1", code_challenge: "x", code_verifier: "v".repeat(43) }) : json({}, poll);
  if (u.endsWith("/oauth/token")) return json({ access_token: ACCESS, refresh_token: REFRESH });
  return json({}, 404);
}) as typeof fetch;

let srv: RunningServer; let dir: string; let s: { cookie: string; csrf: string }; let other: { cookie: string; csrf: string };
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pk-"));
  const credentials = openFileCredentials(dir, "default");
  const reg = createProviderRegistry();
  reg.register(new FakeProvider());
  reg.register(createOpenAIProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => undefined }));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers: reg, credentials,
    providerKeys: { openai: openaiProviderKeys(credentials, { fetch: issuer, issuer: "http://issuer.fake", linkIssuer: "http://issuer.fake", signinHost: "issuer.fake", minIntervalMs: 20 }) } });
  s = await passedSession(srv.url, dir); // 2FA set up and passed: the routes need it
});
afterAll(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

type Who = { cookie: string; csrf: string } | null;
const call = (method: string, path: string, body?: unknown, who: Who = s, csrf = true) => fetch(`${srv.url}${path}`, {
  method, headers: { "content-type": "application/json", ...(who ? { cookie: who.cookie } : {}), ...(who && csrf ? { "x-csrf-token": who.csrf } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const list = async () => ((await (await call("GET", "/api/providers")).json()) as { providers: unknown[] }).providers;
const status = async (id: string, who: Who = s) => { const r = await call("GET", `/api/providers/openai/signin/${id}`, undefined, who); return r.status === 200 ? ((await r.json()) as { status: string }).status : r.status; };
const until = async (id: string, want: string) => { for (let i = 0; i < 100; i++) { if ((await status(id)) === want) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error(`never ${want}`); };
/** Everything outside the CredentialStore, where the tokens belong. */
const outsideCredentials = () => readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith("credentials")).map((f) => { try { return readFileSync(join(dir, f)).toString("latin1"); } catch { return ""; } }).join("\n");

describe("OpenAI sign-in from the web: ChatGPT device code only (D49)", () => {
  it("owner only, with the CSRF token", async () => {
    expect((await call("POST", "/api/providers/openai/signin", undefined, null)).status).toBe(401);
    expect((await call("POST", "/api/providers/openai/signin", undefined, s, false)).status).toBe(403);
  });
  it("no API key: PUT is refused with sign_in_with_chatgpt and stores nothing", async () => {
    const r = await call("PUT", "/api/providers/openai", { apiKey: "sk-proj-0123456789abcdefghijklmn" });
    expect(r.status).toBe(400); expect(await r.json()).toMatchObject({ code: "sign_in_with_chatgpt" });
    expect(await list()).toContainEqual({ id: "openai", signedIn: false });
  });
  it("unknown provider is 404; Claude-like providers sign in elsewhere", async () => {
    expect(await (await call("POST", "/api/providers/nope/signin")).json()).toMatchObject({ code: "provider_unknown" });
    const r = await call("POST", "/api/providers/fake/signin");
    expect(r.status).toBe(400); expect(await r.json()).toMatchObject({ code: "sign_in_not_here" });
  });
  it("start: the code and OpenAI's link, once; one flow at a time (409, even for its own session); another session gets 404", async () => {
    calls.length = 0; poll = 403;
    const r = await call("POST", "/api/providers/openai/signin");
    expect(r.status).toBe(200);
    const st = await r.json() as { id: string; verificationUrl: string; userCode: string; expiresAt: string };
    expect(st).toMatchObject({ verificationUrl: "http://issuer.fake/codex/device", userCode: USER_CODE });
    expect(st.id).toMatch(/^[A-Za-z0-9_-]{32,}$/); // 192 random bits
    expect(Date.parse(st.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(calls[0]).toBe("/api/accounts/deviceauth/usercode");
    const again = await call("POST", "/api/providers/openai/signin");
    expect(again.status).toBe(409); expect(await again.json()).toMatchObject({ code: "signin_in_progress" });
    other = await passedSession(srv.url, dir); // the same owner, another device
    expect(await status(st.id, other)).toBe(404);
    // an id of the right length in characters but not in bytes: 404, not a 500 from the constant-time compare (QA)
    expect(await status(encodeURIComponent("é".repeat(st.id.length)))).toBe(404);
    expect((await call("DELETE", `/api/providers/openai/signin/${st.id}`, undefined, other)).status).toBe(404);
    expect(await status(st.id)).toBe("waiting");
    const poll1 = await (await call("GET", `/api/providers/openai/signin/${st.id}`)).text();
    expect(poll1).toBe(JSON.stringify({ status: "waiting" })); // the status only: no code, no token
    expect((await call("DELETE", `/api/providers/openai/signin/${st.id}`)).status).toBe(204);
    expect(await status(st.id)).toBe(404);
  });
  it("after a reload (flow id lost): DELETE …/signin cancels this session's own flow; never another session's", async () => {
    poll = 403;
    const st = await (await call("POST", "/api/providers/openai/signin")).json() as { id: string };
    expect((await call("DELETE", "/api/providers/openai/signin", undefined, other)).status).toBe(404);
    expect(await status(st.id)).toBe("waiting");
    expect((await call("DELETE", "/api/providers/openai/signin")).status).toBe(204);
    expect(await status(st.id)).toBe(404);
    expect((await call("DELETE", "/api/providers/openai/signin")).status).toBe(404);
    const next = await call("POST", "/api/providers/openai/signin"); // not locked out
    expect(next.status).toBe(200);
    expect((await call("DELETE", `/api/providers/openai/signin/${(await next.json() as { id: string }).id}`)).status).toBe(204);
  });
  it("done: stored server-side, the provider shows ChatGPT; no code or token in any response, log, audit row or file outside the store", async () => {
    poll = 403;
    const st = await (await call("POST", "/api/providers/openai/signin")).json() as { id: string };
    await new Promise((r) => setTimeout(r, 60));
    expect(await status(st.id)).toBe("waiting");
    poll = 200;
    await until(st.id, "done");
    expect(calls).toContain("/oauth/token");
    const l = await list();
    expect(l).toContainEqual({ id: "openai", signedIn: true, kind: "chatgpt" });
    const audit = await (await call("GET", "/api/audit")).text();
    expect(audit).toContain("provider.signin_started"); expect(audit).toContain("provider.signed_in");
    const leaks = (t: string) => [REFRESH, ACCESS.split(".")[1]!, USER_CODE].filter((x) => t.includes(x));
    expect(leaks(JSON.stringify(l))).toEqual([]); expect(leaks(audit)).toEqual([]); expect(leaks(outsideCredentials())).toEqual([]);
    const store = readdirSync(join(dir, "credentials"), { recursive: true }).map(String).filter((f) => statSync(join(dir, "credentials", f)).isFile());
    for (const f of store) expect(statSync(join(dir, "credentials", f)).mode & 0o777).toBe(0o600);
  });
  it("denied: OpenAI refuses; nothing stored; audited without the code", async () => {
    expect((await call("DELETE", "/api/providers/openai")).status).toBe(204);
    poll = 400;
    const st = await (await call("POST", "/api/providers/openai/signin")).json() as { id: string };
    await until(st.id, "denied");
    expect(await list()).toContainEqual({ id: "openai", signedIn: false });
    expect(await (await call("GET", "/api/audit")).text()).toContain("provider.signin_denied");
  });
  it("OpenAI turned sign-in by code off: 503 device_code_unavailable pointing to the CLI; no other flow starts", async () => {
    usercode = 404; calls.length = 0;
    const r = await call("POST", "/api/providers/openai/signin");
    expect(r.status).toBe(503);
    const j = await r.json() as { code: string; error: string };
    expect(j.code).toBe("device_code_unavailable"); expect(j.error).toMatch(/orcie provider signin openai --browser/);
    expect(calls).toEqual(["/api/accounts/deviceauth/usercode"]);
    usercode = 200;
  });
  it("DELETE /api/providers/openai signs out", async () => {
    expect((await call("DELETE", "/api/providers/openai")).status).toBe(204);
    expect(await list()).toContainEqual({ id: "openai", signedIn: false });
  });
});

describe("the sign-in needs 2FA set up and passed on every step (D49)", () => {
  it("an owner without 2FA, or a session that hasn't passed it: 403 2fa_required on start, poll, cancel and sign-out", async () => {
    calls.length = 0;
    const plain = await ownerSession(srv.url, dir, false);
    for (const [m, p] of [["POST", "/api/providers/openai/signin"], ["GET", "/api/providers/openai/signin/x"], ["DELETE", "/api/providers/openai/signin/x"], ["DELETE", "/api/providers/openai/signin"], ["DELETE", "/api/providers/openai"]] as const) {
      const r = await call(m, p, undefined, plain);
      expect(r.status, `${m} ${p}`).toBe(403);
      const j = await r.json() as { code?: string; error?: string };
      expect(j.code ?? j.error).toBe("2fa_required");
    }
    expect(calls).toEqual([]);
  });
});
