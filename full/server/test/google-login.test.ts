import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { generateKeyPairSync, createSign, createHmac, createHash, type KeyObject } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";

const dir = mkdtempSync(`${tmpdir()}/orcie-google-`), UI = await freeBase(), CLIENT = "test-client-id.apps.example", OWNER = "owner@test.invalid", O = `http://localhost:${UI}`;
const good = generateKeyPairSync("rsa", { modulusLength: 2048 }), evil = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwkOf = (k: KeyObject, kid: string) => ({ ...(k.export({ format: "jwk" }) as object), kid, alg: "RS256", use: "sig" });
const b64 = (o: unknown) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
let fake: Server, FAKE = 0, srv: ChildProcess; const codes = new Map<string, { jwt: string; challenge: string }>(); let pkceOk: boolean[] = [];

before(async () => {
  fake = createServer((req, res) => {
    if (req.url === "/jwks") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ keys: [jwkOf(good.publicKey, "k1")] }));
    if (req.url === "/token" && req.method === "POST") { let b = ""; req.on("data", (d) => b += d).on("end", () => { const p = new URLSearchParams(b), c = codes.get(p.get("code") ?? "");
      if (!c || p.get("client_id") !== CLIENT || p.get("client_secret") !== "s3cret-for-tests" || p.get("grant_type") !== "authorization_code") return void res.writeHead(400).end("{}");
      pkceOk.push(createHash("sha256").update(p.get("code_verifier") ?? "").digest("base64url") === c.challenge); res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id_token: c.jwt })); }); return; }
    res.writeHead(404).end();
  }); await new Promise<void>((r) => fake.listen(0, "127.0.0.1", () => r())); FAKE = (fake.address() as any).port;
  mkdirSync(`${dir}/.orcie`, { recursive: true }); writeFileSync(`${dir}/.orcie/google-client-secret`, "s3cret-for-tests\n"); chmodSync(`${dir}/.orcie/google-client-secret`, 0o600);
  srv = start(UI, {}); await up(UI);
});
after(() => { srv?.kill(); fake?.close(); });

const env = (port: number, extra: Record<string, string> = {}) => ({ ...process.env, HOME: dir, PORT: String(port), ORCIE_AGENT_PORT: String(port + 1000), ORCIE_API_PORT: String(port + 2000), ORCIE_DB: `${dir}/t${port}.db`, ORCIE_SECRET_FILE: `${dir}/secret`, ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`,
  ORCIE_OWNER_EMAIL: OWNER, ORCIE_GOOGLE_CLIENT_ID: CLIENT, ORCIE_GOOGLE_TEST_ENDPOINTS: "1", ORCIE_GOOGLE_AUTH_URL: `http://127.0.0.1:${FAKE}/auth`, ORCIE_GOOGLE_TOKEN_URL: `http://127.0.0.1:${FAKE}/token`, ORCIE_GOOGLE_JWKS_URL: `http://127.0.0.1:${FAKE}/jwks`,
  ORCIE_GOOGLE_REDIRECT_URI: `http://localhost:${port}/auth/google/callback`, ORCIE_TRUST_TUNNEL: "1", ...extra });
const start = (port: number, extra: Record<string, string>) => spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env(port, extra), stdio: "ignore" });
const up = (port: number) => waitUp(`http://127.0.0.1:${port}/healthz`);

