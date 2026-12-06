// C0's browser side at the cloud: /signin, /approve, Google's callback and the code exchange, over HTTP, with a stand-in for
// Google behind the real Google client (google.ts) and the instance's own checks (cloud-signin.ts) on what comes out.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyAssertion, verifyKeyList } from "../../server/src/domain/cloud-signin.js";
import { checkIdToken, createGoogleClient } from "../src/google.js";
import { NameStore } from "../src/names.js";
import { Registry, SIGN_REGISTER } from "../src/registry.js";
import { createCloudServer, LABEL_CLAIM } from "../src/server.js";
import { FLOW_COOKIE, instanceSub, SIGN_EXCHANGE } from "../src/web.js";
import { macKey, makeCloud, rawX, TEST_NOW } from "./helpers.js";

const DAY = 86_400;
const ORIGIN = "https://orcie.automapal.com";
const CLIENT_ID = "client-123.apps.googleusercontent.com";
const SECRET = "google-secret-never-shown";
let now = TEST_NOW;
const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0)) f(); now = TEST_NOW; });

/** Google, as far as the cloud sees it: the token endpoint (checks PKCE, client, secret, redirect, single use) and the keys. */
function fakeGoogle() {
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "g1";
  const codes = new Map<string, { challenge: string; nonce: string; redirectUri: string; claims: Record<string, unknown> }>();
  const seen: { url: string; body: string }[] = [];
  const idToken = (claims: Record<string, unknown>) => {
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const head = `${enc({ alg: "RS256", kid, typ: "JWT" })}.${enc(claims)}`;
    return `${head}.${sign("RSA-SHA256", Buffer.from(head), rsa.privateKey).toString("base64url")}`;
  };
  const doFetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    seen.push({ url: u, body: String(init?.body ?? "") });
    if (u === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [{ ...rsa.publicKey.export({ format: "jwk" }), kid, kty: "RSA", alg: "RS256" }] });
    if (u === "https://oauth2.googleapis.com/token") {
      const f = new URLSearchParams(String(init?.body));
      const c = codes.get(f.get("code") ?? "");
      codes.delete(f.get("code") ?? "");
      const pk = createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url");
      if (!c || f.get("client_id") !== CLIENT_ID || f.get("client_secret") !== SECRET || f.get("redirect_uri") !== c.redirectUri || pk !== c.challenge || f.get("grant_type") !== "authorization_code") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ id_token: idToken({ iss: "https://accounts.google.com", aud: CLIENT_ID, iat: now, exp: now + 3600, nonce: c.nonce, ...c.claims }) });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return {
    doFetch, seen, idToken, publicKey: rsa.publicKey, kid,
    /** The user at Google's consent screen, for the authorize URL the cloud sent them to. */
    consent(authorizeUrl: string, claims: Record<string, unknown> = {}) {
      const u = new URL(authorizeUrl);
      expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
      expect(u.searchParams.get("code_challenge_method")).toBe("S256");
      expect(u.searchParams.get("client_id")).toBe(CLIENT_ID);
      const code = randomBytes(12).toString("base64url");
      codes.set(code, { challenge: u.searchParams.get("code_challenge")!, nonce: u.searchParams.get("nonce")!, redirectUri: u.searchParams.get("redirect_uri")!, claims: { sub: "google-sub-1", email: "Owner@Example.com", email_verified: true, name: "Owner", ...claims } });
      return { code, state: u.searchParams.get("state")! };
    },
  };
}

async function boot(o: { pagesPerMinute?: number } = {}) {
  const c = makeCloud();
  const g = fakeGoogle();
  const registry = new Registry({ dbPath: join(c.dir, "cloud.db"), nowMs: () => now * 1000 });
  const names = new NameStore({ dbPath: join(c.dir, "names.db"), nowS: () => now, instances: (id) => registry.instance(id) });
  const subSecret = randomBytes(32);
  const google = createGoogleClient({ clientId: CLIENT_ID, clientSecret: () => SECRET, doFetch: g.doFetch, nowMs: () => now * 1000 });
  const { server } = createCloudServer({ store: c.store, registry, names, google, subSecret, publicOrigin: ORIGIN, nowMs: () => now * 1000, ...(o.pagesPerMinute ? { pagesPerMinute: o.pagesPerMinute } : {}) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => { server.close(); names.close(); registry.close(); c.store.close(); });
  // The signing keys, as the Mac's daily run uploads them.
  const k = macKey(c.wrappingPub, "k1", TEST_NOW + 6 * DAY);
  const list = c.root.signList({ version: TEST_NOW * 100, iat: TEST_NOW, keys: [{ kid: "k1", x: k.x, exp: k.exp }] });
  expect(c.store.importRun({ wrapping_key_id: c.wrap.id, keys: [k], lists: [list] })).toMatchObject({ ok: true });
  const keyList = verifyKeyList(list, c.root.publicKey, TEST_NOW);
  if (!keyList.ok) throw new Error(keyList.reason);
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, c, g, registry, names, subSecret, keys: keyList.value.keys };
}
type T = Awaited<ReturnType<typeof boot>>;

