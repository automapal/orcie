// QA, D49 (request #7): the four P1 checks for "OpenAI agents sign in only with a ChatGPT account, by device code".
// Black-box over HTTP where possible, against the production issuer (https://auth.openai.com, no test host override); only
// fetch is faked. They go in as it.fails before the adapter (PR #21) lands; whoever merges it flips each one that passes.
//   1. The tokens stay on the server: never in a response, the audit or the data folder outside the CredentialStore.
//   2. Where the tokens go: sign-in talks only to auth.openai.com; a refresh goes only to its token endpoint.
//   3. The device-code flow: 2FA on each step, session-bound (404 elsewhere), 409 signin_in_progress, https link on
//      auth.openai.com, userCode in the start response only, audit without the code.
//   4. No API-key path: PUT {apiKey} is 400 sign_in_with_chatgpt and stores nothing.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import * as openaiProvider from "../src/adapters/openai-provider.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { base32Decode, codeAt } from "../src/domain/totp.js";

const ISSUER = "https://auth.openai.com";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const ACCESS = `eyJhbGciOiJub25lIn0.${b64({ exp: Math.floor(Date.now() / 1000) + 3600, "https://api.openai.com/auth": { chatgpt_account_id: "acct_qa_d49" } })}.qasig0123456789`;
const REFRESH = "rt_qa_d49_refresh_0123456789";
const USER_CODE = "QAQA-4949";
const DEVICE_ID = "dev_qa_d49_0123";
const AUTH_CODE = "ac_qa_d49_0123";

/** The fake OpenAI. Every outbound call is recorded; `poll` is the token poll's answer (403 = still waiting). */
let poll = 403;
const outbound: { url: string; body: string }[] = [];
const fakeOpenAI = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  outbound.push({ url: u, body: typeof init?.body === "string" ? init.body : "" });
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (u === `${ISSUER}/api/accounts/deviceauth/usercode`) return json({ device_auth_id: DEVICE_ID, user_code: USER_CODE, interval: "0" });
  if (u === `${ISSUER}/api/accounts/deviceauth/token`) return poll === 200 ? json({ authorization_code: AUTH_CODE, code_challenge: "x", code_verifier: "v".repeat(43) }) : json({}, poll);
  if (u === `${ISSUER}/oauth/token`) return json({ access_token: ACCESS, refresh_token: REFRESH, id_token: ACCESS });
  return json({}, 404);
}) as typeof fetch;

