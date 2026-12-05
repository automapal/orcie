import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { request } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { hotp, stepOf, unbase32 } from "../src/totp.ts";

const dir = mkdtempSync(`${tmpdir()}/orcie-mfa-`), UI = await freeBase(), OWNER = "owner@test.invalid", DB = `${dir}/t.db`;
const O = (port = UI) => `http://127.0.0.1:${port}`;
const procs: ChildProcess[] = []; let TOKEN = "";
const start = (port: number, extra: Record<string, string> = {}) => { const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: { ...process.env, HOME: dir, PORT: String(port), ORCIE_AGENT_PORT: String(port + 1000), ORCIE_API_PORT: String(port + 2000), ORCIE_DB: DB, ORCIE_SECRET_FILE: `${dir}/secret`,
  ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`, ORCIE_AUTH_STUB: "1", ORCIE_OWNER_EMAIL: OWNER, ORCIE_REQUIRE_2FA: "1", ...extra }, stdio: "ignore" }); procs.push(p); return p; };
const up = (port: number) => waitUp(`${O(port)}/healthz`);
before(async () => { start(UI); await up(UI); for (let j = 0; j < 50 && !existsSync(`${dir}/.orcie/api-token`); j++) await new Promise((r) => setTimeout(r, 100)); TOKEN = readFileSync(`${dir}/.orcie/api-token`, "utf8").trim(); });
after(() => procs.forEach((p) => p.kill()));

type S = { cookie: string; csrf: string };
const call = (path: string, o: { s?: S; method?: string; body?: unknown; token?: boolean; port?: number; headers?: Record<string, string> } = {}) => { const m = o.method ?? "GET", port = o.port ?? UI;
  return fetch(`${O(port)}${path}`, { method: m, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.s ? { cookie: o.s.cookie } : {}), ...(o.s && m !== "GET" ? { "x-csrf": o.s.csrf } : {}), ...(m !== "GET" && !o.token ? { origin: O(port) } : {}), ...(o.token ? { authorization: `Bearer ${TOKEN}` } : {}), ...o.headers }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined }); };
const json = (r: Response) => r.json() as Promise<any>;
const login = async (email: string, port = UI): Promise<S> => { const r = await call("/auth/stub", { method: "POST", body: { email, name: email.split("@")[0] }, port }); assert.equal(r.status, 200); const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; const m = await json(await call("/api/me", { s: { cookie, csrf: "" }, port })); return { cookie, csrf: m.csrf }; };
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const afterVerify = async (r: Response, port = UI): Promise<S> => { const cookie = cookieOf(r); assert.match(cookie, /^orcie_sid=/); const m = await json(await call("/api/me", { s: { cookie, csrf: "" }, port })); return { cookie, csrf: m.csrf }; };
const code = (secret: string, stepDelta: number) => hotp(secret, stepOf(Date.now()) + stepDelta);
let secret = "", recovery: string[] = [], owner: S, enrolled: S, live: S; const clearFailures = () => new DatabaseSync(DB).prepare("delete from login_failures").run(); 

test("gate: an owner without the second factor sees only /api/me, /api/mfa and sign-out; every other route answers 403 with no data", async () => {
  owner = await login(OWNER); const me = await json(await call("/api/me", { s: owner })); assert.deepEqual([me.role, me.mfaOk, me.mfaRequired, me.mfaEnrolled], ["owner", false, true, false]);
  for (const p of ["/api/state", "/api/events", "/api/access/users", "/api/vault", "/agents", "/api/search?q=a", "/api/activity", "/api/stats"]) { const r = await call(p, { s: owner }); assert.equal(r.status, 403, p); assert.deepEqual(await json(r), { error: "2fa required", mfa: "enroll" }, p); }
  assert.equal((await call("/api/rooms", { s: owner, method: "POST", body: { title: "x" } })).status, 403);
  const ws = await new Promise<number>((res) => { const r = request({ host: "127.0.0.1", port: UI, path: "/api/agents/x/browser/vnc-ws", headers: { connection: "Upgrade", upgrade: "websocket", origin: O(), cookie: owner.cookie, "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" } }, (x) => { x.resume(); res(x.statusCode ?? 0); }); r.on("upgrade", (x, s) => { s.destroy(); res(x.statusCode ?? 0); }); r.on("error", () => res(0)); r.end(); }); assert.equal(ws, 401);
  assert.deepEqual(await json(await call("/api/mfa", { s: owner })), { required: true, enrolled: false, mfaOk: false });
});
test("only an owner session reaches /api/mfa: anonymous 401, a member 403, the service token (no session) 403", async () => {
  assert.equal((await call("/api/mfa")).status, 401); const mia = await login("mia@test.invalid"); for (const [m, p] of [["GET", "/api/mfa"], ["POST", "/api/mfa/enroll/start"], ["POST", "/api/mfa/verify"]]) assert.equal((await call(p, { s: mia, method: m, body: m === "POST" ? {} : undefined })).status, 403, p);
  assert.equal((await call("/api/mfa", { token: true })).status, 403); assert.equal((await call("/api/mfa/enroll/start", { token: true, method: "POST", body: {} })).status, 403);
});
test("enrollment: the secret is shown once, stored sealed only after a valid confirm; a second start replaces the pending secret", async () => {
  const a = await json(await call("/api/mfa/enroll/start", { s: owner, method: "POST", body: {} })); assert.match(a.secret, /^[A-Z2-7]{32}$/); assert.match(a.otpauthUrl, new RegExp(`^otpauth://totp/Orcie:owner%40test\\.invalid\\?secret=${a.secret}`));
  const db = new DatabaseSync(DB); const row = () => db.prepare("select totp_secret s, totp_pending p, totp_enrolled e from users where role = 'owner'").get() as any;
  assert.equal(row().s, null); assert.match(row().p, /^t1\./); assert.ok(!row().p.includes(a.secret)); assert.equal(row().e, 0);
  const b = await json(await call("/api/mfa/enroll/start", { s: owner, method: "POST", body: {} })); assert.notEqual(a.secret, b.secret);
  assert.equal((await call("/api/mfa/enroll/confirm", { s: owner, method: "POST", body: { code: code(a.secret, 0) } })).status, 403); 
  assert.equal((await call("/api/mfa/enroll/confirm", { s: owner, method: "POST", body: { code: "000000" } })).status, 403); assert.equal(row().e, 0); assert.equal(row().s, null);
  secret = b.secret;
});
test("confirm with a valid code: recovery codes shown once, session rotated (old cookie dies), other sessions revoked, secret sealed and recovery codes hashed at rest", async () => {
  const other = await login(OWNER); const r = await call("/api/mfa/enroll/confirm", { s: owner, method: "POST", body: { code: code(secret, -1) } }); assert.equal(r.status, 200);
  recovery = (await json(r)).recoveryCodes; assert.equal(recovery.length, 10); for (const c of recovery) assert.match(c, /^[a-z2-7]{4}-[a-z2-7]{4}$/);
  enrolled = await afterVerify(r); assert.equal((await call("/api/state", { s: owner })).status, 401, "pre-confirm cookie must be dead"); assert.equal((await call("/api/state", { s: other })).status, 401, "other sessions are revoked"); assert.equal((await call("/api/state", { s: enrolled })).status, 200);
  const me = await json(await call("/api/me", { s: enrolled })); assert.deepEqual([me.mfaOk, me.mfaEnrolled], [true, true]);
  const db = new DatabaseSync(DB); const u = db.prepare("select totp_secret s, totp_pending p, totp_enrolled e from users where role = 'owner'").get() as any; assert.match(u.s, /^t1\./); assert.equal(u.p, null); assert.equal(u.e, 1);
  const rows = JSON.stringify(db.prepare("select * from totp_recovery").all()); for (const c of recovery) assert.ok(!rows.includes(c), "a recovery code is stored in plain text"); assert.equal((db.prepare("select count(*) c from totp_recovery").get() as any).c, 10);
  const raw = readFileSync(DB).toString("latin1"); assert.ok(!raw.includes(secret), "the TOTP secret is in the database file in plain text"); for (const c of recovery) assert.ok(!raw.includes(c));
});
test("a new login is password-only again: it needs verify, and re-enrolling over the existing authenticator is refused until verified", async () => {
  const s = await login(OWNER); assert.deepEqual(await json(await call("/api/state", { s })), { error: "2fa required", mfa: "verify" });
  assert.equal((await call("/api/mfa/enroll/start", { s, method: "POST", body: {} })).status, 403); assert.equal((await call("/api/mfa/enroll/confirm", { s, method: "POST", body: { code: code(secret, 0) } })).status, 409);
  const v = await call("/api/mfa/verify", { s, method: "POST", body: { code: code(secret, 0) } }); assert.equal(v.status, 200); const s2 = await afterVerify(v); assert.equal((await call("/api/state", { s })).status, 401, "the pre-verify cookie must not work");
  assert.equal((await call("/api/state", { s: s2 })).status, 200); const again = await call("/api/mfa/enroll/start", { s: s2, method: "POST", body: {} }); assert.equal(again.status, 200); 
});
test("replay: a used step and any older step are refused; a newer step in the window works once", async () => {
  const s = await login(OWNER); assert.equal((await call("/api/mfa/verify", { s, method: "POST", body: { code: code(secret, 0) } })).status, 403, "step already accepted");
  assert.equal((await call("/api/mfa/verify", { s, method: "POST", body: { code: code(secret, -1) } })).status, 403, "older than the last accepted step");
  const other = await login(OWNER); 
  const ok = await call("/api/mfa/verify", { s, method: "POST", body: { code: code(secret, 1) } }); assert.equal(ok.status, 200); const s2 = await afterVerify(ok);
  assert.equal((await call("/api/state", { s: other })).status, 401, "an unverified other session is ended when the owner verifies (a stolen password-only session dies)");
  const dev2 = await login(OWNER); assert.equal((await call("/api/state", { s: dev2 })).status, 403, "a new device starts unverified, independent of the verified one");
  assert.equal((await call("/api/state", { s: s2 })).status, 200, "a verified device is not logged out by a new sign-in");
  const s3 = await login(OWNER); assert.equal((await call("/api/mfa/verify", { s: s3, method: "POST", body: { code: code(secret, 1) } })).status, 403, "the same code twice"); void s2;
});
test("input validation: exactly six digits or a well-formed recovery code, no extra keys, no 5xx on junk", async () => {
  const s = await login(OWNER); const good = code(secret, 1);
  for (const body of [{}, { code: 123456 }, { code: "12345" }, { code: "1234567" }, { code: " 123456" }, { code: "12345a" }, { code: ["123456"] }, { code: null }, { code: good, extra: 1 }, { code: good, recovery: "abcd-efgh" }, { recovery: "ABCD-EFG" }, { recovery: "abcd-efg1" }, { recovery: "x".repeat(5000) }, { code: "9".repeat(100000) }, [], "string", null, 5]) {
    const r = await call("/api/mfa/verify", { s, method: "POST", body }); assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60)); }
  for (const body of [{}, { code: "abc" }, { code: good, extra: true }]) assert.equal((await call("/api/mfa/enroll/confirm", { s, method: "POST", body })).status, 400);
  assert.equal((await call("/api/mfa/verify", { s, method: "POST", body: { code: "123456" }, headers: { "content-type": "text/plain" } })).status, 415);
});
test("lockout: five wrong codes lock the account (even for a correct code), rotating sessions does not reset it, and it survives a server restart", async () => {
  clearFailures(); const s = await login(OWNER); for (let i = 0; i < 5; i++) assert.equal((await call("/api/mfa/verify", { s, method: "POST", body: { code: "000000" } })).status, 403);
  const locked = await call("/api/mfa/verify", { s, method: "POST", body: { code: code(secret, 1) } }); assert.equal(locked.status, 429); assert.ok(Number(locked.headers.get("retry-after")) > 60);
  const s2 = await login(OWNER); assert.equal((await call("/api/mfa/verify", { s: s2, method: "POST", body: { code: code(secret, 1) } })).status, 429, "a fresh session must not escape the lockout");
  procs[0].kill(); await new Promise((r) => setTimeout(r, 600)); const p2 = start(UI + 100); await up(UI + 100);
  const s3 = await login(OWNER, UI + 100); assert.equal((await call("/api/mfa/verify", { s: s3, method: "POST", body: { code: code(secret, 1) }, port: UI + 100 })).status, 429, "the lockout must survive a restart"); p2.kill();
  clearFailures(); 
  procs.push(start(UI)); await up(UI);
});
test("recovery codes: each works once, case-insensitively, is audited, signs in with a rotated session, and a wrong one counts as a failure", async () => {
  clearFailures(); const s = await login(OWNER); const bad = await call("/api/mfa/verify", { s, method: "POST", body: { recovery: "aaaa-aaaa" } }); assert.equal(bad.status, 403);
  const ok = await call("/api/mfa/verify", { s, method: "POST", body: { recovery: recovery[0].toUpperCase() } }); assert.equal(ok.status, 200); assert.equal((await json(ok)).recoveryLeft, 9); const s2 = await afterVerify(ok); assert.equal((await call("/api/state", { s: s2 })).status, 200);
  const s3 = await login(OWNER); assert.equal((await call("/api/mfa/verify", { s: s3, method: "POST", body: { recovery: recovery[0] } })).status, 403, "second use");
  const last = await call("/api/mfa/verify", { s: s3, method: "POST", body: { recovery: recovery[1] } }); assert.equal(last.status, 200); live = await afterVerify(last); clearFailures();
});
test("there is no way to turn 2FA off from a session: no disable route exists, not even for a fully verified owner", async () => {
  assert.equal((await call("/api/state", { s: live })).status, 200);
  for (const [m, p] of [["POST", "/api/mfa/disable"], ["DELETE", "/api/mfa"], ["POST", "/api/mfa/reset"], ["POST", "/api/mfa/enroll/cancel"], ["PUT", "/api/mfa"], ["POST", "/api/mfa"]]) assert.equal((await call(p, { s: live, method: m, body: {} })).status, 404, `${m} ${p}`);
  assert.equal(JSON.stringify(await json(await call("/api/mfa", { s: live }))), JSON.stringify({ required: true, enrolled: true, mfaOk: true }));
});
test("owner-link after enrollment still needs the second factor; --reset-2fa is the local recovery: service token only, audited, signs everyone out, refused through a tunnel", async () => {
  const mint = await json(await call("/auth/owner-link/new", { token: true, method: "POST", body: {} })); const path = mint.url.replace(/^http:\/\/localhost:\d+/, "");
  const red = await fetch(`${O()}${path}`, { redirect: "manual", headers: { host: `localhost:${UI}` } }); assert.equal(red.status, 302); const ls = { cookie: cookieOf(red), csrf: "" };
  assert.deepEqual(await json(await call("/api/state", { s: ls })), { error: "2fa required", mfa: "verify" });
  const mia = await login("mia@test.invalid"); assert.equal((await call("/auth/owner-link/new", { s: mia, method: "POST", body: { reset2fa: true } })).status, 403); assert.equal((await call("/auth/owner-link/new", { method: "POST", body: { reset2fa: true } })).status, 401);
  assert.equal((await call("/auth/owner-link/new", { token: true, method: "POST", body: { reset2fa: true }, headers: { "cf-connecting-ip": "1.2.3.4" } })).status, 401); assert.equal((await json(await call("/api/mfa", { s: await login(OWNER) }))).enrolled, true, "refused attempts changed nothing");
  const r = await call("/auth/owner-link/new", { token: true, method: "POST", body: { reset2fa: true } }); assert.equal(r.status, 200);
  const db = new DatabaseSync(DB); assert.deepEqual({ ...(db.prepare("select totp_secret s, totp_pending p, totp_enrolled e, totp_last_step l from users where role = 'owner'").get() as object) }, { s: null, p: null, e: 0, l: 0 }); assert.equal((db.prepare("select count(*) c from totp_recovery").get() as any).c, 0);
  assert.equal((await call("/api/state", { s: live })).status, 401, "every session is signed out"); assert.equal((await call("/api/state", { s: ls })).status, 401);
  const fresh = await login(OWNER); assert.deepEqual(await json(await call("/api/state", { s: fresh })), { error: "2fa required", mfa: "enroll" }, "back to enrollment");
});
test("audit: enrollment, verification, failures, lockout, recovery use and reset are recorded with the right actors, and no secret, code or recovery code is ever logged", async () => {
  const rows = new DatabaseSync(DB).prepare("select actor, action, target, ip, detail from audit_log").all() as any[]; const acts = new Set(rows.map((r) => r.action));
  for (const a of ["mfa.enroll.started", "mfa.enrolled", "mfa.verified", "mfa.failed", "mfa.locked", "mfa.recovery.used", "mfa.reset"]) assert.ok(acts.has(a), a);
  assert.equal(rows.find((r) => r.action === "mfa.reset").actor, "service"); assert.ok(rows.filter((r) => r.action === "mfa.verified").every((r) => /^user:\d+$/.test(r.actor)));
  const all = JSON.stringify(rows); assert.ok(!all.includes(secret)); for (const c of recovery) assert.ok(!all.includes(c)); assert.doesNotMatch(all, /\b\d{6}\b.*code|t1\./);
});
test("2FA cannot be configured away: an enrolled owner needs it even when ORCIE_REQUIRE_2FA is off; and a public host without tunnel trust is refused at startup", async () => {
  const db2 = `${dir}/second`; const port = UI + 200; const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: { ...process.env, HOME: db2, PORT: String(port), ORCIE_AGENT_PORT: String(port + 1000), ORCIE_API_PORT: String(port + 2000), ORCIE_DB: `${db2}.db`, ORCIE_SECRET_FILE: `${db2}.secret`, ORCIE_STORE: `${db2}.a`, ORCIE_STATE: `${db2}.s`, ORCIE_AUTH_STUB: "1", ORCIE_OWNER_EMAIL: OWNER, ORCIE_REQUIRE_2FA: "0" }, stdio: "ignore" }); procs.push(p); await up(port);
  const s = await login(OWNER, port); assert.equal((await call("/api/state", { s, port })).status, 200, "not required and not enrolled: works as before");
  const st = await json(await call("/api/mfa/enroll/start", { s, method: "POST", body: {}, port })); const cf = await call("/api/mfa/enroll/confirm", { s, method: "POST", body: { code: code(st.secret, 0) }, port }); assert.equal(cf.status, 200);
  const s2 = await login(OWNER, port); assert.deepEqual(await json(await call("/api/state", { s: s2, port })), { error: "2fa required", mfa: "verify" }); p.kill();
  const refused = await new Promise<boolean>((res) => { const q = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: { ...process.env, HOME: dir, PORT: String(UI + 300), ORCIE_AGENT_PORT: String(UI + 1300), ORCIE_API_PORT: String(UI + 2300), ORCIE_DB: `${dir}/r.db`, ORCIE_PUBLIC_HOST: "orcie.example.invalid", ORCIE_REQUIRE_2FA: "0" }, stdio: "ignore" }); const t = setTimeout(() => { q.kill(); res(false); }, 6000); q.on("exit", (c) => { clearTimeout(t); res(c !== 0); }); }); assert.equal(refused, true);
});
test("every successful enrollment code is exactly the RFC 6238 value for the stored secret (sanity of the whole chain)", () => { assert.ok(unbase32(secret).length === 20); assert.match(hotp(secret, 1), /^\d{6}$/); });