let n = 0; const nextIp = () => `10.1.${Math.floor(++n / 250)}.${n % 250}`; 
type Claims = Record<string, unknown>;
async function login(o: { claims?: Claims; key?: "good" | "evil"; alg?: string; kid?: string; ip?: string; cookie?: "keep" | "none" | "other"; stateOverride?: string; existing?: string; base?: string } = {}) {
  const ip = o.ip ?? nextIp(), base = o.base ?? O, hdr = { "cf-connecting-ip": ip };
  const st = await fetch(`${base}/auth/google/start`, { redirect: "manual", headers: hdr }); assert.equal(st.status, 302, "start");
  const loc = new URL(st.headers.get("location")!), state = loc.searchParams.get("state")!, nonce = loc.searchParams.get("nonce")!, challenge = loc.searchParams.get("code_challenge")!;
  assert.equal(loc.searchParams.get("code_challenge_method"), "S256"); assert.equal(loc.searchParams.get("client_id"), CLIENT); assert.equal(loc.searchParams.get("response_type"), "code"); assert.match(loc.searchParams.get("scope")!, /openid/);
  const oauthCookie = (st.headers.get("set-cookie") ?? "").split(";")[0]; assert.match(st.headers.get("set-cookie") ?? "", /Path=\/auth\/google; HttpOnly; SameSite=Lax/);
  const now = Math.floor(Date.now() / 1000), claims = { iss: "https://accounts.google.com", aud: CLIENT, sub: `sub-${Math.random()}`, email: "member@test.invalid", email_verified: true, name: "Mia", picture: "https://lh3.googleusercontent.com/a/x", nonce, iat: now, exp: now + 600, ...o.claims };
  const header = o.alg === "none" ? { alg: "none", typ: "JWT" } : { alg: o.alg ?? "RS256", kid: o.kid ?? "k1", typ: "JWT" }; const signing = `${b64(header)}.${b64(claims)}`; let sig = "";
  if (o.alg === "none") sig = ""; else if (o.alg === "HS256") sig = createHmac("sha256", JSON.stringify(jwkOf(good.publicKey, "k1"))).update(signing).digest("base64url");
  else sig = createSign("RSA-SHA256").update(signing).sign((o.key === "evil" ? evil : good).privateKey).toString("base64url");
  const code = `code-${Math.random()}`; codes.set(code, { jwt: `${signing}.${sig}`, challenge });
  const cookie = o.cookie === "none" ? "" : o.cookie === "other" ? "orcie_oauth=not-the-state" : oauthCookie; const jar = [cookie, o.existing].filter(Boolean).join("; ");
  const cb = await fetch(`${base}/auth/google/callback?code=${code}&state=${o.stateOverride ?? state}`, { redirect: "manual", headers: { ...hdr, ...(jar ? { cookie: jar } : {}) } });
  return { cb, state, ip, sessionCookie: (cb.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.startsWith("orcie_sid=")) ?? "" };
}
const me = async (cookie: string) => (await fetch(`${O}/api/me`, { headers: { cookie } })).json() as Promise<any>;

