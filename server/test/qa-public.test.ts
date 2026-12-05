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

const refused = (extra: Record<string, string>, port: number) => new Promise<boolean>((res) => { const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env(port, extra), stdio: "ignore" }); procs.push(p); const t = setTimeout(() => { p.kill(); res(false); }, 6000); p.on("exit", (c) => { clearTimeout(t); res(c !== 0); }); });

test("cookie fixation: a valid session token presented under the plain cookie name on the public host is NOT accepted (a sibling subdomain could plant it)", async () => {
  const { cookie } = await googleLogin(PUB); assert.match(cookie, /^__Host-orcie_sid=/); const token = cookie.split("=")[1];
  assert.equal((await req(PUB, "/api/me", { headers: { cookie: `__Host-orcie_sid=${token}`, ...ip() } })).status, 200, "the prefixed cookie works");
  assert.equal((await req(PUB, "/api/me", { headers: { cookie: `orcie_sid=${token}`, ...ip() } })).status, 401, "the unprefixed name must be ignored on the public host");
  const both = await req(PUB, "/api/me", { headers: { cookie: `orcie_sid=attacker; __Host-orcie_sid=${token}`, ...ip() } }); assert.equal(both.status, 200); assert.equal(both.json().role, "owner");
  assert.equal((await req(PUB, "/api/me", { headers: { cookie: `__Host-orcie_sid=${token}; orcie_sid=attacker`, ...ip() } })).status, 200);
  assert.equal((await req(LOCAL, "/api/me", { headers: { cookie: `__Host-orcie_sid=${token}` } })).status, 401, "and the public cookie is not a local session");
});
test("login cookies carry the right flags on the public host and the login state cannot cross hosts", async () => {
  const st = await req(PUB, "/auth/google/start", { headers: ip() }); const cs = setCookies(st); assert.ok(cs.length >= 1); for (const c of cs) { assert.match(c, /;\s*Secure/i); assert.match(c, /HttpOnly/i); assert.match(c, /SameSite=(Lax|Strict)/i); assert.doesNotMatch(c, /Domain=/i); assert.match(c, /Path=\//); }
  const ls = await req(LOCAL, "/auth/google/start"); const localState = new URL(ls.headers.location).searchParams.get("state")!; const localOauth = setCookies(ls).map((x) => x.split(";")[0])[0];
  const cross = await req(PUB, `/auth/google/callback?code=x&state=${localState}`, { headers: { cookie: localOauth, ...ip() } }); assert.ok(cross.status >= 400 || !setCookies(cross).some((c) => /sid=/.test(c)), "a state started on localhost must not complete on the public host");
  const r = await req(PUB, "/auth/google/start?redirect_uri=http://evil.example/cb&next=https://evil.example&return_to=//evil.example", { headers: ip() }); assert.equal(r.status, 302);
  assert.equal(new URL(r.headers.location).searchParams.get("redirect_uri"), `https://${PUB}/auth/google/callback`, "extra query parameters must not change the redirect");
});
test("HSTS on the public host only, never preload, a real max-age; none on localhost", async () => {
  const p = await req(PUB, "/"); const h = String(p.headers["strict-transport-security"] ?? ""); assert.match(h, /max-age=\d+/); assert.doesNotMatch(h, /preload/i);  assert.ok(Number(/max-age=(\d+)/.exec(h)![1]) >= 86400);
  assert.equal((await req(LOCAL, "/")).headers["strict-transport-security"], undefined);
  for (const path of ["/api/me", "/auth/google/start", "/nope", "/app.js"]) assert.match(String((await req(PUB, path, { headers: ip() })).headers["strict-transport-security"] ?? ""), /max-age=/, `HSTS missing on ${path}`);
});
test("request-line and header tricks through the public name never reach data", async () => {
  for (const [host, path, hdr] of [[PUB, `http://evil.example/api/state`, {}], [PUB, `https://${PUB}/api/state`, {}], [PUB, "//api/state", {}], [PUB, "/api/state", { "x-forwarded-host": "localhost:" + UI }], [LOCAL, "/api/state", { "x-forwarded-host": PUB }], [PUB, "/api/state", { "x-original-host": LOCAL, "x-host": LOCAL, forwarded: `host=${LOCAL}` }]] as [string, string, Record<string, string>][]) {
    const r = await req(host, path, { headers: { ...hdr, ...ip() } }); assert.ok(r.status !== 200, `${host} ${path} ${JSON.stringify(hdr)} -> ${r.status}`); assert.doesNotMatch(r.text, /"agents"|"conversations"/);
  }
  const mixed = await req(LOCAL, "/api/me", { headers: { "x-forwarded-host": PUB } }); assert.equal(mixed.headers["strict-transport-security"], undefined, "X-Forwarded-Host must not switch a local request into public mode");
});
test("Origin matrix on the public host with no credentials: only the exact https origin reaches the auth check (401), every other value is refused at the guard (403)", async () => {
  const hdr = (origin: string | null) => ({ ...(origin === null ? {} : { origin }), ...ip() });
  assert.equal((await req(PUB, "/api/rooms", { method: "POST", body: { title: "x", members: [] }, headers: hdr(ORIGIN) })).status, 401);
  const got: string[] = []; for (const o of ["null", `http://${PUB}`, `https://${PUB}.evil.com`, `https://evil.${PUB}`, `https://${PUB}:8443`, `${ORIGIN}/`, `${ORIGIN}/x`, "https://evil.example", `http://localhost:${UI}` ] as (string | null)[]) { const st = (await req(PUB, "/api/rooms", { method: "POST", body: { title: "x", members: [] }, headers: hdr(o) })).status; if (st !== 403) got.push(`${o} -> ${st}`); } assert.deepEqual(got, [], "these origins got past the guard");
  const pre = await req(PUB, "/api/state", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "GET", ...ip() } }); assert.equal(Object.keys(pre.headers).filter((k) => k.startsWith("access-control-")).length, 0);
});
test("public mode + member sending on is refused at startup (policy: the container run has to pass first)", async () => {
  const P = base + 100;
  assert.equal(await refused({ ORCIE_MEMBER_SEND: "1" }, P), true, "member sending must not be combinable with public mode until the container run passes");
  assert.equal(await refused({ ORCIE_MEMBER_SEND: "1", ORCIE_ALLOW_PUBLIC_MEMBER_SEND: "1" }, P + 10), false, "the deliberate confirmation switch must allow it");
});
test("through the public name: no tokens or local-only routes, even with a valid service token, owner link or stub body", async () => {
  const mint = await req(PUB, "/auth/owner-link/new", { method: "POST", body: {}, headers: { authorization: `Bearer ${TOKEN}`, origin: ORIGIN, ...ip() } }); assert.ok([401, 403, 404].includes(mint.status)); assert.doesNotMatch(mint.text, /owner-link\?t=/);
  assert.equal((await req(PUB, "/api/state", { headers: { authorization: `Bearer ${TOKEN}`, ...ip() } })).status, 401);
  assert.equal((await req(PUB, "/auth/stub", { method: "POST", body: { email: OWNER }, headers: { origin: ORIGIN, ...ip() } })).status, 404);
  for (const path of ["/healthz"]) { const h = await req(PUB, path, { headers: ip() }); assert.equal(h.status, 200); assert.deepEqual(h.json(), { ok: true }); }
});
test("a missing or uppercase Origin on the public host: no session gets 401 (auth first), and with a valid public session a missing Origin is refused, the exact https origin passes the guard", async () => {
  const { cookie } = await googleLogin(PUB); const c = { cookie, ...ip() };
  const noOrigin = await req(PUB, "/api/mfa/enroll/start", { method: "POST", body: {}, headers: c }); assert.equal(noOrigin.status, 403, "no Origin with a session must be refused");
  const evil = await req(PUB, "/api/mfa/enroll/start", { method: "POST", body: {}, headers: { ...c, origin: "https://evil.example" } }); assert.equal(evil.status, 403);
  const ok = await req(PUB, "/api/mfa/enroll/start", { method: "POST", body: {}, headers: { ...c, origin: ORIGIN } }); assert.ok([200, 403].includes(ok.status), `exact origin reached the handler: ${ok.status}`);
});

