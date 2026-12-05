import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { request, createServer, type Server } from "node:http";
import { generateKeyPairSync, createSign, createHash, randomBytes, type KeyObject } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { freeBase, waitUp } from "./ports.ts";
import { appCodeStore, APP_CHALLENGE } from "../src/oidc.ts";

const PUB = "orcie.example.invalid", CLIENT = "app-test-client", OWNER = "owner@test.invalid", ORIGIN = `https://${PUB}`;
const dir = mkdtempSync(`${tmpdir()}/orcie-app-`), UI = await freeBase(), DB = `${dir}/t.db`;
const key = generateKeyPairSync("rsa", { modulusLength: 2048 }); const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
let fake: Server, FAKE = 0, srv: ChildProcess; const codes = new Map<string, string>();
before(async () => {
  fake = createServer((rq, rs) => { if (rq.url === "/jwks") return void rs.writeHead(200).end(JSON.stringify({ keys: [{ ...(key.publicKey.export({ format: "jwk" }) as object), kid: "k1", alg: "RS256", use: "sig" }] }));
    if (rq.url === "/token") { let b = ""; rq.on("data", (d) => b += d).on("end", () => { const c = codes.get(new URLSearchParams(b).get("code") ?? ""); rs.writeHead(c ? 200 : 400).end(JSON.stringify(c ? { id_token: c } : {})); }); return; } rs.writeHead(404).end(); });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", () => r())); FAKE = (fake.address() as any).port;
  mkdirSync(`${dir}/.orcie`, { recursive: true }); writeFileSync(`${dir}/.orcie/google-client-secret`, "s3cret\n"); chmodSync(`${dir}/.orcie/google-client-secret`, 0o600);
  srv = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { stdio: "ignore", env: { ...process.env, HOME: dir, PORT: String(UI), ORCIE_AGENT_PORT: String(UI + 1000), ORCIE_API_PORT: String(UI + 2000), ORCIE_DB: DB, ORCIE_SECRET_FILE: `${dir}/secret`, ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`,
    ORCIE_PUBLIC_HOST: PUB, ORCIE_TRUST_TUNNEL: "1", ORCIE_OWNER_EMAIL: OWNER, ORCIE_GOOGLE_CLIENT_ID: CLIENT, ORCIE_GOOGLE_TEST_ENDPOINTS: "1", ORCIE_GOOGLE_AUTH_URL: `http://127.0.0.1:${FAKE}/auth`, ORCIE_GOOGLE_TOKEN_URL: `http://127.0.0.1:${FAKE}/token`, ORCIE_GOOGLE_JWKS_URL: `http://127.0.0.1:${FAKE}/jwks` } });
  await waitUp(`http://127.0.0.1:${UI}/healthz`);
});
after(() => { srv?.kill(); fake?.close(); });

type R = { status: number; headers: Record<string, any>; text: string; json: () => any };
const req = (host: string, path: string, o: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => new Promise<R>((res, rej) => {
  const h: Record<string, string> = { host, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...o.headers };
  const r = request({ host: "127.0.0.1", port: UI, path, method: o.method ?? "GET", headers: h, setHost: false }, (x) => { let t = ""; x.on("data", (d) => t += d).on("end", () => res({ status: x.statusCode ?? 0, headers: x.headers, text: t, json: () => JSON.parse(t) })); });
  r.on("error", rej); if (o.body !== undefined) r.write(JSON.stringify(o.body)); r.end(); });
const setCookies = (r: R) => ([] as string[]).concat(r.headers["set-cookie"] ?? []);
let n = 0; const ip = () => ({ "cf-connecting-ip": `10.9.${Math.floor(++n / 250)}.${n % 250}` });
const pkce = () => { const verifier = randomBytes(48).toString("base64url"); return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }; };
async function login(query: string, o: { email?: string; sub?: string; ip?: Record<string, string> } = {}) {
  const hdr = o.ip ?? ip(), st = await req(PUB, `/auth/google/start${query}`, { headers: hdr }); if (st.status !== 302) return { st, cb: null as R | null };
  const loc = new URL(st.headers.location), state = loc.searchParams.get("state")!, nonce = loc.searchParams.get("nonce")!, now = Math.floor(Date.now() / 1000);
  const c = { iss: "https://accounts.google.com", aud: CLIENT, sub: o.sub ?? "owner-sub", email: o.email ?? OWNER, email_verified: true, name: "Morgan", nonce, iat: now, exp: now + 600 };
  const signing = `${b64({ alg: "RS256", kid: "k1" })}.${b64(c)}`, code = `c-${Math.random()}`; codes.set(code, `${signing}.${createSign("RSA-SHA256").update(signing).sign(key.privateKey as KeyObject).toString("base64url")}`);
  const oauth = setCookies(st).map((x) => x.split(";")[0]).find((x) => x.startsWith("__Host-orcie_oauth="))!;
  return { st, cb: await req(PUB, `/auth/google/callback?code=${code}&state=${state}`, { headers: { cookie: oauth, ...hdr } }) };
}
const exchange = (body: unknown, extra: Record<string, string> = {}, host = PUB) => req(host, "/auth/app/exchange", { method: "POST", body, headers: { origin: ORIGIN, ...ip(), ...extra } });
const appCode = (cb: R) => new URL(cb.headers.location).searchParams.get("code")!;

test("app sign-in end to end: Google -> orcie://auth?code (no session in the browser) -> exchange with the verifier -> normal session + CSRF; the owner still needs 2FA", async () => {
  const { verifier, challenge } = pkce(), { st, cb } = await login(`?app=1&challenge=${challenge}`); assert.equal(st.status, 302); assert.equal(cb!.status, 302);
  assert.match(cb!.headers.location, /^orcie:\/\/auth\?code=[\w-]{40,}$/); assert.equal(setCookies(cb!).some((c) => /sid=/.test(c)), false, "the browser must not get a session on the app path");
  const ex = await exchange({ code: appCode(cb!), verifier }); assert.equal(ex.status, 200); const sid = setCookies(ex).find((c) => c.startsWith("__Host-orcie_sid="))!; assert.match(sid, /Secure; ?|; Secure/); assert.match(sid, /HttpOnly/);
  const me = await req(PUB, "/api/me", { headers: { cookie: sid.split(";")[0] } }); assert.equal(me.status, 200); assert.equal(me.json().role, "owner"); assert.equal(me.json().csrf, ex.json().csrf); assert.equal(ex.json().ok, true);
  const state = await req(PUB, "/api/state", { headers: { cookie: sid.split(";")[0] } }); assert.equal(state.status, 403); assert.equal(state.json().mfa === "verify" || state.json().mfa === "enroll", true, "owner is still behind 2FA");
});
test("the code is single use, and a wrong verifier burns it (no guessing): the right verifier afterwards fails too", async () => {
  const a = pkce(), r1 = await login(`?app=1&challenge=${a.challenge}`), code = appCode(r1.cb!);
  assert.equal((await exchange({ code, verifier: pkce().verifier })).status, 403); assert.equal((await exchange({ code, verifier: a.verifier })).status, 403, "burned by the wrong attempt");
  const b = pkce(), r2 = await login(`?app=1&challenge=${b.challenge}`), c2 = appCode(r2.cb!); assert.equal((await exchange({ code: c2, verifier: b.verifier })).status, 200); assert.equal((await exchange({ code: c2, verifier: b.verifier })).status, 403, "replay");
});
test("a code is bound to its challenge: another app's verifier (or a code from another flow) does not work", async () => {
  const a = pkce(), b = pkce(), ra = await login(`?app=1&challenge=${a.challenge}`), rb = await login(`?app=1&challenge=${b.challenge}`);
  assert.equal((await exchange({ code: appCode(ra.cb!), verifier: b.verifier })).status, 403); assert.equal((await exchange({ code: appCode(rb.cb!), verifier: b.verifier })).status, 200);
});
test("start refuses a malformed or missing challenge, and the plain web path never produces an orcie:// redirect (a challenge without app=1 is ignored)", async () => {
  for (const q of ["?app=1", "?app=1&challenge=", "?app=1&challenge=short", `?app=1&challenge=${"a".repeat(44)}`, `?app=1&challenge=${"a".repeat(42)}!`]) assert.equal((await req(PUB, `/auth/google/start${q}`, { headers: ip() })).status, 400, q);
  const web = await login(`?challenge=${pkce().challenge}`); assert.equal(web.cb!.headers.location, "/"); assert.ok(setCookies(web.cb!).some((c) => c.startsWith("__Host-orcie_sid=")));
  const web2 = await login("?app=0&challenge=" + pkce().challenge); assert.equal(web2.cb!.headers.location, "/");
});
test("exchange input and request checks: bad bodies, missing/foreign Origin, wrong Host, no session from failures, GET refused", async () => {
  for (const b of [{}, { code: "x" }, { verifier: "x" }, { code: 1, verifier: 2 }, { code: ["a"], verifier: "b".repeat(50) }, { code: "x", verifier: "short" }]) assert.equal((await exchange(b)).status, 403, JSON.stringify(b));
  const p = pkce(), r = await login(`?app=1&challenge=${p.challenge}`), code = appCode(r.cb!), body = { code, verifier: p.verifier };
  assert.equal((await req(PUB, "/auth/app/exchange", { method: "POST", body, headers: ip() })).status, 403, "no Origin");
  assert.equal((await exchange(body, { origin: "https://evil.example" })).status, 403); assert.equal((await exchange(body, {}, "evil.example")).status, 403);
  assert.equal((await req(PUB, "/auth/app/exchange", { headers: ip() })).status === 200, false);
  const ex = await exchange(body); assert.equal(ex.status, 200, "the refused attempts above must not have burned the code"); assert.equal(setCookies(await exchange({ code: "nope", verifier: p.verifier })).some((c) => /sid=/.test(c)), false);
});
test("exchange is rate limited per client: repeated bad attempts get 429 with Retry-After", async () => {
  const hdr = ip(); let last: R | null = null; for (let i = 0; i < 8; i++) last = await exchange({ code: `bad${i}`, verifier: "v".repeat(50) }, hdr);
  assert.equal(last!.status, 429); assert.ok(Number(last!.headers["retry-after"]) > 0);
});
test("exchange takes exactly {code, verifier}; the session is labelled Orcie iOS by the server; audit rows hold no code or verifier", async () => {
  const p = pkce(), r = await login(`?app=1&challenge=${p.challenge}`), code = appCode(r.cb!);
  assert.equal((await exchange({ code, verifier: p.verifier, extra: 1 })).status, 403); const p2 = pkce(), r2 = await login(`?app=1&challenge=${p2.challenge}`), c2 = appCode(r2.cb!);
  const ex = await exchange({ code: c2, verifier: p2.verifier }, { "user-agent": "something-else" }); assert.equal(ex.status, 200);
  const db = new DatabaseSync(DB), ua = (db.prepare("select ua from sessions order by rowid desc limit 1").get() as any).ua, rows = JSON.stringify(db.prepare("select * from audit_log").all()); db.close();
  assert.equal(ua, "Orcie iOS"); assert.match(rows, /app\.code\.issued/); assert.match(rows, /app exchange/); for (const secret of [code, c2, p.verifier, p2.verifier]) assert.equal(rows.includes(secret), false);
});
test("a user disabled between the Google step and the exchange gets no session", async () => {
  const p = pkce(), r = await login(`?app=1&challenge=${p.challenge}`, { email: "late@test.invalid", sub: "late-sub" }), db = new DatabaseSync(DB); db.prepare("update users set status='disabled' where email = ?").run("late@test.invalid"); db.close();
  assert.equal((await exchange({ code: appCode(r.cb!), verifier: p.verifier })).status, 403);
});
test("a pending member can exchange but sees nothing (same as the web login)", async () => {
  const p = pkce(), r = await login(`?app=1&challenge=${p.challenge}`, { email: "newbie@test.invalid", sub: "newbie-sub" }), ex = await exchange({ code: appCode(r.cb!), verifier: p.verifier }); assert.equal(ex.status, 200); assert.equal(ex.json().status, "pending");
  assert.equal((await req(PUB, "/api/state", { headers: { cookie: setCookies(ex)[0].split(";")[0] } })).status, 403);
});
test("appCodeStore: expires after 60 s, is capped, and only accepts a well-formed verifier", () => {
  let t = 0; const s = appCodeStore(60e3, () => t), v = "v".repeat(50), ch = createHash("sha256").update(v).digest("base64url");
  const c1 = s.create(7, ch); assert.equal(s.redeem(c1, v), 7); const c2 = s.create(7, ch); t = 61e3; assert.equal(s.redeem(c2, v), null);
  t = 0; const c3 = s.create(7, ch); assert.equal(s.redeem(c3, "v".repeat(10)), null); assert.equal(APP_CHALLENGE.test(ch), true); for (let i = 0; i < 1001; i++) s.create(1, ch); assert.throws(() => s.create(1, ch), /too many/);
});
test("http->https: plain http at the edge (CF-Visitor) is redirected to the configured https name before anything is served; https and no header are served as before", async () => {
  const http = { "cf-visitor": '{"scheme":"http"}' };
  const r = await req(PUB, "/", { headers: http }); assert.equal(r.status, 308); assert.equal(r.headers.location, `https://${PUB}/`); assert.equal(r.text, "");
  const s = await req(PUB, "/auth/google/start", { headers: { ...http, ...ip() } }); assert.equal(s.status, 308); assert.equal(s.headers.location, `https://${PUB}/auth/google/start`); assert.equal(setCookies(s).length, 0, "no sign-in started over http");
  const q = await req(PUB, "/room/x?evil=1", { headers: http }); assert.equal(q.headers.location, `https://${PUB}/room/x`, "query dropped");
  assert.equal((await req(PUB, "/", { headers: { "cf-visitor": '{"scheme":"https"}' } })).status, 200); assert.equal((await req(PUB, "/")).status, 200); assert.equal((await req(PUB, "/", { headers: { "cf-visitor": "garbage" } })).status, 200);
  assert.equal((await req("evil.example", "/", { headers: http })).status, 403, "a foreign Host is refused, never redirected"); assert.equal((await req(PUB, "/x//y", { headers: http })).status, 400);
});