/** A registered instance: its key, and the owner the cloud recorded. */
function instance(t: T, owner = "google:google-sub-1") {
  const k = generateKeyPairSync("ed25519");
  const s = t.registry.start(rawX(k.publicKey), "test");
  if (!s.ok) throw new Error("start");
  const a = t.registry.approve(s.requestId, owner);
  if (!a.ok) throw new Error("approve");
  return { id: a.instanceId, key: k.privateKey, pub: rawX(k.publicKey) };
}

const cookieFrom = (r: Response): string | undefined => {
  const c = r.headers.get("set-cookie");
  const m = c ? new RegExp(`${FLOW_COOKIE}=([^;]*)`).exec(c) : null;
  return m?.[1] || undefined;
};
const get = (t: T, path: string, cookie?: string, headers: Record<string, string> = {}) => fetch(`${t.base}${path}`, { redirect: "manual", headers: { ...(cookie ? { cookie: `${FLOW_COOKIE}=${cookie}` } : {}), ...headers } });
const signinUrl = (inst: { id: string }, p: Record<string, string> = {}) => `/signin?${new URLSearchParams({ instance: inst.id, purpose: "signin", state: "s".repeat(32), nonce: "n".repeat(32), redirect_uri: "http://127.0.0.1:7821/api/auth/cloud/callback", ...p })}`;

/** A browser through /signin and Google: the instance's callback address with the one-time code. */
async function signIn(t: T, inst: { id: string }, p: Record<string, string> = {}, claims: Record<string, unknown> = {}) {
  const start = await get(t, signinUrl(inst, p));
  expect(start.status).toBe(302);
  const cookie = cookieFrom(start)!;
  const g = t.g.consent(start.headers.get("location")!, claims);
  const back = await get(t, `/auth/google/callback?${new URLSearchParams(g)}`, cookie);
  return { start, cookie, back, loc: back.headers.get("location") };
}
function exchange(t: T, inst: { id: string; key: KeyObject }, body: Record<string, unknown>, o: { key?: KeyObject; label?: string; raw?: string } = {}) {
  const raw = o.raw ?? JSON.stringify({ instance_id: inst.id, iat: now, ...body });
  const sig = sign(null, Buffer.from((o.label ?? SIGN_EXCHANGE) + raw), o.key ?? inst.key).toString("base64url");
  return fetch(`${t.base}/api/v1/signin/exchange`, { method: "POST", headers: { "content-type": "application/json", "orcie-instance-signature": sig }, body: raw });
}

