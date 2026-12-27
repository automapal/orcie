// D109: members sign in with an email and password. Only a holder of an invite token can make an account.
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createFakeIdp, type IdentityProvider } from "../../src/adapters/google-idp.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";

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
    // A body needs framing: Node does not add Content-Length to a DELETE, and the unframed bytes then corrupt the next request on a reused socket (Node 26).
    if (body !== undefined) { r.setHeader("Content-Length", Buffer.byteLength(body)); r.end(body); } else r.end();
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
// Hashing cost is not what these tests check, so they hash at scrypt logN 12 rather than waiting on 128 MiB runs (which, with
// other suites on libuv's 4 threads, ran past the time limit). The "takes the work of a real check" test keeps the real cost. [automapal-orcie-be-2]
const CHEAP_LOGN = 12;
async function world(passwordSecondFactor = false, realHashCost = false) {
  nowMs = Date.now();
  const fake = createFakeIdp({ now: () => new Date(nowMs) });
  const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
  const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, googleIdp: idp, ownerEmail: "Boss@Example.com", ...(passwordSecondFactor ? { passwordSecondFactor: true } : {}), ...(realHashCost ? {} : { passwordLogN: CHEAP_LOGN }), clock: { now: () => new Date(nowMs) }, sessionIdleMs: 400 * DAY, sessionMaxMs: 400 * DAY });
  const signIn = async (sub: string, email: string, ip = "192.0.2.10", verified = true, join?: string, between?: () => Promise<void>) => {
    const st = await pub("GET", `/api/auth/google/start${join ? `?join=${join}` : ""}`, [["CF-Connecting-IP", ip]]);
    const pre = String([st.headers["set-cookie"]].flat().find((x) => String(x).startsWith("__Host-orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(String(st.headers["location"]), ORIGIN).searchParams.get("state")!;
    const a = asked.get(state)!;
    const code = fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub, email, verified });
    await between?.();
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




type W = Awaited<ReturnType<typeof world>>;
const mkLink = async (w: W, body: Record<string, unknown> = {}) => (await (await local(w.owner, "POST", "/api/invite-links", body)).json()) as any;
const tokenOf = (url: string) => url.split("/join/")[1]!;
const PW = "correct horse battery";
const view = async (cookie: string) => json(await pub("GET", "/api/session", [["Cookie", cookie]]));
const post = async (path: string, body: unknown, ip = "192.0.2.10") => { const r = await pub("POST", path, [["Origin", ORIGIN], ["content-type", "application/json"], ["CF-Connecting-IP", ip]], JSON.stringify(body)); if (process.env.DBG) console.log(path, r.status, r.body); return r; };
const localPost = (path: string, body: unknown) => fetch(`${srv!.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const joinPw = (t: string, email: string, password = PW, ip?: string) => post(`/api/join/${t}/password`, { email, password }, ip);
const joinPwLocal = (t: string, email: string, password = PW) => localPost(`/api/join/${t}/password`, { email, password });
const auditKinds = async (w: W) => ((await (await local(w.owner, "GET", "/api/audit")).json() as any).entries as any[]);

describe("D109 email and password", () => {
  it("no token, no account: an unknown token and a used-up link make nobody; the right token makes an approved member with the link's grants", async () => {
    const w = await world();
    expect((await joinPw("z".repeat(43), "ann@example.com")).status).toBe(404);
    expect((await joinPw("short", "ann@example.com")).status).toBe(404);
    const r1 = (await (await local(w.owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] })).json() as any).id as string;
    const link = await mkLink(w, { role: "member", canSend: true, rooms: [r1] });
    const t = tokenOf(link.url);
    const ok = await joinPw(t, "Ann@Example.com");
    expect(ok.status).toBe(201);
    const row = (await w.people()).find((p) => p.email === "ann@example.com");
    expect([row.state, row.role, row.canSend, row.grants]).toEqual(["approved", "member", true, { rooms: [r1], agents: [] }]);
    expect((await joinPw(t, "bob@example.com")).status).toBe(404); // single use, used
    expect((await w.people()).filter((p) => p.email === "bob@example.com")).toHaveLength(0);
    expect((await auditKinds(w)).map((e) => e.kind)).toEqual(expect.arrayContaining(["password.set", "invite.link_used"]));
  });

  it("an email invite's own link needs its email: another email is refused and spends nothing; the right one (any letter case) gets the invite's grants", async () => {
    const w = await world();
    const made = (await (await local(w.owner, "POST", "/api/invites", { email: "Cy@Example.com", role: "member", canSend: false })).json()) as any;
    expect(made.joinUrl).toMatch(new RegExp(`^https://${HOST}/join/[A-Za-z0-9_-]{43}$`));
    const t = tokenOf(made.joinUrl);
    expect(json(await pub("GET", `/api/join/${t}`))).toMatchObject({ kind: "email" });
    const wrong = await joinPw(t, "dee@example.com");
    expect([wrong.status, json(wrong).code]).toEqual([403, "email_mismatch"]);
    expect((await w.people()).filter((p) => p.email === "dee@example.com")).toHaveLength(0);
    expect((await joinPw(t, "cy@EXAMPLE.com")).status).toBe(201);
    expect((await w.people()).find((p) => p.email === "cy@example.com").state).toBe("approved");
    expect((await joinPw(t, "cy@example.com")).status).toBe(404); // used
  });

  it("the password rules and the email rules: too short, too common, too long, a name that is taken (a member's or the owner's)", async () => {
    const w = await world();
    const t = tokenOf((await mkLink(w, { uses: 10, letInWithoutAsking: true })).url);
    const code = async (email: string, pw: string) => json(await joinPw(t, email, pw)).code;
    expect(await code("a1@example.com", "short")).toBe("password_too_short");
    expect(await code("a2@example.com", "x".repeat(257))).toBe("password_too_long");
    expect(await code("a3@example.com", "PasswordPassword")).toBe("password_too_common");
    expect(await code("a4@example.com", "aaaaaaaaaaaaaaaa")).toBe("password_too_common");
    expect(await code("not an email", PW)).toBe("bad_email");
    expect((await joinPw(t, "ok@example.com")).status).toBe(201);
    expect(await code("OK@example.com", PW)).toBe("email_taken");
    expect(await code("boss@example.com", PW)).toBe("email_taken"); // the owner's own email counts too
    expect((await w.people()).filter((p) => /^a\d@/.test(p.email))).toHaveLength(0);
    expect(json(await pub("GET", `/api/join/${t}`)).kind).toBe("link"); // refusals spent nothing: 1 of 10 used
    expect(((await (await local(w.owner, "GET", "/api/invite-links")).json()) as any).links[0].used).toBe(1);
  });

  it("a multi-use link that asks first queues the joiner in Let in, with a pending session and nothing else", async () => {
    const w = await world();
    const t = tokenOf((await mkLink(w, { uses: 3 })).url);
    const r = await joinPw(t, "eve@example.com");
    expect([r.status, json(r).state, json(r).signedIn]).toEqual([202, "pending", true]);
    expect(cookieOf(r)).not.toBe(""); // a pending session, as a Google joiner gets
    expect((await w.requests()).requests.map((x: any) => x.email)).toEqual(["eve@example.com"]);
  });

  it("option B (the default): a password signs in with the password alone on the public address and on the Mac", async () => {
    const w = await world();
    const t = tokenOf((await mkLink(w, { uses: 2, letInWithoutAsking: true })).url);
    const made = await joinPw(t, "fay@example.com");
    expect([made.status, json(made).signedIn, json(made).secondFactor]).toEqual([201, true, undefined]);
    expect((await view(cookieOf(made))).status).toBe("approved");
    const on = await post("/api/auth/password", { email: "fay@example.com", password: PW });
    expect([on.status, json(on).secondFactor]).toEqual([200, undefined]);
    expect((await pub("GET", "/api/conversations", [["Cookie", cookieOf(on)]])).status).toBe(200);
    expect((await localPost("/api/auth/password", { email: "fay@example.com", password: PW })).status).toBe(200);
  });

  it("on the Mac's loopback a password signs in at once; on the public address it only opens the second-factor step (enrol, then verify)", async () => {
    const w = await world(true);
    const t = tokenOf((await mkLink(w, { uses: 2, letInWithoutAsking: true })).url);
    const made = await joinPw(t, "fay@example.com");
    expect([made.status, json(made).signedIn, json(made).secondFactor]).toEqual([201, true, "enrol"]);
    expect(cookieOf(made)).not.toBe("");
    const on = await post("/api/auth/password", { email: "fay@example.com", password: PW });
    expect([on.status, json(on).secondFactor]).toEqual([200, "enrol"]);
    const loc = await localPost("/api/auth/password", { email: "fay@example.com", password: PW });
    expect([loc.status, (await loc.json() as any).secondFactor]).toEqual([200, undefined]);
    const cookie = (loc.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    expect(((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as any).status).toBe("approved");
    // The loopback join signs in at once too.
    const t2 = tokenOf((await mkLink(w, {})).url);
    const j = await joinPwLocal(t2, "gus@example.com");
    expect([j.status, (await j.json() as any).signedIn]).toEqual([201, true]);
  });

  it("a wrong email, a wrong password and a person with no password all look the same, and each takes the work of a real check", async () => {
    const w = await world(false, true);
    const t = tokenOf((await mkLink(w, { letInWithoutAsking: true, uses: 2 })).url);
    await joinPw(t, "hal@example.com");
    await joinPw(t, "ida@example.com");
    // A Google member (no password) and the owner's email must not be distinguishable either.
    await w.signIn("sub-jo", "jo@example.com");
    const tryIt = async (email: string, password: string) => { const t0 = performance.now(); const r = await post("/api/auth/password", { email, password }, `192.0.2.${100 + Math.floor(Math.random() * 100)}`); return { status: r.status, body: r.body, ms: performance.now() - t0 }; };
    const wrongPw = await tryIt("hal@example.com", "not the password!!");
    const noUser = await tryIt("nobody@example.com", PW);
    const googleOnly = await tryIt("jo@example.com", PW);
    for (const r of [noUser, googleOnly]) { expect([r.status, r.body]).toEqual([wrongPw.status, wrongPw.body]); }
    expect(wrongPw.status).toBe(401);
    expect(json({ status: 0, headers: {}, body: wrongPw.body })).toEqual({ error: "bad_credentials", code: "bad_credentials" });
    for (const r of [wrongPw, noUser, googleOnly]) expect(r.ms, JSON.stringify(r)).toBeGreaterThan(60); // an unknown email still pays for a hash
  });

  // D149 PR 2 [automapal-orcie-be-3]: the owner's own email is told which button to use only on the https home-network address
  // (d144-lan-tls.test.ts); here, on the public and local addresses, it never confirms the owner's email (lead nit on e5022c2b).
  it("the owner's email with no Orcie password stays bad_credentials on the public and local addresses, Google-bound or not", async () => {
    const w = await world();
    const code = async (email: string) => json(await post("/api/auth/password", { email, password: PW }, `192.0.2.${100 + Math.floor(Math.random() * 100)}`)).code;
    await w.signInLocal("sub-boss", "boss@example.com");
    expect(await code("Boss@Example.com")).toBe("bad_credentials");
    expect(await code("nobody@example.com")).toBe("bad_credentials");
    expect(((await (await localPost("/api/auth/password", { email: "boss@example.com", password: PW })).json()) as any).code).toBe("bad_credentials");
  });

  it("5 failures for one email in 15 minutes lock that email (even for the right password, and for an unknown email too); 20 from one address block the address for the hour", async () => {
    const w = await world();
    const t = tokenOf((await mkLink(w, { letInWithoutAsking: true, uses: 2 })).url);
    await joinPw(t, "kit@example.com");
    for (let i = 0; i < 5; i++) expect((await post("/api/auth/password", { email: "kit@example.com", password: "wrong wrong wrong" }, `192.0.2.${30 + i}`)).status).toBe(401);
    const locked = await localPost("/api/auth/password", { email: "kit@example.com", password: PW });
    expect(locked.status).toBe(429); // the right password does not get in while locked
    for (let i = 0; i < 5; i++) await post("/api/auth/password", { email: "ghost@example.com", password: "wrong wrong wrong" }, "192.0.2.40");
    expect((await post("/api/auth/password", { email: "ghost@example.com", password: "x" }, "192.0.2.41")).status).toBe(429); // an unknown email locks the same way
    nowMs += 16 * 60_000;
    expect((await localPost("/api/auth/password", { email: "kit@example.com", password: PW })).status).toBe(200);
    // The address block: 20 failures from one address, each for a different email.
    for (let i = 0; i < 20; i++) await post("/api/auth/password", { email: `u${i}@example.com`, password: "wrong wrong wrong" }, "192.0.2.60");
    expect((await post("/api/auth/password", { email: "kit@example.com", password: PW }, "192.0.2.60")).status).toBe(429);
    nowMs += 61 * 60_000;
    expect((await post("/api/auth/password", { email: "kit@example.com", password: "wrong wrong wrong" }, "192.0.2.60")).status).toBe(401);
  }, 60_000);

  it("the owner's reset link works once, ends the member's sessions, sets the new password, and expires in 24 hours", async () => {
    const w = await world();
    const t = tokenOf((await mkLink(w, { letInWithoutAsking: true, uses: 3 })).url);
    await joinPw(t, "lu@example.com");
    await w.signIn("sub-mo", "mo@example.com");
    const lu = (await w.people()).find((p) => p.email === "lu@example.com");
    const mo = (await w.people()).find((p) => p.email === "mo@example.com");
    expect((await local(w.owner, "POST", `/api/members/${mo.id}/password-reset`, {})).status).toBe(409); // a Google member has no password to reset
    expect((await local(w.owner, "POST", `/api/members/owner/password-reset`, {})).status).toBe(404);
    const loc = await localPost("/api/auth/password", { email: "lu@example.com", password: PW });
    const cookie = (loc.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    expect(((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as any).status).toBe("approved");
    const made = await local(w.owner, "POST", `/api/members/${lu.id}/password-reset`, {});
    expect(made.status).toBe(201);
    const url = ((await made.json()) as any).url as string;
    expect(url).toMatch(new RegExp(`^https://${HOST}/reset/[A-Za-z0-9_-]{43}$`));
    const rt = url.split("/reset/")[1]!;
    expect((await pub("GET", `/api/reset/${rt}`)).status).toBe(200);
    expect(json(await post(`/api/reset/${rt}`, { password: "short" })).code).toBe("password_too_short");
    expect((await pub("GET", `/api/reset/${rt}`)).status).toBe(200); // a refused password spends nothing
    expect((await post(`/api/reset/${rt}`, { password: "a brand new password" })).status).toBe(204);
    expect((await post(`/api/reset/${rt}`, { password: "another new password" })).status).toBe(404);
    expect((await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).status).toBe(401); // signed out
    expect((await localPost("/api/auth/password", { email: "lu@example.com", password: PW })).status).toBe(401);
    expect((await localPost("/api/auth/password", { email: "lu@example.com", password: "a brand new password" })).status).toBe(200);
    // An unused reset expires after 24 hours, and a new one replaces the old.
    const a = ((await (await local(w.owner, "POST", `/api/members/${lu.id}/password-reset`, {})).json()) as any).url.split("/reset/")[1]!;
    const b = ((await (await local(w.owner, "POST", `/api/members/${lu.id}/password-reset`, {})).json()) as any).url.split("/reset/")[1]!;
    expect((await pub("GET", `/api/reset/${a}`)).status).toBe(404);
    nowMs += 25 * 3_600_000;
    expect((await pub("GET", `/api/reset/${b}`)).status).toBe(404);
    expect((await auditKinds(w)).map((e) => e.kind)).toEqual(expect.arrayContaining(["password.reset_created", "password.reset_used"]));
  });

  it("the password and the tokens are in no audit line, no list answer and no database row in clear", async () => {
    const w = await world();
    const link = await mkLink(w, { letInWithoutAsking: true });
    const t = tokenOf(link.url);
    const secret = "zebra-quartz-77-unique-secret";
    await joinPw(t, "nia@example.com", secret);
    await post("/api/auth/password", { email: "nia@example.com", password: secret + "x" });
    const nia = (await w.people()).find((p) => p.email === "nia@example.com");
    const rt = (((await (await local(w.owner, "POST", `/api/members/${nia.id}/password-reset`, {})).json()) as any).url as string).split("/reset/")[1]!;
    const everything = JSON.stringify(await auditKinds(w)) + JSON.stringify(await w.people()) + await (await local(w.owner, "GET", "/api/invite-links")).text();
    for (const x of [secret, secret + "x", rt]) expect(everything).not.toContain(x);
    const files = ["orcie.db", "orcie.db-wal"].flatMap((f) => { try { return [readFileSync(join(dir, f))]; } catch { return []; } });
    for (const x of [secret, rt, t]) expect(files.some((f) => f.includes(x)), x).toBe(false);
  });

  it("a member changes their own password: the current one is needed, other sign-ins end, the audit says so", async () => {
    const w = await world();
    const t = tokenOf((await mkLink(w, { letInWithoutAsking: true })).url);
    await joinPwLocal(t, "pam@example.com");
    const sign = async () => { const r = await localPost("/api/auth/password", { email: "pam@example.com", password: PW }); return (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!; };
    const a = await sign(), b = await sign();
    const csrf = async (cookie: string) => ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as any).csrfToken as string;
    const put = async (cookie: string, body: unknown) => fetch(`${srv!.url}/api/me/password`, { method: "PUT", headers: { cookie, "content-type": "application/json", "x-csrf-token": await csrf(cookie) }, body: JSON.stringify(body) });
    expect((await put(a, { current: "not the password!!", next: "a brand new password" })).status).toBe(401);
    expect((await put(a, { current: PW, next: "short" })).status).toBe(400);
    expect((await put(a, { current: PW, next: "a brand new password" })).status).toBe(204);
    expect((await fetch(`${srv!.url}/api/session`, { headers: { cookie: b } })).status).toBe(401); // the other sign-in ended
    expect((await fetch(`${srv!.url}/api/session`, { headers: { cookie: a } })).status).toBe(200); // this one stays
    expect((await localPost("/api/auth/password", { email: "pam@example.com", password: "a brand new password" })).status).toBe(200);
    expect((await auditKinds(w)).map((e) => e.kind)).toContain("password.changed");
  });

  it("a password member's session made on the public address cannot use member routes (no authenticator yet), even after being let in", async () => {
    const w = await world(true);
    const t = tokenOf((await mkLink(w, { uses: 2 })).url);
    const r = await joinPw(t, "quin@example.com");
    const cookie = cookieOf(r);
    const quin = (await w.people()).find((p) => p.email === "quin@example.com");
    expect((await local(w.owner, "POST", `/api/people/${quin.id}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBeLessThan(300);
    const get = (path: string) => pub("GET", path, [["Cookie", cookie]]);
    expect((await get("/api/conversations")).status).toBe(403);
    expect(json(await get("/api/conversations")).code).toBe("second_factor_required");
  });

  // ---- slice 2: the member's own authenticator ----
  const stepNow = () => Math.floor(nowMs / 30_000);
  const fresh = (key: Buffer) => { nowMs += 31_000; return codeAt(key, stepNow()); }; // the next 30-second code; a used step is never taken twice
  const view = async (cookie: string) => json(await pub("GET", "/api/session", [["Cookie", cookie]]));
  const mpost = async (cookie: string, path: string, body: unknown, ip = "192.0.2.10") => pub("POST", path, [["Cookie", cookie], ["Origin", ORIGIN], ["x-csrf-token", (await view(cookie)).csrfToken], ["content-type", "application/json"], ["CF-Connecting-IP", ip]], JSON.stringify(body));
  const mget = (cookie: string, path: string) => pub("GET", path, [["Cookie", cookie]]);
  async function enrolled(w: W, email: string) {
    const t = tokenOf((await mkLink(w, { letInWithoutAsking: true })).url);
    let cookie = cookieOf(await joinPw(t, email));
    expect((await mget(cookie, "/api/conversations")).status).toBe(403); // held until the second factor
    const en = json(await mpost(cookie, "/api/2fa/enroll", {}));
    const key = base32Decode(en.secret);
    const conf = await mpost(cookie, "/api/2fa/confirm", { code: codeAt(key, stepNow()) });
    expect(conf.status).toBe(200);
    cookie = cookieOf(conf);
    return { key, cookie, codes: json(conf).recoveryCodes as string[], t };
  }

  it("off the Mac a password member enrols an authenticator at first sign-in, and the session opens only after the code", async () => {
    const w = await world(true);
    const m = await enrolled(w, "rex@example.com");
    expect((await mget(m.cookie, "/api/conversations")).status).toBe(200);
    expect(m.codes).toHaveLength(10);
    const v = await view(m.cookie);
    expect([v.secondFactorRequired, v.secondFactorPassed, v.secondFactorEnrolled]).toEqual([true, true, true]);
    // A fresh password sign-in is held again, and a wrong code does not open it.
    const si = await post("/api/auth/password", { email: "rex@example.com", password: PW });
    expect(json(si).secondFactor).toBe("verify");
    const c2 = cookieOf(si);
    expect((await mget(c2, "/api/conversations")).status).toBe(403);
    expect((await mpost(c2, "/api/2fa/verify", { code: "000000" })).status).toBe(400);
    expect((await mget(c2, "/api/conversations")).status).toBe(403);
    const ok = await mpost(c2, "/api/2fa/verify", { code: fresh(m.key) });
    expect(ok.status).toBe(204);
    expect((await mget(cookieOf(ok), "/api/conversations")).status).toBe(200);
    // A recovery code works once.
    const c3 = cookieOf(await post("/api/auth/password", { email: "rex@example.com", password: PW }));
    expect((await mpost(c3, "/api/2fa/verify", { recoveryCode: m.codes[0] })).status).toBe(204);
    const c4 = cookieOf(await post("/api/auth/password", { email: "rex@example.com", password: PW }));
    expect((await mpost(c4, "/api/2fa/verify", { recoveryCode: m.codes[0] })).status).toBe(400);
  });

  it("a member's authenticator is their own: it does not open the owner's, a Google member has none, and the owner's routes stay shut to a member", async () => {
    const w = await world(true);
    const a = await enrolled(w, "sol@example.com");
    const b = await enrolled(w, "tia@example.com");
    const c4 = cookieOf(await post("/api/auth/password", { email: "tia@example.com", password: PW }));
    expect((await mpost(c4, "/api/2fa/verify", { code: fresh(a.key) })).status).toBe(400); // sol's code is not tia's
    expect((await mpost(c4, "/api/2fa/verify", { code: fresh(b.key) })).status).toBe(204);
    await w.signIn("sub-uma", "uma@example.com");
    const g = await w.signIn("sub-vic", "vic@example.com");
    expect((await mget(cookieOf(g), "/api/2fa")).status).not.toBe(200); // D83: Google members have no two-step
    expect((await mget(a.cookie, "/api/people")).status).toBe(404);
  });

  it("five wrong codes lock that member's second step for 15 minutes, and a member's lock does not touch another member's", async () => {
    const w = await world(true);
    const a = await enrolled(w, "wes@example.com");
    const b = await enrolled(w, "xia@example.com");
    const ca = cookieOf(await post("/api/auth/password", { email: "wes@example.com", password: PW }));
    for (let i = 0; i < 5; i++) expect((await mpost(ca, "/api/2fa/verify", { code: "111111" }, `192.0.2.${80 + i}`)).status).toBe(400);
    expect((await mpost(ca, "/api/2fa/verify", { code: fresh(a.key) }, "192.0.2.99")).status).toBe(429); // locked, even for the right code
    const cb = cookieOf(await post("/api/auth/password", { email: "xia@example.com", password: PW }, "192.0.2.150"));
    expect((await mpost(cb, "/api/2fa/verify", { code: fresh(b.key) }, "192.0.2.150")).status).toBe(204);
  });

  it("an owner reset keeps the member's authenticator and ends their sessions; the new password still needs the code", async () => {
    const w = await world(true);
    const m = await enrolled(w, "yan@example.com");
    const yan = (await w.people()).find((p) => p.email === "yan@example.com");
    const rt = (((await (await local(w.owner, "POST", `/api/members/${yan.id}/password-reset`, {})).json()) as any).url as string).split("/reset/")[1]!;
    expect((await post(`/api/reset/${rt}`, { password: "a brand new password" })).status).toBe(204);
    expect((await mget(m.cookie, "/api/conversations")).status).toBe(401);
    const si = await post("/api/auth/password", { email: "yan@example.com", password: "a brand new password" });
    expect(json(si).secondFactor).toBe("verify"); // still enrolled
    expect((await mpost(cookieOf(si), "/api/2fa/verify", { code: fresh(m.key) })).status).toBe(204);
  });

  for (const on of [false, true]) it(`#492 [automapal-orcie-fe-4]: features.twoFactor is on exactly when GET /api/2fa serves the session (passwordSecondFactor ${on ? "on" : "off"})`, async () => {
    const w = await world(on);
    const tfOf = async (cookie: string, viaPublic = false) => {
      const get = async (path: string) => viaPublic ? (await pub("GET", path, [["Cookie", cookie]])) : (async (r) => ({ status: r.status, body: await r.text() }))(await fetch(`${srv!.url}${path}`, { headers: { cookie } }));
      const s = await get("/api/session");
      expect(s.status).toBe(200);
      return [(JSON.parse(s.body) as any).features?.twoFactor === true, (await get("/api/2fa")).status === 200];
    };
    const t = tokenOf((await mkLink(w, { uses: 2, letInWithoutAsking: true })).url);
    expect((await joinPwLocal(t, "fay@example.com")).status).toBe(201);
    const loc = await localPost("/api/auth/password", { email: "fay@example.com", password: PW });
    const pw = (loc.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    // Loopback: neither required nor enrolled, so only the flag tells the page the set-up offer is real.
    expect(await tfOf(pw)).toEqual([on, on]);
    const g = cookieOf(await w.signIn("sub-vic", "vic@example.com"));
    expect(await tfOf(g, true)).toEqual([false, false]); // D83: a Google member has no two-step
    expect(await tfOf(w.owner.cookie)).toEqual([true, true]);
  });
});
