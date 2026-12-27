// D137 (b): the first owner's own email and password on their own Orcie. Always with two-step; never over the home network;
// reset only from this machine. Platform-neutral. Author: automapal-backend-dev-2.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

let dir = "", srv: RunningServer | undefined, nowMs = 0;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const PW = "correct horse battery staple";
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const json = { "content-type": "application/json" };

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d137-"));
  nowMs = Date.now();
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: keyPath(), clock: { now: () => new Date(nowMs) } });
  return srv;
}
type Who = { cookie: string; csrf: string };
const h = (w: Who) => ({ ...json, cookie: w.cookie, "x-csrf-token": w.csrf });
async function enroll(s: RunningServer): Promise<{ who: Who; secret: string }> {
  const w = await ownerSession(s.url, dir, false);
  const secret = (await (await fetch(`${s.url}/api/2fa/enroll`, { method: "POST", headers: h(w), body: "{}" })).json() as { secret: string }).secret;
  const conf = await fetch(`${s.url}/api/2fa/confirm`, { method: "POST", headers: h(w), body: JSON.stringify({ code: codeAt(base32Decode(secret), Math.floor(nowMs / 30_000)) }) });
  expect(conf.status).toBe(200);
  const cookie = (conf.headers.get("set-cookie") ?? "").split(";")[0]!;
  const csrf = (await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  return { who: { cookie, csrf }, secret };
}
const setPw = (s: RunningServer, w: Who, email = "boss@example.com", password = PW) => fetch(`${s.url}/api/owner/password`, { method: "PUT", headers: h(w), body: JSON.stringify({ email, password }) });
const signIn = (s: RunningServer, email: string, password: string) => fetch(`${s.url}/api/auth/password`, { method: "POST", headers: json, body: JSON.stringify({ email, password }) });
const cookieOf = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;

/** Someone who joined by an invite link with a password, locally (no mail): returns their session. */
async function joinWith(s: RunningServer, who: Who, role: "owner" | "member", email: string): Promise<Who> {
  const made = await fetch(`${s.url}/api/invite-links`, { method: "POST", headers: h(who), body: JSON.stringify(role === "owner" ? { role: "owner" } : { letInWithoutAsking: true }) });
  expect(made.status).toBe(201);
  const t = ((await made.json()) as { url: string }).url.split("/join/")[1]!;
  const j = await fetch(`${s.url}/api/join/${t}/password`, { method: "POST", headers: json, body: JSON.stringify({ email, password: PW }) });
  expect(j.status).toBe(201);
  const cookie = cookieOf(j);
  return { cookie, csrf: (await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken };
}

// Each sign-in or password check runs a real scrypt (N=2^17); on a loaded host a test with a dozen of them outlasts the 20 s default.
describe("D137 owner password", { timeout: 120_000 }, () => {
  it("only the first owner sets it: a co-owner who passed two-step gets 403 first_owner_only", async () => {
    const s = await boot();
    const { who } = await enroll(s);
    const co = await joinWith(s, who, "owner", "max@example.com");
    const en = await (await fetch(`${s.url}/api/2fa/enroll`, { method: "POST", headers: h(co), body: "{}" })).json() as { secret: string };
    nowMs += 31_000;
    const conf = await fetch(`${s.url}/api/2fa/confirm`, { method: "POST", headers: h(co), body: JSON.stringify({ code: codeAt(base32Decode(en.secret), Math.floor(nowMs / 30_000)) }) });
    expect(conf.status).toBe(200);
    const passed = { cookie: cookieOf(conf), csrf: "" };
    passed.csrf = (await (await fetch(`${s.url}/api/session`, { headers: { cookie: passed.cookie } })).json() as { csrfToken: string }).csrfToken;
    const r = await setPw(s, passed, "co@example.com");
    expect([r.status, (await r.json() as { code: string }).code]).toEqual([403, "first_owner_only"]);
  });

  it("a member's email can't be the owner's login name (409 email_taken)", async () => {
    const s = await boot();
    const { who } = await enroll(s);
    await joinWith(s, who, "member", "kit@example.com");
    const r = await setPw(s, who, "kit@example.com");
    expect([r.status, (await r.json() as { code: string }).code]).toEqual([409, "email_taken"]);
    expect((await setPw(s, who, "boss@example.com")).status).toBe(204);
  });

  it("changing it needs the current password and a passed two-step; a wrong current counts toward the lock", async () => {
    const s = await boot();
    const { who } = await enroll(s);
    await setPw(s, who);
    const change = (w: Who, current: string, next = "another long passphrase") => fetch(`${s.url}/api/me/password`, { method: "PUT", headers: h(w), body: JSON.stringify({ current, next }) });
    // No two-step enrolled any more (reset on this machine): a bare owner session can't change it, even with the right current password.
    await fetch(`${s.url}/api/2fa/reset`, { method: "POST", headers: { authorization: `Bearer ${token()}` } });
    const bare = await ownerSession(s.url, dir, false);
    const refused = await change(bare, PW);
    expect([refused.status, (await refused.json() as { code: string }).code]).toEqual([403, "2fa_setup_required"]);
    const { who: again } = await enroll(s);
    // Five wrong currents lock the owner's login (the sign-in too), and the right one is then refused as well.
    for (let i = 0; i < 5; i++) expect((await change(again, "wrong wrong wrong wrong")).status).toBe(401);
    expect((await change(again, PW)).status).toBe(429);
    expect((await signIn(s, "boss@example.com", PW)).status).toBe(429);
    nowMs += 16 * 60_000; // the first lock (15 minutes) is over
    for (let i = 0; i < 5; i++) expect((await change(again, "wrong wrong wrong wrong")).status).toBe(401);
    expect((await change(again, PW)).status).toBe(429); // the second lock
    nowMs += 16 * 60_000;
    expect((await change(again, PW)).status).toBe(429); // 30 minutes, not 15: the wrong currents escalated it
    nowMs += 15 * 60_000;
    expect((await change(again, PW)).status).toBe(204);
  });

  it("is set only with two-step enrolled and passed; a second set is refused", async () => {
    const s = await boot();
    const bare = await ownerSession(s.url, dir, false);
    expect((await setPw(s, bare)).status).toBe(403); // no two-step yet
    const { who } = await enroll(s);
    expect((await setPw(s, who, "not an email")).status).toBe(400);
    expect((await setPw(s, who, "boss@example.com", "short")).status).toBe(400);
    expect((await setPw(s, who)).status).toBe(204);
    expect((await setPw(s, who, "other@example.com")).status).toBe(409);
  });

  it("sign-in always asks for the code; a wrong email, a wrong password and an unknown email look the same", async () => {
    const s = await boot();
    const { who, secret } = await enroll(s);
    await setPw(s, who);
    const wrongPw = await signIn(s, "boss@example.com", "wrong wrong wrong wrong");
    const unknown = await signIn(s, "nobody@example.com", PW);
    expect([wrongPw.status, await wrongPw.text()]).toEqual([unknown.status, await unknown.text()]);
    expect(wrongPw.status).toBe(401);
    const ok = await signIn(s, "Boss@Example.com", PW);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ secondFactor: "verify" });
    const cookie = cookieOf(ok);
    // Nothing opens before the code, on this computer too.
    expect((await fetch(`${s.url}/api/agents`, { headers: { cookie } })).status).toBe(403);
    const csrf = (await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
    const v = await fetch(`${s.url}/api/2fa/verify`, { method: "POST", headers: h({ cookie, csrf }), body: JSON.stringify({ code: codeAt(base32Decode(secret), Math.floor(nowMs / 30_000) + 1) }) });
    expect(v.status).toBeLessThan(300);
    const after = (v.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0] || cookie;
    expect((await fetch(`${s.url}/api/agents`, { headers: { cookie: after } })).status).toBe(200);
  });

  it("with two-step reset, the password signs in to nothing (403, no cookie) and works again after enrolling", async () => {
    const s = await boot();
    const { who } = await enroll(s);
    await setPw(s, who);
    expect((await fetch(`${s.url}/api/2fa/reset`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).status).toBeLessThan(300);
    const r = await signIn(s, "boss@example.com", PW);
    expect(r.status).toBe(403);
    expect((await r.json() as { code: string }).code).toBe("2fa_setup_required");
    expect(cookieOf(r)).toBe("");
    await enroll(s);
    expect((await signIn(s, "boss@example.com", PW)).status).toBe(200);
  });

  it("locks 15 minutes after 5 failures, then 30, then 60; never permanent; a success resets the step", async () => {
    const s = await boot();
    const { who } = await enroll(s);
    await setPw(s, who);
    const fail = async () => (await signIn(s, "boss@example.com", "wrong wrong wrong wrong")).status;
    const fiveFails = async () => { for (let i = 0; i < 5; i++) expect(await fail()).toBe(401); };
    await fiveFails();
    expect(await fail()).toBe(429); // lock 1
    expect((await signIn(s, "boss@example.com", PW)).status).toBe(429); // even the right password
    nowMs += 14 * 60_000; expect(await fail()).toBe(429);
    nowMs += 2 * 60_000; // 16 minutes in: open
    await fiveFails();
    expect(await fail()).toBe(429); // lock 2 (30 minutes)
    nowMs += 16 * 60_000; expect(await fail()).toBe(429); // still closed at 16
    nowMs += 15 * 60_000; // 31 minutes in
    expect((await signIn(s, "boss@example.com", PW)).status).toBe(200); // right password opens it, and resets the step
    await fiveFails();
    expect(await fail()).toBe(429);
    nowMs += 16 * 60_000; // back to 15 minutes, not 60
    expect(await fail()).toBe(401);
  }, 60_000); // about 30 sign-ins with password hashing: well over the 20 s default on a loaded box

  it("the owner's lock never blocks this computer's own sign-in link", async () => {
    const s = await boot();
    const { who } = await enroll(s);
    await setPw(s, who);
    for (let i = 0; i < 6; i++) await signIn(s, "boss@example.com", "wrong wrong wrong wrong");
    expect((await signIn(s, "boss@example.com", PW)).status).toBe(429);
    const link = (await (await fetch(`${s.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string }).link;
    expect((await fetch(link, { redirect: "manual" })).status).toBe(303);
  });

  it("reset from this machine removes the password and the login name and ends the owner's sessions; the web can't", async () => {
    const s = await boot();
    const { who } = await enroll(s);
    await setPw(s, who);
    expect((await fetch(`${s.url}/api/owner/password/reset`, { method: "POST", headers: h(who) })).status).toBe(401); // a session alone is not enough
    // An owner session that passed two-step is let past the route gate from anywhere, so the handler's own "this computer only" check
    // is what refuses the right token on a forwarded request.
    expect((await fetch(`${s.url}/api/owner/password/reset`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "x-forwarded-for": "203.0.113.9", cookie: who.cookie, "x-csrf-token": who.csrf } })).status).toBe(401);
    expect((await fetch(`${s.url}/api/session`, { headers: { cookie: who.cookie } })).status).toBe(200); // and nothing was reset
    // The right token on a request that was forwarded (not from this computer) is refused too.
    expect((await fetch(`${s.url}/api/owner/password/reset`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "x-forwarded-for": "203.0.113.9" } })).status).toBe(401);
    expect((await fetch(`${s.url}/api/owner/password/reset`, { method: "POST", headers: { authorization: "Bearer not-the-token" } })).status).toBe(401);
    const r = await fetch(`${s.url}/api/owner/password/reset`, { method: "POST", headers: { authorization: `Bearer ${token()}` } });
    expect([r.status, await r.json()]).toEqual([200, { removed: true }]);
    expect((await fetch(`${s.url}/api/session`, { headers: { cookie: who.cookie } })).status).toBe(401);
    expect((await signIn(s, "boss@example.com", PW)).status).toBe(401);
  });

  it("the password is in no audit row", async () => {
    const s = await boot();
    const { who } = await enroll(s);
    await setPw(s, who);
    await signIn(s, "boss@example.com", PW + "x");
    const audit = JSON.stringify(await (await fetch(`${s.url}/api/audit`, { headers: h(who) })).json());
    expect(audit).not.toContain(PW);
    expect(audit).toContain("owner.password_set");
  });
});