test("owner signs in with Google: verified email == ORCIE_OWNER_EMAIL, PKCE verifier matches, session cookie set, redirected to '/' only", async () => {
  pkceOk = []; const r = await login({ claims: { email: OWNER, name: "Morgan", sub: "owner-sub-1" } }); assert.equal(r.cb.status, 302); assert.equal(r.cb.headers.get("location"), "/");
  assert.match(r.cb.headers.get("set-cookie") ?? "", /orcie_sid=[\w-]{40,}; Path=\/; HttpOnly; SameSite=Lax/); assert.equal(pkceOk.at(-1), true, "code_verifier must hash to the code_challenge");
  const m = await me(r.sessionCookie); assert.deepEqual([m.role, m.status, m.name], ["owner", "approved", "Morgan"]);
});
test("any other verified Google account starts pending and sees nothing", async () => {
  const r = await login({ claims: { email: "stranger@test.invalid" } }); assert.equal(r.cb.status, 302); const m = await me(r.sessionCookie); assert.deepEqual([m.role, m.status, m.agents, m.rooms], ["member", "pending", [], []]);
  assert.equal((await fetch(`${O}/api/state`, { headers: { cookie: r.sessionCookie } })).status, 403);
});
test("the owner is bound by google_sub after the first login: a different Google account with the owner's email is a member", async () => {
  const again = await login({ claims: { email: OWNER, sub: "owner-sub-1" } }); assert.equal((await me(again.sessionCookie)).role, "owner");
  const other = await login({ claims: { email: OWNER, sub: "attacker-sub" } }); assert.equal((await me(other.sessionCookie)).role, "member");
});
test("state is single use: replaying a callback fails, and so does an unknown or missing state", async () => {
  const r = await login(); assert.equal(r.cb.status, 302);
  const replay = await fetch(`${O}/auth/google/callback?code=x&state=${r.state}`, { redirect: "manual", headers: { "cf-connecting-ip": r.ip } }); assert.equal(replay.status, 403);
  assert.equal((await login({ stateOverride: "never-issued" })).cb.status, 403); assert.equal((await login({ stateOverride: "" })).cb.status, 403);
});
test("the login is bound to the browser that started it: no cookie or a different state cookie is refused (and the state is burned)", async () => {
  assert.equal((await login({ cookie: "none" })).cb.status, 403); assert.equal((await login({ cookie: "other" })).cb.status, 403);
});
test("token checks: wrong nonce, audience, issuer, expired, future, missing claims are all refused", async () => {
  for (const claims of [{ nonce: "someone-elses" }, { aud: "another-client" }, { aud: [CLIENT, "x"], azp: "x" }, { iss: "https://evil.example" }, { exp: Math.floor(Date.now() / 1000) - 3600 }, { iat: Math.floor(Date.now() / 1000) + 9999 }, { sub: "" }, { email: undefined }]) {
    const r = await login({ claims: claims as Claims }); assert.equal(r.cb.status, 403, JSON.stringify(claims)); assert.equal(r.sessionCookie, "", JSON.stringify(claims)); }
});
test("email_verified must be the boolean true: false, the string 'true', 'false' and missing are refused", async () => {
  for (const v of [false, "true", "false", undefined, 1]) { const r = await login({ claims: { email_verified: v, email: "x@test.invalid" } }); assert.equal(r.cb.status, 403, String(v)); assert.equal(r.sessionCookie, ""); }
});
test("signature and algorithm: alg none, HS256 (public key as secret), a signature by another key, an unknown kid are refused", async () => {
  for (const o of [{ alg: "none" }, { alg: "HS256" }, { key: "evil" as const }, { kid: "unknown" }, { alg: "RS512" }]) { const r = await login(o); assert.equal(r.cb.status, 403, JSON.stringify(o)); assert.equal(r.sessionCookie, ""); }
});
test("a fresh session on every login: a cookie sent before login is never reused", async () => {
  const first = await login({ claims: { email: "fix@test.invalid", sub: "fix-sub" } }); const second = await login({ claims: { email: "fix@test.invalid", sub: "fix-sub" }, existing: first.sessionCookie });
  assert.notEqual(second.sessionCookie, first.sessionCookie); assert.notEqual(second.sessionCookie, ""); assert.equal((await me(second.sessionCookie)).id, (await me(first.sessionCookie)).id);
});
test("a disabled account cannot sign in", async () => {
  const r = await login({ claims: { email: "banned@test.invalid", sub: "ban-sub" } }); const id = (await me(r.sessionCookie)).id; new DatabaseSync(`${dir}/t${UI}.db`).prepare("update users set status = 'disabled' where id = ?").run(id);
  const again = await login({ claims: { email: "banned@test.invalid", sub: "ban-sub" } }); assert.equal(again.cb.status, 403); assert.equal(again.sessionCookie, "");
});
test("rate limits: start is limited per client, failed callbacks lock out that client, a good client is unaffected", async () => {
  const ip = nextIp(); let last = 0; for (let i = 0; i < 12; i++) { const s = await fetch(`${O}/auth/google/start`, { redirect: "manual", headers: { "cf-connecting-ip": ip } }); last = s.status; if (s.status === 429) { assert.ok(Number(s.headers.get("retry-after")) >= 1); break; } }
  assert.equal(last, 429);
  const bad = nextIp(); for (let i = 0; i < 5; i++) assert.equal((await login({ ip: bad, claims: { aud: "nope" } })).cb.status, 403);
  const cb = await fetch(`${O}/auth/google/callback?code=a&state=b`, { redirect: "manual", headers: { "cf-connecting-ip": bad } }); assert.equal(cb.status, 429);
  assert.equal((await login({ claims: { email: "fine@test.invalid" } })).cb.status, 302);
});
test("rate-limit key ignores X-Forwarded-For and a forged CF-Connecting-IP cannot be used when the tunnel is not trusted", async () => {
  const port = UI + 40; const p = start(port, { ORCIE_TRUST_TUNNEL: "0" }); try { await up(port); let blocked = 0;
    for (let i = 0; i < 14; i++) { const s = await fetch(`http://localhost:${port}/auth/google/start`, { redirect: "manual", headers: { "cf-connecting-ip": `9.9.9.${i}`, "x-forwarded-for": `8.8.8.${i}` } }); if (s.status === 429) blocked++; }
    assert.ok(blocked >= 3, "rotating forged client headers must not reset the limit"); } finally { p.kill(); }
});
test("fail closed: not configured -> 404; ORCIE_OWNER_EMAIL unset -> 503; no redirect target is taken from the request", async () => {
  const p1 = UI + 10, a = start(p1, { ORCIE_GOOGLE_CLIENT_ID: "" }); const p2 = UI + 20, b = start(p2, { ORCIE_OWNER_EMAIL: "" });
  try { await up(p1); await up(p2); assert.equal((await fetch(`http://localhost:${p1}/auth/google/start`, { redirect: "manual" })).status, 404); assert.equal((await fetch(`http://localhost:${p2}/auth/google/start`, { redirect: "manual" })).status, 503);
    const r = await login({ claims: { email: "r@test.invalid" } }); assert.equal(r.cb.headers.get("location"), "/"); } finally { a.kill(); b.kill(); }
});
test("startup refusals: a client-secret file readable by others, and the fake-Google endpoints in production", async () => {
  const refuses = (port: number, extra: Record<string, string>, home?: string) => new Promise<boolean>((res) => { const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env(port, { ...extra, ...(home ? { HOME: home } : {}) }), stdio: "ignore" }); const t = setTimeout(() => { p.kill(); res(false); }, 6000); p.on("exit", (c) => { clearTimeout(t); res(c !== 0); }); });
  const h2 = mkdtempSync(`${tmpdir()}/orcie-google2-`); mkdirSync(`${h2}/.orcie`, { recursive: true }); writeFileSync(`${h2}/.orcie/google-client-secret`, "x\n"); chmodSync(`${h2}/.orcie/google-client-secret`, 0o644);
  assert.equal(await refuses(UI + 50, {}, h2), true); assert.equal(await refuses(UI + 60, { NODE_ENV: "production" }), true);
});
test("audit: logins and denials are recorded, with no tokens, codes or secrets", async () => {
  const rows = new DatabaseSync(`${dir}/t${UI}.db`).prepare("select actor, action, target, detail from audit_log").all() as any[]; const acts = rows.map((r) => r.action);
  for (const a of ["login.ok", "login.denied", "owner.bound"]) assert.ok(acts.includes(a), a); const all = JSON.stringify(rows); assert.doesNotMatch(all, /s3cret-for-tests|code-0\.|eyJ/);
});

test("a Google that hangs does not hang the callback: the key/token fetch gives up after 5 seconds and the login fails cleanly", async () => {
  const { createServer: mk } = await import("node:http"); const slow = mk(() => {  }); await new Promise<void>((r) => slow.listen(0, "127.0.0.1", () => r())); const sp = (slow.address() as any).port;
  const port = UI + 70, p = start(port, { ORCIE_GOOGLE_TOKEN_URL: `http://127.0.0.1:${sp}/token` }); try { await up(port);
    const st = await fetch(`http://localhost:${port}/auth/google/start`, { redirect: "manual", headers: { "cf-connecting-ip": nextIp() } }); const state = new URL(st.headers.get("location")!).searchParams.get("state")!;
    const t0 = Date.now(); const cb = await fetch(`http://localhost:${port}/auth/google/callback?code=x&state=${state}`, { redirect: "manual", headers: { cookie: (st.headers.get("set-cookie") ?? "").split(";")[0], "cf-connecting-ip": nextIp() } });
    assert.equal(cb.status, 403); assert.ok(Date.now() - t0 < 8000, `took ${Date.now() - t0} ms`); } finally { p.kill(); slow.close(); slow.closeAllConnections?.(); }
});