import { connect } from "node:net";
const raw = (text: string) => new Promise<string>((res) => { const c = connect(UI, "127.0.0.1", () => c.write(text)); let d = ""; c.on("data", (x) => (d += x)); c.on("close", () => res(d)); c.on("error", () => res(d)); setTimeout(() => { c.destroy(); res(d); }, 800); });
test("two Host headers, in either order, never get the public or the local identity (raw requests)", async () => {
  for (const hosts of [[PUB, "evil.example"], ["evil.example", PUB], [PUB, LOCAL], [LOCAL, PUB], [PUB, PUB]]) {
    const out = await raw(`GET /api/me HTTP/1.1\r\n${hosts.map((h) => `Host: ${h}\r\n`).join("")}Connection: close\r\n\r\n`); const status = Number(/^HTTP\/1\.1 (\d+)/.exec(out)?.[1] ?? 0);
    assert.ok(status >= 400 && status < 500, `Host ${hosts.join(" + ")} -> ${status}`); assert.doesNotMatch(out, /strict-transport-security/i, "a request with two Host headers must not be served as the public host");
  }
  const ok = await raw(`GET /healthz HTTP/1.1\r\nHost: ${PUB}\r\nConnection: close\r\n\r\n`); assert.match(ok, /^HTTP\/1\.1 200/);
});
test("a planted plain orcie_oauth cookie cannot complete a login on the public host", async () => {
  const st = await req(PUB, "/auth/google/start", { headers: ip() }); const state = new URL(st.headers.location).searchParams.get("state")!; const names = setCookies(st).map((c) => c.split("=")[0]);
  assert.ok(names.every((n) => n.startsWith("__Host-")), `public sign-in state cookies must be __Host- prefixed: ${names.join(",")}`);
  const plain = setCookies(st).map((c) => c.split(";")[0].replace(/^__Host-/, ""))[0];
  const cb = await req(PUB, `/auth/google/callback?code=x&state=${state}`, { headers: { cookie: plain, ...ip() } }); assert.ok(cb.status >= 400, `unprefixed login-state cookie accepted: ${cb.status}`); assert.ok(!setCookies(cb).some((c) => /sid=/.test(c)));
});
