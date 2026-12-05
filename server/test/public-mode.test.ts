import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import { createServer, type Server } from "node:http";
import { generateKeyPairSync, createSign, createHash, type KeyObject } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { freeBase, waitUp } from "./ports.ts";
import { parsePublicHost, guard, wsGuard, isPublicHost } from "../src/guard.ts";

const PUB = "orcie.example.invalid", CLIENT = "public-test-client", OWNER = "owner@test.invalid";
const dir = mkdtempSync(`${tmpdir()}/orcie-public-`), base = await freeBase(), UI = base;
const key = generateKeyPairSync("rsa", { modulusLength: 2048 }); const b64 = (o: unknown) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
let fake: Server, FAKE = 0; const codes = new Map<string, { jwt: string; challenge: string }>(); const procs: ChildProcess[] = []; let TOKEN = "";
const env = (port: number, extra: Record<string, string> = {}) => ({ ...process.env, HOME: dir, PORT: String(port), ORCIE_AGENT_PORT: String(port + 1000), ORCIE_API_PORT: String(port + 2000), ORCIE_DB: `${dir}/t${port}.db`, ORCIE_SECRET_FILE: `${dir}/secret`, ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`,
  ORCIE_PUBLIC_HOST: PUB, ORCIE_TRUST_TUNNEL: "1", ORCIE_OWNER_EMAIL: OWNER, ORCIE_GOOGLE_CLIENT_ID: CLIENT, ORCIE_GOOGLE_TEST_ENDPOINTS: "1", ORCIE_GOOGLE_AUTH_URL: `http://127.0.0.1:${FAKE}/auth`, ORCIE_GOOGLE_TOKEN_URL: `http://127.0.0.1:${FAKE}/token`, ORCIE_GOOGLE_JWKS_URL: `http://127.0.0.1:${FAKE}/jwks`, ...extra });
const start = (port: number, extra: Record<string, string> = {}) => { const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env(port, extra), stdio: "ignore" }); procs.push(p); return p; };
before(async () => {
  fake = createServer((req, res) => { if (req.url === "/jwks") return void res.writeHead(200).end(JSON.stringify({ keys: [{ ...(key.publicKey.export({ format: "jwk" }) as object), kid: "k1", alg: "RS256", use: "sig" }] }));
    if (req.url === "/token") { let b = ""; req.on("data", (d) => b += d).on("end", () => { const c = codes.get(new URLSearchParams(b).get("code") ?? ""); res.writeHead(c ? 200 : 400).end(JSON.stringify(c ? { id_token: c.jwt } : {})); }); return; } res.writeHead(404).end(); });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", () => r())); FAKE = (fake.address() as any).port;
  mkdirSync(`${dir}/.orcie`, { recursive: true }); writeFileSync(`${dir}/.orcie/google-client-secret`, "s3cret\n"); chmodSync(`${dir}/.orcie/google-client-secret`, 0o600);
  start(UI); await waitUp(`http://127.0.0.1:${UI}/healthz`); for (let j = 0; j < 50 && !existsSync(`${dir}/.orcie/api-token`); j++) await new Promise((r) => setTimeout(r, 100)); TOKEN = readFileSync(`${dir}/.orcie/api-token`, "utf8").trim();
});
after(() => { procs.forEach((p) => p.kill()); fake?.close(); });

type R = { status: number; headers: Record<string, any>; text: string; json: () => any };
const req = (host: string | null, path: string, o: { method?: string; headers?: Record<string, string>; body?: unknown; port?: number } = {}) => new Promise<R>((res, rej) => {
  const h: Record<string, string> = { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...o.headers }; if (host !== null) h.host = host;
  const r = request({ host: "127.0.0.1", port: o.port ?? UI, path, method: o.method ?? "GET", headers: h, setHost: false }, (x) => { let t = ""; x.on("data", (d) => t += d).on("end", () => res({ status: x.statusCode ?? 0, headers: x.headers, text: t, json: () => JSON.parse(t) })); });
  r.on("error", rej); if (o.body !== undefined) r.write(JSON.stringify(o.body)); r.end(); });
