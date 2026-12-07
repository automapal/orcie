// D78 part (a): two-step sign-in is per person. A member on the public address enrols their own secret (never the owner's),
// has their own attempt counters and recovery codes, and gets a new session after enrolling and after every pass.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { createFakeIdp, type IdentityProvider } from "../src/adapters/google-idp.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { base32Decode, codeAt } from "../src/domain/totp.js";

const HOST = "app.example.com";
const ORIGIN = `https://${HOST}`;
let dir = "", keyDir = "", srv: RunningServer | undefined;
beforeEach(() => { used.clear(); dir = mkdtempSync(join(tmpdir(), "orcie-mt-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-mtkey-")); });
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
  raw(srv!.publicListenUrl!, method, path, [["Host", HOST], ["CF-Connecting-IP", "192.0.2.10"], ...headers], body);
const cookieOf = (r: Res) => String([r.headers["set-cookie"]].flat().find((x) => /^(__Host-)?sid=/.test(String(x))) ?? "").split(";")[0]!;
/** A code is used once and only the steps next to now are accepted, so each secret takes the steps -1, 0, +1 in order. */
const used = new Map<string, number>();
const nextCode = (key: Buffer) => { const k = key.toString("hex"); const n = used.get(k) ?? -1; used.set(k, n + 1); return codeAt(key, Math.floor(Date.now() / 30_000) + n); };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { authorization: `Bearer ${token()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

type Who = { cookie: string; csrf: string };
const json = (r: Res) => JSON.parse(r.body) as any;
async function ownerLocal(): Promise<Who & { id: string }> {
  const link = await (await ctl("POST", "/api/local-signin/new")).json() as { link: string };
  const r = await fetch(link.link, { redirect: "manual" });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json() as any;
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const local = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const mutate = (who: Who) => [["Cookie", who.cookie], ["Origin", ORIGIN], ["x-csrf-token", who.csrf], ["content-type", "application/json"]] as Array<[string, string]>;

async function start() {
  const fake = createFakeIdp({ now: () => new Date() });
  const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
  const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, googleIdp: idp });
  const code = (state: string, sub: string, email: string) => {
    const a = asked.get(state)!;
    return fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub, email, verified: true });
  };
  /** Signs in with Google on the local listener (creates the person if new). */
  const signInLocal = async (sub: string, email: string) => {
    const st = await fetch(`${srv!.url}/api/auth/google/start`, { redirect: "manual" }); if (!st.headers.get("location")) {}
    const pre = (st.headers.getSetCookie().find((x) => x.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(st.headers.get("location")!, srv!.url).searchParams.get("state") ?? (() => { throw new Error(`start -> ${st.headers.get("location")}`); })();
    const cb = await fetch(`${srv!.url}/api/auth/google/callback?${new URLSearchParams({ code: code(state, sub, email), state })}`, { redirect: "manual", headers: { cookie: pre } });
    return (cb.headers.getSetCookie().find((x) => x.startsWith("sid=")) ?? "").split(";")[0]!;
  };
  /** The same on the public listener; returns the response. */
  const signInPublic = async (sub: string, email: string, ip = "192.0.2.10") => {
    const st = await pub("GET", "/api/auth/google/start", [["CF-Connecting-IP", ip]]);
    const pre = String([st.headers["set-cookie"]].flat().find((x) => String(x).startsWith("__Host-orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(String(st.headers["location"]), ORIGIN).searchParams.get("state")!;
    return pub("GET", `/api/auth/google/callback?${new URLSearchParams({ code: code(state, sub, email), state })}`, [["Cookie", pre], ["CF-Connecting-IP", ip]]);
  };
  return { signInLocal, signInPublic };
}

/** A member Mia known to the owner (signed in once locally), approved with no grants; returns a function for fresh public sessions. */
async function world() {
  const g = await start();
  const owner = await ownerLocal();
  await g.signInLocal("sub-mia", "mia@example.com");
  const mia = (await (await local(owner, "GET", "/api/people")).json() as any).people.find((p: any) => p.email === "mia@example.com");
  expect((await local(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  const session = async (sub = "sub-mia", email = "mia@example.com"): Promise<Who> => {
    const r = await g.signInPublic(sub, email);
    expect(r.status).toBe(302);
    const cookie = cookieOf(r);
    expect(cookie.startsWith("__Host-sid=")).toBe(true);
    const csrf = json(await pub("GET", "/api/session", [["Cookie", cookie]])).csrfToken as string;
    return { cookie, csrf };
  };
  return { g, owner, mia, session };
}
const enrol = async (w: Who) => {
  const e = json(await pub("POST", "/api/2fa/enroll", mutate(w), "{}"));
  const key = base32Decode(e.secret);
  const c = await pub("POST", "/api/2fa/confirm", mutate(w), JSON.stringify({ code: nextCode(key) }));
  return { key, status: c.status, res: c, recoveryCodes: (c.status === 200 ? json(c).recoveryCodes : []) as string[] };
};

describe("a member's own two-step on the public address", () => {
  it("every member session body carries a status; until they enrol the only way forward is enrolment", async () => {
    const { session } = await world();
    const a = await session();
    const me = json(await pub("GET", "/api/session", [["Cookie", a.cookie]]));
    expect(me.role).toBe("member");
    expect(me.status).toBe("needs_enrol");
    expect(me.secondFactorRequired).toBe(true);
    expect(me.secondFactorPassed).toBe(false);
    for (const p of ["/api/conversations", "/api/events", "/api/vault", "/api/people"]) {
      const r = await pub("GET", p, [["Cookie", a.cookie]]);
      expect([p, r.status, json(r).code]).toEqual([p, 403, "needs_enrol"]);
    }
  });

  it("enrolling gives them recovery codes and a new session; the old cookie and their other sessions stop working", async () => {
    const { session } = await world();
    const a = await session(), b = await session();
    const done = await enrol(a);
    expect(done.status).toBe(200);
    expect(done.recoveryCodes).toHaveLength(10);
    const fresh = cookieOf(done.res);
    expect(fresh).not.toBe("");
    expect(fresh).not.toBe(a.cookie);
    expect((await pub("GET", "/api/session", [["Cookie", a.cookie]])).status).toBe(401);
    expect((await pub("GET", "/api/session", [["Cookie", b.cookie]])).status).toBe(401);
    const me = json(await pub("GET", "/api/session", [["Cookie", fresh]]));
    expect([me.status, me.secondFactorPassed, me.secondFactorEnrolled]).toEqual(["approved", true, true]);
    expect((await pub("GET", "/api/conversations", [["Cookie", fresh]])).status).toBe(200);
  });

  it("after enrolling, a new sign-in must pass a code; every pass gives a new session id and a code works once", async () => {
    const { session } = await world();
    const first = await session();
    const { key } = await enrol(first);
    const s = await session();
    expect(json(await pub("GET", "/api/session", [["Cookie", s.cookie]])).status).toBe("approved");
    expect(json(await pub("GET", "/api/conversations", [["Cookie", s.cookie]])).code).toBe("2fa_required");
    const code = nextCode(key);
    const ok = await pub("POST", "/api/2fa/verify", mutate(s), JSON.stringify({ code }));
    expect(ok.status).toBe(204);
    const passed = cookieOf(ok);
    expect(passed).not.toBe(s.cookie);
    expect((await pub("GET", "/api/session", [["Cookie", s.cookie]])).status).toBe(401); // the cookie from before the pass is dead
    expect((await pub("GET", "/api/conversations", [["Cookie", passed]])).status).toBe(200);
    // The same code again, from another sign-in, is refused.
    const t = await session();
    const again = await pub("POST", "/api/2fa/verify", mutate(t), JSON.stringify({ code }));
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(json(await pub("GET", "/api/session", [["Cookie", t.cookie]])).secondFactorPassed).toBe(false);
  });

  it("the owner's secret never passes a member and a member's never passes the owner", async () => {
    const { session, owner } = await world();
    const a = await session();
    const m = await enrol(a);
    // The owner enrols locally.
    const e = await (await local(owner, "POST", "/api/2fa/enroll", {})).json() as any;
    const ownerKey = base32Decode(e.secret);
    expect((await local(owner, "POST", "/api/2fa/confirm", { code: codeAt(ownerKey, Math.floor(Date.now() / 30_000)) })).status).toBe(200);
    expect(base32Decode(e.secret).equals(m.key)).toBe(false);
    const s = await session();
    const bad = await pub("POST", "/api/2fa/verify", mutate(s), JSON.stringify({ code: nextCode(ownerKey) }));
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const good = await pub("POST", "/api/2fa/verify", mutate(s), JSON.stringify({ code: nextCode(m.key) }));
    expect(good.status).toBe(204);
  });

  it("one member's wrong codes lock only that member, never the owner or another member", async () => {
    const { session, owner, g } = await world();
    const a = await session();
    const m = await enrol(a);
    // Another member, Noor.
    await g.signInLocal("sub-noor", "noor@example.com");
    const noor = (await (await local(owner, "GET", "/api/people")).json() as any).people.find((p: any) => p.email === "noor@example.com");
    await local(owner, "PATCH", `/api/people/${noor.id}`, { state: "approved" });
    const nsess = await session("sub-noor", "noor@example.com");
    const n = await enrol(nsess);
    const s = await session();
    for (let i = 0; i < 6; i++) await pub("POST", "/api/2fa/verify", mutate(s), JSON.stringify({ code: "000000" }));
    const locked = await pub("POST", "/api/2fa/verify", mutate(s), JSON.stringify({ code: nextCode(m.key) }));
    expect(locked.status).toBe(429);
    // Noor is unaffected.
    const ns = await session("sub-noor", "noor@example.com");
    expect((await pub("POST", "/api/2fa/verify", mutate(ns), JSON.stringify({ code: nextCode(n.key) }))).status).toBe(204);
    // The owner (locally) is unaffected too.
    const e = await (await local(owner, "POST", "/api/2fa/enroll", {})).json() as any;
    expect((await local(owner, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) })).status).toBe(200);
  });

  it("the owner can't enrol on the public address, and a passed member still can't reach owner routes", async () => {
    const { session } = await world();
    const s = await session();
    const done = await enrol(s);
    const fresh = { cookie: cookieOf(done.res), csrf: json(await pub("GET", "/api/session", [["Cookie", cookieOf(done.res)]])).csrfToken as string };
    for (const p of ["/api/vault", "/api/people", "/api/agents", "/api/system/vm", "/api/cloud", "/api/audit"]) {
      const r = await pub("GET", p, [["Cookie", fresh.cookie]]);
      expect([p, r.status]).toEqual([p, 404]);
    }
    // After passing, enrolling again is not on offer to a member either.
    expect((await pub("POST", "/api/2fa/enroll", mutate(fresh), "{}")).status).toBe(404);
    // The owner on the public address: enrolment stays local only.
    const link = new URL(await (await (await ctl("POST", "/api/local-signin/new?public=1")).json() as any).link);
    const o = await pub("GET", link.pathname + link.search);
    const oc = cookieOf(o);
    const ocsrf = json(await pub("GET", "/api/session", [["Cookie", oc]])).csrfToken as string;
    expect((await pub("POST", "/api/2fa/enroll", mutate({ cookie: oc, csrf: ocsrf }), "{}")).status).toBe(404);
  });

  it("the owner resetting a member's two-step ends their sessions and deletes their secret and recovery codes", async () => {
    const { session, owner, mia } = await world();
    const a = await session();
    const done = await enrol(a);
    const list0 = (await (await local(owner, "GET", "/api/people")).json() as any).people.find((p: any) => p.id === mia.id);
    expect(list0.twoFactor).toBe(true);
    const live = { cookie: cookieOf(done.res), csrf: "" };
    expect((await local(owner, "POST", `/api/people/${mia.id}/2fa/reset`, {})).status).toBe(200);
    expect((await pub("GET", "/api/session", [["Cookie", live.cookie]])).status).toBe(401);
    const list1 = (await (await local(owner, "GET", "/api/people")).json() as any).people.find((p: any) => p.id === mia.id);
    expect(list1.twoFactor).toBe(false);
    const s = await session();
    expect(json(await pub("GET", "/api/session", [["Cookie", s.cookie]])).status).toBe("needs_enrol");
    // An old recovery code gets nothing: there is nothing to verify against until they enrol again.
    const rc = await pub("POST", "/api/2fa/verify", mutate(s), JSON.stringify({ recoveryCode: done.recoveryCodes[0] }));
    expect(rc.status).toBeGreaterThanOrEqual(400);
    // After enrolling afresh, the old recovery code still doesn't work (new codes were issued).
    const again = await enrol(s);
    expect(again.status).toBe(200);
    const s2 = await session();
    const old = await pub("POST", "/api/2fa/verify", mutate(s2), JSON.stringify({ recoveryCode: done.recoveryCodes[0] }));
    expect(old.status).toBeGreaterThanOrEqual(400);
    const fresh = await pub("POST", "/api/2fa/verify", mutate(s2), JSON.stringify({ recoveryCode: again.recoveryCodes[0] }));
    expect(fresh.status).toBe(204);
    // The owner's own record can't be reset this way.
    expect((await local(owner, "POST", `/api/people/${owner.id}/2fa/reset`, {})).status).toBe(409);
    // A member can't call it.
    const m = { cookie: cookieOf(fresh), csrf: "" };
    expect((await pub("POST", `/api/people/${mia.id}/2fa/reset`, [["Cookie", m.cookie], ["Origin", ORIGIN], ["content-type", "application/json"]], "{}")).status).toBe(404);
  });

  it("a pending person on the public address gets status pending and 403 pending everywhere; a stranger becomes a pending request", async () => {
    const { g, owner } = await world();
    await g.signInLocal("sub-pat", "pat@example.com"); // pending, never approved
    const r = await g.signInPublic("sub-pat", "pat@example.com");
    expect(r.status).toBe(302);
    const c = cookieOf(r);
    expect(json(await pub("GET", "/api/session", [["Cookie", c]])).status).toBe("pending");
    for (const p of ["/api/conversations", "/api/events", "/api/vault"]) {
      const x = await pub("GET", p, [["Cookie", c]]);
      expect([p, x.status, json(x).code]).toEqual([p, 403, "pending"]);
    }
    expect(JSON.stringify(json(await pub("GET", "/api/session", [["Cookie", c]]))).toLowerCase()).not.toContain("owner@");
    const stranger = await g.signInPublic("sub-nobody", "nobody@example.com");
    expect(stranger.headers["location"]).toBe("/");
    expect(json(await pub("GET", "/api/session", [["Cookie", cookieOf(stranger)]])).status).toBe("pending");
    expect(owner.id).toBe("owner");
  });

  it("on the local listener a member session carries a status too", async () => {
    const { g, owner, mia } = await world();
    const cookie = await g.signInLocal("sub-mia", "mia@example.com");
    const me = await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json() as any;
    expect(me.status).toBe("approved");
    await local(owner, "PATCH", `/api/people/${mia.id}`, { state: "disabled" });
  });
});