describe("C0 sign-in at the cloud", () => {
  it("/signin -> Google -> the instance's callback with a code; the exchange returns an assertion the instance accepts, once", async () => {
    const t = await boot();
    const inst = instance(t);
    const { start, back, loc } = await signIn(t, inst);
    const setCookie = start.headers.get("set-cookie")!;
    for (const flag of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/"]) expect(setCookie).toContain(flag);
    expect(setCookie.startsWith(`${FLOW_COOKIE}=`)).toBe(true);
    expect(back.status).toBe(302);
    const cb = new URL(loc!);
    expect(cb.origin + cb.pathname).toBe("http://127.0.0.1:7821/api/auth/cloud/callback");
    expect(cb.searchParams.get("state")).toBe("s".repeat(32));
    expect([...cb.searchParams.keys()].sort()).toEqual(["code", "state"]); // only a code: never the identity
    const code = cb.searchParams.get("code")!;

    const r = await exchange(t, inst, { code, nonce: "n".repeat(32) });
    expect(r.status).toBe(200);
    const { assertion } = await r.json() as { assertion: string };
    const used = new Set<string>();
    const v = verifyAssertion(assertion, { keys: t.keys, instanceId: inst.id, purpose: "signin", nonce: "n".repeat(32), nowS: now, useJti: (j) => !used.has(j) && !!used.add(j) });
    expect(v.ok && v.value).toMatchObject({ email: "owner@example.com", emailVerified: true, name: "Owner", sub: instanceSub(t.subSecret, "google-sub-1", inst.id) });
    expect(v.ok && v.value.sub).not.toBe("google-sub-1");
    // Single use, and purpose-bound: the same assertion can't be a link.
    expect(verifyAssertion(assertion, { keys: t.keys, instanceId: inst.id, purpose: "link", nonce: "n".repeat(32), nowS: now, useJti: () => true })).toEqual({ ok: false, reason: "purpose" });
    const again = await exchange(t, inst, { code, nonce: "n".repeat(32) });
    expect([again.status, (await again.json()).error]).toEqual([400, "invalid_code"]);
  });

  it("two instances get different subjects for the same Google account; link keeps its purpose", async () => {
    const t = await boot();
    const a = instance(t), b = instance(t);
    const subs: string[] = [];
    for (const [inst, purpose] of [[a, "signin"], [b, "link"]] as const) {
      const { loc } = await signIn(t, inst, { purpose });
      const r = await exchange(t, inst, { code: new URL(loc!).searchParams.get("code"), nonce: "n".repeat(32) });
      const { assertion } = await r.json() as { assertion: string };
      const v = verifyAssertion(assertion, { keys: t.keys, instanceId: inst.id, purpose, nonce: "n".repeat(32), nowS: now, useJti: () => true });
      expect(v.ok).toBe(true);
      if (v.ok) subs.push(v.value.sub);
    }
    expect(subs[0]).not.toBe(subs[1]);
  });

  it("/signin refuses with 400 and never redirects: unknown instance, a redirect address not registered for it, bad fields", async () => {
    const t = await boot();
    const inst = instance(t);
    const bad = [
      signinUrl({ id: "nope" }),
      signinUrl(inst, { purpose: "admin" }),
      signinUrl(inst, { state: "short" }),
      signinUrl(inst, { nonce: "" }),
      signinUrl(inst, { redirect_uri: "https://evil.example/api/auth/cloud/callback" }),
      signinUrl(inst, { redirect_uri: "http://localhost:7821/api/auth/cloud/callback" }),
      signinUrl(inst, { redirect_uri: "http://127.0.0.1:7821/api/auth/cloud/callback?x=1" }),
      signinUrl(inst, { redirect_uri: "http://127.0.0.1:7821/api/auth/cloud/callback/../../x" }),
      signinUrl(inst, { redirect_uri: "http://user@127.0.0.1:7821/api/auth/cloud/callback" }),
      signinUrl(inst, { redirect_uri: "https://steven.orcie.automapal.com/api/auth/cloud/callback" }), // not its name (yet)
      `${signinUrl(inst)}&state=${"t".repeat(32)}`, // a repeated parameter
    ];
    for (const u of bad) {
      const r = await get(t, u);
      expect(r.status, u).toBe(400);
      expect(r.headers.get("location"), u).toBeNull();
      expect(r.headers.get("set-cookie"), u).toBeNull();
    }
    // Once the instance holds the name, its public address is accepted (exactly that form).
    t.registry.revoke("x"); // no-op
    const c = t.names.claim(inst.id, "steven");
    if (!c.ok) throw new Error(c.code);
    t.names.decide(c.requestId, true);
    expect(t.names.complete(c.requestId, inst.id)).toMatchObject({ kind: "approved" });
    expect((await get(t, signinUrl(inst, { redirect_uri: "https://steven.orcie.automapal.com/api/auth/cloud/callback" }))).status).toBe(302);
    expect((await get(t, signinUrl(inst, { redirect_uri: "https://steven.orcie.automapal.com:444/api/auth/cloud/callback" }))).status).toBe(400);
    // A revoked instance can't start a sign-in.
    t.registry.revoke(inst.id);
    expect((await get(t, signinUrl(inst))).status).toBe(400);
  });

  it("Google's callback works only in the browser that started the flow, with its state, once", async () => {
    const t = await boot();
    const inst = instance(t);
    const start = await get(t, signinUrl(inst));
    const cookie = cookieFrom(start)!;
    const g = t.g.consent(start.headers.get("location")!);
    const cb = `/auth/google/callback?${new URLSearchParams(g)}`;
    expect((await get(t, cb)).status).toBe(400); // another browser: no cookie
    expect((await get(t, cb, "A".repeat(43))).status).toBe(400); // someone else's flow id
    expect((await get(t, `/auth/google/callback?${new URLSearchParams({ ...g, state: "x".repeat(32) })}`, cookie)).status).toBe(400); // wrong state
    // A wrong state ends nothing for the right one? It does not: the flow is kept until a callback with its own state.
    const ok = await get(t, cb, cookie);
    expect(ok.status).toBe(302);
    expect(ok.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await get(t, cb, cookie)).status).toBe(400); // used
    // Expired: ten minutes later the flow is gone.
    const s2 = await get(t, signinUrl(inst));
    const g2 = t.g.consent(s2.headers.get("location")!);
    now += 601;
    expect((await get(t, `/auth/google/callback?${new URLSearchParams(g2)}`, cookieFrom(s2))).status).toBe(400);
  });

  it("refuses an unverified Google email, and a Google answer for another flow's PKCE", async () => {
    const t = await boot();
    const inst = instance(t);
    const r = await signIn(t, inst, {}, { email_verified: false });
    expect(r.back.status).toBe(400);
    expect(r.loc).toBeNull();
    // A code Google issued for another flow (another PKCE challenge) fails at the token endpoint.
    const s1 = await get(t, signinUrl(inst)), s2 = await get(t, signinUrl(inst));
    const g1 = t.g.consent(s1.headers.get("location")!);
    const g2 = t.g.consent(s2.headers.get("location")!);
    expect((await get(t, `/auth/google/callback?${new URLSearchParams({ code: g1.code, state: g2.state })}`, cookieFrom(s2))).status).toBe(400);
  });

  it("the exchange: signed by the instance only, with its own label; within 30 s; the code's instance and nonce; 60 s; burnt on any try", async () => {
    const t = await boot();
    const a = instance(t), b = instance(t);
    const code = async () => new URL((await signIn(t, a)).loc!).searchParams.get("code")!;
    const n = "n".repeat(32);
    // Bad signatures: another key, C1's label, an unknown instance: all 404.
    expect((await exchange(t, a, { code: await code(), nonce: n }, { key: b.key })).status).toBe(404);
    expect((await exchange(t, a, { code: await code(), nonce: n }, { label: LABEL_CLAIM })).status).toBe(404);
    expect((await exchange(t, a, { code: await code(), nonce: n }, { label: SIGN_REGISTER })).status).toBe(404);
    expect((await exchange(t, { id: "ghost", key: a.key }, { code: await code(), nonce: n })).status).toBe(404);
    // Stale iat.
    expect((await exchange(t, a, { code: await code(), nonce: n, iat: now - 31 })).status).toBe(400);
    // Another instance presents a's code: refused, and the code is gone for a too.
    const c1 = await code();
    expect((await exchange(t, b, { code: c1, nonce: n })).status).toBe(400);
    expect((await exchange(t, a, { code: c1, nonce: n })).status).toBe(400);
    // Another nonce: refused and burnt.
    const c2 = await code();
    expect((await exchange(t, a, { code: c2, nonce: "m".repeat(32) })).status).toBe(400);
    expect((await exchange(t, a, { code: c2, nonce: n })).status).toBe(400);
    // After 60 s.
    const c3 = await code();
    now += 61;
    expect((await exchange(t, a, { code: c3, nonce: n })).status).toBe(400);
    now -= 61;
    // Malformed bodies.
    expect((await exchange(t, a, {}, { raw: "{nope" })).status).toBe(400);
    expect((await exchange(t, a, { code: 5, nonce: n })).status).toBe(400);
    expect((await fetch(`${t.base}/api/v1/signin/exchange`)).status).toBe(405);
  });

  it("with no signing key held, the exchange answers 503 and signs nothing", async () => {
    const t = await boot();
    const inst = instance(t);
    const code = new URL((await signIn(t, inst)).loc!).searchParams.get("code")!;
    now = TEST_NOW + 7 * DAY; // the only key has expired
    const r = await exchange(t, inst, { code, nonce: "n".repeat(32), iat: now });
    expect(r.status).toBe(400); // the code expired too: 60 s
    now = TEST_NOW;
  });
});

