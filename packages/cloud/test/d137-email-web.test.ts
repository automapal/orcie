// D137 cloud slice 2 and D139(a): email and password sign-in at the cloud (docs/design/d137-email-accounts.md). The browser's
// script talks to the cloud only; the cloud calls Identity Platform itself (idp-api.ts), here a fake Identity Toolkit that
// issues ID tokens signed by a local key, which the real idp.ts checker fetches through a fake Google. Author: automapal-backend-dev.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { Activity } from "../src/activity.js";
import { createGoogleClient } from "../src/google.js";
import { createIdpChecker, IDP_KEYS_URL } from "../src/idp.js";
import { createIdpApi, IDP_API } from "../src/idp-api.js";
import { Names, SIGN_CLAIM } from "../src/names.js";
import { Registry, SIGN_D84_REGISTER, SIGN_REGISTER } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { pageParts, EMAIL_ACCOUNT_MAX, EMAIL_ADDR_MAX, EMAIL_CSP, EMAIL_SCRIPT, EMAIL_SCRIPT_HASH, FLOW_COOKIE, instanceSub, ownerOf, SIGN_EXCHANGE } from "../src/web.js";
import { makeFakeGoogle } from "./fake-google.js";
import { macKey, makeCloud, rawX, TEST_NOW } from "./helpers.js";

const DAY = 86_400;
const ORIGIN = "https://orcie.automapal.com";
const PROJECT = "orcie-test-project";
const API_KEY = "AIza" + "x".repeat(35); // a fake key string; the real one is never in the repo
const LOOP = "http://127.0.0.1:7821/api/auth/cloud/callback";
const PUBLIC = "https://alpha.user.orcie.automapal.com/api/auth/cloud/callback";
let now = TEST_NOW;
const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0)) f(); now = TEST_NOW; });

const idpKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const idToken = (over: Record<string, unknown> = {}) => {
  const h = `${enc({ alg: "RS256", kid: "s1", typ: "JWT" })}.${enc({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, iat: now - 5, exp: now + 3600, auth_time: now - 5,
    sub: "uid-1", user_id: "uid-1", email: "Person@Example.com", email_verified: true, firebase: { sign_in_provider: "password" }, ...over,
  })}`;
  return `${h}.${sign("RSA-SHA256", Buffer.from(h), idpKey.privateKey).toString("base64url")}`;
};

/** A fake Identity Toolkit: accounts, one-time codes from the emails it "sends", and every call it saw. */
function fakeToolkit() {
  const accounts = new Map<string, { uid: string; email: string; password: string; verified: boolean }>();
  const mails: { type: "VERIFY_EMAIL" | "PASSWORD_RESET"; email: string; oobCode: string }[] = [];
  const codes = new Map<string, { type: string; email: string }>();
  const calls: { op: string; key: string | null; body: Record<string, unknown>; redirect: RequestRedirect | undefined; locale: string | undefined }[] = [];
  const st = { over: {} as Record<string, unknown>, n: 0 };
  const tokenFor = (a: { uid: string; email: string; verified: boolean }) => idToken({ sub: a.uid, user_id: a.uid, email: a.email, email_verified: a.verified, iat: now - 5 + (st.n++ % 4), ...st.over });
  const mail = (type: "VERIFY_EMAIL" | "PASSWORD_RESET", email: string) => { const oobCode = randomBytes(24).toString("base64url"); codes.set(oobCode, { type, email }); mails.push({ type, email, oobCode }); };
  const err = (message: string) => Response.json({ error: { code: 400, message } }, { status: 400 });
  const doFetch = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    if (!String(url).startsWith(IDP_API)) return new Response("", { status: 404 });
    const op = u.pathname.split("accounts:")[1]!, body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ op, key: u.searchParams.get("key"), body, redirect: init?.redirect, locale: (init?.headers as Record<string, string> | undefined)?.["x-firebase-locale"] });
    const email = String(body["email"] ?? "").toLowerCase();
    if (op === "signUp") {
      if (accounts.has(email)) return err("EMAIL_EXISTS");
      if (String(body["password"]).length < 6) return err("WEAK_PASSWORD : Password should be at least 6 characters");
      const a = { uid: `uid-${accounts.size + 1}`, email, password: String(body["password"]), verified: false };
      accounts.set(email, a);
      return Response.json({ idToken: tokenFor(a), localId: a.uid });
    }
    if (op === "signInWithPassword") {
      const a = accounts.get(email);
      if (!a || a.password !== body["password"]) return err("INVALID_LOGIN_CREDENTIALS");
      return Response.json({ idToken: tokenFor(a), localId: a.uid, registered: true });
    }
    if (op === "sendOobCode") {
      if (body["requestType"] === "VERIFY_EMAIL") {
        const t = String(body["idToken"]), uid = JSON.parse(Buffer.from(t.split(".")[1]!, "base64url").toString("utf8")).user_id as string;
        const a = [...accounts.values()].find((x) => x.uid === uid);
        if (a) mail("VERIFY_EMAIL", a.email);
      } else if (accounts.has(email)) mail("PASSWORD_RESET", email);
      else return err("EMAIL_NOT_FOUND"); // Google without email enumeration protection says so; the cloud must not
      return Response.json({ email });
    }
    const c = codes.get(String(body["oobCode"]));
    if (op === "update" && c?.type === "VERIFY_EMAIL") { codes.delete(String(body["oobCode"])); accounts.get(c.email)!.verified = true; return Response.json({ emailVerified: true }); }
    if (op === "resetPassword" && c?.type === "PASSWORD_RESET") { codes.delete(String(body["oobCode"])); accounts.get(c.email)!.password = String(body["newPassword"]); return Response.json({ requestType: "PASSWORD_RESET" }); }
    return err("INVALID_OOB_CODE");
  }) as typeof fetch;
  const add = (email: string, password: string, verified = true) => { const a = { uid: `uid-${accounts.size + 1}`, email: email.toLowerCase(), password, verified }; accounts.set(a.email, a); return a; };
  return { doFetch, accounts, mails, calls, st, add };
}