const setCookies = (r: R) => ([] as string[]).concat(r.headers["set-cookie"] ?? []);
const LOCAL = `localhost:${UI}`, ORIGIN = `https://${PUB}`;
let n = 0; const ip = () => ({ "cf-connecting-ip": `10.7.${Math.floor(++n / 250)}.${n % 250}` });
async function googleLogin(host: string, claims: Record<string, unknown> = {}) {
  const st = await req(host, "/auth/google/start", { headers: ip() }); assert.equal(st.status, 302); const loc = new URL(st.headers.location); const state = loc.searchParams.get("state")!, nonce = loc.searchParams.get("nonce")!;
  const now = Math.floor(Date.now() / 1000), c = { iss: "https://accounts.google.com", aud: CLIENT, sub: "owner-sub-fixed", email: OWNER, email_verified: true, name: "Morgan", nonce, iat: now, exp: now + 600, ...claims };
  const signing = `${b64({ alg: "RS256", kid: "k1" })}.${b64(c)}`; const sig = createSign("RSA-SHA256").update(signing).sign(key.privateKey as KeyObject).toString("base64url"); const code = `c-${Math.random()}`; codes.set(code, { jwt: `${signing}.${sig}`, challenge: "" });
  const oauth = setCookies(st).map((x) => x.split(";")[0]).find((x) => /^(__Host-)?orcie_oauth=/.test(x))!; const cb = await req(host, `/auth/google/callback?code=${code}&state=${state}`, { headers: { cookie: oauth, ...ip() } });
  return { st, cb, cookie: setCookies(cb).map((x) => x.split(";")[0]).find((x) => /sid=/.test(x)) ?? "" };
}

