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
import { DatabaseSync as DB } from "node:sqlite";
const state = async (s: Sess) => (await call("/api/state", { s })).status;
const step = () => Math.floor(Date.now() / 30000);
const waitStep = async (past: number) => { while (step() <= past) await new Promise((r) => setTimeout(r, 1000)); };
const extras: Sess[] = []; let S0: Sess, DevA: Sess, DevB: Sess, DevC: Sess, lastStep = 0;
const verifyNew = async (s: Sess) => { const r = await mfaCall("/api/mfa/verify", s, { code: code(SECRET, 1) }); assert.equal(r.status, 200, `verify -> ${r.status}`); lastStep = step() + 1; return withNewCsrf(cookieOf(r)); };

test("setup: the owner enrolls 2FA (enroll/confirm gives a verified session)", async () => {
  const s = await fresh(); const a = await J(await mfaCall("/api/mfa/enroll/start", s)); SECRET = a.secret; const r = await mfaCall("/api/mfa/enroll/confirm", s, { code: code(SECRET) }); assert.equal(r.status, 200);
  RECOVERY = (await J(r)).recoveryCodes; S0 = await withNewCsrf(cookieOf(r)); lastStep = step(); assert.equal(await state(S0), 200);
});
test("a second verified device does NOT sign out the first: S0 and DevA both work after DevA verifies", async () => {
  const a0 = await fresh(); assert.equal(await state(a0), 403); DevA = await verifyNew(a0); assert.equal(await state(DevA), 200); assert.equal(await state(S0), 200, "the already verified browser session must survive"); assert.equal(await state(a0), 401, "DevA's own pre-verify cookie must die");
});
test("an unverified session of the same account is ended by the next verify, a verified one is not, and a device cannot ride on another's verification", async () => {
  DevC = await fresh(); assert.equal(await state(DevC), 403); const B0 = await fresh(); await waitStep(lastStep - 1); DevB = await verifyNew(B0);
  assert.equal(await state(DevB), 200); assert.equal(await state(DevA), 200); assert.equal(await state(S0), 200); assert.equal(await state(DevC), 401, "the unverified third session must be revoked");
  const D = await fresh(); extras.push(D); assert.equal(await state(D), 403, "a new login starts unverified even though other devices are verified");
  assert.equal(await state({ cookie: DevA.cookie, csrf: DevB.csrf }), 200, "(cookie alone decides the session; csrf is only for writes)");
  assert.equal((await mfaCall("/api/rooms", { cookie: D.cookie, csrf: DevA.csrf }, { title: "x", members: [] })).status, 403, "another session's CSRF token must not work for D");
});
test("replaying a verified device's code on another device fails, and a code already used cannot verify a second device", async () => {
  const E = await fresh(); extras.push(E); const r = await mfaCall("/api/mfa/verify", E, { code: code(SECRET, 1) }); assert.ok([403, 429].includes(r.status), `a used/old step must not verify another device: ${r.status}`); assert.equal(await state(E), 403);
});
test("per-device revoke in the Access panel ends exactly one other session and never the caller's", async () => {
  const me = await J(await call("/api/me", { s: DevA })); const all = [S0, DevB, ...extras]; const alive = async () => (await Promise.all(all.map(state))).filter((x) => x !== 401).length;
  const before = await alive(); const list = await J(await call(`/api/access/users/${me.id}/sessions`, { s: DevA })); assert.ok(list.sessions.length >= 4, `sessions listed: ${list.sessions.length}`);
  const target = list.sessions.find((x: any) => !x.current); assert.equal((await mfaCall(`/api/access/users/${me.id}/sessions/${target.sid}/revoke`, DevA)).status, 200);
  assert.equal(await alive(), before - 1, "exactly one other session must end"); assert.equal(await state(DevA), 200, "the caller's own session stays");
  for (const s of list.sessions) assert.deepEqual(Object.keys(s).sort(), ["createdAt", "current", "ip", "label", "lastSeen", "sid"].sort());
  assert.equal((await mfaCall(`/api/access/users/${me.id}/sessions/${target.sid}/revoke`, DevA)).status, 404, "revoking the same session twice is a 404");
});
test("session cap: no more than 10 live sessions per user, and the oldest ones end first", async () => {
  const first = [S0, DevA, DevB]; const extra: Sess[] = []; for (let i = 0; i < 11; i++) extra.push(await fresh());
  const live = (new DB(`${dir}/t.db`).prepare("select count(*) n from sessions s join users u on u.id = s.user_id where u.role = 'owner' and s.revoked = 0").get() as any).n; assert.ok(live <= 10, `${live} live owner sessions`);
  assert.equal(await state(extra.at(-1)!), 403, "the newest session is alive"); const old = await Promise.all(first.map(state)); assert.ok(old.every((x) => x === 401), `the oldest verified sessions must have been ended first: ${old}`);
});
test("a recovery code ends every other session (including verified ones) and the cap/rotation still hold", async () => {
  const F = await fresh(); const r = await mfaCall("/api/mfa/verify", F, { recovery: RECOVERY[3] }); assert.equal(r.status, 200); const F2 = await withNewCsrf(cookieOf(r)); assert.equal(await state(F2), 200);
  const rows = (new DB(`${dir}/t.db`).prepare("select count(*) n from sessions s join users u on u.id = s.user_id where u.role = 'owner' and s.revoked = 0").get() as any).n; assert.equal(rows, 1, "only the recovery-code session should remain");
});