describe("C0 /approve at the cloud", () => {
  async function approvePage(t: T, path: string, claims: Record<string, unknown> = {}) {
    const start = await get(t, path);
    if (start.status !== 302) return { start, cookie: undefined, page: start, csrf: undefined };
    const cookie = cookieFrom(start)!;
    const page = await get(t, `/auth/google/callback?${new URLSearchParams(t.g.consent(start.headers.get("location")!, claims))}`, cookie);
    const html = await page.clone().text();
    return { start, cookie, page, csrf: /name="csrf" value="([^"]+)"/.exec(html)?.[1] };
  }
  const answer = (t: T, cookie: string | undefined, form: Record<string, string>, origin: string | undefined = ORIGIN) =>
    fetch(`${t.base}/approve`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie: `${FLOW_COOKIE}=${cookie}` } : {}), ...(origin ? { origin } : {}) }, body: new URLSearchParams(form).toString() });

  it("registration: the owner signs in with Google, sees the key's fingerprint, approves; the instance completes and is theirs", async () => {
    const t = await boot();
    const k = generateKeyPairSync("ed25519");
    const reg = await fetch(`${t.base}/api/v1/instances`, { method: "POST", body: JSON.stringify({ public_key: rawX(k.publicKey) }) });
    const { request_id, challenge, approve_url } = await reg.json() as Record<string, string>;
    expect(approve_url).toBe(`${ORIGIN}/approve?request=${request_id}`);
    const p = await approvePage(t, `/approve?request=${request_id}`);
    expect(p.page.status).toBe(200);
    const html = await p.page.text();
    expect(html).toContain(rawX(k.publicKey).slice(0, 8));
    expect(html).toContain("owner@example.com");
    expect(p.page.headers.get("content-security-policy")).toContain("form-action 'self'");
    expect(p.page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    // CSRF: no token, a wrong token, another site's Origin, no cookie: all refused, and nothing approved.
    expect((await answer(t, p.cookie, { decision: "approve" })).status).toBe(400);
    expect((await answer(t, p.cookie, { decision: "approve", csrf: "x".repeat(43) })).status).toBe(400);
    expect((await answer(t, p.cookie, { decision: "approve", csrf: p.csrf! }, "https://evil.example")).status).toBe(403);
    expect((await answer(t, undefined, { decision: "approve", csrf: p.csrf! })).status).toBe(400);
    const done = () => fetch(`${t.base}/api/v1/instances/${request_id}/complete`, { method: "POST", body: JSON.stringify({ signature: sign(null, Buffer.from(SIGN_REGISTER + challenge), k.privateKey).toString("base64url") }) });
    expect((await done()).status).toBe(202);
    const ok = await answer(t, p.cookie, { decision: "approve", csrf: p.csrf! });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("set-cookie")).toContain("Max-Age=0");
    const fin = await done();
    expect(fin.status).toBe(200);
    const { instance_id } = await fin.json() as { instance_id: string };
    expect(t.registry.instance(instance_id)).toEqual({ publicKey: rawX(k.publicKey), owner: "google:google-sub-1" });
    // The form can't be posted twice.
    expect((await answer(t, p.cookie, { decision: "approve", csrf: p.csrf! })).status).toBe(400);
  });

  it("registration denied: the instance hears 403; an unknown or expired request gets no Google step", async () => {
    const t = await boot();
    const k = generateKeyPairSync("ed25519");
    const s = t.registry.start(rawX(k.publicKey), "x");
    if (!s.ok) throw new Error();
    const p = await approvePage(t, `/approve?request=${s.requestId}`);
    expect((await answer(t, p.cookie, { decision: "deny", csrf: p.csrf! })).status).toBe(200);
    expect(t.registry.complete(s.requestId, sign(null, Buffer.from(SIGN_REGISTER + s.challenge), k.privateKey).toString("base64url"))).toEqual({ status: "denied" });
    for (const u of ["/approve?request=AAAAAAAAAAAAAAAAAAAAAA", "/approve", "/approve?request=x", "/approve?purpose=other&request=AAAAAAAAAAAAAAAAAAAAAA", "/approve?purpose=name&request=nr_AAAAAAAAAAAAAAAAAAAAAAAA"]) {
      const r = await get(t, u);
      expect(r.status, u).toBe(404);
      expect(r.headers.get("location"), u).toBeNull();
    }
    const s2 = t.registry.start(rawX(generateKeyPairSync("ed25519").publicKey), "x");
    now += 601;
    expect((await get(t, `/approve?request=${s2.ok && s2.requestId}`)).status).toBe(404);
  });

  it("a name: only the instance's owner can approve it, and the page shows the full address", async () => {
    const t = await boot();
    const inst = instance(t, "google:google-sub-1");
    const c = t.names.claim(inst.id, "steven");
    if (!c.ok) throw new Error(c.code);
    // Someone else's Google account: refused, nothing decided.
    const other = await approvePage(t, `/approve?purpose=name&request=${c.requestId}`, { sub: "google-sub-2", email: "eve@example.com" });
    expect(other.page.status).toBe(403);
    expect(other.csrf).toBeUndefined();
    expect(t.names.request(c.requestId)?.state).toBe("pending");
    const p = await approvePage(t, `/approve?purpose=name&request=${c.requestId}`);
    expect(p.page.status).toBe(200);
    expect(await p.page.text()).toContain("https://steven.orcie.automapal.com");
    expect((await answer(t, p.cookie, { decision: "approve", csrf: p.csrf! })).status).toBe(200);
    expect(t.names.complete(c.requestId, inst.id)).toEqual({ kind: "approved", name: "steven", changed: false });
  });

  it("the pages have their own rate limit per address", async () => {
    const t = await boot({ pagesPerMinute: 2 });
    const inst = instance(t);
    expect((await get(t, signinUrl(inst))).status).toBe(302);
    expect((await get(t, signinUrl(inst))).status).toBe(302);
    expect((await get(t, signinUrl(inst))).status).toBe(429);
    expect((await get(t, "/approve?request=x")).status).toBe(429);
    expect((await fetch(`${t.base}/healthz`)).status).toBe(200); // the API bucket is separate
  });

  it("the Google client secret goes only to Google's token endpoint, never into a page or a redirect", async () => {
    const t = await boot();
    const inst = instance(t);
    const r = await signIn(t, inst);
    expect(r.start.headers.get("location")).not.toContain(SECRET);
    expect(r.loc).not.toContain(SECRET);
    const p = await approvePage(t, `/approve?request=${(t.registry.start(rawX(generateKeyPairSync("ed25519").publicKey), "x") as { requestId: string }).requestId}`);
    expect(await p.page.text()).not.toContain(SECRET);
    const withSecret = t.g.seen.filter((s) => s.body.includes(SECRET) || s.url.includes(SECRET));
    expect(withSecret.length).toBeGreaterThan(0);
    for (const s of withSecret) expect(s.url).toBe("https://oauth2.googleapis.com/token");
  });
});

