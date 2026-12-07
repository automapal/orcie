// D78 part (b): a stranger who signs in with Google on the public address becomes a pending request with no grants;
// the owner approves (grants default to nothing) or denies (blocked 7 days); limits keep the list small.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { createFakeIdp, type IdentityProvider } from "../src/adapters/google-idp.js";
import { openSqlitePeople } from "../src/adapters/sqlite-people.js";
import { base32Decode, codeAt } from "../src/domain/totp.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";

const HOST = "app.example.com";
const ORIGIN = `https://${HOST}`;
let dir = "", keyDir = "", srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-mp-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-mpkey-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }
function raw(base: string, method: string, path: string, headers: Array<[string, string]>, body?: string): Promise<Res> {
  const u = new URL(base);
  return new Promise((ok, bad) => {
    const r = request({ host: u.hostname, port: Number(u.port), method, path, setHost: false }, (res) => {
      let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
    });
    r.on("error", bad);
    for (const [k, v] of headers) r.appendHeader(k, v);
    if (body !== undefined) r.end(body); else r.end();
  });
}
const pub = (method: string, path: string, headers: Array<[string, string]> = [], body?: string) =>
  raw(srv!.publicListenUrl!, method, path, [["Host", HOST], ...(headers.some(([k]) => k === "CF-Connecting-IP") ? [] : [["CF-Connecting-IP", "192.0.2.10"] as [string, string]]), ...headers], body);
