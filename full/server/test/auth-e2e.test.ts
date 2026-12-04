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
  srv = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env(), stdio: ["ignore", "ignore", "inherit"] }); 
  srv.on("exit", (code, sig) => { if (!killedOnPurpose) console.error(`# test server exited early: code=${code} signal=${sig}`); });
  await waitUp(`http://127.0.0.1:${UI}/healthz`);
  for (let j = 0; j < 50 && !existsSync(`${dir}/.orcie/api-token`); j++) await new Promise((r) => setTimeout(r, 100));
  TOKEN = readFileSync(`${dir}/.orcie/api-token`, "utf8").trim();
});
let killedOnPurpose = false;
after(() => { killedOnPurpose = true; srv?.kill(); });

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

test("no session: every api route, the event stream and unprefixed agent routes answer 401; the static shell is public", async () => {
  for (const [m, p] of [["GET", "/api/state"], ["GET", "/api/events"], ["GET", "/agents"], ["POST", "/dm"], ["GET", "/api/vault"], ["GET", "/api/search?q=a"], ["GET", "/api/me"], ["DELETE", "/agents/x"], ["GET", "/novnc/core/rfb.js"], ["POST", "/api/rooms"]])
    assert.equal((await call(p, { method: m, body: m === "GET" ? undefined : {} })).status, 401, `${m} ${p}`);
  assert.equal((await call("/auth/stub", { method: "POST", body: { email: "a@b.c" }, origin: null })).status, 403); 
  for (const p of ["/", "/manifest.webmanifest", "/sw.js", "/app.js", "/app.css", "/vendor/qr.js", "/icons/icon-192.png", "/healthz"]) assert.equal((await call(p)).status, 200, p);
  assert.equal((await call("/sw.js/")).status, 401); assert.equal((await call("/app.js/")).status, 401); assert.equal((await call("/app.js.map")).status, 401); assert.equal((await call("/icons/x")).status, 401);
});
test("forged and tampered cookies get nothing", async () => {
  for (const c of ["orcie_sid=forged", "orcie_sid=", "orcie_sid=AAAA.BBBB"]) assert.equal((await call("/api/state", { headers: { cookie: c } })).status, 401);
});
test("service token: works on direct loopback, refused with any tunnel header, wrong Host or wrong token", async () => {
  assert.equal((await svc("/api/state")).status, 200);
  for (const h of ["cf-connecting-ip", "x-forwarded-for", "cf-ray"]) assert.equal((await call("/api/state", { token: true, headers: { [h]: "1.2.3.4" } })).status, 401, h);
  assert.equal((await call("/api/state", { headers: { authorization: "Bearer wrong" } })).status, 401);
});
test("login: owner by verified email, cookie flags, session rotates on every login, pending member sees nothing", async () => {
  const r = await call("/auth/stub", { method: "POST", body: { email: OWNER, name: "Morgan" } }); const sc = r.headers.get("set-cookie") ?? "";
  assert.match(sc, /^orcie_sid=[\w-]{40,}; Path=\/; HttpOnly; SameSite=Lax/); assert.doesNotMatch(sc, /Secure/);
  const r2 = await call("/auth/stub", { method: "POST", body: { email: OWNER, name: "Morgan" } }); assert.notEqual(r2.headers.get("set-cookie"), sc);
  const owner = await login(OWNER, "Morgan"); const me = await (await call("/api/me", { s: owner })).json() as any;
  assert.deepEqual([me.role, me.status, me.permissions.vault, me.name], ["owner", "approved", true, "Morgan"]); assert.ok(me.csrf.length > 20);
  const pending = await login("new@test.invalid"); const pm = await (await call("/api/me", { s: pending })).json() as any;
  assert.deepEqual([pm.role, pm.status, pm.agents, pm.rooms], ["member", "pending", [], []]);
  assert.equal((await call("/api/state", { s: pending })).status, 403); assert.equal((await call("/api/events", { s: pending })).status, 403);
  assert.equal((await call("/auth/stub", { method: "POST", body: { email: "x@test.invalid", emailVerified: false } })).status, 403);
});
test("CSRF: mutations need Origin and the session token", async () => {
  const owner = await login(OWNER, "Morgan");
  assert.equal((await call("/api/rooms", { s: owner, method: "POST", body: { title: "csrf-ok", members: [] } })).status, 201);
  assert.equal((await call("/api/rooms", { s: { ...owner, csrf: "wrong" }, method: "POST", body: { title: "x", members: [] } })).status, 403);
  assert.equal((await call("/api/rooms", { s: { ...owner, csrf: "" }, method: "POST", body: { title: "x", members: [] } })).status, 403);
  assert.equal((await call("/api/rooms", { s: owner, method: "POST", body: { title: "x", members: [] }, origin: null })).status, 403);
  assert.equal((await call("/api/rooms", { s: owner, method: "POST", body: { title: "x", members: [] }, origin: "https://evil.example" })).status, 403);
});
test("members: see only what was granted, 404 is identical for ungranted and missing ids, no owner routes, no sending", async () => {
  await svc("/agents/external", { name: "alice" }); await svc("/agents/external", { name: "bob" });
  const r1 = await (await svc("/api/rooms", { title: "open", members: ["alice"] })).json() as any, r2 = await (await svc("/api/rooms", { title: "secret", members: ["bob"] })).json() as any;
  const m = await login("member@test.invalid", "Mia"); const mid = (await (await call("/api/me", { s: m })).json() as any).id;
  A().approve(mid, { agents: ["alice"], rooms: [r1.id] });
  const st = await (await call("/api/state", { s: m })).json() as any;
  assert.deepEqual(st.agents.map((a: any) => a.name), ["alice"]); assert.deepEqual(st.conversations.map((c: any) => c.id).sort(), [r1.id].sort(), "the owner's DM with the agent is not shared with a granted member"); assert.equal((await call("/api/conversations/dm:alice", { s: m })).status, 404);
  assert.equal((await call(`/api/conversations/${encodeURIComponent(r1.id)}`, { s: m })).status, 200);
  const hidden = await call(`/api/conversations/${encodeURIComponent(r2.id)}`, { s: m }), missing = await call("/api/conversations/nope", { s: m });
  assert.equal(hidden.status, 404); assert.deepEqual(await hidden.json(), await missing.json());
  for (const [meth, p, body] of [["GET", "/api/vault"], ["POST", "/api/vault", {}], ["DELETE", "/agents/alice", {}], ["POST", "/api/agents/alice/restart", {}], ["POST", "/api/agents/alice/resources", {}], ["GET", "/api/agents/alice/apps"],
    ["DELETE", `/api/rooms/${encodeURIComponent(r1.id)}`, {}], ["POST", "/agents", {}], ["GET", "/api/stats"], ["GET", "/agents"], ["POST", "/dm", { to: "alice", text: "hi" }]] as [string, string, unknown?][])
    assert.equal((await call(p, { s: m, method: meth, body })).status, 403, `${meth} ${p}`);
  assert.equal((await call(`/api/conversations/${encodeURIComponent(r1.id)}/messages`, { s: m, method: "POST", body: { text: "hi" } })).status, 403); 
  assert.equal((await call("/api/search?q=anything", { s: m })).status, 200);
  assert.equal((await call("/api/files/" + "0".repeat(24), { s: m })).status, 403); 
});
test("SSE: members get only events of granted conversations, and a revoked user's stream is cut within seconds", async () => {
  await svc("/agents/external", { name: "carl" }); await svc("/agents/external", { name: "dina" });
  const ra = await (await svc("/api/rooms", { title: "seen", members: ["carl"] })).json() as any, rb = await (await svc("/api/rooms", { title: "unseen", members: ["dina"] })).json() as any;
  const m = await login("sse@test.invalid", "Sam"); const id = (await (await call("/api/me", { s: m })).json() as any).id; A().approve(id, { rooms: [ra.id] });
  const ctl = new AbortController(); const res = await fetch(`${O}/api/events`, { headers: { cookie: m.cookie }, signal: ctl.signal }); assert.equal(res.status, 200);
  let buf = ""; let ended = false; (async () => { try { for await (const c of res.body as any) buf += Buffer.from(c).toString(); } catch {  } ended = true; })();
  await new Promise((r) => setTimeout(r, 300));
  await svc(`/api/conversations/${encodeURIComponent(rb.id)}/messages`, { text: "TOPSECRET-unseen" }); await svc(`/api/conversations/${encodeURIComponent(ra.id)}/messages`, { text: "visible-one" });
  await new Promise((r) => setTimeout(r, 400));
  assert.match(buf, /visible-one/); assert.doesNotMatch(buf, /TOPSECRET-unseen/);
  A().disable(id); for (let i = 0; i < 30 && !ended; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(ended, true, "stream must end after the user is disabled"); ctl.abort();
});
test("logout revokes the session server-side", async () => {
  const s = await login(OWNER, "Morgan"); assert.equal((await call("/api/state", { s })).status, 200);
  assert.equal((await call("/auth/logout", { s, method: "POST", body: {} })).status, 200); assert.equal((await call("/api/state", { s })).status, 401);
});
test("audit log records logins and denials, without secrets", async () => {
  const rows = new DatabaseSync(`${dir}/t.db`).prepare("select actor, action, target, detail from audit_log").all() as any[];
  const acts = rows.map((r) => r.action); for (const a of ["login.ok", "denied", "service-token", "logout", "owner.bound"]) assert.ok(acts.includes(a), a);
  assert.doesNotMatch(JSON.stringify(rows), new RegExp(TOKEN));
});
const refuses = (extra: Record<string, string>) => new Promise<boolean>((res) => { const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env({ PORT: String(UI + 500), ORCIE_AGENT_PORT: String(AG + 500), ORCIE_API_PORT: String(AG + 1500), ORCIE_DB: `${dir}/r.db`, ...extra }), stdio: "ignore" }); const t = setTimeout(() => { p.kill(); res(false); }, 6000); p.on("exit", (c) => { clearTimeout(t); res(c !== 0); }); });
test("startup refusals: a public host without the other public-mode guards (public-mode.test.ts covers the full set), stub in production, stub on a non-loopback bind", async () => {
  assert.equal(await refuses({ ORCIE_PUBLIC_HOST: "orcie.example.com" }), true);
  assert.equal(await refuses({ NODE_ENV: "production" }), true);
  assert.equal(await refuses({ ORCIE_HOST: "0.0.0.0" }), true);
});
test("fail closed: without ORCIE_OWNER_EMAIL nobody becomes owner", async () => {
  const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env({ PORT: String(UI + 600), ORCIE_AGENT_PORT: String(AG + 600), ORCIE_API_PORT: String(AG + 1600), ORCIE_DB: `${dir}/n.db`, ORCIE_OWNER_EMAIL: "" }), stdio: "ignore" });
  try { await waitUp(`http://127.0.0.1:${UI + 600}/healthz`);
    const r = await fetch(`http://127.0.0.1:${UI + 600}/auth/stub`, { method: "POST", headers: { "content-type": "application/json", origin: `http://127.0.0.1:${UI + 600}` }, body: JSON.stringify({ email: OWNER }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; const me = await (await fetch(`http://127.0.0.1:${UI + 600}/api/me`, { headers: { cookie } })).json() as any;
    assert.deepEqual([me.role, me.status], ["member", "pending"]);
  } finally { p.kill(); }
});

test("security headers: CSP on the page and its assets, nosniff/no-referrer everywhere, no CORS headers", async () => {
  for (const p of ["/", "/healthz", "/api/me"]) { const r = await call(p, { token: p === "/api/me" }); assert.equal(r.headers.get("x-content-type-options"), "nosniff", p); assert.equal(r.headers.get("referrer-policy"), "no-referrer"); assert.equal(r.headers.get("access-control-allow-origin"), null); }
  const csp = (await call("/")).headers.get("content-security-policy") ?? "";
  for (const d of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "connect-src 'self'"]) assert.ok(csp.includes(d), d);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe/); assert.equal((await call("/api/me", { token: true })).headers.get("cache-control"), "no-store");
});
test("paths: bad escapes and ambiguous segments are answered 400 before any route runs", async () => {
  for (const p of ["/api/conversations/%zz", "/api//state", "/api/conversations/a%2Fb"]) assert.equal((await call(p, { token: true })).status, 400, p);
});