test("host name validation: only one exact DNS name is accepted (no scheme, port, path, wildcard, IP, trailing dot, single label)", () => {
  assert.equal(parsePublicHost(" ORCIE.Example.Com "), "orcie.example.com");
  for (const bad of ["", "localhost", "*.example.com", "https://orcie.example.com", "orcie.example.com:443", "orcie.example.com/", "orcie.example.com.", "1.2.3.4", "orcie..example.com", "-orcie.example.com", "orcie example.com", "orcie.example.com,evil.com", "a".repeat(300) + ".com", "orcie.example.123"]) assert.throws(() => parsePublicHost(bad), /exact host name/, bad);
});
test("guard unit: the public host pairs only with its https origin, local hosts only with their http origins, in both directions", () => {
  const g = (host: string, origin?: string) => guard(8080, { method: "POST", host, origin, contentType: "application/json" }, PUB);
  assert.equal(g(PUB, ORIGIN), null); assert.equal(g(PUB.toUpperCase(), ORIGIN), null); assert.equal(g("localhost:8080", "http://localhost:8080"), null);
  for (const [h, o] of [[PUB, `http://${PUB}`], [PUB, "http://localhost:8080"], [PUB, "https://evil.example"], [PUB, "null"], ["localhost:8080", ORIGIN], ["127.0.0.1:8080", ORIGIN]] as [string, string][]) assert.equal(g(h, o)?.status, 403, `${h} ${o}`);
  for (const h of [`${PUB}:443`, `${PUB}.`, `evil.${PUB}`, `${PUB}.evil.com`, `x${PUB}`, "evil.example", "", "localhost", "localhost:9999"]) assert.equal(g(h, ORIGIN)?.status, 403, h);
  assert.equal(guard(8080, { method: "GET", host: PUB }, undefined)?.status, 403, "without public mode configured, the public name is refused");
  const w = (host: string, origin: string, peer = "127.0.0.1") => wsGuard(8080, { host, origin, peer }, PUB); assert.equal(w(PUB, ORIGIN), null); assert.equal(w(PUB, "http://localhost:8080")?.status, 403); assert.equal(w(PUB, ORIGIN, "10.0.0.5")?.status, 403); assert.equal(isPublicHost(PUB, PUB), true); assert.equal(isPublicHost("evil", PUB), false);
});
test("startup is refused unless every guard is on: stub login, missing tunnel trust, non-loopback bind, missing owner, bad host", async () => {
  const refuses = (port: number, extra: Record<string, string>) => new Promise<boolean>((res) => { const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env(port, { ORCIE_DB: `${dir}/r${port}.db`, ...extra }), stdio: "ignore" }); const t = setTimeout(() => { p.kill(); res(false); }, 6000); p.on("exit", (c) => { clearTimeout(t); res(c !== 0); }); });
  const cases: Record<string, string>[] = [{ ORCIE_AUTH_STUB: "1" }, { ORCIE_TRUST_TUNNEL: "0" }, { ORCIE_HOST: "0.0.0.0" }, { ORCIE_OWNER_EMAIL: "" }, { ORCIE_PUBLIC_HOST: "*.example.com" }, { ORCIE_PUBLIC_HOST: "orcie.example.com:8443" }];
  for (let i = 0; i < cases.length; i++) assert.equal(await refuses(base + 500 + i * 3, cases[i]), true, JSON.stringify(cases[i]));
});
test("every Host that is not exactly the public name or a local name is refused (spoofing, subdomains, ports, trailing dot, missing)", async () => {
  for (const h of ["evil.example", `evil.${PUB}`, `${PUB}.evil.com`, `${PUB}:443`, `${PUB}.`, `x${PUB}`, "localhost", "localhost:9999", "127.0.0.1", "10.0.0.5:8080"]) assert.equal((await req(h, "/healthz")).status, 403, h);
  assert.equal((await req(PUB.toUpperCase(), "/healthz")).status, 200, "case does not matter"); assert.equal((await req(LOCAL, "/healthz")).status, 200, "the Mac itself still works");
});
test("through the public name: HSTS, CSP, no CORS, the sign-in page only, unauthenticated API is 401; on localhost there is no HSTS", async () => {
  const page = await req(PUB, "/"); assert.equal(page.status, 200); assert.match(page.headers["strict-transport-security"], /^max-age=31536000$/, "no includeSubDomains, no preload"); assert.match(page.headers["content-security-policy"], /script-src 'self'/); assert.equal(page.headers["access-control-allow-origin"], undefined);
  for (const p of ["/api/state", "/api/me", "/api/events", "/agents", "/api/vault", "/api/access/users"]) assert.equal((await req(PUB, p)).status, 401, p);
  assert.equal((await req(PUB, "/api/state", { headers: { origin: "https://evil.example" } })).headers["access-control-allow-origin"], undefined);
  const pre = await req(PUB, "/api/state", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "GET" } }); assert.ok(pre.status >= 400 && pre.headers["access-control-allow-origin"] === undefined);
  assert.equal((await req(LOCAL, "/")).headers["strict-transport-security"], undefined);
  assert.equal((await req(PUB, "/auth/stub", { method: "POST", body: { email: OWNER }, headers: { origin: ORIGIN } })).status, 404, "the test login does not exist");
});
test("local-only paths stay local: the service token, the owner link and its minting are refused through the public name", async () => {
  const auth = { authorization: `Bearer ${TOKEN}` };
  assert.equal((await req(LOCAL, "/api/state", { headers: auth })).status, 200, "sanity: on the Mac the service token works (it is not a session, so 2FA does not apply to it)");
  assert.notEqual((await req(PUB, "/api/state", { headers: auth })).status, 200); assert.equal((await req(PUB, "/api/state", { headers: { ...auth, "cf-connecting-ip": "1.2.3.4" } })).status, 401);
  assert.equal((await req(PUB, "/auth/owner-link/new", { method: "POST", body: {}, headers: { ...auth, origin: ORIGIN } })).status, 401, "cannot mint a link through the tunnel");
  const mint = await req(LOCAL, "/auth/owner-link/new", { method: "POST", body: {}, headers: auth }); assert.equal(mint.status, 200); const path = mint.json().url.replace(/^http:\/\/localhost:\d+/, "");
  assert.equal((await req(PUB, path)).status, 403, "the link cannot be redeemed through the tunnel"); assert.equal((await req(LOCAL, path)).status, 302, "and it was not burned by the refused attempt");
});
test("Google sign-in through the public name: Secure __Host- session cookie, Secure oauth cookie, https redirect_uri; on localhost the plain cookie and the localhost redirect", async () => {
  const r = await googleLogin(PUB); assert.equal(r.cb.status, 302);
  const redirect = new URL(r.st.headers.location).searchParams.get("redirect_uri"); assert.equal(redirect, `https://${PUB}/auth/google/callback`);
  const oauth = setCookies(r.st).find((x) => x.startsWith("__Host-orcie_oauth="))!; assert.ok(oauth, "the public sign-in state cookie is __Host-orcie_oauth"); assert.match(oauth, /; Path=\/;/); assert.match(oauth, /; Secure/); assert.match(oauth, /HttpOnly/); assert.match(oauth, /SameSite=Lax/); assert.doesNotMatch(oauth, /Domain=/);
  const sid = setCookies(r.cb).find((x) => x.startsWith("__Host-orcie_sid="))!; assert.ok(sid, "the public session cookie is __Host-orcie_sid"); assert.match(sid, /^__Host-orcie_sid=[\w-]{40,}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/); assert.doesNotMatch(sid, /Domain=/);
  const local = await req(LOCAL, "/auth/google/start", { headers: ip() }); assert.equal(new URL(local.headers.location).searchParams.get("redirect_uri"), `http://localhost:${UI}/auth/google/callback`);
});
test("the public session works only on the public name, requires the second factor, and CSRF/Origin are enforced for https://public only", async () => {
  const r = await googleLogin(PUB); const cookie = r.cookie; assert.match(cookie, /^__Host-orcie_sid=/);
  const me = await req(PUB, "/api/me", { headers: { cookie } }); assert.equal(me.status, 200); const m = me.json(); assert.deepEqual([m.role, m.mfaRequired, m.mfaOk], ["owner", true, false]); assert.equal(me.headers["cache-control"], "no-store");
  const gated = await req(PUB, "/api/state", { headers: { cookie } }); assert.equal(gated.status, 403); assert.deepEqual(gated.json(), { error: "2fa required", mfa: "enroll" });
  const post = (origin: string | null, csrf: string | null, host = PUB) => req(host, "/api/mfa/enroll/start", { method: "POST", body: {}, headers: { cookie, ...(origin ? { origin } : {}), ...(csrf ? { "x-csrf": csrf } : {}) } });
  assert.equal((await post(null, m.csrf)).status, 403, "no Origin"); assert.equal((await post(`http://${PUB}`, m.csrf)).status, 403, "http origin"); assert.equal((await post("https://evil.example", m.csrf)).status, 403); assert.equal((await post("http://localhost:" + UI, m.csrf)).status, 403, "a local origin cannot drive the public name");
  assert.equal((await post(ORIGIN, null)).status, 403, "no CSRF token"); assert.equal((await post(ORIGIN, "wrong")).status, 403); assert.equal((await post(ORIGIN, m.csrf)).status, 200, "the exact https origin with the token works");
  assert.equal((await req(LOCAL, "/api/me", { headers: { cookie } })).status, 401, "the __Host- cookie is not a session on the local name");
  assert.equal((await req(PUB, "/api/me", { headers: { cookie: cookie.replace("__Host-orcie_sid", "orcie_sid") } })).status, 401, "the plain-named cookie is not accepted on the public name");
});
test("the websocket upgrade through the public name needs the https origin and an owner session that passed 2FA", async () => {
  const up = (host: string, origin: string | null, cookie?: string) => new Promise<number>((res) => { const r = request({ host: "127.0.0.1", port: UI, path: "/api/agents/x/browser/vnc-ws", setHost: false, headers: { host, connection: "Upgrade", upgrade: "websocket", ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}), "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" } }, (x) => { x.resume(); res(x.statusCode ?? 0); }); r.on("upgrade", (x, s) => { s.destroy(); res(x.statusCode ?? 0); }); r.on("error", () => res(0)); r.end(); });
  const { cookie } = await googleLogin(PUB);
  assert.equal(await up(PUB, "https://evil.example", cookie), 403); assert.equal(await up(PUB, null, cookie), 403); assert.equal(await up(PUB, `http://${PUB}`, cookie), 403); assert.equal(await up("evil.example", ORIGIN, cookie), 403);
  assert.equal(await up(PUB, ORIGIN), 401, "no session"); assert.equal(await up(PUB, ORIGIN, cookie), 401, "owner without the second factor");
  assert.equal((await req(LOCAL, "/healthz")).status, 200, "still alive after all of that");
});
test("rate limits key on the real client behind the tunnel: one visitor cannot exhaust everyone's sign-in starts", async () => {
  const A = { "cf-connecting-ip": "203.0.113.7" }, B = { "cf-connecting-ip": "203.0.113.8" }; let blocked = 0; for (let i = 0; i < 14; i++) if ((await req(PUB, "/auth/google/start", { headers: A })).status === 429) blocked++;
  assert.ok(blocked >= 3); assert.equal((await req(PUB, "/auth/google/start", { headers: B })).status, 302, "another visitor is unaffected");
});