async function boot(o: { idp?: boolean; adminSub?: string } = { idp: true }) {
  const c = makeCloud();
  const g = makeFakeGoogle({ clientId: "cid.apps.googleusercontent.com", secret: "s", nowS: () => now });
  const registry = new Registry({ dbPath: join(c.dir, "cloud.db"), nowMs: () => now * 1000 });
  const names = new Names({ dbPath: join(c.dir, "cloud.db"), registry, origin: ORIGIN, nowMs: () => now * 1000 });
  const subSecret = randomBytes(32);
  const google = createGoogleClient({ clientId: "cid.apps.googleusercontent.com", clientSecret: () => "s", doFetch: g.doFetch, nowMs: () => now * 1000 });
  const keyFetch = (async (url: string | URL) => {
    if (String(url) !== IDP_KEYS_URL) return new Response("", { status: 404 });
    return Response.json({ keys: [{ ...idpKey.publicKey.export({ format: "jwk" }), kid: "s1", kty: "RSA", alg: "RS256" }] });
  }) as typeof fetch;
  const tk = fakeToolkit();
  const logs: string[] = [];
  const idp = o.idp ? { check: createIdpChecker({ project: PROJECT, doFetch: keyFetch, nowMs: () => now * 1000 }).check, api: createIdpApi({ apiKey: API_KEY, doFetch: tk.doFetch }) } : undefined;
  const activity = o.adminSub ? new Activity({ dbPath: join(c.dir, "cloud.db"), nowMs: () => now * 1000 }) : undefined;
  const { server } = createCloudServer({ store: c.store, registry, names, google, subSecret, publicOrigin: ORIGIN, nowMs: () => now * 1000, log: (l) => logs.push(l), pagesPerMinute: 10_000, ...(idp ? { idp } : {}), ...(activity ? { activity, adminSub: o.adminSub! } : {}) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => { server.close(); activity?.close(); names.close(); registry.close(); c.store.close(); });
  const k = macKey(c.wrappingPub, "k1", TEST_NOW + 6 * DAY);
  const list = c.root.signList({ version: TEST_NOW * 100, iat: TEST_NOW, keys: [{ kid: "k1", x: k.x, exp: k.exp }] });
  expect(c.store.importRun({ wrapping_key_id: c.wrap.id, keys: [k], lists: [list] })).toMatchObject({ ok: true });
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, registry, names, subSecret, tk, logs, g };
}
type T = Awaited<ReturnType<typeof boot>>;