test("owner-link: the first-run rescue. Mints only with the service token, redeems once on loopback, sets a session, binds nothing it should not", async () => {
  assert.equal((await call("/auth/owner-link/new", { method: "POST", body: {} })).status, 401); 
  const m = await login("linkmember@test.invalid"); assert.equal((await call("/auth/owner-link/new", { s: m, method: "POST", body: {} })).status, 403); 
  assert.equal((await call("/auth/owner-link/new", { token: true, method: "POST", body: {}, origin: null, headers: { "cf-connecting-ip": "1.1.1.1" } })).status, 401); 
  const mint = await (await svc("/auth/owner-link/new", {})).json() as any; assert.match(mint.url, /^http:\/\/localhost:\d+\/auth\/owner-link\?t=[\w-]{40,}$/);
  const path = mint.url.replace(/^http:\/\/localhost:\d+/, "");
  assert.equal((await call(path, { headers: { "x-forwarded-for": "9.9.9.9" } })).status, 403); 
  const ok = await fetch(`${O}${path}`, { redirect: "manual" }); assert.equal(ok.status, 302); assert.equal(ok.headers.get("location"), "/");
  const sc = (ok.headers.get("set-cookie") ?? "").split(";")[0]; const me = await (await call("/api/me", { s: { cookie: sc, csrf: "" } })).json() as any; assert.deepEqual([me.role, me.status], ["owner", "approved"]);
  assert.equal((await call("/api/state", { s: { cookie: sc, csrf: "" } })).status, 200);
  assert.equal((await fetch(`${O}${path}`, { redirect: "manual" })).status, 403); 
  for (let i = 0; i < 6; i++) await fetch(`${O}/auth/owner-link?t=bogus${i}`); assert.equal((await fetch(`${O}/auth/owner-link?t=bogus-again`)).status, 429); 
  assert.equal((await fetch(`${O}${path}`)).status, 429);
});

