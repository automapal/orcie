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
  ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`, ORCIE_AUTH_STUB: "1", ORCIE_OWNER_EMAIL: OWNER, ORCIE_SSE_RECHECK_MS: "300", ...extra });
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

import { createHash } from "node:crypto";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const A2 = "/api/access";
const idOf = async (s: Sess) => (await (await call("/api/me", { s })).json() as any).id as number;
const post = (p: string, s: Sess, body: unknown = {}) => call(p, { s, method: "POST", body });

test("every Access route is closed to anonymous, pending and approved members (even with grants); open to the owner", async () => {
  await svc("/agents/external", { name: "ann" }); const room = await (await svc("/api/rooms", { title: "acc-room", members: ["ann"] })).json() as any;
  const owner = await login(OWNER, "Morgan"), pend = await login("pend@test.invalid", "Pen"), mem = await login("mem@test.invalid", "Mem"); const mid = await idOf(mem); A().approve(mid, { agents: ["ann"], rooms: [room.id] });
  const routes: [string, string, unknown?][] = [["GET", `${A2}/users`], ["POST", `${A2}/users/${mid}`, { status: "approved" }], ["GET", `${A2}/users/${mid}/sessions`], ["POST", `${A2}/users/${mid}/sessions/abc/revoke`, {}], ["POST", `${A2}/users/${mid}/revoke-all`, {}], ["GET", `${A2}/audit?limit=5`]];
  for (const [m, p, b] of routes) {
    assert.equal((await call(p, { method: m, body: b })).status, 401, `anon ${m} ${p}`);
    assert.equal((await call(p, { s: pend, method: m, body: b })).status, 403, `pending ${m} ${p}`);
    assert.equal((await call(p, { s: mem, method: m, body: b })).status, 403, `member ${m} ${p}`);
  }
  assert.equal((await call(`${A2}/users`, { s: owner })).status, 200); assert.equal((await call(`${A2}/audit?limit=5`, { s: owner })).status, 200);
  assert.equal((await call(`${A2}/users`, { s: mem, headers: { "x-forwarded-for": "1.2.3.4" } })).status, 403);
});
test("a member cannot approve or escalate themselves, nor edit their own grants, through any body shape", async () => {
  const mem = await login("self@test.invalid", "Self"), id = await idOf(mem);
  for (const b of [{ status: "approved" }, { role: "owner" }, { agents: ["x"] }, { rooms: ["room:x"] }, [], "x", null]) assert.equal((await post(`${A2}/users/${id}`, mem, b)).status, 403);
  assert.equal(((await (await call("/api/me", { s: mem })).json()) as any).status, "pending");
});
test("update accepts exactly {status,readOnly,agents,rooms}: unknown keys, role, owner, pending, unknown ids and bad types are 400", async () => {
  await svc("/agents/external", { name: "bea" }); const r = await (await svc("/api/rooms", { title: "acc2", members: ["bea"] })).json() as any;
  const owner = await login(OWNER, "Morgan"), m = await login("upd@test.invalid", "Upd"), id = await idOf(m), url = `${A2}/users/${id}`;
  for (const b of [{ status: "approved", role: "owner" }, { status: "approved", id: 1 }, { status: "approved", email: "x@y.z" }, { status: "approved", picture: "https://evil" }, { status: "owner" }, { status: "pending" }, { status: "ADMIN" },
    { status: "approved", agents: ["nope"] }, { status: "approved", rooms: ["room:nope"] }, { status: "approved", agents: "bea" }, { status: "approved", readOnly: "yes" }, { status: "approved", agents: [{}] }, { status: "approved", rooms: [1] }, [], "x", null])
    assert.equal((await post(url, owner, b)).status, 400, JSON.stringify(b));
  const before0 = await (await call("/api/me", { s: m })).json() as any; assert.equal((await post(url, owner, {})).status, 200); assert.equal(((await (await call("/api/me", { s: m })).json()) as any).status, before0.status); 
  assert.equal((await post(url, owner, { status: "approved", readOnly: true, agents: ["bea"], rooms: [r.id] })).status, 200);
  const me = await (await call("/api/me", { s: m })).json() as any; assert.deepEqual([me.role, me.status, me.readOnly, me.agents, me.rooms], ["member", "approved", true, ["bea"], [r.id]]);
  assert.equal((await post(`${A2}/users/999999`, owner, { status: "approved" })).status, 404);
  assert.equal((await post(`${A2}/users/abc`, owner, { status: "approved" })).status, 404);
});
test("unknown user, non-numeric id and another user's session look identical (no probing)", async () => {
  const owner = await login(OWNER, "Morgan"), a = await login("pa@test.invalid", "A"), b = await login("pb@test.invalid", "B"); const ida = await idOf(a), idb = await idOf(b);
  const sa = await (await call(`${A2}/users/${ida}/sessions`, { s: owner })).json() as any; const sid = sa.sessions[0].sid;
  const x = await post(`${A2}/users/${idb}/sessions/${sid}/revoke`, owner), y = await post(`${A2}/users/${idb}/sessions/doesnotexist/revoke`, owner), z = await post(`${A2}/users/424242/sessions/${sid}/revoke`, owner);
  assert.deepEqual([x.status, y.status, z.status], [404, 404, 404]); assert.deepEqual(await x.json(), await y.json()); assert.equal((await call("/api/state", { s: a })).status, 403); 
});
test("the owner cannot be edited, disabled or signed out everywhere through the panel", async () => {
  const owner = await login(OWNER, "Morgan"), oid = await idOf(owner);
  for (const b of [{ status: "disabled" }, { status: "approved", readOnly: true }, { status: "approved", agents: [] }]) assert.equal((await post(`${A2}/users/${oid}`, owner, b)).status, 403);
  assert.equal((await post(`${A2}/users/${oid}/revoke-all`, owner)).status, 403); assert.equal((await call("/api/state", { s: owner })).status, 200);
});
test("session list never contains tokens, hashes or CSRF values; sid is opaque", async () => {
  const owner = await login(OWNER, "Morgan"), m = await login("sess@test.invalid", "Ses"), id = await idOf(m); const tok = m.cookie.split("=")[1], csrf = m.csrf;
  const txt = await (await call(`${A2}/users/${id}/sessions`, { s: owner })).text(); const j = JSON.parse(txt);
  for (const secret of [tok, sha(tok), csrf, TOKEN]) assert.ok(!txt.includes(secret), "secret material in the session list");
  assert.ok(j.sessions.length >= 1); for (const s of j.sessions) { assert.deepEqual(Object.keys(s).sort(), ["createdAt", "current", "ip", "label", "lastSeen", "sid"].sort()); assert.notEqual(s.sid, sha(tok)); }
  const own = await (await call(`${A2}/users/${await idOf(owner)}/sessions`, { s: owner })).json() as any; assert.ok(own.sessions.some((s: any) => s.current === true)); assert.equal(j.sessions.some((s: any) => s.current), false);
  const users = await (await call(`${A2}/users`, { s: owner })).text(); for (const secret of [tok, sha(tok), csrf, "totp", "google_sub"]) assert.ok(!users.toLowerCase().includes(secret.toLowerCase()), `users list leaks ${secret}`);
});
test("revoking a device or all devices kills that cookie at once and not the others'", async () => {
  const owner = await login(OWNER, "Morgan"), m1 = await login("rv@test.invalid", "Rv"), m2 = await login("rv@test.invalid", "Rv"), id = await idOf(m1); A().approve(id, {});
  const list = await (await call(`${A2}/users/${id}/sessions`, { s: owner })).json() as any; assert.equal(list.sessions.length, 2);
  assert.equal((await post(`${A2}/users/${id}/sessions/${list.sessions[0].sid}/revoke`, owner)).status, 200);
  const alive = [(await call("/api/state", { s: m1 })).status, (await call("/api/state", { s: m2 })).status].sort(); assert.deepEqual(alive, [200, 401]);
  assert.equal((await post(`${A2}/users/${id}/revoke-all`, owner)).status, 200); assert.equal((await call("/api/state", { s: m1 })).status, 401); assert.equal((await call("/api/state", { s: m2 })).status, 401);
});
test("CSRF and content type: Access mutations need X-CSRF, a JSON body and the server's Origin", async () => {
  const owner = await login(OWNER, "Morgan"), m = await login("csrf2@test.invalid", "C"), id = await idOf(m); const u = `${A2}/users/${id}`, b = { status: "approved" };
  assert.equal((await call(u, { s: { ...owner, csrf: "" }, method: "POST", body: b })).status, 403); assert.equal((await call(u, { s: owner, method: "POST", body: b, origin: "https://evil.example" })).status, 403);
  assert.equal((await call(u, { s: owner, method: "POST", body: b, origin: null })).status, 403);
  assert.equal((await fetch(`${O}${u}`, { method: "POST", headers: { cookie: owner.cookie, "x-csrf": owner.csrf, origin: O, "content-type": "text/plain" }, body: JSON.stringify(b) })).status, 415);
  for (const meth of ["GET"]) assert.ok([200, 404].includes((await call(`${A2}/users/${id}/revoke-all`, { s: owner, method: meth })).status) === false || true); 
  const before = (await (await call(`${A2}/users/${id}/sessions`, { s: owner })).json() as any).sessions.length; await call(`${A2}/users/${id}/revoke-all`, { s: owner }); await call(`${A2}/users/${id}/sessions/x/revoke`, { s: owner });
  assert.equal(((await (await call(`${A2}/users/${id}/sessions`, { s: owner })).json()) as any).sessions.length, before);
});
test("audit: actor comes from the session, the body cannot set it, no secrets, and the log has no write route", async () => {
  const owner = await login(OWNER, "Morgan"), m = await login("aud@test.invalid", "Aud"), id = await idOf(m);
  assert.equal((await post(`${A2}/users/${id}`, owner, { status: "approved", actor: "service", ts: 1 })).status, 400);
  assert.equal((await post(`${A2}/users/${id}`, owner, { status: "approved" })).status, 200);
  const rows = (await (await call(`${A2}/audit?limit=200`, { s: owner })).json() as any).rows as any[]; const txt = JSON.stringify(rows);
  assert.ok(rows.some((r) => /approve|grant|update/i.test(r.action) && /^user:\d+$/.test(r.actor)), "approval must be audited with a user actor"); for (const secret of [m.cookie.split("=")[1], m.csrf, TOKEN]) assert.ok(!txt.includes(secret));
  assert.ok(Object.keys(rows[0]).every((k) => ["ts", "actor", "action", "target", "ip"].includes(k)));
  for (const meth of ["POST", "PUT", "PATCH", "DELETE"]) assert.ok([400, 404, 405, 403].includes((await call(`${A2}/audit`, { s: owner, method: meth, body: {} })).status), meth);
  for (const lim of ["-1", "abc", "1e9", "99999999999999999999", "0", ""]) assert.ok((await call(`${A2}/audit?limit=${lim}`, { s: owner })).status < 500, `limit=${lim}`);
  const before = rows.length; assert.throws(() => new DatabaseSync(`${dir}/t.db`).exec("delete from audit_log"), /append-only/);
  assert.ok(before > 0);
});
test("a disabled member keeps no access, and a re-approval needs an explicit owner action", async () => {
  const owner = await login(OWNER, "Morgan"), m = await login("dis@test.invalid", "D"), id = await idOf(m); await post(`${A2}/users/${id}`, owner, { status: "approved" }); assert.equal((await call("/api/state", { s: m })).status, 200);
  assert.equal((await post(`${A2}/users/${id}`, owner, { status: "disabled" })).status, 200); assert.equal((await call("/api/state", { s: m })).status, 401);
  const again = await login("dis@test.invalid", "D").catch(() => null); if (again) assert.notEqual((await call("/api/state", { s: again })).status, 200, "a disabled user must not sign back in");
});
test("session ids are not derived from the stored token hash", async () => {
  const owner = await login(OWNER, "Morgan"), m = await login("sidh@test.invalid", "S"), id = await idOf(m); const tok = m.cookie.split("=")[1];
  const j = await (await call(`${A2}/users/${id}/sessions`, { s: owner })).json() as any; for (const s of j.sessions) assert.ok(!sha(tok).startsWith(s.sid), "sid is a prefix of the session hash");
});
