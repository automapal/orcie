import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { preSigninCookie, sessionCookieAttrs, sessionCookieName } from "../../src/adapters/http/cookies.js";
import { createFakeIdp, pkceChallenge, verifyIdToken } from "../../src/adapters/google-idp.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";

let dir: string, srv: RunningServer | undefined, now: number;
const clock = { now: () => new Date(now) };
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
async function boot(extra: Record<string, unknown> = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-g-")); dirs.push(dir);
  now = Date.parse("2026-12-04T10:00:00Z");
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock, ...extra });
}
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const get = (path: string, cookie = "") => fetch(srv!.url + path, { redirect: "manual", headers: cookie ? { cookie } : {} });
const cookieFrom = (r: Response, name: string) => (r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? "").split(";")[0]!;
async function ownerLogin() {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = cookieFrom(r, "sid");
  const s = await (await get("/api/session", cookie)).json() as any;
  return { cookie, csrf: s.csrfToken as string };
}
/** Starts a Google sign-in in a browser; returns its pre-sign-in cookie and the state. */
async function start() {
  const r = await get("/api/auth/google/start");
  expect(r.status).toBe(302);
  const loc = r.headers.get("location")!;
  return { pre: cookieFrom(r, "orcie_pre"), state: new URL(loc, srv!.url).searchParams.get("state")!, setCookie: r.headers.getSetCookie().join("\n"), loc };
}
/** The user at "Google": returns the callback path. */
async function authorize(state: string, sub: string, email: string, verified = true) {
  const r = await fetch(`${srv!.url}/api/test/google/authorize?${new URLSearchParams({ state, sub, email, verified: String(verified) })}`, { headers: { authorization: `Bearer ${token()}` } });
  expect(r.status).toBe(200);
  return (await r.json() as { callback: string }).callback;
}
const audits = () => { const a = openSqliteAudit(dir, "default"); const r = a.recent(200); a.close(); return r.map((e) => e.kind); };

