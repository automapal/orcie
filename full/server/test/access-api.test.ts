import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";

const dir = mkdtempSync(`${tmpdir()}/orcie-access-`), UI = await freeBase(), OWNER = "owner@test.invalid", O = `http://127.0.0.1:${UI}`;
let srv: ChildProcess, TOKEN = "";
before(async () => {
  srv = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: { ...process.env, HOME: dir, PORT: String(UI), ORCIE_AGENT_PORT: String(UI + 1000), ORCIE_API_PORT: String(UI + 2000), ORCIE_DB: `${dir}/t.db`, ORCIE_SECRET_FILE: `${dir}/secret`,
    ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`, ORCIE_AUTH_STUB: "1", ORCIE_OWNER_EMAIL: OWNER, ORCIE_SSE_RECHECK_MS: "300" }, stdio: "ignore" });
  await waitUp(`${O}/healthz`);
  for (let j = 0; j < 50 && !existsSync(`${dir}/.orcie/api-token`); j++) await new Promise((r) => setTimeout(r, 100)); TOKEN = readFileSync(`${dir}/.orcie/api-token`, "utf8").trim();
});
after(() => srv?.kill());

type S = { cookie: string; csrf: string };
const call = (path: string, o: { s?: S; method?: string; body?: unknown; origin?: string | null; token?: boolean; csrf?: string | null } = {}) => { const m = o.method ?? "GET"; return fetch(`${O}${path}`, { method: m,
  headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.s ? { cookie: o.s.cookie } : {}), ...(o.s && m !== "GET" && o.csrf !== null ? { "x-csrf": o.csrf ?? o.s.csrf } : {}), ...(m !== "GET" && o.origin !== null ? { origin: o.origin ?? O } : {}), ...(o.token ? { authorization: `Bearer ${TOKEN}` } : {}) },
  body: o.body !== undefined ? JSON.stringify(o.body) : undefined }); };
const login = async (email: string, name = "Tester"): Promise<S & { id: number }> => { const r = await call("/auth/stub", { method: "POST", body: { email, name } }); assert.equal(r.status, 200); const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  const m = await (await call("/api/me", { s: { cookie, csrf: "" } })).json() as any; return { cookie, csrf: m.csrf, id: m.id }; };
const svc = (path: string, body?: unknown) => call(path, { token: true, method: body ? "POST" : "GET", body, origin: null });
const json = async (r: Response) => r.json() as Promise<any>;
let owner: S & { id: number }, mia: S & { id: number }, room: string;

test("setup: owner, a member, one agent and one room", async () => {
  owner = await login(OWNER, "Morgan"); mia = await login("mia@test.invalid", "Mia"); await svc("/agents/external", { name: "alice" }); room = (await json(await svc("/api/rooms", { title: "team", members: ["alice"] }))).id; assert.equal(room, "room:team");
});
test("owner only: anonymous 401, pending and approved members 403 on every access route, and CSRF is required", async () => {
  const routes: [string, string, unknown?][] = [["GET", "/api/access/users"], ["POST", `/api/access/users/${mia.id}`, {}], ["GET", `/api/access/users/${mia.id}/sessions`], ["POST", `/api/access/users/${mia.id}/sessions/0123456789abcdef/revoke`, {}], ["POST", `/api/access/users/${mia.id}/revoke-all`, {}], ["GET", "/api/access/audit"], ["GET", "/api/access/whatever"]];
  for (const [m, p, b] of routes) assert.equal((await call(p, { method: m, body: b })).status, 401, `anon ${m} ${p}`);
  for (const [m, p, b] of routes) assert.equal((await call(p, { s: mia, method: m, body: b })).status, 403, `pending ${m} ${p}`);
  assert.equal((await call(`/api/access/users/${mia.id}`, { s: owner, method: "POST", body: { readOnly: true }, csrf: null })).status, 403); assert.equal((await call(`/api/access/users/${mia.id}`, { s: owner, method: "POST", body: { readOnly: true }, csrf: "wrong" })).status, 403);
  assert.equal((await call(`/api/access/users/${mia.id}`, { s: owner, method: "POST", body: { readOnly: true }, origin: "https://evil.example" })).status, 403);
  new DatabaseSync(`${dir}/t.db`).prepare("update users set status = 'approved', can_send = 1 where id = ?").run(mia.id); 
  for (const [m, p, b] of routes) assert.equal((await call(p, { s: mia, method: m, body: b })).status, 403, `member ${m} ${p}`);
  new DatabaseSync(`${dir}/t.db`).prepare("update users set status = 'pending' where id = ?").run(mia.id);
});
test("list: every user with grants; no google_sub, TOTP secret, token or hash anywhere; pending first", async () => {
  const r = await json(await call("/api/access/users", { s: owner })); assert.ok(Array.isArray(r.users)); const u = r.users.find((x: any) => x.id === mia.id);
  assert.deepEqual(Object.keys(u).sort(), ["agents", "canSend", "createdAt", "email", "id", "lastLogin", "name", "picture", "readOnly", "role", "rooms", "status"]); assert.equal(r.users[0].status, "pending");
  assert.doesNotMatch(JSON.stringify(r), /google_sub|totp|stub:|csrf|id_hash/i);
});
test("approve with grants: explicit fields only, unknown agents/rooms/keys/status rejected, role can never be set", async () => {
  const ok = await call(`/api/access/users/${mia.id}`, { s: owner, method: "POST", body: { status: "approved", readOnly: false, agents: ["alice"], rooms: [room] } }); assert.equal(ok.status, 200);
  const v = await json(ok); assert.deepEqual([v.status, v.agents, v.rooms, v.readOnly, v.role], ["approved", ["alice"], [room], false, "member"]);
  const st = await json(await call("/api/state", { s: mia })); assert.deepEqual(st.agents.map((a: any) => a.name), ["alice"]); 
  for (const body of [{ role: "owner" }, { status: "owner" }, { status: "pending" }, { agents: ["ghost"] }, { rooms: ["room:nope"] }, { rooms: ["dm:alice"] }, { readOnly: "yes" }, { agents: "alice" }, { agents: [1] }, { extra: 1 }, []] as unknown[])
    assert.equal((await call(`/api/access/users/${mia.id}`, { s: owner, method: "POST", body })).status, 400, JSON.stringify(body));
  assert.equal((await json(await call(`/api/access/users/${mia.id}`, { s: owner, method: "POST", body: { readOnly: true } }))).agents[0], "alice"); 
  const ro = await call(`/api/conversations/${encodeURIComponent(room)}/messages`, { s: mia, method: "POST", body: { text: "hi" } }); assert.equal(ro.status, 403);
});
test("owner protection: the owner row cannot be edited, disabled or revoked from the panel, and the role never changes", async () => {
  for (const body of [{ status: "disabled" }, { readOnly: true }, { agents: [] }]) assert.equal((await call(`/api/access/users/${owner.id}`, { s: owner, method: "POST", body })).status, 403, JSON.stringify(body));
  assert.equal((await call(`/api/access/users/${owner.id}/revoke-all`, { s: owner, method: "POST", body: {} })).status, 403); 
  const me = await json(await call("/api/me", { s: owner })); assert.deepEqual([me.role, me.status], ["owner", "approved"]); assert.equal((await call("/api/state", { s: owner })).status, 200);
});
test("404s do not leak: an unknown user, a non-numeric id and a session that is not that user's look identical", async () => {
  const a = await call("/api/access/users/99999", { s: owner, method: "POST", body: { readOnly: true } }), b = await call("/api/access/users/abc", { s: owner, method: "POST", body: { readOnly: true } }), c = await call("/api/access/users/99999/sessions", { s: owner });
  assert.deepEqual([a.status, b.status, c.status], [404, 404, 404]); assert.deepEqual(await json(a), await json(b));
  const sid = (await json(await call(`/api/access/users/${mia.id}/sessions`, { s: owner }))).sessions[0].sid;
  assert.equal((await call(`/api/access/users/${owner.id}/sessions/${sid}/revoke`, { s: owner, method: "POST", body: {} })).status, 404); 
  for (const bad of ["zzzz", "0123456789abcdeg", "0123456789abcde", "../x", "0123456789abcdef"]) assert.equal((await call(`/api/access/users/${mia.id}/sessions/${bad}/revoke`, { s: owner, method: "POST", body: {} })).status, 404, bad);
});
test("sessions: opaque short ids, 'current' only for the viewer's own device, no token/hash/csrf", async () => {
  const ownerSessions = (await json(await call(`/api/access/users/${owner.id}/sessions`, { s: owner }))).sessions; assert.ok(ownerSessions.some((x: any) => x.current === true)); assert.equal(ownerSessions.filter((x: any) => x.current).length, 1);
  const miaSessions = (await json(await call(`/api/access/users/${mia.id}/sessions`, { s: owner }))).sessions; assert.ok(miaSessions.length >= 1); assert.ok(miaSessions.every((x: any) => x.current === false));
  for (const x of miaSessions) { assert.match(x.sid, /^[0-9a-f]{16}$/); assert.deepEqual(Object.keys(x).sort(), ["createdAt", "current", "ip", "label", "lastSeen", "sid"]); }
  const all = JSON.stringify([ownerSessions, miaSessions]); assert.ok(!all.includes(mia.cookie.split("=")[1]) && !all.includes(owner.cookie.split("=")[1]) && !all.includes(mia.csrf));
});
test("revoke one device: that cookie dies at once (401), the others live; revoke-all kills the rest", async () => {
  const m2 = await login("mia@test.invalid", "Mia"); assert.equal((await call("/api/me", { s: m2 })).status, 200);
  const list = (await json(await call(`/api/access/users/${mia.id}/sessions`, { s: owner }))).sessions; assert.ok(list.length >= 2);
  const mine = list.find((x: any) => x.current === false)!; assert.equal((await call(`/api/access/users/${mia.id}/sessions/${mine.sid}/revoke`, { s: owner, method: "POST", body: {} })).status, 200);
  const alive = [mia, m2]; const codes = await Promise.all(alive.map(async (s) => (await call("/api/me", { s })).status)); assert.deepEqual(codes.slice().sort(), [200, 401]);
  assert.equal((await call(`/api/access/users/${mia.id}/sessions/${mine.sid}/revoke`, { s: owner, method: "POST", body: {} })).status, 404); 
  const all = await json(await call(`/api/access/users/${mia.id}/revoke-all`, { s: owner, method: "POST", body: {} })); assert.ok(all.revoked >= 1);
  assert.deepEqual(await Promise.all(alive.map(async (s) => (await call("/api/me", { s })).status)), [401, 401]); mia = await login("mia@test.invalid", "Mia");
});
test("disable: the member's session dies at once and an open event stream is cut; re-approving works", async () => {
  const ctl = new AbortController(); const res = await fetch(`${O}/api/events`, { headers: { cookie: mia.cookie }, signal: ctl.signal }); assert.equal(res.status, 200); let ended = false; (async () => { try { for await (const _ of res.body as any) {  } } catch {  } ended = true; })();
  assert.equal((await call(`/api/access/users/${mia.id}`, { s: owner, method: "POST", body: { status: "disabled" } })).status, 200); for (let i = 0; i < 30 && !ended; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(ended, true); assert.equal((await call("/api/me", { s: mia })).status, 401); ctl.abort();
  const again = await call(`/api/access/users/${mia.id}`, { s: owner, method: "POST", body: { status: "approved" } }); assert.equal((await json(again)).status, "approved"); mia = await login("mia@test.invalid", "Mia"); assert.equal((await call("/api/state", { s: mia })).status, 200);
});
test("audit: changes and revokes are recorded with the actor from the session (never the body), newest first, limit clamped, no secrets", async () => {
  await call(`/api/access/users/${mia.id}`, { s: owner, method: "POST", body: { readOnly: false, agents: ["alice"] } });
  const r = await json(await call("/api/access/audit?limit=1000", { s: owner })); assert.ok(r.rows.length > 5 && r.rows.length <= 500); assert.equal((await json(await call("/api/access/audit?limit=2", { s: owner }))).rows.length, 2);
  const rows = r.rows as any[]; for (const a of ["user.updated", "session.revoked", "sessions.revoked-all"]) assert.ok(rows.some((x) => x.action === a), a);
  assert.ok(rows.filter((x) => x.action === "user.updated").every((x) => x.actor === `user:${owner.id}`)); assert.ok(rows[0].ts >= rows.at(-1).ts); assert.doesNotMatch(JSON.stringify(r), new RegExp(`${TOKEN}|${owner.csrf}|${owner.cookie.split("=")[1]}`));
  assert.deepEqual(Object.keys(rows[0]).sort(), ["action", "actor", "ip", "target", "ts"]);
  const viaSvc = await svc(`/api/access/users/${mia.id}`, { readOnly: false }); assert.equal(viaSvc.status, 200); const after = (await json(await call("/api/access/audit?limit=3", { s: owner }))).rows; assert.ok(after.some((x: any) => x.actor === "service" && x.action === "user.updated"));
});
test("the device id is independent of the session token and its hash (no hash material is exposed)", async () => {
  const { createHash } = await import("node:crypto"); const db = new DatabaseSync(`${dir}/t.db`); const sids = (await json(await call(`/api/access/users/${owner.id}/sessions`, { s: owner }))).sessions.map((x: any) => x.sid) as string[]; assert.ok(sids.length >= 1);
  const hashes = (db.prepare("select id_hash from sessions").all() as any[]).map((r) => r.id_hash as string); for (const sid of sids) assert.ok(!hashes.some((h) => h.startsWith(sid) || h.includes(sid)), sid);
  const tokenHash = createHash("sha256").update(owner.cookie.split("=")[1]).digest("hex"); assert.ok(!sids.some((x) => tokenHash.includes(x)));
});
test("the audit log stays append-only through the panel: no route edits or deletes it", async () => {
  for (const m of ["POST", "DELETE"]) assert.equal((await call("/api/access/audit", { s: owner, method: m, body: {} })).status, 404);
});
