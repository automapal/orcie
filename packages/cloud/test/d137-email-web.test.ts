// D137 cloud slice 2: email and password sign-in at the cloud (docs/design/d137-email-accounts.md, "Pages and routes"). The
// browser's script talks to Google only; these tests act as that script would, with ID tokens signed by a local key that the
// real idp.ts checker fetches through a fake Google. Author: automapal-backend-dev.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Activity } from "../src/activity.js";
import { createGoogleClient } from "../src/google.js";
import { createIdpChecker, IDP_KEYS_URL } from "../src/idp.js";
import { Names, SIGN_CLAIM } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { EMAIL_CSP, EMAIL_SCRIPT, EMAIL_SCRIPT_HASH, FLOW_COOKIE, instanceSub, ownerOf, SIGN_EXCHANGE } from "../src/web.js";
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
  const idp = o.idp ? { check: createIdpChecker({ project: PROJECT, doFetch: keyFetch, nowMs: () => now * 1000 }).check, apiKey: API_KEY } : undefined;
  const activity = o.adminSub ? new Activity({ dbPath: join(c.dir, "cloud.db"), nowMs: () => now * 1000 }) : undefined;
  const { server } = createCloudServer({ store: c.store, registry, names, google, subSecret, publicOrigin: ORIGIN, nowMs: () => now * 1000, ...(idp ? { idp } : {}), ...(activity ? { activity, adminSub: o.adminSub! } : {}) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => { server.close(); activity?.close(); names.close(); registry.close(); c.store.close(); });
  const k = macKey(c.wrappingPub, "k1", TEST_NOW + 6 * DAY);
  const list = c.root.signList({ version: TEST_NOW * 100, iat: TEST_NOW, keys: [{ kid: "k1", x: k.x, exp: k.exp }] });
  expect(c.store.importRun({ wrapping_key_id: c.wrap.id, keys: [k], lists: [list] })).toMatchObject({ ok: true });
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, registry, names, subSecret };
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
const get = (t: T, path: string, cookie?: string) => fetch(`${t.base}${path}`, { redirect: "manual", headers: cookie ? { cookie: `${FLOW_COOKIE}=${cookie}` } : {} });
const signinUrl = (inst: { id: string }, redirect = LOOP) => `/signin?${new URLSearchParams({ instance: inst.id, purpose: "signin", state: "s".repeat(32), nonce: "n".repeat(32), redirect_uri: redirect })}`;
const complete = (t: T, cookie: string | undefined, body: unknown, origin: string | null = ORIGIN) =>
  fetch(`${t.base}/auth/email/complete`, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", ...(cookie ? { cookie: `${FLOW_COOKIE}=${cookie}` } : {}), ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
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

describe("D137: email sign-in at the cloud", () => {
  it("an email sign-in never opens /admin, even when its uid equals the admin's Google sub; an admin flow can't be finished by email", async () => {
    const t = await boot({ idp: true, adminSub: "uid-1" }); // the email account below is uid-1
    const inst = instance(t);
    const p = await emailPage(t, inst);
    const r = await complete(t, p.cookie, { idToken: idToken(), csrf: p.csrf });
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie") ?? "").not.toContain("__Host-orcie-admin");
    expect((await get(t, "/admin", p.cookie)).status).toBe(404);
    // The admin sign-in goes to Google only; its flow is refused on every email route.
    const start = await get(t, "/admin/signin");
    expect(start.status).toBe(302);
    expect(start.headers.get("location")).toMatch(/^https:\/\/accounts\.google\.com\//);
    const flow = cookieFrom(start)!;
    expect((await get(t, "/signin/email", flow)).status).toBe(400);
    const done = await complete(t, flow, { idToken: idToken(), csrf: "x".repeat(43) });
    expect(done.status).toBe(400);
    expect(done.headers.get("set-cookie") ?? "").not.toContain("__Host-orcie-admin");
    expect((await fetch(`${t.base}/admin/data.json`, { redirect: "manual" })).status).toBe(404);
  });

  it("off without the config: /signin goes straight to Google and the email routes are 404", async () => {
    const t = await boot({ idp: false });
    const inst = instance(t);
    expect((await get(t, signinUrl(inst))).status).toBe(302);
    for (const p of ["/signin/email", "/signin/google"]) expect((await get(t, p)).status).toBe(404);
    expect((await complete(t, undefined, {})).status).toBe(404);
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

  it("the email page: only its own script by hash, Google's endpoint, no form submission, and nothing a form could post", async () => {
    const t = await boot();
    const p = await emailPage(t, instance(t));
    expect(p.pageRes.headers.get("content-security-policy")).toBe(EMAIL_CSP);
    expect(EMAIL_CSP).toContain(`script-src '${EMAIL_SCRIPT_HASH}'`);
    expect(EMAIL_SCRIPT_HASH).toBe(`sha256-${createHash("sha256").update(EMAIL_SCRIPT).digest("base64")}`);
    expect(EMAIL_CSP).toContain("form-action 'none'");
    expect(EMAIL_CSP).toContain("connect-src 'self' https://identitytoolkit.googleapis.com;");
    expect(p.html).toContain(`<script>${EMAIL_SCRIPT}</script>`);
    expect(p.html).toContain(`data-key="${API_KEY}"`);
    // The inputs carry no name, and the form no action or method: even without the script nothing reaches this server.
    expect(p.html).not.toMatch(/<input[^>]*\bname=/);
    expect(p.html).not.toMatch(/<form[^>]*\b(action|method)=/);
    // The script posts the password to Identity Toolkit only, and only the ID token here.
    expect(EMAIL_SCRIPT).toContain('"https://identitytoolkit.googleapis.com/v1/accounts:"');
    expect(EMAIL_SCRIPT).toContain('fetch("/auth/email/complete"');
    expect(EMAIL_SCRIPT).toMatch(/JSON\.stringify\(\{idToken:t,csrf:c\}\)/);
    // Every other page keeps no script and no connections.
    const chooser = await get(t, signinUrl(instance(t)));
    for (const csp of [chooser.headers.get("content-security-policy"), (await get(t, "/link")).headers.get("content-security-policy")]) {
      expect(csp).not.toContain("script-src");
      expect(csp).not.toContain("connect-src");
    }
  });

  it("a fresh, verified email sign-in to a loopback Orcie: a code, and an assertion keyed idp:<uid>, never Google's subject", async () => {
    const t = await boot();
    const inst = instance(t);
    const p = await emailPage(t, inst);
    const r = await complete(t, p.cookie, { idToken: idToken(), csrf: p.csrf });
    expect(r.status).toBe(200);
    const next = new URL(((await r.json()) as { next: string }).next);
    expect(next.origin + next.pathname).toBe(LOOP);
    expect(next.searchParams.get("state")).toBe("s".repeat(32));
    const x = await exchange(t, inst, next.searchParams.get("code")!);
    expect(x.status).toBe(200);
    const c = claimsOf(((await x.json()) as { assertion: string }).assertion);
    expect(c).toMatchObject({ email: "person@example.com", email_verified: true, idp: "password", sub: instanceSub(t.subSecret, "idp:uid-1", inst.id) });
    expect(c["sub"]).not.toBe(instanceSub(t.subSecret, "uid-1", inst.id)); // a Google account with sub "uid-1" is someone else
  });

  it("a public name gets the same confirmation page before any code", async () => {
    const t = await boot();
    const inst = named(t);
    const p = await emailPage(t, inst, PUBLIC);
    const r = await complete(t, p.cookie, { idToken: idToken(), csrf: p.csrf });
    expect(await r.json()).toEqual({ next: "/signin/confirm" });
    // The flow is signed in now: completing it again (another fresh token) is refused.
    expect((await complete(t, p.cookie, { idToken: idToken({ iat: now - 4 }), csrf: p.csrf })).status).toBe(400);
    // The name released between the page and the token (QA on 79ee6ef2): the stored address is no longer the Orcie's, so no code.
    const inst2 = named2(t);
    const q = await emailPage(t, inst2, PUBLIC2);
    expect(t.names.release(inst2.id)).toBe("beta");
    const gone = await complete(t, q.cookie, { idToken: idToken({ iat: now - 2 }), csrf: q.csrf });
    expect([gone.status, await gone.json()]).toEqual([400, { error: "expired" }]);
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

  it("refuses: another origin or none, no flow, a wrong CSRF value, and any token idp.ts refuses (one answer); a token works once", async () => {
    const t = await boot();
    const inst = instance(t);
    const p = await emailPage(t, inst);
    expect((await complete(t, p.cookie, { idToken: idToken(), csrf: p.csrf }, "https://evil.example")).status).toBe(403);
    expect((await complete(t, p.cookie, { idToken: idToken(), csrf: p.csrf }, null)).status).toBe(403);
    expect((await complete(t, undefined, { idToken: idToken(), csrf: p.csrf })).status).toBe(400);
    expect((await complete(t, p.cookie, { idToken: idToken(), csrf: "x".repeat(43) })).status).toBe(400);
    for (const bad of [idToken({ email_verified: false }), idToken({ firebase: { sign_in_provider: "google.com" } }), idToken({ auth_time: now - 600 }), idToken({ aud: "other" })]) {
      const r = await complete(t, p.cookie, { idToken: bad, csrf: p.csrf });
      expect([r.status, await r.json()]).toEqual([401, { error: "refused" }]);
    }
    const tok = idToken();
    expect((await complete(t, p.cookie, { idToken: tok, csrf: p.csrf })).status).toBe(200);
    const p2 = await emailPage(t, inst);
    expect((await complete(t, p2.cookie, { idToken: tok, csrf: p2.csrf })).status).toBe(401); // replayed
    // An Orcie revoked between the page and the token: no code.
    const p3 = await emailPage(t, inst);
    expect(t.registry.revoke(inst.id)).toBe(true);
    expect((await complete(t, p3.cookie, { idToken: idToken({ iat: now - 3 }), csrf: p3.csrf })).status).toBe(400);
  });

  it("an email account is never the Google owner with the same email: owners are idp:<uid> and google:<sub>", () => {
    const g = { sub: "same", email: "a@example.com", name: "A" };
    expect(ownerOf(g)).toBe("google:same");
    expect(ownerOf({ ...g, idp: true })).toBe("idp:same");
  });
});