describe("Google sign-in (spec 04 section 1, L2.2) through the fake issuer", () => {
  it("signs a new person in as pending, with a Lax host-only pre-sign-in cookie, landing on /", async () => {
    await boot();
    // #1632 slice 2 [automapal-orcie-be-4]: methods also lists the enabled sign-in sources.
    expect(await (await get("/api/auth/methods")).json()).toEqual({ google: false, sources: [{ id: "password", kind: "password", label: "Password", state: "ok" }] });
    const s = await start();
    expect(s.loc).toMatch(/^\/api\/test\/google\/authorize\?state=/);
    expect(s.setCookie).toMatch(/orcie_pre=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600/);
    expect(s.setCookie).not.toMatch(/Domain=/i);
    const cb = await authorize(s.state, "g-ada", "Ada@Example.com");
    const r = await get(cb + "&redirect=https://evil.example/", s.pre);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/");
    const cookie = cookieFrom(r, "sid");
    const me = await (await get("/api/session", cookie)).json() as any;
    expect(me).toMatchObject({ role: "member", personState: "pending" });
    const o = await ownerLogin();
    const people = (await (await get("/api/people", o.cookie)).json() as any).people;
    expect(people.find((p: any) => p.id === me.personId)).toMatchObject({ email: "ada@example.com", state: "pending", googleLinked: true });
  });

  it("refuses a callback from another browser (no or wrong pre-sign-in cookie), a reused code, and an unverified email", async () => {
    await boot();
    const s = await start();
    const cb = await authorize(s.state, "g-eve", "eve@example.com");
    const other = await get(cb); // the victim's browser, without the attacker's pre-sign-in cookie
    expect(other.headers.get("location")).toBe("/?signin=failed");
    expect(cookieFrom(other, "sid")).toBe("");
    expect((await get(cb, s.pre)).headers.get("location")).toBe("/?signin=failed"); // state already used
    const u = await start();
    const r = await get(await authorize(u.state, "g-unv", "unv@example.com", false), u.pre);
    expect(r.headers.get("location")).toBe("/?signin=failed");
    const o = await ownerLogin();
    expect(((await (await get("/api/people", o.cookie)).json()) as any).people.map((p: any) => p.email)).not.toContain("unv@example.com");
    expect(audits()).toContain("google.signin_failed");
  });

  it("binds the pre-seeded owner email once, by sub; another account with that email is refused", async () => {
    await boot({ ownerEmail: "Boss@Example.com" });
    const a = await start();
    const r = await get(await authorize(a.state, "g-boss", "boss@example.com"), a.pre);
    const me = await (await get("/api/session", cookieFrom(r, "sid"))).json() as any;
    expect(me).toMatchObject({ personId: "owner", role: "owner" });
    const b = await start();
    const r2 = await get(await authorize(b.state, "g-impostor", "boss@example.com"), b.pre);
    expect(r2.headers.get("location")).toBe("/?signin=failed");
  });

  it("a disabled person lands on /?signin=disabled with no session", async () => {
    await boot();
    const a = await start();
    const me = await (await get("/api/session", cookieFrom(await get(await authorize(a.state, "g-x", "x@example.com"), a.pre), "sid"))).json() as any;
    const o = await ownerLogin();
    await fetch(`${srv!.url}/api/people/${me.personId}`, { method: "PATCH", headers: { "content-type": "application/json", cookie: o.cookie, "x-csrf-token": o.csrf }, body: JSON.stringify({ state: "disabled" }) });
    const b = await start();
    const r = await get(await authorize(b.state, "g-x", "x@example.com"), b.pre);
    expect(r.headers.get("location")).toBe("/?signin=disabled");
    expect(cookieFrom(r, "sid")).toBe("");
  });

  it("links the owner's Google account only when the session that started it completes it", async () => {
    await boot();
    const o = await ownerLogin();
    const other = await ownerLogin();
    const l = await get("/api/auth/google/link", o.cookie);
    expect(l.status).toBe(302);
    const state = new URL(l.headers.get("location")!, srv!.url).searchParams.get("state")!;
    const cb = await get(await authorize(state, "g-owner", "me@example.com")); // Strict cookie: no session on the way back
    expect(cb.headers.get("location")).toBe("/settings?link=pending");
    const complete = (s: { cookie: string; csrf: string }) => fetch(`${srv!.url}/api/auth/google/link/complete`, { method: "POST", headers: { cookie: s.cookie, "x-csrf-token": s.csrf } });
    expect((await complete(other)).status).toBe(404); // another session of the same owner
    const people = async () => ((await (await get("/api/people", o.cookie)).json()) as any).people;
    expect((await people()).find((p: any) => p.id === "owner").googleLinked).toBe(false);
    expect((await complete(o)).status).toBe(204);
    expect((await complete(o)).status).toBe(404); // once
    expect((await people()).find((p: any) => p.id === "owner").googleLinked).toBe(true);
    const s = await start();
    const r = await get(await authorize(s.state, "g-owner", "me@example.com"), s.pre);
    expect((await (await get("/api/session", cookieFrom(r, "sid"))).json() as any).personId).toBe("owner");
    expect(audits()).toEqual(expect.arrayContaining(["google.link_refused", "google.linked"]));
  });

  it("D110: the owner's link takes over their own pending request with that account (its session ends); a member's account is refused with why", async () => {
    await boot();
    const o = await ownerLogin();
    // The owner signed in on the public address first, as a stranger: a pending request with their Google account.
    const a = await start();
    const visitor = cookieFrom(await get(await authorize(a.state, "g-owner", "me@example.com"), a.pre), "sid");
    const me = await (await get("/api/session", visitor)).json() as any;
    expect(me.personId).not.toBe("owner");
    const link = async (sub: string, email: string) => {
      const l = await get("/api/auth/google/link", o.cookie);
      const state = new URL(l.headers.get("location")!, srv!.url).searchParams.get("state")!;
      await get(await authorize(state, sub, email));
      return fetch(`${srv!.url}/api/auth/google/link/complete`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf } });
    };
    expect((await link("g-owner", "me@example.com")).status).toBe(204);
    const people = ((await (await get("/api/people", o.cookie)).json()) as any).people as Array<{ id: string; googleLinked: boolean }>;
    expect(people.map((p) => p.id)).toEqual(["owner"]);
    expect(people[0]!.googleLinked).toBe(true);
    expect((await get("/api/session", visitor)).status).toBe(401); // the request is gone, so its session signs nobody in
    expect(audits()).toEqual(expect.arrayContaining(["owner.took_over_request", "google.linked"]));
    // An approved member's account is not the owner's earlier visit: refused, with the reason, and the member stays.
    const b = await start();
    const mia = await (await get("/api/session", cookieFrom(await get(await authorize(b.state, "g-mia", "mia@example.com"), b.pre), "sid"))).json() as any;
    await fetch(`${srv!.url}/api/people/${mia.personId}`, { method: "PATCH", headers: { "content-type": "application/json", cookie: o.cookie, "x-csrf-token": o.csrf }, body: JSON.stringify({ state: "approved" }) });
    const r = await link("g-mia", "mia@example.com");
    expect([r.status, ((await r.json()) as any).code]).toEqual([400, "google_account_is_member"]);
    const after = ((await (await get("/api/people", o.cookie)).json()) as any).people as Array<{ id: string; state: string }>;
    expect(after.find((p) => p.id === mia.personId)?.state).toBe("approved");
    const s = await start();
    expect((await (await get("/api/session", cookieFrom(await get(await authorize(s.state, "g-owner", "me@example.com"), s.pre), "sid"))).json() as any).personId).toBe("owner");
  });

  it("does not let junk callbacks lock anyone out; only failures in this browser's own flow count toward the client limit", async () => {
    await boot();
    for (let i = 0; i < 20; i++) expect((await get(`/api/auth/google/callback?state=junk${i}&code=x`)).headers.get("location")).toBe("/?signin=failed");
    const ok = await start();
    expect((await get(await authorize(ok.state, "g-fine", "fine@example.com"), ok.pre)).headers.get("location")).toBe("/");
    for (let i = 0; i < 5; i++) { const f = await start(); await get(await authorize(f.state, `g-u${i}`, `u${i}@example.com`, false), f.pre); }
    const after = await start();
    expect((await get(await authorize(after.state, "g-late", "late@example.com"), after.pre)).headers.get("location")).toBe("/?signin=rate_limited");
  });

  it("keeps an open link when the owner's session is rotated by 2FA before it completes", async () => {
    const keyDir = mkdtempSync(join(tmpdir(), "orcie-gk-")); dirs.push(keyDir);
    await boot({ serverKeyPath: join(keyDir, "automapal-orcie", "server.key") });
    const o = await ownerLogin();
    const l = await get("/api/auth/google/link", o.cookie);
    const state = new URL(l.headers.get("location")!, srv!.url).searchParams.get("state")!;
    await get(await authorize(state, "g-owner2", "me2@example.com"));
    const h = { "content-type": "application/json", cookie: o.cookie, "x-csrf-token": o.csrf };
    const e = await (await fetch(`${srv!.url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json() as any;
    const { base32Decode, codeAt } = await import("../../src/domain/totp.js");
    const conf = await fetch(`${srv!.url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(now / 30_000)) }) });
    expect(conf.status).toBe(200);
    const cookie = cookieFrom(conf, "sid");
    const csrf = ((await (await get("/api/session", cookie)).json()) as any).csrfToken;
    expect((await fetch(`${srv!.url}/api/auth/google/link/complete`, { method: "POST", headers: { cookie, "x-csrf-token": csrf } })).status).toBe(204);
  });

  it("limits sign-in starts to 10 per 5 minutes per client", async () => {
    await boot();
    for (let i = 0; i < 10; i++) expect((await get("/api/auth/google/start")).headers.get("location")).not.toMatch(/signin=/);
    expect((await get("/api/auth/google/start")).headers.get("location")).toBe("/?signin=rate_limited");
    now += 5 * 60_000 + 1;
    expect((await get("/api/auth/google/start")).headers.get("location")).not.toMatch(/signin=/);
  });

  it("stores the client in settings, never returns the secret, and reports google: true", async () => {
    await boot();
    const o = await ownerLogin();
    const put = await fetch(`${srv!.url}/api/settings/google`, { method: "PUT", headers: { "content-type": "application/json", cookie: o.cookie, "x-csrf-token": o.csrf }, body: JSON.stringify({ clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-secretvalue" }) });
    expect(put.status).toBe(200);
    const g = await (await get("/api/settings/google", o.cookie)).text();
    expect(g).not.toContain("GOCSPX");
    expect(JSON.parse(g)).toMatchObject({ configured: true, clientId: "123-abc.apps.googleusercontent.com", redirectUri: expect.stringMatching(/\/api\/auth\/google\/callback$/) });
    expect(await (await get("/api/auth/methods")).json()).toMatchObject({ google: true, sources: [{ id: "google" }, { id: "password" }] });
  });
});

describe("without test mode", () => {
  it("always sends a configured sign-in to Google's real authorize address, and has no fake issuer route", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-g-")); dirs.push(dir); now = Date.now();
    srv = await startServer({ port: 0, dataDir: dir, clock });
    const { openFileCredentials } = await import("../../src/adapters/file-credentials.js");
    const c = openFileCredentials(dir, "default");
    c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
    const r = await get("/api/auth/google/start");
    const loc = new URL(r.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
    expect(loc.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/auth\/google\/callback$/);
    expect((await fetch(`${srv!.url}/api/test/google/authorize?state=x&sub=y&email=a@b.c`, { headers: { authorization: `Bearer ${token()}` } })).status).not.toBe(200);
  });

  it("refuses the local sign-in link without its token, and through proxy headers even with it", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-g-")); dirs.push(dir); now = Date.now();
    srv = await startServer({ port: 0, dataDir: dir, clock });
    expect((await get("/api/local-signin?token=nope")).status).toBe(401);
    const link = new URL(srv!.newSignInLink());
    const viaProxy = await fetch(srv!.url + link.pathname + link.search, { redirect: "manual", headers: { "x-forwarded-for": "203.0.113.9" } });
    expect(viaProxy.status).toBe(401);
    expect((await get(link.pathname + link.search)).status).toBe(303);
  });
});

describe("ID token checks", () => {
  it("refuses a tampered token, a wrong audience or nonce, and an expired token", async () => {
    let t = Date.parse("2026-12-04T10:00:00Z");
    const idp = createFakeIdp({ now: () => new Date(t) });
    const mint = async (nonce = "n1") => { const code = idp.issue({ clientId: "c", redirectUri: "r", challenge: pkceChallenge("v"), nonce, sub: "s1", email: "a@b.c", verified: true }); return idp.exchange({ code, codeVerifier: "v", clientId: "c", clientSecret: "x", redirectUri: "r" }); };
    const ok = await mint();
    expect(await verifyIdToken(idp, ok, { clientId: "c", nonce: "n1", now: new Date(t) })).toMatchObject({ sub: "s1", email: "a@b.c", emailVerified: true });
    const [h, p, sig] = ok.split(".");
    const forged = `${h}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p!, "base64url").toString()), sub: "owner" })).toString("base64url")}.${sig}`;
    expect(await verifyIdToken(idp, forged, { clientId: "c", nonce: "n1", now: new Date(t) })).toBeUndefined();
    expect(await verifyIdToken(idp, ok, { clientId: "other", nonce: "n1", now: new Date(t) })).toBeUndefined();
    expect(await verifyIdToken(idp, ok, { clientId: "c", nonce: "n2", now: new Date(t) })).toBeUndefined();
    expect(await verifyIdToken(idp, ok, { clientId: "c", nonce: "n1", now: new Date(t + 10 * 60_000) })).toBeUndefined();
    const code = idp.issue({ clientId: "c", redirectUri: "r", challenge: pkceChallenge("v"), nonce: "n", sub: "s", email: "a@b.c", verified: true });
    await expect(idp.exchange({ code, codeVerifier: "wrong", clientId: "c", clientSecret: "x", redirectUri: "r" })).rejects.toThrow();
  });
});

describe("cookies in public mode", () => {
  // Public mode is refused at start until L2.5; until then these settings are tested directly. L2.5 moves this to a real
  // public-mode server (ARCHITECTURE L2.5).
  it("use the __Host- prefix, Secure, Path=/ and no Domain, for the session and the pre-sign-in cookie", () => {
    expect(sessionCookieName(true)).toBe("__Host-sid");
    expect(sessionCookieAttrs({ publicMode: true, maxAgeSec: 10 })).toMatch(/Path=\/;.*SameSite=Strict.*; Secure$/);
    const pre = preSigninCookie({ publicMode: true, value: "v", maxAgeSec: 600 });
    expect(pre).toMatch(/^__Host-orcie_pre=v; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
    for (const c of [sessionCookieAttrs({ publicMode: true, maxAgeSec: 1 }), pre]) expect(c).not.toMatch(/Domain=/i);
    expect(sessionCookieName(false)).toBe("sid");
  });
});
