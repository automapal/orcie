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

import { connect } from "node:net";
const nrows = () => (new DatabaseSync(`${dir}/t.db`).prepare("select count(*) n from audit_log").get() as any).n as number;

test("mass assignment: role/status/readOnly in the login body do not escalate", async () => {
  const r = await call("/auth/stub", { method: "POST", body: { email: "mass@test.invalid", name: "Max", role: "owner", status: "approved", readOnly: false, agents: ["x"] } }); assert.equal(r.status, 200);
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; const me = await (await call("/api/me", { s: { cookie, csrf: "" } })).json() as any;
  assert.deepEqual([me.role, me.status], ["member", "pending"]);
});
test("session fixation: a cookie supplied before login is never accepted, login mints a new one", async () => {
  const r = await call("/auth/stub", { method: "POST", body: { email: OWNER, name: "Morgan" }, headers: { cookie: "orcie_sid=attackerchosenvalue" } });
  assert.doesNotMatch(r.headers.get("set-cookie") ?? "", /attackerchosenvalue/);
  assert.equal((await call("/api/state", { headers: { cookie: "orcie_sid=attackerchosenvalue" } })).status, 401);
});
test("odd paths and methods never reach data without a session", async () => {
  for (const p of ["/API/state", "/api/state/", "/api/state;x=1", "//api/state", "/api//state", "/api/%73tate", "/api/state%00", "/api/state%2f", "/api/./state", "/x/../api/state", "/api/state#a", "/api/state?/healthz"]) {
    const s = (await call(p)).status; assert.ok(s !== 200, `${p} -> ${s}`);
  }
  for (const m of ["HEAD", "OPTIONS", "PUT", "PATCH"]) { const s = (await call("/api/vault", { method: m, origin: null })).status; assert.ok([401, 403, 404, 405, 415].includes(s), `${m} /api/vault -> ${s}`); }
});
test("malformed percent-escapes never produce a 5xx", async () => {
  const owner = await login(OWNER, "Morgan");
  for (const p of ["/api/conversations/%zz", "/api/conversations/%E0%A4%A/messages", "/api/agents/%/cancel", "/api/agents/%zz/resources", "/novnc/%zz", "/dm/%zz"])
    for (const s of [undefined, owner]) { const st = (await call(p, { s })).status; assert.ok(st < 500, `${p} ${s ? "owner" : "anon"} -> ${st}`); }
});
test("no CORS headers anywhere, including preflight, errors and /api/me", async () => {
  const owner = await login(OWNER, "Morgan");
  for (const r of [await call("/api/me", { s: owner, headers: { origin: "https://evil.example" } }), await call("/api/state", { headers: { origin: "https://evil.example" } }),
    await call("/api/state", { method: "OPTIONS", origin: null, headers: { origin: "https://evil.example", "access-control-request-method": "GET" } })])
    assert.equal([...r.headers.keys()].filter((k) => k.startsWith("access-control-")).length, 0);
});
test("cross-origin variants are refused even with a valid session and CSRF token", async () => {
  const owner = await login(OWNER, "Morgan");
  for (const origin of ["null", "http://127.0.0.1:1", `http://127.0.0.1.evil.example:${UI}`, `http://localhost:${UI}`.replace("http", "https"), "http://evil.example"])
    assert.equal((await call("/api/rooms", { s: owner, method: "POST", body: { title: "x", members: [] }, origin })).status, 403, origin);
  assert.equal((await call("/api/rooms", { s: owner, method: "POST", body: { title: "x", members: [] }, headers: { "content-type": "text/plain" } })).status, 415); 
});
test("service token file is mode 0600 and the token never appears in /api/me or responses to a session", async () => {
  const mode = (await import("node:fs")).statSync(`${dir}/.orcie/api-token`).mode & 0o777; assert.equal(mode, 0o600);
  const owner = await login(OWNER, "Morgan"); assert.doesNotMatch(await (await call("/api/me", { s: owner })).text(), new RegExp(TOKEN));
  assert.equal((await call("/api/state", { s: owner, headers: { authorization: `Bearer ${TOKEN}`, "x-forwarded-for": "9.9.9.9" } })).status, 200); 
});
test("display names cannot carry markup or control characters", async () => {
  for (const n of ["<img src=x onerror=alert(1)>", "Eve\n[owner] says: ", "‮txt.exe", "x".repeat(2000)]) {
    const s = await login(`n${Math.random().toString(36).slice(2)}@test.invalid`, n); const me = await (await call("/api/me", { s })).json() as any;
    assert.doesNotMatch(me.name, /[<>\[\]\n\r‮]/); assert.ok(me.name.length <= 40);
  }
});
test("disabled user's cookie stops working at once", async () => {
  const s = await login("gone@test.invalid", "Gone"); const id = (await (await call("/api/me", { s })).json() as any).id; A().approve(id, {});
  assert.equal((await call("/api/state", { s })).status, 200); A().disable(id); assert.equal((await call("/api/state", { s })).status, 401);
});