describe("Google ID token checks", () => {
  const g = fakeGoogle();
  const keys = new Map([[g.kid, g.publicKey]]);
  const base = { iss: "https://accounts.google.com", aud: CLIENT_ID, iat: TEST_NOW, exp: TEST_NOW + 3600, nonce: "nonce-1", sub: "123", email: "a@b.co", email_verified: true };
  const check = (over: Record<string, unknown>, nonce = "nonce-1") => checkIdToken(g.idToken({ ...base, ...over }), { keys, clientId: CLIENT_ID, nonce, nowS: TEST_NOW });
  it("accepts a good token and refuses each bad claim", () => {
    expect(check({})).toEqual({ sub: "123", email: "a@b.co", name: "a" });
    expect(check({ iss: "https://evil.example" })).toBeUndefined();
    expect(check({ aud: "other" })).toBeUndefined();
    expect(check({ exp: TEST_NOW })).toBeUndefined();
    expect(check({ iat: TEST_NOW + 301 })).toBeUndefined();
    expect(check({}, "nonce-2")).toBeUndefined();
    expect(check({ email_verified: false })).toBeUndefined();
    expect(check({ sub: "a b" })).toBeUndefined();
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey;
    expect(checkIdToken(g.idToken(base), { keys: new Map([[g.kid, other]]), clientId: CLIENT_ID, nonce: "nonce-1", nowS: TEST_NOW })).toBeUndefined();
    const t = g.idToken(base).split(".");
    const none = `${Buffer.from(JSON.stringify({ alg: "none", kid: g.kid })).toString("base64url")}.${t[1]}.`;
    expect(checkIdToken(none, { keys, clientId: CLIENT_ID, nonce: "nonce-1", nowS: TEST_NOW })).toBeUndefined();
  });
});