test("planted cookies are ignored on the public name: a sibling subdomain cannot fix a session or a sign-in state (unprefixed names)", async () => {
  const { cookie } = await googleLogin(PUB); const value = cookie.split("=")[1];
  assert.equal((await req(PUB, "/api/me", { headers: { cookie: `orcie_sid=${value}` } })).status, 401, "a valid session value under the plain name is not accepted");
  assert.equal((await req(PUB, "/api/me", { headers: { cookie: `orcie_sid=planted; __Host-orcie_sid=${value}` } })).status, 200, "the prefixed cookie still wins");
  const st = await req(PUB, "/auth/google/start", { headers: ip() }); const state = new URL(st.headers.location).searchParams.get("state")!;
  const cb = await req(PUB, "/auth/google/callback?code=x&state=" + state, { headers: { cookie: `orcie_oauth=${state}`, ...ip() } }); assert.equal(cb.status, 403, "a planted plain-named state cookie does not bind the login");
});
test("a state created for one redirect is refused at the other (public vs local), and is burned", async () => {
  const st = await req(PUB, "/auth/google/start", { headers: ip() }); const state = new URL(st.headers.location).searchParams.get("state")!;
  const cb = await req(LOCAL, "/auth/google/callback?code=x&state=" + state, { headers: { cookie: `orcie_oauth=${state}`, ...ip() } }); assert.equal(cb.status, 403);
  const again = await req(PUB, "/auth/google/callback?code=x&state=" + state, { headers: { cookie: `__Host-orcie_oauth=${state}`, ...ip() } }); assert.equal(again.status, 403, "burned by the first attempt");
  const loc = await req(LOCAL, "/auth/google/start", { headers: ip() }); const ls = new URL(loc.headers.location).searchParams.get("state")!; assert.equal((await req(PUB, "/auth/google/callback?code=x&state=" + ls, { headers: { cookie: `__Host-orcie_oauth=${ls}`, ...ip() } })).status, 403, "and the other way round");
});
test("in public mode the real client address is trusted only for requests through the public name: rotating CF-Connecting-IP on a direct local request does not reset a limit", async () => {
  let blocked = 0; for (let i = 0; i < 14; i++) if ((await req(LOCAL, "/auth/google/start", { headers: { "cf-connecting-ip": `198.51.100.${i}` } })).status === 429) blocked++;
  assert.ok(blocked >= 3, `only ${blocked} blocked: rotating the header must not help on the local path`);
});
test("raw request oddities: X-Forwarded-Host is never trusted, an absolute-URI request line and a duplicate Host are refused", async () => {
  assert.equal((await req("evil.example", "/healthz", { headers: { "x-forwarded-host": PUB } })).status, 403, "a forwarded host cannot make a foreign Host acceptable");
  assert.equal((await req(PUB, "/healthz", { headers: { "x-forwarded-host": "evil.example" } })).status, 200, "and is simply ignored when the real Host is right");
  const { connect } = await import("node:net"); const raw = (data: string) => new Promise<string>((res) => { const s = connect(UI, "127.0.0.1", () => s.write(data)); let t = ""; s.on("data", (d) => t += d).on("end", () => res(t)).on("error", () => res(t)); setTimeout(() => { s.destroy(); res(t); }, 1500); });
  assert.match(await raw(`GET http://evil.example/api/state HTTP/1.1\r\nHost: ${PUB}\r\nConnection: close\r\n\r\n`), /HTTP\/1\.1 (400|403)/);
  assert.match(await raw(`GET /healthz HTTP/1.1\r\nHost: ${PUB}\r\nHost: evil.example\r\nConnection: close\r\n\r\n`), /HTTP\/1\.1 (400|403)/);
});
test("member sending in public mode needs a second deliberate switch; with it the server starts", async () => {
  const run = (port: number, extra: Record<string, string>) => new Promise<{ exited: boolean }>((res) => { const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env(port, { ORCIE_DB: `${dir}/m${port}.db`, ...extra }), stdio: "ignore" }); const t = setTimeout(() => { p.kill(); res({ exited: false }); }, 5000); p.on("exit", (c) => { clearTimeout(t); res({ exited: c !== 0 }); }); });
  assert.equal((await run(base + 700, { ORCIE_MEMBER_SEND: "1" })).exited, true, "refused without the confirmation");
  assert.equal((await run(base + 710, { ORCIE_MEMBER_SEND: "1", ORCIE_ALLOW_PUBLIC_MEMBER_SEND: "1" })).exited, false, "starts with it");
});