/** A test-login owner session; `twofa` enrols 2FA (first call) or passes it (later calls), "none" leaves it unpassed. */
let secret: Buffer | undefined; let step = Math.floor(Date.now() / 30_000);
async function session(url: string, d: string, twofa: "pass" | "none") {
  const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(d, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  let cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrfOf = async () => ((await (await fetch(`${url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
  if (twofa === "none") return { cookie, csrf: await csrfOf() };
  const h = { "content-type": "application/json", cookie, "x-csrf-token": await csrfOf() };
  let r: Response;
  if (!secret) {
    const e = (await (await fetch(`${url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json()) as { secret: string };
    secret = base32Decode(e.secret);
    r = await fetch(`${url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(secret, step) }) });
  } else r = await fetch(`${url}/api/2fa/verify`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(secret, ++step) }) });
  if (r.status !== 200 && r.status !== 204) throw new Error(`2fa: ${r.status}`);
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
  return { cookie, csrf: await csrfOf() };
}

type Who = { cookie: string; csrf: string };
let srv: RunningServer; let dir: string; let owner: Who; let otherDevice: Who; let unpassed: Who;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "qa-d49-"));
  const credentials = openFileCredentials(dir, "default");
  const reg = createProviderRegistry();
  reg.register(new FakeProvider());
  reg.register(openaiProvider.createOpenAIProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => undefined, fetch: fakeOpenAI } as never));
  // D49's shape: openaiProviderKeys(credentials, { fetch }); production issuer and host check, nothing else overridden.
  const keys = (openaiProvider.openaiProviderKeys as unknown as (c: unknown, o: unknown) => never)(credentials, { fetch: fakeOpenAI });
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers: reg, credentials, providerKeys: { openai: keys } });
  owner = await session(srv.url, dir, "pass");
  otherDevice = await session(srv.url, dir, "pass"); // the same owner, signed in and 2FA-passed on another device
  unpassed = await session(srv.url, dir, "none"); // signed in, 2FA not passed
});
afterAll(async () => { await srv?.stop(); rmSync(dir, { recursive: true, force: true }); });

const call = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, {
  method, headers: { "content-type": "application/json", cookie: who.cookie, "x-csrf-token": who.csrf },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const SIGNIN = "/api/providers/openai/signin";
const outside = () => readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith("credentials"))
  .map((f) => { try { return readFileSync(join(dir, f)).toString("latin1"); } catch { return ""; } }).join("\n");
async function statusOf(who: Who, id: string) { const r = await call(who, "GET", `${SIGNIN}/${encodeURIComponent(id)}`); return { code: r.status, text: await r.text() }; }
async function until(id: string, want: string) {
  for (let i = 0; i < 150; i++) { const s = await statusOf(owner, id); if (s.code === 200 && JSON.parse(s.text).status === want) return; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error(`sign-in never reached ${want}`);
}
interface Start { id: string; verificationUrl: string; userCode: string; expiresAt: string }

describe("QA D49: OpenAI signs in with a ChatGPT account by device code only", () => {
  it.fails("check 3: 2FA on every step, https link on auth.openai.com, one flow at a time, bound to its session, userCode once", async () => {
    // 2FA set up but not passed: refused on start, nothing sent to OpenAI.
    const n = outbound.length;
    expect((await call(unpassed, "POST", SIGNIN)).status).toBe(403);
    expect(outbound.length).toBe(n);

    const r = await call(owner, "POST", SIGNIN);
    expect(r.status).toBe(200);
    const st = (await r.json()) as Start;
    expect(Object.keys(st).sort()).toEqual(["expiresAt", "id", "userCode", "verificationUrl"]);
    expect(st.userCode).toBe(USER_CODE);
    const link = new URL(st.verificationUrl);
    expect(link.protocol).toBe("https:"); expect(link.hostname).toBe("auth.openai.com");
    expect(st.id.length).toBeGreaterThanOrEqual(32); // at least 192 bits as base64url
    expect(Date.parse(st.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000 + 5_000);

    // One at a time: a second start, from this session or another, gets 409 and starts nothing.
    const before = outbound.filter((o) => o.url.endsWith("/deviceauth/usercode")).length;
    for (const who of [owner, otherDevice]) {
      const again = await call(who, "POST", SIGNIN);
      expect(again.status).toBe(409);
      const t = await again.text();
      expect(JSON.parse(t)).toMatchObject({ code: "signin_in_progress" });
      expect(t).not.toContain(USER_CODE); expect(t).not.toContain(st.id);
    }
    expect(outbound.filter((o) => o.url.endsWith("/deviceauth/usercode")).length).toBe(before);

    // Polls: the status only, never the code; 2FA needed; another session (same owner) gets 404 and cannot cancel.
    const mine = await statusOf(owner, st.id);
    expect(mine.code).toBe(200); expect(JSON.parse(mine.text)).toEqual({ status: "waiting" }); expect(mine.text).not.toContain(USER_CODE);
    expect((await statusOf(otherDevice, st.id)).code).toBe(404);
    expect((await statusOf(unpassed, st.id)).code).toBe(403);
    expect((await call(otherDevice, "DELETE", `${SIGNIN}/${st.id}`)).status).toBe(404);
    expect((await call(unpassed, "DELETE", `${SIGNIN}/${st.id}`)).status).toBe(403);
    expect((await statusOf(owner, st.id)).text).toContain("waiting");
    expect((await statusOf(owner, "x".repeat(st.id.length))).code).toBe(404);

    // The owner's own cancel ends it; a new start is then allowed.
    expect((await call(owner, "DELETE", `${SIGNIN}/${st.id}`)).status).toBe(204);
    expect((await statusOf(owner, st.id)).code).toBe(404);

    // The user code and the device id are never in the audit, the logs or anywhere in the data folder.
    const disk = outside();
    expect(disk).toContain("provider.signin_started");
    expect(disk).not.toContain(USER_CODE); expect(disk).not.toContain(DEVICE_ID);
  });

  it.fails("check 1 and 2: a finished sign-in keeps the tokens on the server and talked only to auth.openai.com", async () => {
    poll = 403; outbound.length = 0;
    const r = await call(owner, "POST", SIGNIN);
    expect(r.status).toBe(200);
    const st = (await r.json()) as Start;
    poll = 200;
    await until(st.id, "done");
    poll = 403;

    // Only OpenAI's sign-in host, only the device-code and token endpoints.
    expect(outbound.length).toBeGreaterThan(0);
    for (const o of outbound) expect(new URL(o.url).origin, o.url).toBe(ISSUER);
    expect(new Set(outbound.map((o) => new URL(o.url).pathname))).toEqual(new Set(["/api/accounts/deviceauth/usercode", "/api/accounts/deviceauth/token", "/oauth/token"]));

    // Signed in, shown without any token or account detail.
    const list = await (await call(owner, "GET", "/api/providers")).text();
    expect(JSON.parse(list).providers).toContainEqual({ id: "openai", signedIn: true, kind: "chatgpt" });
    for (const secretText of [ACCESS, REFRESH, AUTH_CODE, USER_CODE, "acct_qa_d49"]) {
      expect(list).not.toContain(secretText);
      expect((await statusOf(owner, st.id)).text).not.toContain(secretText);
      expect(outside(), secretText).not.toContain(secretText);
    }
    expect(outside()).toContain("provider.signed_in");
  });

  it.fails("check 2: a refresh sends the refresh token to auth.openai.com/oauth/token and nowhere else", async () => {
    const mod = (await import("../src/adapters/chatgpt-login.js" as string)) as {
      freshChatGPTCredential(c: unknown, o: { fetch: typeof fetch; now(): number }): Promise<string | undefined>;
    };
    const d = mkdtempSync(join(tmpdir(), "qa-d49-refresh-"));
    try {
      const credentials = openFileCredentials(d, "default");
      credentials.put("provider", "openai", JSON.stringify({ kind: "chatgpt", accessToken: "old.access.token.qa0123456789", accountId: "acct_qa_d49", refreshToken: REFRESH, expiresAt: Date.now() + 60_000 }));
      outbound.length = 0;
      const fresh = await mod.freshChatGPTCredential(credentials, { fetch: fakeOpenAI, now: Date.now });
      expect(fresh).toContain(ACCESS);
      expect(outbound.map((o) => o.url)).toEqual([`${ISSUER}/oauth/token`]);
      expect(outbound[0]!.body).toContain(REFRESH);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  it.fails("check 4: no API-key path; PUT {apiKey} is 400 sign_in_with_chatgpt and stores nothing", async () => {
    outbound.length = 0;
    const key = "sk-proj-qa0123456789abcdefghijklmn";
    const r = await call(owner, "PUT", "/api/providers/openai", { apiKey: key });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ code: "sign_in_with_chatgpt" });
    expect(outbound).toEqual([]);
    const all = readdirSync(dir, { recursive: true }).map(String).map((f) => { try { return readFileSync(join(dir, f)).toString("latin1"); } catch { return ""; } }).join("\n");
    expect(all).not.toContain(key);
  });

  it.fails("a flow id of the right length with non-ASCII characters is 404, not a 500", async () => {
    const r = await call(owner, "POST", SIGNIN); // a running flow, so the id comparison is reached
    expect(r.status).toBe(200);
    const st = (await r.json()) as Start;
    try {
      const odd = encodeURIComponent("é".repeat(st.id.length));
      expect((await call(owner, "GET", `${SIGNIN}/${odd}`)).status).toBe(404);
      expect((await call(owner, "DELETE", `${SIGNIN}/${odd}`)).status).toBe(404);
    } finally { await call(owner, "DELETE", `${SIGNIN}/${st.id}`); }
  });
});