const cookieOf = (r: Res) => String([r.headers["set-cookie"]].flat().find((x) => /^(__Host-)?sid=/.test(String(x))) ?? "").split(";")[0]!;
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { authorization: `Bearer ${token()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
type Who = { cookie: string; csrf: string };
const json = (r: Res) => JSON.parse(r.body) as any;
async function ownerLocal(): Promise<Who> {
  const link = await (await ctl("POST", "/api/local-signin/new")).json() as { link: string };
  const r = await fetch(link.link, { redirect: "manual" });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json() as any;
  return { cookie, csrf: me.csrfToken };
}
const local = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

let nowMs = Date.now();
const DAY = 86_400_000;
async function world() {
  nowMs = Date.now();
  const fake = createFakeIdp({ now: () => new Date(nowMs) });
  const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
  const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, googleIdp: idp, clock: { now: () => new Date(nowMs) }, sessionIdleMs: 400 * DAY, sessionMaxMs: 400 * DAY });
  const signIn = async (sub: string, email: string, ip = "192.0.2.10") => {
    const st = await pub("GET", "/api/auth/google/start", [["CF-Connecting-IP", ip]]);
    const pre = String([st.headers["set-cookie"]].flat().find((x) => String(x).startsWith("__Host-orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(String(st.headers["location"]), ORIGIN).searchParams.get("state")!;
    const a = asked.get(state)!;
    const code = fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub, email, verified: true });
    return pub("GET", `/api/auth/google/callback?${new URLSearchParams({ code, state })}`, [["Cookie", pre], ["CF-Connecting-IP", ip]]);
  };
  const signInLocal = async (sub: string, email: string) => {
    const st = await fetch(`${srv!.url}/api/auth/google/start`, { redirect: "manual" });
    const pre = (st.headers.getSetCookie().find((x) => x.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(st.headers.get("location")!, srv!.url).searchParams.get("state")!;
    const a = asked.get(state)!;
    const code = fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub, email, verified: true });
    await fetch(`${srv!.url}/api/auth/google/callback?${new URLSearchParams({ code, state })}`, { redirect: "manual", headers: { cookie: pre } });
  };
  const owner = await ownerLocal();
  const people = async () => (await (await local(owner, "GET", "/api/people")).json() as any).people as any[];
  const requests = async () => (await (await local(owner, "GET", "/api/people/requests")).json() as any);
  return { signIn, signInLocal, owner, requests, people };
}
const sessionOf = async (cookie: string) => json(await pub("GET", "/api/session", [["Cookie", cookie]]));

describe("asking for access", () => {
  it("a stranger becomes pending with a session that is refused everywhere and shows no owner fields", async () => {
    const { signIn, requests } = await world();
    const r = await signIn("sub-zed", "zed@example.com");
    expect(r.status).toBe(302);
    const cookie = cookieOf(r);
    expect(cookie.startsWith("__Host-sid=")).toBe(true);
    const me = await sessionOf(cookie);
    expect([me.role, me.status]).toEqual(["member", "pending"]);
    for (const p of ["/api/conversations", "/api/events", "/api/vault", "/api/people", "/api/people/requests", "/api/agents"]) {
      const x = await pub("GET", p, [["Cookie", cookie]]);
      expect([p, x.status, json(x).code]).toEqual([p, 403, "pending"]);
      expect(x.body).not.toMatch(/example\.com|owner@/);
    }
    const list = await requests();
    expect(list.requests).toHaveLength(1);
    expect(list.requests[0].email).toBe("zed@example.com");
    expect(list.full).toBe(false);
  });

  it("approving grants nothing by default: read-only, no rooms, no agents", async () => {
    const { signIn, owner, requests } = await world();
    await signIn("sub-zed", "zed@example.com");
    const id = (await requests()).requests[0].id as string;
    const ok = await local(owner, "POST", `/api/people/${id}/approve`, {});
    expect(ok.status).toBe(200);
    const body = await ok.json() as any;
    expect([body.role, body.canSend, body.grants]).toEqual(["viewer", false, { rooms: [], agents: [] }]);
    expect((await requests()).requests).toHaveLength(0);
    expect((await local(owner, "POST", `/api/people/${id}/approve`, {})).status).toBe(409);
  });

  it("approving with grants that name a missing room or agent is refused and leaves them pending", async () => {
    const { signIn, owner, requests } = await world();
    await signIn("sub-zed", "zed@example.com");
    const id = (await requests()).requests[0].id as string;
    expect((await local(owner, "POST", `/api/people/${id}/approve`, { rooms: ["nope"] })).status).toBe(400);
    expect((await local(owner, "POST", `/api/people/${id}/approve`, { agents: ["nope"] })).status).toBe(400);
    expect((await local(owner, "POST", `/api/people/${id}/approve`, { role: "owner" })).status).toBe(400);
    expect((await requests()).requests).toHaveLength(1);
  });

  it("denying blocks the account with retryAfter, and the same account does not become a new request", async () => {
    const { signIn, owner, requests } = await world();
    const first = await signIn("sub-zed", "zed@example.com");
    const id = (await requests()).requests[0].id as string;
    expect((await local(owner, "POST", `/api/people/${id}/deny`)).status).toBe(200);
    const me = await sessionOf(cookieOf(first));
    expect(me.status).toBe("denied");
    expect(me.retryAfter).toBeGreaterThan(6 * 86_400);
    expect(me.retryAfter).toBeLessThanOrEqual(7 * 86_400);
    const x = await pub("GET", "/api/conversations", [["Cookie", cookieOf(first)]]);
    expect([x.status, json(x).code]).toEqual([403, "denied"]);
    const row = (await (await local(owner, "GET", "/api/people")).json() as any).people.find((p: any) => p.id === id);
    expect(Date.parse(row.deniedUntil) - nowMs).toBeGreaterThan(6 * 86_400_000);
    const again = await signIn("sub-zed", "zed@example.com");
    expect((await sessionOf(cookieOf(again))).status).toBe("denied");
    expect((await requests()).requests).toHaveLength(0);
  });

  it("deniedUntil is on the people list only while a denial is in effect", async () => {
    const { signIn, owner, requests, people } = await world();
    await signIn("sub-n", "n@example.com", "198.51.100.1");
    await signIn("sub-e", "e@example.com", "198.51.100.2");
    const rs = (await requests()).requests as any[];
    const never = rs.find((r) => r.email === "n@example.com").id as string, ended = rs.find((r) => r.email === "e@example.com").id as string;
    const t0 = nowMs;
    await local(owner, "POST", `/api/people/${ended}/deny`);
    expect((await people()).find((p) => p.id === never).deniedUntil).toBeUndefined();
    expect(Date.parse((await people()).find((p) => p.id === ended).deniedUntil)).toBe(t0 + 7 * DAY);
    nowMs = t0 + 7 * DAY - 1;
    expect((await people()).find((p) => p.id === ended).deniedUntil).toBeDefined();
    nowMs = t0 + 7 * DAY; // the denial ended; the row is still there until a sweep
    const row = (await people()).find((p) => p.id === ended);
    expect([row.state, row.deniedUntil]).toEqual(["pending", undefined]);
  });

  it("the 21st waiting request is sent to /?signin=requests_full with no session", async () => {
    const { signIn, requests } = await world();
    for (let i = 0; i < 20; i++) expect((await signIn(`sub-${i}`, `p${i}@example.com`, `198.51.100.${i + 1}`)).status).toBe(302);
    const r = await signIn("sub-late", "late@example.com", "203.0.113.5");
    expect(r.headers["location"]).toBe("/?signin=requests_full");
    expect(cookieOf(r)).toBe("");
    const list = await requests();
    expect(list.requests).toHaveLength(20);
    expect(list.full).toBe(true);
  });

  it("one address may create 5 new requests an hour; a person who already exists is not counted", async () => {
    const { signIn } = await world();
    for (let i = 0; i < 5; i++) expect((await signIn(`s${i}`, `q${i}@example.com`, "198.51.100.77")).headers["location"]).toBe("/");
    expect((await signIn("s5", "q5@example.com", "198.51.100.77")).headers["location"]).toBe("/?signin=rate_limited");
    expect((await signIn("s0", "q0@example.com", "198.51.100.77")).headers["location"]).toBe("/");
  });

  it("every owner route looks missing to a member; a member session never reaches the vault", async () => {
    const { signIn, owner, requests } = await world();
    const cookie = cookieOf(await signIn("sub-zed", "zed@example.com"));
    const id = (await requests()).requests[0].id as string;
    await local(owner, "POST", `/api/people/${id}/approve`, {});
    const s = await pub("GET", "/api/session", [["Cookie", cookie]]);
    const csrf = json(s).csrfToken as string;
    for (const [m, p] of [["GET", "/api/vault"], ["GET", "/api/people/requests"], ["POST", `/api/people/${id}/approve`], ["POST", `/api/people/${id}/deny`], ["GET", "/api/people"]] as const) {
      const x = await pub(m, p, [["Cookie", cookie], ["Origin", ORIGIN], ["x-csrf-token", csrf], ["content-type", "application/json"]], m === "POST" ? "{}" : undefined);
      expect([m, p, x.status === 404 || x.status === 403]).toEqual([m, p, true]);
    }
  });

  it("a viewer approved with canSend true still cannot send", async () => {
    const { signIn, owner, requests, people } = await world();
    await signIn("sub-v", "v@example.com");
    const id = (await requests()).requests[0].id as string;
    const ok = await local(owner, "POST", `/api/people/${id}/approve`, { role: "viewer", canSend: true });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any).canSend).toBe(false);
    expect((await people()).find((p) => p.id === id).canSend).toBe(false);
    const m = await local(owner, "POST", `/api/people/${id}/approve`, { role: "member", canSend: true });
    expect(m.status).toBe(409); // already approved; the member case is covered by the access route tests
  });

  it("approving a denied person clears the denial", async () => {
    const { signIn, owner, requests } = await world();
    const c = cookieOf(await signIn("sub-d", "d@example.com"));
    const id = (await requests()).requests[0].id as string;
    await local(owner, "POST", `/api/people/${id}/deny`);
    expect((await sessionOf(c)).status).toBe("denied");
    expect((await local(owner, "POST", `/api/people/${id}/approve`, {})).status).toBe(200);
    const me = await sessionOf(c);
    expect(me.status).toBe("needs_enrol");
    expect(me.retryAfter).toBeUndefined();
    // The denial row itself is gone, so a person who later goes back to pending is not still blocked.
    await srv!.stop(); srv = undefined;
    const store = openSqlitePeople(dir, "default", new Date(nowMs));
    expect(store.denial(id, new Date(nowMs))).toBeUndefined();
    store.close();
  });
});

describe("the sweep of access requests", () => {
  it("a request is deleted at 14 days and its session ends; one a millisecond younger stays", async () => {
    const { signIn, requests } = await world();
    const t0 = nowMs;
    const a = cookieOf(await signIn("sub-a", "a@example.com", "198.51.100.1"));
    nowMs = t0 + 2;
    const b = cookieOf(await signIn("sub-b", "b@example.com", "198.51.100.2"));
    nowMs = t0 + 14 * DAY - 1; // a is 1 ms short of 14 days: both still wait
    expect((await requests()).requests).toHaveLength(2);
    nowMs = t0 + 14 * DAY; // a is 14 days old and goes; b is 2 ms younger and stays
    const list = await requests();
    expect(list.requests.map((r: any) => r.email)).toEqual(["b@example.com"]);
    expect((await pub("GET", "/api/session", [["Cookie", a]])).status).toBe(401);
    expect((await pub("GET", "/api/session", [["Cookie", b]])).status).toBe(200);
  });

  it("a denial that has ended is deleted and the same account can ask again", async () => {
    const { signIn, owner, requests } = await world();
    const c = cookieOf(await signIn("sub-x", "x@example.com"));
    const id = (await requests()).requests[0].id as string;
    await local(owner, "POST", `/api/people/${id}/deny`);
    nowMs += 7 * DAY - 1;
    await requests();
    expect((await sessionOf(c)).status).toBe("denied");
    nowMs += 1;
    expect((await requests()).requests).toHaveLength(0);
    expect((await pub("GET", "/api/session", [["Cookie", c]])).status).toBe(401);
    const again = await signIn("sub-x", "x@example.com");
    expect((await sessionOf(cookieOf(again))).status).toBe("pending");
    expect((await requests()).requests).toHaveLength(1);
  });

  it("never deletes the owner, an approved person, or a pending person that has no request time", async () => {
    const { signIn, signInLocal, owner, requests, people } = await world();
    await signInLocal("sub-local", "local@example.com"); // pending, created on this computer: not a public request
    await signIn("sub-ok", "ok@example.com");
    const ok = (await requests()).requests.find((r: any) => r.email === "ok@example.com").id as string;
    await local(owner, "POST", `/api/people/${ok}/approve`, {});
    nowMs += 40 * DAY;
    await requests();
    const left = (await people()).map((p) => p.email).sort();
    expect(left).toEqual(["", "local@example.com", "ok@example.com"]);
  });
});

const mutate = (w: { cookie: string; csrf: string }) => [["Cookie", w.cookie], ["Origin", ORIGIN], ["x-csrf-token", w.csrf], ["content-type", "application/json"]] as Array<[string, string]>;

describe("the 14-day two-step deadline (lead's ruling: only the public address is lost)", () => {
  const approvedMember = async () => {
    const w = await world();
    const r = await w.signIn("sub-m", "m@example.com");
    const cookie = cookieOf(r);
    const id = (await w.requests()).requests[0].id as string;
    const grants = { role: "member", canSend: true };
    expect((await local(w.owner, "POST", `/api/people/${id}/approve`, grants)).status).toBe(200);
    const csrf = (await sessionOf(cookie)).csrfToken as string;
    return { ...w, id, cookie, csrf, approvedAt: nowMs };
  };
  const enrolStart = async (m: { cookie: string; csrf: string }) => json(await pub("POST", "/api/2fa/enroll", mutate(m), "{}"));

  it("at 14 days minus 1 ms an unenrolled member can still enrol; at exactly 14 days the public address answers needs_owner on every route", async () => {
    const m = await approvedMember();
    nowMs = m.approvedAt + 14 * DAY - 1;
    const near = await sessionOf(m.cookie);
    expect(near.status).toBe("needs_enrol");
    expect(Date.parse(near.approvedUntil)).toBe(m.approvedAt + 14 * DAY);
    expect(near.enrolExpired).toBeUndefined();
    expect((await pub("POST", "/api/2fa/enroll", mutate(m), "{}")).status).toBe(200);
    nowMs = m.approvedAt + 14 * DAY;
    const late = await sessionOf(m.cookie); // a session that was already open
    expect([late.status, late.enrolExpired, late.role]).toEqual(["approved", true, "member"]);
    for (const [method, p] of [["GET", "/api/conversations"], ["GET", "/api/2fa"], ["POST", "/api/2fa/enroll"], ["POST", "/api/2fa/confirm"], ["GET", "/api/vault"]] as const) {
      const x = await pub(method, p, mutate(m), method === "POST" ? "{}" : undefined);
      expect([method, p, x.status, json(x).code]).toEqual([method, p, 403, "needs_owner"]);
    }
  });

  it("an enrolment started in time but confirmed late is refused", async () => {
    const m = await approvedMember();
    nowMs = m.approvedAt + 14 * DAY - 5;
    const e = await enrolStart(m);
    const key = base32Decode(e.secret);
    nowMs = m.approvedAt + 14 * DAY;
    const c = await pub("POST", "/api/2fa/confirm", mutate(m), JSON.stringify({ code: codeAt(key, Math.floor(nowMs / 30_000)) }));
    expect([c.status, json(c).code]).toEqual([403, "needs_owner"]);
    expect((await m.people()).find((p) => p.id === m.id).twoFactor).toBe(false);
  });

  it("the member stays approved with their grants and is never swept, however long they wait; the owner sees enrolExpired", async () => {
    const m = await approvedMember();
    nowMs = m.approvedAt + 60 * DAY;
    await m.requests();
    const row = (await m.people()).find((p) => p.id === m.id);
    expect([row.state, row.canSend, row.enrolExpired]).toEqual(["approved", true, true]);
    expect((await m.people()).filter((p) => p.id !== m.id && p.enrolExpired)).toEqual([]);
  });

  it("reopening restores the public address, restarts 14 days and keeps grants exactly", async () => {
    const m = await approvedMember();
    const before = (await m.people()).find((p) => p.id === m.id).grants;
    nowMs = m.approvedAt + 15 * DAY;
    expect((await local(m.owner, "POST", `/api/people/${m.id}/reopen-enrolment`)).status).toBe(200);
    const row = (await m.people()).find((p) => p.id === m.id);
    expect([row.enrolExpired, row.canSend, row.grants]).toEqual([undefined, true, before]);
    expect((await pub("POST", "/api/2fa/enroll", mutate(m), "{}")).status).toBe(200);
    nowMs += 14 * DAY;
    expect((await pub("GET", "/api/2fa", mutate(m))).status).toBe(403);
  });

  it("reopen is refused (409) for the owner, a pending person, an enrolled member and one still inside their 14 days; unknown is 404; it is audited", async () => {
    const m = await approvedMember();
    const re = (id: string) => local(m.owner, "POST", `/api/people/${id}/reopen-enrolment`);
    expect((await re(m.id)).status).toBe(409); // inside 14 days
    expect((await re("owner")).status).toBe(409);
    expect((await re("p_nobody")).status).toBe(404);
    await m.signIn("sub-p", "p@example.com", "198.51.100.9");
    const pending = (await m.requests()).requests[0].id as string;
    expect((await re(pending)).status).toBe(409);
    const e = await enrolStart(m);
    expect((await pub("POST", "/api/2fa/confirm", mutate(m), JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(nowMs / 30_000)) }))).status).toBe(200);
    nowMs = m.approvedAt + 30 * DAY;
    expect((await re(m.id)).status).toBe(409); // enrolled
    const kinds = ((await (await local(m.owner, "GET", "/api/audit")).json() as any).entries as any[]).map((x) => x.kind);
    expect(kinds).not.toContain("person.enrolment_reopened");
  });

  it("an expired member who is reopened is audited, and the owner and a member can never call the route", async () => {
    const m = await approvedMember();
    nowMs = m.approvedAt + 15 * DAY;
    const csrf = (await sessionOf(m.cookie)).csrfToken as string;
    const x = await pub("POST", `/api/people/${m.id}/reopen-enrolment`, [["Cookie", m.cookie], ["Origin", ORIGIN], ["x-csrf-token", csrf], ["content-type", "application/json"]], "{}");
    expect([404, 403]).toContain(x.status);
    expect((await local(m.owner, "POST", `/api/people/${m.id}/reopen-enrolment`)).status).toBe(200);
    const kinds = ((await (await local(m.owner, "GET", "/api/audit")).json() as any).entries as any[]).map((e) => e.kind);
    expect(kinds).toContain("person.enrolment_reopened");
  });

  it("a member who has set up two-step never expires", async () => {
    const m = await approvedMember();
    const e = await enrolStart(m);
    const key = base32Decode(e.secret);
    expect((await pub("POST", "/api/2fa/confirm", mutate(m), JSON.stringify({ code: codeAt(key, Math.floor(nowMs / 30_000)) }))).status).toBe(200);
    nowMs = m.approvedAt + 30 * DAY;
    expect((await m.people()).find((p) => p.id === m.id).enrolExpired).toBeUndefined();
  });

  it("a person created on this computer and denied is still there after 7 days", async () => {
    const { signInLocal, owner, people } = await world();
    await signInLocal("sub-loc", "loc@example.com");
    const id = (await people()).find((p) => p.email === "loc@example.com").id as string;
    expect((await local(owner, "POST", `/api/people/${id}/deny`)).status).toBe(200);
    nowMs += 8 * DAY;
    await local(owner, "GET", "/api/people/requests");
    expect((await people()).some((p) => p.id === id)).toBe(true);
  });
});