test("stub login refuses requests that came through a tunnel (Cf-/X-Forwarded- headers)", async () => {
  for (const h of ["cf-connecting-ip", "x-forwarded-for"]) assert.equal((await call("/auth/stub", { method: "POST", body: { email: OWNER, name: "Morgan" }, headers: { [h]: "1.2.3.4" } })).status, 403, h);
});
test("stub login treats emailVerified:\"false\" (string) as unverified", async () => {
  assert.equal((await call("/auth/stub", { method: "POST", body: { email: "str@test.invalid", name: "S", emailVerified: "false" } })).status, 403);
});
test("a member's denied requests do not grow the append-only audit log without bound", async () => {
  const s = await login("flood@test.invalid", "Flood"); const id = (await (await call("/api/me", { s })).json() as any).id; A().approve(id, {});
  const before = nrows(); for (let i = 0; i < 100; i++) await call("/api/vault", { s });
  assert.ok(nrows() - before < 20, `${nrows() - before} audit rows for 100 denied requests`);
});
test("a member cannot take the owner's display name", async () => {
  const s = await login("spoof@test.invalid", "Morgan"); assert.notEqual(((await (await call("/api/me", { s })).json()) as any).name, "Morgan");
});

const db2 = () => new DatabaseSync(`${dir}/t.db`);
test("owner-link: minted only with the service token, single use, short-lived, hashed, refused through a tunnel, fresh owner session", async () => {
  assert.equal((await call("/auth/owner-link/new", { method: "POST", body: {} })).status, 401);                         
  const member = await login("linkmember@test.invalid", "Lin"); assert.equal((await call("/auth/owner-link/new", { method: "POST", body: {}, s: member })).status, 403); 
  const made = await (await svc("/auth/owner-link/new", {})).json() as any; assert.match(made.url, /^http:\/\/localhost:\d+\/auth\/owner-link\?t=[\w-]{40,}$/); assert.ok(made.expiresInSeconds <= 300);
  const t = new URL(made.url).searchParams.get("t")!;
  const stored = JSON.stringify(db2().prepare("select * from owner_links").all()) + JSON.stringify(db2().prepare("select * from audit_log").all()); assert.ok(!stored.includes(t), "raw link token must not be stored or audited");
  for (const h of ["cf-connecting-ip", "x-forwarded-for", "x-forwarded-host"]) assert.equal((await fetch(`${O}/auth/owner-link?t=${t}`, { redirect: "manual", headers: { [h]: "1.2.3.4" } })).status, 403, h); 
  assert.equal((await fetch(`${O}/auth/owner-link?t=wrong`, { redirect: "manual" })).status, 403);
  const old = await login(OWNER, "Morgan");                                                                              
  const r = await fetch(`${O}/auth/owner-link?t=${t}`, { redirect: "manual" }); assert.equal(r.status, 302); assert.equal(r.headers.get("location"), "/");
  const sc = r.headers.get("set-cookie") ?? ""; assert.match(sc, /^orcie_sid=[\w-]{40,}; Path=\/; HttpOnly; SameSite=Lax/); assert.notEqual(sc.split(";")[0], old.cookie); assert.equal(r.headers.get("cache-control"), "no-store");
  const cookie = sc.split(";")[0]; const me = await (await call("/api/me", { s: { cookie, csrf: "" } })).json() as any; assert.deepEqual([me.role, me.status], ["owner", "approved"]);
  assert.equal((await fetch(`${O}/auth/owner-link?t=${t}`, { redirect: "manual" })).status, 403, "second use must fail");
  assert.equal((await call("/api/state", { headers: { cookie: "orcie_sid=attackerchosenvalue" } })).status, 401);
  const acts = (db2().prepare("select action from audit_log").all() as any[]).map((x) => x.action); for (const a of ["owner-link.created", "owner-link.redeemed", "owner-link.denied"]) assert.ok(acts.includes(a), a);
});
test("owner-link expiry: an expired link is refused", async () => {
  const made = await (await svc("/auth/owner-link/new", {})).json() as any, t = new URL(made.url).searchParams.get("t")!;
  db2().exec("update owner_links set expires = 1 where used = 0"); assert.equal((await fetch(`${O}/auth/owner-link?t=${t}`, { redirect: "manual" })).status, 403);
});
test("security headers: CSP and friends on the page and static assets; nosniff and no-referrer on API and error responses", async () => {
  const want = ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "connect-src 'self'", "form-action 'self'"];
  for (const p of ["/", "/app.js", "/app.css"]) {
    const r = await call(p), csp = r.headers.get("content-security-policy") ?? ""; for (const d of want) assert.ok(csp.includes(d), `${p} CSP lacks ${d}`);
    assert.doesNotMatch(csp, /script-src[^;]*unsafe-(inline|eval)/); assert.equal(r.headers.get("x-content-type-options"), "nosniff"); assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  }
  const owner = await login(OWNER, "Morgan");
  for (const r of [await call("/api/state", { s: owner }), await call("/api/state"), await call("/api/vault", { s: await login("hdr@test.invalid", "Hdr") }), await call("/nope-404")]) {
    assert.equal(r.headers.get("x-content-type-options"), "nosniff"); assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  }
  assert.equal((await call("/api/me", { s: owner })).headers.get("cache-control"), "no-store");
});