function instance(t: T, owner = "google:google-sub-1") {
  const k = generateKeyPairSync("ed25519");
  const s = t.registry.start(rawX(k.publicKey), "test");
  if (!s.ok) throw new Error("start");
  const a = t.registry.approve(s.requestId, owner);
  if (!a.ok) throw new Error("approve");
  return { id: a.instanceId, key: k.privateKey };
}
function named(t: T) {
  const inst = instance(t);
  const raw = Buffer.from(JSON.stringify({ instance_id: inst.id, name: "alpha", nonce: randomBytes(16).toString("base64url"), iat: now }));
  const r = t.names.claim(raw, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), inst.key).toString("base64url"));
  const rid = r.body["request_id"] as string;
  const raw2 = Buffer.from(JSON.stringify({ instance_id: inst.id, request_id: rid, nonce: randomBytes(16).toString("base64url"), iat: now }));
  expect(t.names.complete(rid, raw2, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw2]), inst.key).toString("base64url")).status).toBe(200);
  return inst;
}
const PUBLIC2 = "https://beta.user.orcie.automapal.com/api/auth/cloud/callback";
/** A second named Orcie, "beta" (its first name is approved at once, D99). */
function named2(t: T) {
  const inst = instance(t, "google:google-sub-2");
  const raw = Buffer.from(JSON.stringify({ instance_id: inst.id, name: "beta", nonce: randomBytes(16).toString("base64url"), iat: now }));
  const rid = t.names.claim(raw, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), inst.key).toString("base64url")).body["request_id"] as string;
  const raw2 = Buffer.from(JSON.stringify({ instance_id: inst.id, request_id: rid, nonce: randomBytes(16).toString("base64url"), iat: now }));
  expect(t.names.complete(rid, raw2, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw2]), inst.key).toString("base64url")).status).toBe(200);
  return inst;
}
const cookieFrom = (r: Response) => new RegExp(`${FLOW_COOKIE}=([^;]*)`).exec(r.headers.get("set-cookie") ?? "")?.[1] || undefined;
const get = (t: T, path: string, cookie?: string, lang?: string) => fetch(`${t.base}${path}`, { redirect: "manual", headers: { ...(cookie ? { cookie: `${FLOW_COOKIE}=${cookie}` } : {}), ...(lang ? { "accept-language": lang } : {}) } });
const signinUrl = (inst: { id: string }, redirect = LOOP) => `/signin?${new URLSearchParams({ instance: inst.id, purpose: "signin", state: "s".repeat(32), nonce: "n".repeat(32), redirect_uri: redirect })}`;
/** What the page's script posts: POST /auth/email {action, email, password, csrf}. */
const post = (t: T, cookie: string | undefined, body: unknown, origin: string | null = ORIGIN, addr?: string) =>
  fetch(`${t.base}/auth/email`, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", ...(cookie ? { cookie: `${FLOW_COOKIE}=${cookie}` } : {}), ...(origin ? { origin } : {}), ...(addr ? { "orcie-client-ip": addr } : {}) }, body: JSON.stringify(body) });
const PW = "correct horse battery";
const signIn = (t: T, p: { cookie: string; csrf: string }, email = "Person@Example.com", password = PW) => post(t, p.cookie, { action: "signin", email, password, csrf: p.csrf });
const answer = async (r: Response) => [r.status, await r.json()] as const;
/** /signin, then the email page: the flow cookie and the page's CSRF value, as the browser holds them. */
async function emailPage(t: T, inst: { id: string }, redirect = LOOP) {
  const start = await get(t, signinUrl(inst, redirect));
  expect(start.status).toBe(200);
  const cookie = cookieFrom(start)!;
  const pageRes = await get(t, "/signin/email", cookie);
  const html = await pageRes.text();
  return { start, cookie, pageRes, html, csrf: /data-csrf="([^"]+)"/.exec(html)?.[1] ?? "" };
}
function exchange(t: T, inst: { id: string; key: ReturnType<typeof instance>["key"] }, code: string) {
  const raw = JSON.stringify({ instance_id: inst.id, iat: now, code, nonce: "n".repeat(32) });
  return fetch(`${t.base}/api/v1/signin/exchange`, { method: "POST", headers: { "content-type": "application/json", "orcie-instance-signature": sign(null, Buffer.from(SIGN_EXCHANGE + raw), inst.key).toString("base64url") }, body: raw });
}
const claimsOf = (assertion: string) => JSON.parse(Buffer.from(assertion.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown>;

describe("D137/D139(a): email sign-in at the cloud, the cloud calling Identity Platform", () => {
  it("an email sign-in never opens /admin, even when its uid equals the admin's Google sub; an admin flow can't be finished by email", async () => {
    const t = await boot({ idp: true, adminSub: "uid-1" });
    t.tk.add("person@example.com", PW); // uid-1
    const inst = instance(t);
    const p = await emailPage(t, inst);
    const r = await signIn(t, p);
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie") ?? "").not.toContain("__Host-orcie-admin");
    expect((await get(t, "/admin", p.cookie)).status).toBe(404);
    // The admin sign-in goes to Google only; its flow is refused on every email route.
    const start = await get(t, "/admin/signin");
    expect(start.status).toBe(302);
    expect(start.headers.get("location")).toMatch(/^https:\/\/accounts\.google\.com\//);
    const flow = cookieFrom(start)!;
    expect((await get(t, "/signin/email", flow)).status).toBe(400);
    const done = await post(t, flow, { action: "signin", email: "person@example.com", password: PW, csrf: "x".repeat(43) });
    expect(done.status).toBe(400);
    expect(done.headers.get("set-cookie") ?? "").not.toContain("__Host-orcie-admin");
    expect((await fetch(`${t.base}/admin/data.json`, { redirect: "manual" })).status).toBe(404);
  });

  it("off without the config: /signin goes straight to Google and the email routes are 404", async () => {
    const t = await boot({ idp: false });
    const inst = instance(t);
    expect((await get(t, signinUrl(inst))).status).toBe(302);
    for (const p of ["/signin/email", "/signin/google", "/auth/email/action?mode=verifyEmail&oobCode=" + "c".repeat(20)]) expect((await get(t, p)).status).toBe(404);
    expect((await post(t, undefined, {})).status).toBe(404);
  });

  it("on: /signin offers Google or email; 'Continue with Google' continues the same flow", async () => {
    const t = await boot();
    const inst = instance(t);
    const start = await get(t, signinUrl(inst));
    expect(start.status).toBe(200);
    const html = await start.text();
    expect(html).toContain('href="/signin/google"');
    expect(html).toContain('href="/signin/email"');
    const g = await get(t, "/signin/google", cookieFrom(start));
    expect(g.status).toBe(302);
    expect(g.headers.get("location")).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
    expect((await get(t, "/signin/google")).status).toBe(400); // no flow
  });

  it("the email page talks to the cloud only (D139(a)): no Google address, no web key, its own script by hash, no form submission", async () => {
    const t = await boot();
    const p = await emailPage(t, instance(t));
    expect(p.pageRes.headers.get("content-security-policy")).toBe(EMAIL_CSP);
    expect(EMAIL_CSP).toContain(`script-src '${EMAIL_SCRIPT_HASH}'`);
    expect(EMAIL_SCRIPT_HASH).toBe(`sha256-${createHash("sha256").update(EMAIL_SCRIPT).digest("base64")}`);
    expect(EMAIL_CSP).toContain("form-action 'none'");
    expect(EMAIL_CSP).toContain("connect-src 'self';");
    for (const text of [EMAIL_CSP, EMAIL_SCRIPT, p.html]) {
      expect(text).not.toMatch(/googleapis|gstatic|firebase|https?:\/\//i); // no address off this site at all
      expect(text).not.toContain(API_KEY);
    }
    expect(p.html).not.toContain("data-key");
    expect(p.html).toContain(`<script>${EMAIL_SCRIPT}</script>`);
    // The inputs carry no name, and the form no action or method: even without the script nothing is submitted.
    expect(p.html).not.toMatch(/<input[^>]*\bname=/);
    expect(p.html).not.toMatch(/<form[^>]*\b(action|method)=/);
    expect(EMAIL_SCRIPT).toContain('fetch("/auth/email"');
    expect(EMAIL_SCRIPT.match(/fetch\(/g)).toHaveLength(1);
    // Every other page keeps no script and no connections.
    const chooser = await get(t, signinUrl(instance(t)));
    for (const csp of [chooser.headers.get("content-security-policy"), (await get(t, "/link")).headers.get("content-security-policy")]) {
      expect(csp).not.toContain("script-src");
      expect(csp).not.toContain("connect-src");
    }
  });

  it("a verified email sign-in to a loopback Orcie: the cloud signs in at Identity Platform, then a code and an assertion keyed idp:<uid>", async () => {
    const t = await boot();
    t.tk.add("person@example.com", PW);
    const inst = instance(t);
    const p = await emailPage(t, inst);
    const r = await signIn(t, p);
    expect(r.status).toBe(200);
    // The call went from the cloud, with the server's key, no redirects followed.
    expect(t.tk.calls.map((c) => [c.op, c.key, c.redirect])).toEqual([["signInWithPassword", API_KEY, "manual"]]);
    expect(t.tk.calls[0]!.body).toEqual({ email: "Person@Example.com", password: PW, returnSecureToken: true });
    const next = new URL(((await r.json()) as { next: string }).next);
    expect(next.origin + next.pathname).toBe(LOOP);
    expect(next.searchParams.get("state")).toBe("s".repeat(32));
    const x = await exchange(t, inst, next.searchParams.get("code")!);
    expect(x.status).toBe(200);
    const xj = (await x.json()) as { assertion: string; id_token?: string };
    // D143: Identity Platform's own token comes with the assertion (as Google's does, D94), so the Orcie can check its owner itself.
    expect(xj.id_token && claimsOf(xj.id_token)).toMatchObject({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: "uid-1", email_verified: true });
    const c = claimsOf(xj.assertion);
    expect(c).toMatchObject({ email: "person@example.com", email_verified: true, idp: "password", sub: instanceSub(t.subSecret, "idp:uid-1", inst.id) });
    expect(c["sub"]).not.toBe(instanceSub(t.subSecret, "uid-1", inst.id)); // a Google account with sub "uid-1" is someone else
    expect(t.logs.join("\n")).not.toContain(PW); // the password is never logged
  });

  it("a public name gets the same confirmation page before any code; a name released mid-flow gets none", async () => {
    const t = await boot();
    t.tk.add("person@example.com", PW);
    const inst = named(t);
    const p = await emailPage(t, inst, PUBLIC);
    expect(await answer(await signIn(t, p))).toEqual([200, { next: "/signin/confirm" }]);
    // The flow is signed in now: signing in on it again is refused.
    expect((await signIn(t, p)).status).toBe(400);
    // The name released between the page and the sign-in (QA on 79ee6ef2): the stored address is no longer the Orcie's.
    const inst2 = named2(t);
    const q = await emailPage(t, inst2, PUBLIC2);
    expect(t.names.release(inst2.id)).toBe("beta");
    expect(await answer(await signIn(t, q))).toEqual([400, { error: "expired" }]);
    expect((await get(t, "/signin/confirm", q.cookie)).status).toBe(400); // and the flow is gone
    const page = await get(t, "/signin/confirm", p.cookie);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("person@example.com");
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
    const go = await fetch(`${t.base}/signin/confirm`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie: `${FLOW_COOKIE}=${p.cookie}`, origin: ORIGIN }, body: new URLSearchParams({ csrf, decision: "continue" }).toString() });
    expect(go.status).toBe(302);
    expect(go.headers.get("location")).toMatch(/^https:\/\/alpha\.user\.orcie\.automapal\.com\/api\/auth\/cloud\/callback\?code=/);
  });

  it("refuses: another origin or none, no flow, a wrong CSRF value, bad input, a wrong password, and any token idp.ts refuses (one answer)", async () => {
    const t = await boot();
    t.tk.add("person@example.com", PW);
    const inst = instance(t);
    const p = await emailPage(t, inst);
    const ok = { action: "signin", email: "person@example.com", password: PW, csrf: p.csrf };
    expect((await post(t, p.cookie, ok, "https://evil.example")).status).toBe(403);
    expect((await post(t, p.cookie, ok, null)).status).toBe(403);
    expect((await post(t, undefined, ok)).status).toBe(400);
    expect((await post(t, p.cookie, { ...ok, csrf: "x".repeat(43) })).status).toBe(400);
    for (const bad of [{ action: "delete" }, { email: "no-at-sign" }, { email: "a b@example.com" }, { email: `${"a".repeat(250)}@x.io` }, { password: "short" }, { password: 123456 }, { email: ["a@b.co"] }]) {
      expect(await answer(await post(t, p.cookie, { ...ok, ...bad }))).toEqual([400, { error: "invalid" }]);
    }
    expect(t.tk.calls).toEqual([]); // none of those reached Google
    expect(await answer(await signIn(t, p, "person@example.com", "wrong password"))).toEqual([401, { error: "refused" }]);
    expect(await answer(await signIn(t, p, "nobody@example.com"))).toEqual([401, { error: "refused" }]);
    // Google gave a token, but idp.ts refuses it: the same answer as a wrong password.
    for (const over of [{ firebase: { sign_in_provider: "google.com" } }, { auth_time: now - 600 }, { aud: "other" }]) {
      t.tk.st.over = over;
      expect(await answer(await signIn(t, p))).toEqual([401, { error: "refused" }]);
    }
    t.tk.st.over = {};
    expect((await signIn(t, p)).status).toBe(200);
    // An Orcie revoked between the page and the sign-in: no code.
    const p3 = await emailPage(t, inst);
    expect(t.registry.revoke(inst.id)).toBe(true);
    expect(await answer(await signIn(t, p3))).toEqual([400, { error: "expired" }]);
  });

  it("create: the cloud signs up and sends the verify email; the link's code verifies at /auth/email/action; then sign-in works", async () => {
    const t = await boot();
    const inst = instance(t);
    const p = await emailPage(t, inst);
    const r = await post(t, p.cookie, { action: "create", email: "New@Example.com", password: PW, csrf: p.csrf });
    expect(await answer(r)).toEqual([200, { message: "verify_sent" }]);
    expect(t.tk.calls.map((c) => c.op)).toEqual(["signUp", "sendOobCode"]);
    expect(t.tk.calls[1]!.body["requestType"]).toBe("VERIFY_EMAIL");
    // Not verified yet: the right password gets "unverified", and a new verify email goes out.
    expect(await answer(await signIn(t, p, "new@example.com"))).toEqual([403, { error: "unverified" }]);
    expect(t.tk.mails.map((m) => m.type)).toEqual(["VERIFY_EMAIL", "VERIFY_EMAIL"]);
    // The same address again: one answer whatever the reason.
    expect(await answer(await post(t, p.cookie, { action: "create", email: "new@example.com", password: PW, csrf: p.csrf }))).toEqual([400, { error: "create_failed" }]);
    // The email's link, on this site (the templates' action URL), not on Google's own page.
    const code = t.tk.mails[1]!.oobCode;
    const link = await get(t, `/auth/email/action?mode=verifyEmail&oobCode=${code}&apiKey=ignored&lang=en`);
    expect(link.status).toBe(200);
    expect(await link.text()).toContain(`name="oobCode" value="${code}"`);
    // Opening the link spends nothing (a mail scanner fetching it can't use the code up): still unverified.
    expect(t.tk.calls.filter((c) => c.op === "update")).toEqual([]);
    expect((await signIn(t, p, "new@example.com")).status).toBe(403);
    const verify = () => fetch(`${t.base}/auth/email/action`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN }, body: new URLSearchParams({ mode: "verifyEmail", oobCode: code }).toString() });
    const v = await verify();
    expect(v.status).toBe(200);
    expect(await v.text()).toContain("verified");
    expect((await verify()).status).toBe(400); // used
    expect((await signIn(t, p, "new@example.com")).status).toBe(200);
  });

  it("reset: the same answer for any address; the link's page sets a new password through the cloud", async () => {
    const t = await boot();
    t.tk.add("person@example.com", PW);
    const p = await emailPage(t, instance(t));
    for (const email of ["person@example.com", "nobody@example.com"]) {
      expect(await answer(await post(t, p.cookie, { action: "reset", email, password: "", csrf: p.csrf }))).toEqual([200, { message: "reset_sent" }]);
    }
    expect(t.tk.mails.map((m) => [m.type, m.email])).toEqual([["PASSWORD_RESET", "person@example.com"]]);
    // Google refused the unknown address (EMAIL_NOT_FOUND), yet the answer above was the same (QA-2 on 90b0c341).
    expect(t.tk.calls.filter((c) => c.op === "sendOobCode").length).toBe(2);
    const code = t.tk.mails[0]!.oobCode;
    const form = await get(t, `/auth/email/action?mode=resetPassword&oobCode=${code}`);
    expect(form.status).toBe(200);
    const html = await form.text();
    expect(html).toContain('action="/auth/email/action"');
    expect(form.headers.get("content-security-policy")).not.toMatch(/script-src|connect-src/);
    expect(html).toContain('name="mode" value="resetPassword"');
    const save = (body: Record<string, string>, origin: string | null = ORIGIN) => fetch(`${t.base}/auth/email/action`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", ...(origin ? { origin } : {}) }, body: new URLSearchParams({ mode: "resetPassword", ...body }).toString() });
    expect((await save({ oobCode: code, password: "a new long password" }, "https://evil.example")).status).toBe(403);
    expect((await save({ oobCode: code, password: "short" })).status).toBe(400);
    // A code of the wrong shape (QA-2 on 90b0c341) or an unknown mode: 400, and Google is never asked.
    for (const bad of [{ oobCode: "bad code!" }, { oobCode: "a".repeat(513) }, { oobCode: "" }, { mode: "recoverEmail" }] as Record<string, string>[]) {
      expect((await save({ oobCode: code, password: "a new long password", ...bad })).status).toBe(400);
    }
    expect(t.tk.calls.filter((c) => c.op === "resetPassword" || c.op === "update")).toEqual([]);
    expect((await save({ oobCode: code, password: "a new long password" })).status).toBe(200);
    expect((await save({ oobCode: code, password: "another long password" })).status).toBe(400); // used
    expect((await signIn(t, p)).status).toBe(401);
    expect((await signIn(t, p, "person@example.com", "a new long password")).status).toBe(200);
    for (const bad of ["?mode=recoverEmail&oobCode=" + "c".repeat(20), "?mode=verifyEmail", "?mode=verifyEmail&oobCode=<x>", "?mode=resetPassword&oobCode=%22%3E%3Cx"]) {
      expect((await get(t, `/auth/email/action${bad}`)).status).toBe(400);
    }
    expect(t.tk.calls.filter((c) => c.op === "update")).toEqual([]); // a malformed code never reaches Google
    expect(t.logs.join("\n")).not.toMatch(/a new long password|correct horse/);
  });

  it("limits every try, per account and per client address, before Google is asked", async () => {
    const t = await boot();
    t.tk.add("person@example.com", PW);
    const p = await emailPage(t, instance(t));
    // One account from many addresses: EMAIL_ACCOUNT_MAX tries, then 429, the right password included.
    for (let i = 0; i < EMAIL_ACCOUNT_MAX; i++) expect((await post(t, p.cookie, { action: "signin", email: "person@example.com", password: "guess " + i, csrf: p.csrf }, ORIGIN, `198.51.100.${i + 1}`)).status).toBe(401);
    expect(await answer(await post(t, p.cookie, { action: "signin", email: "PERSON@example.com", password: PW, csrf: p.csrf }, ORIGIN, "198.51.100.200"))).toEqual([429, { error: "slow_down" }]);
    // One address across many accounts: EMAIL_ADDR_MAX tries, then 429.
    for (let i = 0; i < EMAIL_ADDR_MAX; i++) expect((await post(t, p.cookie, { action: "signin", email: `n${i}@example.com`, password: PW, csrf: p.csrf }, ORIGIN, "203.0.113.9")).status).toBe(401);
    expect((await post(t, p.cookie, { action: "reset", email: "fresh@example.com", password: "", csrf: p.csrf }, ORIGIN, "203.0.113.9")).status).toBe(429);
    expect(t.tk.calls).toHaveLength(EMAIL_ACCOUNT_MAX + EMAIL_ADDR_MAX);
    // The window ends: tries again.
    now += 15 * 60 + 1;
    const p2 = await emailPage(t, instance(t));
    expect((await signIn(t, p2)).status).toBe(200);
  });

  it("an email account is never the Google owner with the same email: owners are idp:<uid> and google:<sub>", () => {
    const g = { sub: "same", email: "a@example.com", name: "A" };
    expect(ownerOf(g)).toBe("google:same");
    expect(ownerOf({ ...g, idp: true })).toBe("idp:same");
  });

  describe("D140: the pages in Simplified Chinese when the browser asks for it", () => {
    const langOfPage = (html: string) => /<html lang="([^"]+)"/.exec(html)?.[1];
    it("/signin picks the language from Accept-Language, English otherwise, and says it varies by it", async () => {
      const t = await boot();
      const inst = instance(t);
      for (const [al, want] of [["zh-CN,zh;q=0.9,en;q=0.8", "zh-CN"], ["zh", "zh-CN"], ["en-US,en;q=0.9,zh-CN;q=0.8", "en"], ["fr-FR, zh-Hans;q=0.5", "zh-CN"],
        ["zh-TW", "zh-CN"], ["fr", "en"], ["en;q=0.2, zh-CN;q=0.7", "zh-CN"], ["zh-CN;q=0", "en"], [undefined, "en"]] as const) {
        const r = await get(t, signinUrl(inst), undefined, al);
        expect(r.status).toBe(200);
        expect(r.headers.get("vary")).toBe("accept-language");
        const html = await r.text();
        expect(langOfPage(html), al).toBe(want);
        expect(html).toContain(want === "zh-CN" ? "使用 Google 继续" : "Continue with Google");
        expect(html).toContain(want === "zh-CN" ? "<title>登录</title>" : "<title>Sign in</title>");
      }
      // /link (the typed-code page) and a refusal are translated too.
      const link = await (await get(t, "/link", undefined, "zh-CN")).text();
      expect(link).toContain("<title>连接你的 Orcie</title>");
      expect(link).toContain("输入你的终端上显示的代码。");
      expect(link).toContain(">继续</button>");
      expect(await (await get(t, "/approve?request=nope", undefined, "zh-CN")).text()).toContain("没有这个请求。");
      // A refusal is translated too.
      expect(await (await get(t, "/signin", undefined, "zh-CN")).text()).toContain("这个登录链接无效。");
    });

    it("the email page, its script's messages and the emails Google sends follow the page's language", async () => {
      const t = await boot();
      const inst = instance(t);
      const start = await get(t, signinUrl(inst), undefined, "zh-CN");
      const pageRes = await get(t, "/signin/email", cookieFrom(start), "zh-CN");
      const html = await pageRes.text();
      expect(langOfPage(html)).toBe("zh-CN");
      for (const s of ["用邮箱登录", "创建账户", "忘记密码", "Orcie 从不保存它。"]) expect(html).toContain(s);
      // The same script (and so the same hash in the CSP) for both languages.
      expect(html).toContain(`<script>${EMAIL_SCRIPT}</script>`);
      expect(pageRes.headers.get("content-security-policy")).toBe(EMAIL_CSP);
      // The emails: the fetch that posts /auth/email carries the browser's Accept-Language, and Google is asked for that locale.
      const csrf = /data-csrf="([^"]+)"/.exec(html)![1]!;
      const r = await fetch(`${t.base}/auth/email`, { method: "POST", headers: { "content-type": "application/json", cookie: `${FLOW_COOKIE}=${cookieFrom(start)}`, origin: ORIGIN, "accept-language": "zh-CN" }, body: JSON.stringify({ action: "create", email: "new@example.com", password: PW, csrf }) });
      expect(r.status).toBe(200);
      expect(t.tk.calls.find((c) => c.op === "sendOobCode")?.locale).toBe("zh-CN");
      await post(t, cookieFrom(start), { action: "reset", email: "new@example.com", csrf });
      expect(t.tk.calls.filter((c) => c.op === "sendOobCode").at(-1)?.locale).toBe("en");
    });

    /** Runs the page's script against a stub page in `lang`, submits with `action`, and returns what it shows for `answer`. */
    async function scriptSays(lang: string, answer: Record<string, unknown>): Promise<string> {
      let submit: ((e: unknown) => Promise<void>) | undefined;
      const m = { textContent: "" };
      const f = { dataset: { csrf: "c" }, addEventListener: (_: string, fn: (e: unknown) => Promise<void>) => { submit = fn; } };
      const els: Record<string, unknown> = { f, m, e: { value: "a@example.com" }, p: { value: "pw123456" } };
      const document = { getElementById: (id: string) => els[id], documentElement: { lang } };
      const fetch = async () => ({ ok: false, json: async () => answer });
      runInNewContext(EMAIL_SCRIPT, { document, fetch, location: { assign: () => undefined }, JSON, Object });
      await submit!({ preventDefault: () => undefined, submitter: { value: "signin" } });
      return m.textContent;
    }
    it("the script shows its messages in the page's language, English for any other", async () => {
      expect(await scriptSays("zh-CN", { error: "refused" })).toBe("邮箱或密码错误。");
      expect(await scriptSays("zh-CN", { message: "verify_sent" })).toBe("请查收邮件，打开验证你地址的链接，然后登录。");
      expect(await scriptSays("zh-CN", { error: "something_else" })).toBe("没有成功。请在你的 Orcie 上重新开始。");
      expect(await scriptSays("en", { error: "refused" })).toBe("Email or password is wrong.");
      expect(await scriptSays("xx", { error: "slow_down" })).toBe("Too many tries. Wait a few minutes, then try again.");
      expect(await scriptSays("en", { error: "toString" })).toBe("That didn't work. Start again from your Orcie.");
    });

    it("the email links' pages: the verify and reset forms and their results", async () => {
      const t = await boot();
      const v = await (await get(t, `/auth/email/action?mode=verifyEmail&oobCode=${"c".repeat(20)}&lang=en`, undefined, "zh-CN")).text();
      expect(v).toContain("<title>验证你的邮箱地址</title>");
      expect(v).toContain("验证我的地址");
      const p = await (await get(t, `/auth/email/action?mode=resetPassword&oobCode=${"c".repeat(20)}`, undefined, "zh-CN")).text();
      for (const s of ["设置新密码", "新密码", "保存"]) expect(p).toContain(s);
      const used = await fetch(`${t.base}/auth/email/action`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN, "accept-language": "zh-CN" }, body: new URLSearchParams({ mode: "verifyEmail", oobCode: "c".repeat(20) }).toString() });
      expect(used.status).toBe(400);
      expect(await used.text()).toContain("这个链接已过期或已被使用。");
    });

    it("the confirmation page for a public name", async () => {
      const t = await boot();
      const inst = named(t);
      const start = await get(t, signinUrl(inst, PUBLIC), undefined, "zh-CN");
      const cookie = cookieFrom(start)!;
      const html = await (await get(t, "/signin/email", cookie, "zh-CN")).text();
      const csrf = /data-csrf="([^"]+)"/.exec(html)![1]!;
      t.tk.calls.length = 0;
      await post(t, cookie, { action: "create", email: "Person@Example.com", password: PW, csrf });
      // Verify straight at the fake, then sign in.
      const code = t.tk.mails.at(-1)!.oobCode;
      await fetch(`${t.base}/auth/email/action`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN }, body: new URLSearchParams({ mode: "verifyEmail", oobCode: code }).toString() });
      expect((await signIn(t, { cookie, csrf })).status).toBe(200);
      const confirm = await (await get(t, "/signin/confirm", cookie, "zh-CN")).text();
      expect(confirm).toContain("<title>登录这个 Orcie？</title>");
      expect(confirm).toMatch(/以 <b>person@example\.com<\/b> 的身份登录 <b>https:\/\/alpha\.user\.orcie\.automapal\.com<\/b>？/i);
      expect(confirm).toContain(">取消</button>");
    });

    const EVIL = `<img src=x onerror=alert(1)>`;
    /** No markup from the value got through: the tag is there only escaped. */
    const inert = (html: string, label: string) => {
      expect(html, label).not.toContain("<img");
      expect(html, label).toContain("&lt;img src=x onerror=alert(1)&gt;");
    };
    it("every value a page part carries is escaped, in both languages and in each field (QA-2 on 6ca99d41)", () => {
      for (const l of ["en", "zh-CN"] as const) {
        inert(pageParts.confirm(l, EVIL, "a@b.c"), `${l} confirm where`);
        inert(pageParts.confirm(l, "https://x", EVIL), `${l} confirm email`);
        const reg = { email: "a@b.c", name: "alpha", nameDomain: "user.example", fingerprint: "abcd", warn: "link" as const };
        for (const k of ["email", "name", "nameDomain", "fingerprint"] as const) inert(pageParts.register(l, { ...reg, [k]: EVIL }), `${l} register ${k}`);
        const nm = { instanceId: "i", key: "k", name: "alpha", nameDomain: "user.example" };
        for (const k of ["instanceId", "key", "name", "nameDomain"] as const) inert(pageParts.name(l, { ...nm, [k]: EVIL }), `${l} name ${k}`);
        inert(pageParts.nameApproved(l, EVIL, "user.example"), `${l} approved name`);
        inert(pageParts.nameApproved(l, "alpha", EVIL), `${l} approved domain`);
      }
    });

    it("end to end: an email account named with markup sees it escaped on the confirm page, and a Google address on the approve page", async () => {
      const t = await boot();
      const inst = named(t);
      const evilEmail = "<img/src=x/onerror=alert(1)>@example.com";
      for (const l of ["en", "zh-CN"]) {
        const start = await get(t, signinUrl(inst, PUBLIC), undefined, l);
        const cookie = cookieFrom(start)!;
        const html = await (await get(t, "/signin/email", cookie, l)).text();
        const csrf = /data-csrf="([^"]+)"/.exec(html)![1]!;
        if (l === "en") {
          expect((await post(t, cookie, { action: "create", email: evilEmail, password: PW, csrf })).status).toBe(200);
          const code = t.tk.mails.at(-1)!.oobCode;
          await fetch(`${t.base}/auth/email/action`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN }, body: new URLSearchParams({ mode: "verifyEmail", oobCode: code }).toString() });
        }
        expect((await signIn(t, { cookie, csrf }, evilEmail)).status).toBe(200);
        const confirm = await (await get(t, "/signin/confirm", cookie, l)).text();
        expect(confirm, l).not.toContain("<img");
        expect(confirm, l).toContain("&lt;img/src=x/onerror=alert(1)&gt;@example.com");
      }
      // The approve page for a registration, after Google says the owner's address is markup.
      const k = generateKeyPairSync("ed25519");
      const s = t.registry.start(rawX(k.publicKey), "test");
      if (!s.ok) throw new Error("start");
      for (const l of ["en", "zh-CN"]) {
        const open = await get(t, `/approve?request=${s.requestId}&purpose=register`, undefined, l);
        expect(open.status).toBe(302);
        const { code, state } = t.g.consent(open.headers.get("location")!, { email: evilEmail }); // Google's check allows no spaces
        const page = await (await get(t, `/auth/google/callback?${new URLSearchParams({ code, state })}`, cookieFrom(open), l)).text();
        expect(page, l).toContain(l === "en" ? "asks to be registered" : "请求注册到你的账户");
        expect(page, l).not.toContain("<img");
        expect(page, l).toContain("&lt;img/src=x/onerror=alert(1)&gt;@example.com");
        // #201: the owning account's own line, escaped, in either language.
        const owner = `<b>${evilEmail.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</b>`;
        expect(page, l).toContain(l === "en" ? `This Orcie will be owned by ${owner}.` : `这个 Orcie 将归 ${owner} 所有。`);
      }
    });
  });

});

