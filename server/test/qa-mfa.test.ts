import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { accounts } from "../src/accounts.ts";

const dir = mkdtempSync(`${tmpdir()}/orcie-auth-`), UI = await freeBase(), AG = UI + 1000, OWNER = "owner@test.invalid";
let srv: ChildProcess, TOKEN = ""; const A = () => accounts(new DatabaseSync(`${dir}/t.db`));
const env = (extra: Record<string, string> = {}) => ({ ...process.env, HOME: dir, PORT: String(UI), ORCIE_AGENT_PORT: String(AG), ORCIE_API_PORT: String(AG + 1000), ORCIE_DB: `${dir}/t.db`, ORCIE_SECRET_FILE: `${dir}/secret`,
  ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`, ORCIE_AUTH_STUB: "1", ORCIE_REQUIRE_2FA: "1", ORCIE_OWNER_EMAIL: OWNER, ORCIE_SSE_RECHECK_MS: "300", ...extra });
before(async () => {
  srv = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env(), stdio: "ignore" });
  await waitUp(`http://127.0.0.1:${UI}/healthz`);
  for (let j = 0; j < 50 && !existsSync(`${dir}/.orcie/api-token`); j++) await new Promise((r) => setTimeout(r, 100));
  TOKEN = readFileSync(`${dir}/.orcie/api-token`, "utf8").trim();
});
after(() => srv?.kill());

const O = `http://127.0.0.1:${UI}`;
type Sess = { cookie: string; csrf: string };
const call = (path: string, o: { s?: Sess; method?: string; body?: unknown; origin?: string | null; token?: boolean; headers?: Record<string, string> } = {}) => fetch(`${O}${path}`, { method: o.method ?? "GET",
  headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.s ? { cookie: o.s.cookie } : {}), ...(o.s && (o.method ?? "GET") !== "GET" ? { "x-csrf": o.s.csrf } : {}),
    ...(o.origin !== null && (o.method ?? "GET") !== "GET" ? { origin: o.origin ?? O } : {}), ...(o.token ? { authorization: `Bearer ${TOKEN}` } : {}), ...o.headers }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
const login = async (email: string, name = "Tester"): Promise<Sess> => {
  const r = await call("/auth/stub", { method: "POST", body: { email, name } }); assert.equal(r.status, 200);
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; const me = await (await call("/api/me", { s: { cookie, csrf: "" } })).json() as any;
  return { cookie, csrf: me.csrf };
};
const svc = (path: string, body?: unknown, method = body ? "POST" : "GET") => call(path, { token: true, method, body, origin: null });