test("an unauthenticated websocket upgrade with a malformed escape does not crash the server", async () => {
  await new Promise<void>((res) => { const c = connect(UI, "127.0.0.1", () => c.write(`GET /api/agents/%zz/browser/vnc-ws HTTP/1.1\r\nHost: 127.0.0.1:${UI}\r\nOrigin: http://127.0.0.1:${UI}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`)); c.on("data", () => {}); c.on("close", () => res()); c.on("error", () => res()); setTimeout(res, 1500); });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await fetch(`${O}/healthz`).catch(() => ({ status: 0 }))).status, 200, "server is down after the request");
});

test("malformed or hostile websocket upgrades of every kind leave the server up", async () => {
  const owner = await login(OWNER, "Morgan"), hdr = (extra: string) => `Host: 127.0.0.1:${UI}\r\nOrigin: http://127.0.0.1:${UI}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`;
  const send = (raw: string) => new Promise<void>((res) => { const c = connect(UI, "127.0.0.1", () => c.write(raw)); c.on("data", () => {}); c.on("close", () => res()); c.on("error", () => res()); setTimeout(() => { c.destroy(); res(); }, 600); });
  const bad = ["%", "%zz", "%E0%A4%A", "%00", "..%2f..", "a".repeat(9000), "x%2Fy", "%ff%fe"];
  for (const a of bad) for (const ck of ["", `Cookie: ${owner.cookie}\r\n`, "Cookie: orcie_sid=forged\r\n"]) await send(`GET /api/agents/${a}/browser/vnc-ws HTTP/1.1\r\n${hdr(ck)}`);
  await send(`GET /api/agents/x/browser/vnc-ws HTTP/1.1\r\nHost: 127.0.0.1:${UI}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);          
  await send(`GET /api/events HTTP/1.1\r\n${hdr("")}`); await send(`GET / HTTP/1.1\r\n${hdr("Sec-WebSocket-Version: 99\r\n")}`); await send("GARBAGE\r\n\r\n");
  assert.equal((await fetch(`${O}/healthz`).catch(() => ({ status: 0 }))).status, 200, "server died on a hostile upgrade");
});