describe("D143: a server links by its terminal's code, with an email account", () => {
  /** A D84/D86 signed register, as `orcie setup` starts it: the code it prints, and its signed poll. */
  async function setupStart(t: T, name = "gamma") {
    const k = generateKeyPairSync("ed25519");
    const pk = rawX(k.publicKey), n = randomBytes(32).toString("base64url");
    const sig = sign(null, Buffer.from(`${SIGN_D84_REGISTER}${pk}\n${name}\n${n}\n${now}`), k.privateKey).toString("base64url");
    const r = await fetch(`${t.base}/api/v1/instances`, { method: "POST", body: JSON.stringify({ public_key: pk, name, nonce: n, iat: now, sig }) });
    expect(r.status).toBe(200);
    const a = await r.json() as { request_id: string; challenge: string; user_code: string; link_url: string };
    const poll = (key = k.privateKey) => fetch(`${t.base}/api/v1/instances/${a.request_id}/complete`, { method: "POST", body: JSON.stringify({ signature: sign(null, Buffer.from(SIGN_REGISTER + a.challenge), key).toString("base64url") }) });
    return { pk, ...a, poll };
  }
  /** Types the code at `at` (/device or /link) from an address. */
  async function typeCode(t: T, at: string, code: string, ip = "198.51.100.7") {
    const form = await fetch(`${t.base}${at}`, { headers: { "orcie-client-ip": ip } });
    const html = await form.text();
    expect(html).toContain(`action="${at}"`);
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
    const c = /__Host-orcie-link=([^;]+)/.exec(form.headers.get("set-cookie")!)![1]!;
    return fetch(`${t.base}${at}`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie: `__Host-orcie-link=${c}`, origin: ORIGIN, "orcie-client-ip": ip }, body: new URLSearchParams({ csrf, code }).toString() });
  }

  it("the code at /device, then email: the approve page, the owner idp:<uid>, and Identity Platform's token handed to the signed poll once", async () => {
    const t = await boot();
    t.tk.add("owner@example.com", PW);
    const a = await setupStart(t);
    expect(a.link_url).toMatch(new RegExp(`^${ORIGIN}/device\\?f=`));
    const r = await typeCode(t, "/device", a.user_code);
    // With email sign-in on, a right code offers both, as /signin does (no redirect straight to Google).
    expect(r.status).toBe(200);
    const choose = await r.text();
    expect(choose).toContain('href="/signin/google"');
    expect(choose).toContain('href="/signin/email"');
    const cookie = cookieFrom(r)!;
    const html = await (await get(t, "/signin/email", cookie)).text();
    const csrf = /data-csrf="([^"]+)"/.exec(html)![1]!;
    expect((await (await post(t, cookie, { action: "signin", email: "owner@example.com", password: "wrong one", csrf })).json())).toEqual({ error: "refused" });
    const ok = await signIn(t, { cookie, csrf }, "owner@example.com");
    expect(await answer(ok)).toEqual([200, { next: "/approve/continue" }]);
    expect((await a.poll()).status).toBe(202); // nothing approved yet
    for (const method of ["POST", "PUT", "DELETE"]) { // only a GET shows the page; any other method is 405 and leaves the flow alone
      const r2 = await fetch(`${t.base}/approve/continue`, { method, redirect: "manual", headers: { cookie: `${FLOW_COOKIE}=${cookie}`, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, body: "decision=approve" });
      expect([method, r2.status, r2.headers.get("set-cookie")]).toEqual([method, 405, null]);
    }
    const page = await (await get(t, "/approve/continue", cookie)).text();
    expect(page).toContain("Only continue if you just ran <code>orcie setup</code> yourself.");
    expect(page).toContain(a.pk.slice(0, 8));
    expect(page).toContain("<b>owner@example.com</b>");
    expect(page.indexOf('value="deny"')).toBeLessThan(page.indexOf('value="approve"')); // Cancel first
    const formCsrf = /name="csrf" value="([^"]+)"/.exec(page)![1]!;
    const done = await fetch(`${t.base}/approve`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie: `${FLOW_COOKIE}=${cookie}`, origin: ORIGIN }, body: new URLSearchParams({ csrf: formCsrf, decision: "approve" }).toString() });
    expect(done.status).toBe(200);
    // Another key's poll gets nothing; the starting key gets the instance, its name and Identity Platform's token, once.
    expect((await a.poll(generateKeyPairSync("ed25519").privateKey)).status).toBe(404);
    const fin = await a.poll();
    expect(fin.status).toBe(200);
    const body = await fin.json() as { instance_id: string; name: string; id_token: string };
    expect(body.name).toBe("gamma");
    expect(claimsOf(body.id_token)).toMatchObject({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: "uid-1", email: "owner@example.com", email_verified: true, firebase: { sign_in_provider: "password" } });
    expect(t.registry.instance(body.instance_id)?.owner).toBe("idp:uid-1"); // never the email, never a google: owner
    expect((await a.poll()).status).toBe(404); // handed over once: any later poll gets the bare 404 (D86)
  });

  it("a browser Connect (its approve link, whose check is Google's nonce) never takes email sign-in, even from a holder of that link", async () => {
    const t = await boot();
    t.tk.add("stranger@example.com", PW);
    const a = await setupStart(t) as Awaited<ReturnType<typeof setupStart>> & { approve_url: string };
    const start = await get(t, new URL(a.approve_url).pathname + new URL(a.approve_url).search);
    expect(start.status).toBe(302); // straight to Google, as before D143
    expect(start.headers.get("location")).toMatch(/^https:\/\/accounts\.google\.com\//);
    const cookie = cookieFrom(start)!;
    const em = await get(t, "/signin/email", cookie);
    expect(em.status).toBe(403);
    expect(await em.text()).toContain("Email sign-in isn&#39;t available for this request.");
    // The page's post, with any csrf: refused before Identity Platform is asked, and nothing is approved.
    expect(await answer(await post(t, cookie, { action: "signin", email: "stranger@example.com", password: PW, csrf: "x".repeat(43) }))).toEqual([400, { error: "expired" }]);
    expect(t.tk.calls.filter((c) => c.op === "signInWithPassword")).toEqual([]);
    expect((await get(t, "/approve/continue", cookie)).status).toBe(400);
    expect((await a.poll()).status).toBe(202);
    expect(t.registry.pending(a.request_id)).toBeDefined();
  });

  it("an unverified address can't approve; /approve/continue needs an email sign-in on this flow", async () => {
    const t = await boot();
    const a = await setupStart(t);
    const r = await typeCode(t, "/device", a.user_code);
    const cookie = cookieFrom(r)!;
    const csrf = /data-csrf="([^"]+)"/.exec(await (await get(t, "/signin/email", cookie)).text())![1]!;
    expect((await post(t, cookie, { action: "create", email: "new@example.com", password: PW, csrf })).status).toBe(200);
    expect(await answer(await signIn(t, { cookie, csrf }, "new@example.com"))).toEqual([403, { error: "unverified" }]);
    expect((await get(t, "/approve/continue", cookie)).status).toBe(400);
    expect((await get(t, "/approve/continue")).status).toBe(400);
    expect((await a.poll()).status).toBe(202);
  });

  it("/device and /link share one set of wrong-code counters", async () => {
    const t = await boot();
    const a = await setupStart(t);
    for (const at of ["/link", "/device", "/link", "/device", "/link"]) expect((await typeCode(t, at, "BCDF-GHJK")).status).toBe(400);
    // The sixth entry from that address is refused at either address, even with the right code.
    for (const at of ["/device", "/link"]) {
      const r = await typeCode(t, at, a.user_code);
      expect(r.status).toBe(429);
      expect(await r.text()).toContain("Too many wrong codes from here");
    }
    expect((await typeCode(t, "/device", a.user_code, "203.0.113.5")).status).toBe(200); // another address still can
  });
});