test("event streams carry a keepalive comment and a ping event, so a proxy does not close an idle one and the page can tell a quiet stream from a dead one", async () => {
  const port = UI + 500; const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: env({ PORT: String(port), ORCIE_AGENT_PORT: String(port + 1000), ORCIE_API_PORT: String(port + 2000), ORCIE_DB: `${dir}/ka.db`, ORCIE_SSE_PING_MS: "200" }), stdio: "ignore" });
  try { await waitUp(`http://127.0.0.1:${port}/healthz`); const base = `http://127.0.0.1:${port}`; const r = await fetch(`${base}/auth/stub`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: OWNER, name: "S" }) }); const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
    const ctl = new AbortController(); const res = await fetch(`${base}/api/events`, { headers: { cookie }, signal: ctl.signal }); assert.equal(res.status, 200); let buf = ""; (async () => { try { for await (const c of res.body as any) buf += Buffer.from(c).toString(); } catch {  } })();
    await new Promise((r2) => setTimeout(r2, 900)); ctl.abort(); assert.ok((buf.match(/: ping/g) ?? []).length >= 2, `expected pings, got ${JSON.stringify(buf)}`); const datas = buf.split("\n").filter((l) => l.startsWith("data:")); assert.ok(datas.length >= 1 && datas.every((l) => l === `data: {"type":"ping"}`), "the only data events are the ping event the page uses to detect a stalled stream");
  } finally { p.kill(); }
});