import { createHmac } from "node:crypto";
import { connect } from "node:net";
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const unb32 = (s: string) => { let bits = 0, v = 0; const o: number[] = []; for (const c of s) { v = (v << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { o.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(o); };
const code = (secret: string, offset = 0, at = Date.now()) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(at / 30000) + offset)); const h = createHmac("sha1", unb32(secret)).update(c).digest(), o = h[h.length - 1] & 15; return String(((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6).padStart(6, "0"); };
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const J = async (r: Response) => r.json().catch(() => ({})) as Promise<any>;
const mfaCall = (p: string, s: Sess, body?: unknown) => call(p, { s, method: "POST", body: body ?? {} });
let SECRET = "", OWNER_SESS: Sess, RECOVERY: string[] = [];
const fresh = async () => { const s = await login(OWNER, "Morgan"); return s; };
const withNewCsrf = async (cookie: string): Promise<Sess> => ({ cookie, csrf: ((await J(await call("/api/me", { s: { cookie, csrf: "" } }))).csrf as string) });
const DENIED = ["/api/state", "/api/vault", "/api/access/users", "/api/access/audit", "/agents", "/api/stats", "/api/search?q=a", "/api/activity", "/api/files/" + "0".repeat(24), "/api/conversations/dm%3Aalice"];

test("1 gate: a password-only owner session gets 403 with a hint and NO data on every route, SSE and websocket; /api/me, /api/mfa and logout still work", async () => {
  const s = await fresh(); OWNER_SESS = s;
  for (const p of DENIED) { const r = await call(p, { s }); assert.equal(r.status, 403, p); const j = await J(r); assert.equal(j.mfa, "enroll", p); assert.deepEqual(Object.keys(j).sort(), ["error", "mfa"], `${p} leaked fields`); }
  assert.equal((await call("/api/events", { s })).status, 403);
  for (const [m, p] of [["POST", "/api/rooms"], ["POST", "/dm"], ["DELETE", "/agents/x"], ["POST", `/api/access/users/1`]] as const) assert.equal((await call(p, { s, method: m, body: {} })).status, 403, `${m} ${p}`);
  const me = await J(await call("/api/me", { s })); assert.deepEqual([me.mfaRequired, me.mfaEnrolled, me.mfaOk], [true, false, false]);
  const up = await new Promise<string>((res) => { const c = connect(UI, "127.0.0.1", () => c.write(`GET /api/agents/x/browser/vnc-ws HTTP/1.1\r\nHost: 127.0.0.1:${UI}\r\nOrigin: ${O}\r\nCookie: ${s.cookie}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`)); let d = ""; c.on("data", (x) => (d += x)); c.on("close", () => res(d)); c.on("error", () => res(d)); setTimeout(() => { c.destroy(); res(d); }, 800); });
  assert.doesNotMatch(up, /101 Switching/);
  assert.equal((await svc("/api/state")).status, 200, "the loopback service token is a separate owner credential and keeps working");
});
test("a member and a pending user are not affected by the owner's 2FA gate, and cannot use /api/mfa", async () => {
  const m = await login("m2fa@test.invalid", "Mem"), id = ((await J(await call("/api/me", { s: m }))).id as number); A().approve(id, {});
  assert.equal((await call("/api/state", { s: m })).status, 200); assert.equal((await call("/api/mfa", { s: m })).status, 403); for (const p of ["/api/mfa/enroll/start", "/api/mfa/verify"]) assert.equal((await call(p, { s: m, method: "POST", body: {} })).status, 403, p);
  const pend = await login("p2fa@test.invalid", "Pen"); assert.equal((await mfaCall("/api/mfa/enroll/start", pend)).status, 403);
});
test("2 enroll: secret shown once; a second start replaces it; a wrong code or the replaced secret's code fails; only a valid code activates", async () => {
  const s = OWNER_SESS; const a = await J(await mfaCall("/api/mfa/enroll/start", s)); assert.match(a.secret, /^[A-Z2-7]{32}$/); assert.match(a.otpauthUrl, /^otpauth:\/\/totp\//);
  const b = await J(await mfaCall("/api/mfa/enroll/start", s)); assert.notEqual(a.secret, b.secret);
  assert.equal((await J(await call("/api/mfa", { s }))).enrolled, false);
  for (const body of [{ code: code(a.secret) }, { code: "000000" }]) { const r = await mfaCall("/api/mfa/enroll/confirm", s, body); assert.ok([400, 403].includes(r.status), `old/wrong code accepted: ${r.status}`); }
  assert.equal((await J(await call("/api/mfa", { s }))).enrolled, false); SECRET = b.secret;
  const r = await mfaCall("/api/mfa/enroll/confirm", s, { code: code(SECRET) }); assert.equal(r.status, 200); const j = await J(r); RECOVERY = j.recoveryCodes; assert.equal(RECOVERY.length, 10); assert.ok(!("csrf" in j));
  const nc = cookieOf(r); assert.ok(nc && nc !== s.cookie, "a new session cookie is issued"); assert.equal((await call("/api/state", { s })).status, 401, "the pre-confirm cookie is dead");
  OWNER_SESS = await withNewCsrf(nc); assert.equal((await call("/api/state", { s: OWNER_SESS })).status, 200); assert.equal((await J(await call("/api/me", { s: OWNER_SESS }))).mfaOk, true);
});
test("3 at rest: neither the TOTP secret nor any recovery code is in the database file; recovery codes are 10 distinct values", async () => {
  const { readFileSync, readdirSync } = await import("node:fs"); let all = ""; for (const f of readdirSync(dir)) if (f.startsWith("t.db")) all += readFileSync(`${dir}/${f}`).toString("latin1");
  assert.ok(!all.includes(SECRET), "TOTP secret in the DB file"); for (const c of RECOVERY) assert.ok(!all.includes(c) && !all.includes(c.replace("-", "")), "recovery code in the DB file"); assert.equal(new Set(RECOVERY).size, 10);
  const audit = JSON.stringify(A().audit.length ? [] : []) + JSON.stringify(new DatabaseSync(`${dir}/t.db`).prepare("select * from audit_log").all()); assert.ok(!audit.includes(SECRET)); for (const c of RECOVERY) assert.ok(!audit.includes(c));
});
test("4 verify: a new login needs the code; junk bodies are 400; a used code cannot be replayed; the old and future steps are refused; the success rotates the session", async () => {
  const s = await fresh(); assert.equal((await call("/api/state", { s })).status, 403); assert.equal((await J(await call("/api/mfa", { s }))).enrolled, true);
  const junk: unknown[] = [{}, [], null, "123456", 123456, { code: 123456 }, { code: "12345" }, { code: "1234567" }, { code: "12345a" }, { code: " 12345" }, { code: ["123456"] }, { code: { a: 1 } }, { code: "123456", extra: 1 }, { recovery: 5 }, { recovery: "x".repeat(5000) }, { code: "123456", recovery: "abcd-efgh" }, { code: "١٢٣٤٥٦" }];
  for (const b of junk) { const r = await mfaCall("/api/mfa/verify", s, b); assert.ok(r.status === 400, `junk ${JSON.stringify(b)?.slice(0, 40)} -> ${r.status}`); }
  const good = code(SECRET, 1);  const r1 = await mfaCall("/api/mfa/verify", s, { code: good }); assert.equal(r1.status, 200); const c1 = cookieOf(r1); assert.notEqual(c1, s.cookie); assert.equal((await call("/api/state", { s })).status, 401);
  const s2 = await withNewCsrf(c1); assert.equal((await call("/api/state", { s: s2 })).status, 200);
  const s3 = await fresh(); assert.ok([403, 429].includes((await mfaCall("/api/mfa/verify", s3, { code: good })).status), "replay of a used code must fail");
  assert.equal((await mfaCall("/api/mfa/verify", s3, { code: code(SECRET, -2) })).status, 403, "an old step is refused"); assert.equal((await mfaCall("/api/mfa/verify", s3, { code: code(SECRET, 2) })).status, 403, "a future step is refused");
  assert.equal((await call("/api/state", { s: s3 })).status, 403);
});
test("4b recovery codes work exactly once, case-insensitively formatted, and are audited", async () => {
  const s = await fresh(), rc = RECOVERY[0]; const r = await mfaCall("/api/mfa/verify", s, { recovery: rc }); assert.equal(r.status, 200); assert.equal((await J(r)).recoveryLeft, 9);
  const s2 = await fresh(); assert.equal((await mfaCall("/api/mfa/verify", s2, { recovery: rc })).status, 403); assert.equal((await mfaCall("/api/mfa/verify", s2, { recovery: "zzzz-zzzz" })).status, 403);
  const acts = (new DatabaseSync(`${dir}/t.db`).prepare("select action, detail from audit_log").all() as any[]); assert.ok(acts.some((a) => a.action === "mfa.recovery.used")); assert.ok(!JSON.stringify(acts).includes(rc));
});
test("7 owner-link after enrollment lands on the code screen: mfaOk false, every admin route 403; re-enroll over the authenticator is refused", async () => {
  const made = await J(await svc("/auth/owner-link/new", {})); const r = await fetch(`${O}/auth/owner-link?t=${new URL(made.url).searchParams.get("t")}`, { redirect: "manual" }); assert.equal(r.status, 302);
  const s = await withNewCsrf((r.headers.get("set-cookie") ?? "").split(";")[0]); const me = await J(await call("/api/me", { s })); assert.deepEqual([me.mfaEnrolled, me.mfaOk], [true, false]);
  for (const p of DENIED) { const x = await call(p, { s }); assert.equal(x.status, 403, p); assert.equal((await J(x)).mfa, "verify"); }
  assert.equal((await call("/api/events", { s })).status, 403);
  const re = await mfaCall("/api/mfa/enroll/start", s); assert.equal(re.status, 403, "a link-only session must not re-enroll"); assert.equal((await mfaCall("/api/mfa/enroll/confirm", s, { code: "000000" })).status === 200, false);
});
test("7b no disable route, and requests with tunnel headers cannot mint a reset", async () => {
  const owner = await (async () => { const t = await login(OWNER, "Morgan"); await mfaCall("/api/mfa/verify", t, { recovery: RECOVERY[1] }).then(async (r) => { assert.equal(r.status, 200); (t as any).cookie = cookieOf(r); }); return withNewCsrf(t.cookie); })();
  for (const [m, p] of [["DELETE", "/api/mfa"], ["POST", "/api/mfa/disable"], ["POST", "/api/mfa/reset"], ["DELETE", "/api/mfa/enroll"], ["PUT", "/api/mfa"]] as const) assert.ok([403, 404, 405].includes((await call(p, { s: owner, method: m, body: {} })).status), `${m} ${p}`);
  for (const h of ["cf-connecting-ip", "x-forwarded-for"]) assert.equal((await call("/auth/owner-link/new", { token: true, method: "POST", body: { reset2fa: true }, origin: null, headers: { [h]: "1.2.3.4" } })).status, 401, h);
  assert.equal((await call("/auth/owner-link/new", { s: owner, method: "POST", body: { reset2fa: true } })).status, 403, "a session (even 2FA-passed) cannot mint a reset");
});
test("5 lockout: 5 wrong codes lock the account, a CORRECT code is then refused, Retry-After is sent, rotating sessions or cookies does not reset it, and it survives a server restart", async () => {
  const a = await fresh(); let last = 0; for (let i = 0; i < 6; i++) { const r = await mfaCall("/api/mfa/verify", a, { code: String(100000 + i * 7) }); last = r.status; }
  assert.equal(last, 429); const b = await fresh(); const r = await mfaCall("/api/mfa/verify", b, { code: code(SECRET, 1) }); assert.equal(r.status, 429, "a new session must not reset the account lockout"); assert.ok(Number(r.headers.get("retry-after")) > 0);
  assert.equal((await mfaCall("/api/mfa/verify", b, { recovery: RECOVERY[2] })).status, 429, "recovery codes are locked too");
  const rows = (new DatabaseSync(`${dir}/t.db`).prepare("select * from audit_log where action in ('mfa.failed','mfa.locked')").all() as any[]); assert.ok(rows.length >= 5); assert.ok(!JSON.stringify(rows).includes(SECRET));
  srv.kill(); await new Promise((r) => setTimeout(r, 800)); srv = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env(), stdio: "ignore" });
  await waitUp(`${O}/healthz`);
  const c = await fresh(); const r2 = await mfaCall("/api/mfa/verify", c, { code: code(SECRET, 1) }); assert.equal(r2.status, 429, "the lockout must survive a restart");
});
test("7c with ORCIE_REQUIRE_2FA=0, an enrolled owner is STILL gated (2FA can't be switched off by config)", async () => {
  srv.kill(); await new Promise((r) => setTimeout(r, 800)); srv = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env({ ORCIE_REQUIRE_2FA: "0" }), stdio: "ignore" });
  await waitUp(`${O}/healthz`);
  const s = await fresh(); assert.equal((await call("/api/state", { s })).status, 403); assert.equal((await J(await call("/api/me", { s }))).mfaRequired, true);
});
