// QA, D49 as amended by PR #22: a reloaded page cancels its own waiting sign-in with DELETE /api/providers/openai/signin
// (no flow id), never another session's. Same setup as d49-signin-qa.test.ts (production issuer, only fetch faked).
// Went in as it.fails before PR #21; flipped to it() when it landed.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import * as openaiProvider from "../../src/adapters/openai-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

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

describe("QA D49: a reloaded page can cancel its own sign-in without the flow id, never another session's", () => {
  it("cancel without an id: 2FA, own session only (204), 404 for anyone else, no lockout after it", async () => {
    poll = 403;
    const r = await call(owner, "POST", SIGNIN);
    expect(r.status).toBe(200);
    const st = (await r.json()) as Start;
    try {
      // The page reloaded and lost st.id: a new start is 409 and says nothing about the running flow.
      const busy = await call(owner, "POST", SIGNIN);
      expect(busy.status).toBe(409);
      const t = await busy.text();
      expect(t).not.toContain(st.id); expect(t).not.toContain(USER_CODE);

      // Not passed 2FA: refused. The same owner on another device: 404, and the flow keeps running.
      expect((await call(unpassed, "DELETE", SIGNIN)).status).toBe(403);
      const other = await call(otherDevice, "DELETE", SIGNIN);
      expect(other.status).toBe(404);
      expect(await other.text()).not.toContain(st.id);
      expect(JSON.parse((await statusOf(owner, st.id)).text)).toEqual({ status: "waiting" });

      // The owning session: 204, the flow is gone, a second cancel is 404, and a new start works at once.
      expect((await call(owner, "DELETE", SIGNIN)).status).toBe(204);
      expect((await statusOf(owner, st.id)).code).toBe(404);
      expect((await call(owner, "DELETE", SIGNIN)).status).toBe(404);
      const fresh = await call(owner, "POST", SIGNIN);
      expect(fresh.status).toBe(200);
      const st2 = (await fresh.json()) as Start;
      expect(st2.id).not.toBe(st.id);
      // Another session cannot use it to end this new flow either.
      expect((await call(otherDevice, "DELETE", SIGNIN)).status).toBe(404);
      expect((await call(owner, "DELETE", SIGNIN)).status).toBe(204);
    } finally { await call(owner, "DELETE", `${SIGNIN}/${st.id}`); await call(owner, "DELETE", SIGNIN); }
  });
});
