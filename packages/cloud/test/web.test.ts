// C0's browser side at the cloud: /signin, /approve, Google's callback and the code exchange, over HTTP, with a stand-in for
// Google behind the real Google client (google.ts) and the instance's own checks (cloud-signin.ts) on what comes out.
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyAssertion, verifyKeyList } from "./public.js";
import { checkIdToken, createGoogleClient } from "../src/google.js";
import { Names, SIGN_CLAIM, SIGN_DELETE } from "../src/names.js";
import { Registry, SIGN_D84_REGISTER, SIGN_REGISTER } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { FLOW_COOKIE, instanceSub, LINK_WRONG_GLOBAL, SIGN_EXCHANGE } from "../src/web.js";
import { makeFakeGoogle } from "./fake-google.js";
import { macKey, makeCloud, rawX, TEST_NOW } from "./helpers.js";

const DAY = 86_400;
const ORIGIN = "https://orcie.automapal.com";
const CLIENT_ID = "client-123.apps.googleusercontent.com";
const SECRET = "google-secret-never-shown";
let now = TEST_NOW;
const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0)) f(); now = TEST_NOW; });

const fakeGoogle = () => makeFakeGoogle({ clientId: CLIENT_ID, secret: SECRET, nowS: () => now });

async function boot(o: { pagesPerMinute?: number; noKeys?: boolean; log?: (l: string) => void } = {}) {
  const c = makeCloud();
  const g = fakeGoogle();
  const registry = new Registry({ dbPath: join(c.dir, "cloud.db"), nowMs: () => now * 1000 });
  const names = new Names({ dbPath: join(c.dir, "cloud.db"), registry, origin: ORIGIN, nowMs: () => now * 1000 });
  const subSecret = randomBytes(32);
  const google = createGoogleClient({ clientId: CLIENT_ID, clientSecret: () => SECRET, doFetch: g.doFetch, nowMs: () => now * 1000 });
  const { server, webSizes } = createCloudServer({ store: c.store, registry, names, google, subSecret, publicOrigin: ORIGIN, nowMs: () => now * 1000, ...(o.pagesPerMinute ? { pagesPerMinute: o.pagesPerMinute } : {}), ...(o.log ? { log: o.log } : {}) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => { server.close(); names.close(); registry.close(); c.store.close(); });
  // The signing keys, as the Mac's daily run uploads them.
  const k = macKey(c.wrappingPub, "k1", TEST_NOW + 6 * DAY);
  const list = c.root.signList({ version: TEST_NOW * 100, iat: TEST_NOW, keys: [{ kid: "k1", x: k.x, exp: k.exp }] });
  if (!o.noKeys) expect(c.store.importRun({ wrapping_key_id: c.wrap.id, keys: [k], lists: [list] })).toMatchObject({ ok: true });
  const keyList = verifyKeyList(list, c.root.publicKey, TEST_NOW);
  if (!keyList.ok) throw new Error(keyList.reason);
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, webSizes: () => webSizes()!, c, g, registry, names, subSecret, keys: keyList.value.keys };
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

/** The instance claims a name the way it does over HTTP (signed body), returning the request id. */
function claim(t: T, inst: { id: string; key: KeyObject }, name: string): string {
  const raw = Buffer.from(JSON.stringify({ instance_id: inst.id, name, nonce: randomBytes(16).toString("base64url"), iat: now }));
  const r = t.names.claim(raw, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), inst.key).toString("base64url"));
  expect(r.status).toBe(200);
  return r.body["request_id"] as string;
}
function poll(t: T, inst: { id: string; key: KeyObject }, requestId: string) {
  const raw = Buffer.from(JSON.stringify({ instance_id: inst.id, request_id: requestId, nonce: randomBytes(16).toString("base64url"), iat: now }));
  return t.names.complete(requestId, raw, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), inst.key).toString("base64url"));
}

/** D99: the instance's first claim is approved at once (no /approve). Returns the name, checked active. */
function firstName(t: T, inst: { id: string; key: KeyObject }, name: string): string {
  const rid = claim(t, inst, name);
  expect(poll(t, inst, rid)).toEqual({ status: 200, body: { name, name_changed: false } });
  return name;
}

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
  it("/signin -> Google -> the instance's callback with a code; the exchange returns an assertion the instance accepts, once, and Google's token (D94)", async () => {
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
    const { assertion, id_token } = await r.json() as { assertion: string; id_token?: string };
    // D94: Google was asked with the instance's own nonce, and Google's token comes back unchanged next to the assertion.
    expect(new URL(start.headers.get("location")!).searchParams.get("nonce")).toBe("n".repeat(32));
    expect(JSON.parse(Buffer.from(id_token!.split(".")[1]!, "base64url").toString())).toMatchObject({ sub: "google-sub-1", nonce: "n".repeat(32) });
    const used = new Set<string>();
    const v = verifyAssertion(assertion, { keys: t.keys, instanceId: inst.id, purpose: "signin", nonce: "n".repeat(32), nowS: now, useJti: (j) => !used.has(j) && !!used.add(j) });
    expect(v.ok && v.value).toMatchObject({ email: "owner@example.com", emailVerified: true, name: "Owner", sub: instanceSub(t.subSecret, "google-sub-1", inst.id) });
    expect(v.ok && v.value.sub).not.toBe("google-sub-1");
    // Single use, and purpose-bound: the same assertion can't be a link.
    expect(verifyAssertion(assertion, { keys: t.keys, instanceId: inst.id, purpose: "link", nonce: "n".repeat(32), nowS: now, useJti: () => true })).toEqual({ ok: false, reason: "purpose" });
    const again = await exchange(t, inst, { code, nonce: "n".repeat(32) });
    expect([again.status, (await again.json()).error]).toEqual([400, "invalid_code"]);
  });

  it("a code works only for the instance key that asked; a used code answers exactly like an unknown one", async () => {
    const t = await boot();
    const a = instance(t), b = instance(t);
    const { loc } = await signIn(t, a);
    const code = new URL(loc!).searchParams.get("code")!;
    // Another registered instance can't spend it, and trying burns it.
    const other = await exchange(t, b, { code, nonce: "n".repeat(32) });
    const unknown = await exchange(t, a, { code: "x".repeat(43), nonce: "n".repeat(32) });
    const reused = await exchange(t, a, { code, nonce: "n".repeat(32) });
    const shape = async (r: Response): Promise<[number, string]> => [r.status, await r.text()];
    expect(await shape(other)).toEqual([400, JSON.stringify({ error: "invalid_code" })]);
    expect(await shape(reused)).toEqual(await shape(unknown));
  });

  it("flows are capped per client address: a flood from one address drops its own oldest, never another address's", async () => {
    const t = await boot({ pagesPerMinute: 100 });
    const inst = instance(t);
    const from = (ip: string) => fetch(`${t.base}${signinUrl(inst)}`, { redirect: "manual", headers: { "orcie-client-ip": ip } });
    const other = await from("198.51.100.7");
    const flood: Response[] = [];
    for (let i = 0; i < 21; i++) flood.push(await from("203.0.113.9"));
    expect(t.webSizes().flows).toBe(21); // 20 from the flooding address, 1 from the other
    const finish = async (start: Response) => {
      const g = t.g.consent(start.headers.get("location")!, {});
      return get(t, `/auth/google/callback?${new URLSearchParams(g)}`, cookieFrom(start)!);
    };
    expect((await finish(other)).status).toBe(302); // the other address's flow survived
    expect((await finish(flood[0]!)).status).toBe(400); // the flooder's oldest went
    expect((await finish(flood[20]!)).status).toBe(302);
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
      signinUrl(inst, { redirect_uri: "https://alpha.user.orcie.automapal.com/api/auth/cloud/callback" }), // not its name (yet)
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
    firstName(t, inst, "alpha"); // D99: approved at once
    expect((await get(t, signinUrl(inst, { redirect_uri: "https://alpha.user.orcie.automapal.com/api/auth/cloud/callback" }))).status).toBe(302);
    expect((await get(t, signinUrl(inst, { redirect_uri: "https://alpha.user.orcie.automapal.com:444/api/auth/cloud/callback" }))).status).toBe(400);
    // A revoked instance can't start a sign-in.
    t.registry.revoke(inst.id);
    expect((await get(t, signinUrl(inst))).status).toBe(400);
  });

  it("#184: /signin accepts the instance's own home-network name over https on its port, and nothing near it", async () => {
    const t = await boot();
    const inst = instance(t), other = instance(t, "google:google-sub-2");
    const lan = (host: string) => signinUrl(inst, { redirect_uri: `${host}/api/auth/cloud/callback` });
    // No name yet: no home-network address either.
    expect((await get(t, lan("https://alpha.lan.orcie.automapal.com:7822"))).status).toBe(400);
    firstName(t, inst, "alpha");
    firstName(t, other, "beta");
    for (const ok of ["https://alpha.lan.orcie.automapal.com:7822", "https://alpha.lan.orcie.automapal.com"]) {
      const r = await get(t, lan(ok));
      expect(r.status, ok).toBe(302);
    }
    const bad = [
      "https://beta.lan.orcie.automapal.com:7822", // another instance's name
      "http://alpha.lan.orcie.automapal.com:7822", // not https
      "https://alpha.lan.user.orcie.automapal.com:7822", // not the home-network domain
      "https://alpha.lan.orcie.automapal.com.evil.example:7822",
      "https://x.alpha.lan.orcie.automapal.com:7822",
      "https://alpha.lan.orcie.automapal.com:07822", // not the parser's own form
      "https://alpha.lan.orcie.automapal.com:443", // the default port written out
      "https://ALPHA.lan.orcie.automapal.com:7822",
      "https://user@alpha.lan.orcie.automapal.com:7822",
    ];
    for (const b of bad) {
      const r = await get(t, lan(b));
      expect(r.status, b).toBe(400);
      expect(r.headers.get("location"), b).toBeNull();
    }
    expect((await get(t, signinUrl(inst, { redirect_uri: "https://alpha.lan.orcie.automapal.com:7822/api/auth/cloud/callback?x=1" }))).status).toBe(400);
    expect((await get(t, signinUrl(inst, { redirect_uri: "https://alpha.lan.orcie.automapal.com:7822/api/auth/google/callback" }))).status).toBe(400);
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
    expect((await exchange(t, a, { code: await code(), nonce: n }, { label: SIGN_CLAIM })).status).toBe(404);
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
    const t = await boot({ noKeys: true });
    const inst = instance(t);
    const code = new URL((await signIn(t, inst)).loc!).searchParams.get("code")!;
    const r = await exchange(t, inst, { code, nonce: "n".repeat(32) });
    expect([r.status, (await r.json()).error]).toEqual([503, "no_signing_key"]);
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

  it("registration with a name: the approve page shows the full address, escaped (D84 fix 2, condition 1)", async () => {
    const t = await boot();
    const s = t.registry.start(rawX(generateKeyPairSync("ed25519").publicKey), "x", "alice");
    if (!s.ok) throw new Error();
    const html = await (await approvePage(t, `/approve?request=${s.requestId}`)).page.text();
    expect(html).toContain("with the address <b>https://alice.");
    const plain = t.registry.start(rawX(generateKeyPairSync("ed25519").publicKey), "x");
    if (!plain.ok) throw new Error();
    expect(await (await approvePage(t, `/approve?request=${plain.requestId}`)).page.text()).not.toContain("with the address");
  });

  it("D84/D94 signed register: the code and own approve link; Google gets the instance's nonce; registered right after Google, no approve page; the id_token once", async () => {
    const t = await boot();
    const k = generateKeyPairSync("ed25519");
    const pk = rawX(k.publicKey), n = randomBytes(32).toString("base64url");
    const sig = sign(null, Buffer.from(`${SIGN_D84_REGISTER}${pk}\n${"alice"}\n${n}\n${now}`), k.privateKey).toString("base64url");
    const reg = await fetch(`${t.base}/api/v1/instances`, { method: "POST", body: JSON.stringify({ public_key: pk, name: "alice", nonce: n, iat: now, sig }) });
    expect(reg.status).toBe(200);
    const r = await reg.json() as Record<string, string | number>;
    expect(r.user_code).toMatch(/^[BCDFGHJKMNPQRSTVWXZ]{4}-[BCDFGHJKMNPQRSTVWXZ]{4}$/);
    // D143: the printed address is /device (the same page and counters as /link).
    expect(r.link_url).toMatch(new RegExp(`^${ORIGIN}/device\\?f=[A-Za-z0-9_-]{43}$`));
    expect(r).toMatchObject({ expires_in: 600, interval: 5 });
    const approve = new URL(String(r.approve_url));
    expect(approve.origin + approve.pathname).toBe(`${ORIGIN}/approve`);
    const tok = approve.searchParams.get("t")!;
    expect(tok).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(String(r.approve_url)).not.toContain(String(r.request_id));
    // The request id alone opens nothing new beyond what it did; the token opens the page, and Google is asked with the instance's nonce.
    const start = await get(t, `/approve?t=${tok}`);
    expect(start.status).toBe(302);
    expect(new URL(start.headers.get("location")!).searchParams.get("nonce")).toBe(n);
    const done = (key: KeyObject = k.privateKey) => fetch(`${t.base}/api/v1/instances/${r.request_id}/complete`, { method: "POST", body: JSON.stringify({ signature: sign(null, Buffer.from(SIGN_REGISTER + r.challenge), key).toString("base64url") }) });
    expect((await done()).status).toBe(202); // nothing before Google
    // D94: Google's return registers it at once: no approve page, no form, nothing more to press.
    const page = await get(t, `/auth/google/callback?${new URLSearchParams(t.g.consent(start.headers.get("location")!))}`, cookieFrom(start));
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Your Orcie is connected");
    expect(html).not.toMatch(/<form|name="decision"/);
    // The flow is spent: the old approve post finds nothing.
    const late = await fetch(`${t.base}/approve`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie: `${FLOW_COOKIE}=${cookieFrom(start)}`, origin: ORIGIN }, body: new URLSearchParams({ decision: "approve", csrf: "x".repeat(43) }).toString() });
    expect(late.status).toBe(400);
    expect((await done(generateKeyPairSync("ed25519").privateKey)).status).toBe(404);
    const fin = await done();
    expect(fin.status).toBe(200);
    const body = await fin.json() as { instance_id: string; name: string; id_token: string };
    expect(body.name).toBe("alice");
    const claims = JSON.parse(Buffer.from(body.id_token.split(".")[1]!, "base64url").toString()) as { nonce: string; sub: string };
    expect(claims).toMatchObject({ nonce: n, sub: "google-sub-1" });
    expect(t.registry.instance(body.instance_id)?.publicKey).toBe(pk);
    expect((await done()).status).toBe(404);
  });

  it("D84 signed register over HTTP: a bad signature or a stale iat is refused, and makes no request", async () => {
    const t = await boot();
    const k = generateKeyPairSync("ed25519");
    const pk = rawX(k.publicKey), n = randomBytes(32).toString("base64url");
    const sig = sign(null, Buffer.from(`${SIGN_D84_REGISTER}${pk}\nalice\n${n}\n${now}`), k.privateKey).toString("base64url");
    const post = (b: Record<string, unknown>) => fetch(`${t.base}/api/v1/instances`, { method: "POST", body: JSON.stringify(b) });
    const bad = await post({ public_key: pk, name: "mallory", nonce: n, iat: now, sig });
    expect(bad.status).toBe(400);
    expect(await bad.text()).not.toContain("request_id");
    const stale = sign(null, Buffer.from(`${SIGN_D84_REGISTER}${pk}\nalice\n${n}\n${now - 601}`), k.privateKey).toString("base64url");
    expect((await post({ public_key: pk, name: "alice", nonce: n, iat: now - 601, sig: stale })).status).toBe(400);
    expect((await get(t, `/approve?t=${"A".repeat(43)}`)).status).toBe(404);
  });

  /** An instance's signed D84 register over HTTP; its key, nonce and the cloud's answer. */
  async function d84(t: T, name = "alice", k = generateKeyPairSync("ed25519")) {
    const pk = rawX(k.publicKey), n = randomBytes(32).toString("base64url");
    const sig = sign(null, Buffer.from(`${SIGN_D84_REGISTER}${pk}\n${name}\n${n}\n${now}`), k.privateKey).toString("base64url");
    const r = await fetch(`${t.base}/api/v1/instances`, { method: "POST", body: JSON.stringify({ public_key: pk, name, nonce: n, iat: now, sig }) });
    expect(r.status).toBe(200);
    const a = await r.json() as { request_id: string; challenge: string; user_code: string; approve_url: string; link_url: string };
    const done = () => fetch(`${t.base}/api/v1/instances/${a.request_id}/complete`, { method: "POST", body: JSON.stringify({ signature: sign(null, Buffer.from(SIGN_REGISTER + a.challenge), k.privateKey).toString("base64url") }) });
    return { k, pk, n, ...a, done };
  }
  /** Opens the sign-in's own link (/link?f=…) as the owner's browser does and types the code with the flow cookie it gets. */
  async function enterWithFlow(t: T, linkUrl: string, code: string, ip = "203.0.113.9") {
    const open = await fetch(`${t.base}${new URL(linkUrl).pathname}${new URL(linkUrl).search}`, { redirect: "manual", headers: { "orcie-client-ip": ip } });
    expect(open.status).toBe(302);
    const at = new URL(linkUrl).pathname;
    expect(open.headers.get("location")).toBe(at); // the address it was opened at, /device for D143's printed link
    expect(open.headers.get("referrer-policy")).toBe("no-referrer");
    const flow = /__Host-orcie-link-flow=([^;]+)/.exec(open.headers.get("set-cookie")!)![1]!;
    const form = await fetch(`${t.base}${at}`, { redirect: "manual", headers: { cookie: `__Host-orcie-link-flow=${flow}`, "orcie-client-ip": ip } });
    const html = await form.text();
    expect(html).toContain(`action="${at}"`);
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
    const c = /__Host-orcie-link=([^;]+)/.exec(form.headers.get("set-cookie")!)![1]!;
    return fetch(`${t.base}${at}`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie: `__Host-orcie-link=${c}; __Host-orcie-link-flow=${flow}`, origin: ORIGIN, "orcie-client-ip": ip }, body: new URLSearchParams({ csrf, code }).toString() });
  }
  /** Types a code at /link from an address: the form (its cookie and CSRF), then the post. */
  async function enter(t: T, code: string, ip = "198.51.100.7") {
    const form = await get(t, "/link", undefined, { "orcie-client-ip": ip });
    expect(form.status).toBe(200);
    const csrf = /name="csrf" value="([^"]+)"/.exec(await form.text())![1]!;
    const c = /__Host-orcie-link=([^;]+)/.exec(form.headers.get("set-cookie")!)![1]!;
    return fetch(`${t.base}/link`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie: `__Host-orcie-link=${c}`, origin: ORIGIN, "orcie-client-ip": ip }, body: new URLSearchParams({ csrf, code }).toString() });
  }

  it("D84 /link: the terminal's code leads to Google with the instance's nonce and the 'orcie setup' page; the code works once", async () => {
    const t = await boot();
    const a = await d84(t);
    const r = await enter(t, a.user_code.toLowerCase());
    expect(r.status).toBe(302);
    const to = new URL(r.headers.get("location")!);
    expect(to.searchParams.get("nonce")).toBe(a.n);
    const html = await (await get(t, `/auth/google/callback?${new URLSearchParams(t.g.consent(to.href))}`, cookieFrom(r))).text();
    expect(html).toContain("Only continue if you just ran <code>orcie setup</code> yourself.");
    expect(html).toContain(a.pk.slice(0, 8));
    // #201: the account that will own this Orcie, on its own line before the buttons.
    expect(html).toContain("This Orcie will be owned by <b>owner@example.com</b>.");
    expect(html.indexOf("This Orcie will be owned by")).toBeLessThan(html.indexOf('value="deny"'));
    expect(html.indexOf('value="deny"')).toBeLessThan(html.indexOf('value="approve"'));
    expect((await enter(t, a.user_code)).status).toBe(400);
  });

  it("D84 /link: the form needs its own cookie and CSRF value and a same-origin post", async () => {
    const t = await boot();
    const a = await d84(t);
    const post = (h: Record<string, string>, b: Record<string, string>) => fetch(`${t.base}/link`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", ...h }, body: new URLSearchParams(b).toString() });
    expect((await post({ origin: ORIGIN }, { csrf: "x".repeat(43), code: a.user_code })).status).toBe(400);
    expect((await post({ origin: ORIGIN, cookie: "__Host-orcie-link=" + "y".repeat(43) }, { csrf: "x".repeat(43), code: a.user_code })).status).toBe(400);
    expect((await post({ origin: "https://evil.example", cookie: "__Host-orcie-link=" + "x".repeat(43) }, { csrf: "x".repeat(43), code: a.user_code })).status).toBe(403);
    // Nothing above used the code up.
    expect((await enter(t, a.user_code)).status).toBe(302);
  });

  it("D84 /link: after 5 wrong codes from one address the 6th is refused even if right; another address still works", async () => {
    const t = await boot();
    const a = await d84(t);
    for (let n = 0; n < 5; n++) expect((await enter(t, "BBBB-BBBB")).status).toBe(400);
    expect((await enter(t, a.user_code)).status).toBe(429);
    expect((await enter(t, a.user_code, "198.51.100.8")).status).toBe(302);
    now += 601;
    const b = await d84(t, "bob");
    expect((await enter(t, b.user_code)).status).toBe(302);
  });

  it(`D84 /link: after ${LINK_WRONG_GLOBAL} wrong codes in an hour every code is refused, with minutes to wait and one log line; the web link still works`, async () => {
    const lines: string[] = [];
    now = Math.floor(TEST_NOW / 3600) * 3600 + 600; // ten minutes into a clock hour
    const t = await boot({ log: (l) => lines.push(l) });
    const a = await d84(t);
    for (let n = 0; n < LINK_WRONG_GLOBAL; n++) await enter(t, "BBBB-BBBB", `2001:db8::${n.toString(16)}`);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`after ${LINK_WRONG_GLOBAL} wrong codes`);
    const r = await enter(t, a.user_code, "192.0.2.1");
    expect(r.status).toBe(429);
    expect(await r.text()).toContain("Too many attempts right now, try again in 50 minutes.");
    expect((await get(t, `/approve?t=${new URL(a.approve_url).searchParams.get("t")}`)).status).toBe(302);
    expect(lines).toHaveLength(1);
    now += 50 * 60;
    const b = await d84(t, "bob");
    expect((await enter(t, b.user_code, "192.0.2.1")).status).toBe(302);
  });

  it("D86 /link: a flood of wrong codes from many addresses locks everyone else out, but the right code with its own flow link works at once", async () => {
    const lines: string[] = [];
    now = Math.floor(TEST_NOW / 3600) * 3600 + 600;
    const t = await boot({ log: (l) => lines.push(l) });
    const a = await d84(t), b = await d84(t, "bob");
    for (let n = 0; n < LINK_WRONG_GLOBAL; n++) await enter(t, "BBBB-BBBB", `2001:db8::${n.toString(16)}`);
    expect((await enter(t, b.user_code, "192.0.2.1")).status).toBe(429); // no flow token: today's limits
    const r = await enterWithFlow(t, a.link_url, a.user_code);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toContain("accounts.google");
    expect(lines).toHaveLength(1);
  });

  it("D86 /link: five wrong codes with a flow link end that link: a right code with it is then treated like any other entry (here refused by the global lockout)", async () => {
    now = Math.floor(TEST_NOW / 3600) * 3600 + 600;
    const t = await boot();
    const a = await d84(t);
    for (let n = 0; n < 5; n++) expect((await enterWithFlow(t, a.link_url, "BBBB-BBBB", `203.0.113.${n}`)).status).toBe(400);
    for (let n = 0; n < LINK_WRONG_GLOBAL; n++) await enter(t, "BBBB-BBBB", `2001:db8::${n.toString(16)}`);
    expect((await enterWithFlow(t, a.link_url, a.user_code, "203.0.113.50")).status).toBe(429);
  });

  it("D86 /link: with sign-in A's flow cookie, sign-in B's right code still works (the wrong code is counted against A, then tried normally)", async () => {
    const t = await boot();
    const a = await d84(t), b = await d84(t, "bob");
    expect((await enterWithFlow(t, a.link_url, b.user_code)).status).toBe(302);
  });

  it("D86 /link: a guessed or malformed flow token gets the same refusal as a wrong code and today's limits", async () => {
    const t = await boot();
    const a = await d84(t);
    const bad = `${ORIGIN}/link?f=${randomBytes(32).toString("base64url")}`;
    const r = await enterWithFlow(t, bad, "BBBB-BBBB");
    expect(r.status).toBe(400);
    expect(await r.text()).toContain("That code didn't work");
    const r2 = await fetch(`${t.base}/link?f=short`, { redirect: "manual" });
    expect(r2.status).toBe(302);
    expect(r2.headers.get("set-cookie")).toBeNull();
    expect(a.link_url).toContain("?f=");
  });

  it("D84: the request id alone opens nothing; the approve link works once", async () => {
    const t = await boot();
    const a = await d84(t);
    expect((await get(t, `/approve?request=${a.request_id}`)).status).toBe(404);
    const t1 = new URL(a.approve_url).search;
    expect((await get(t, `/approve${t1}`)).status).toBe(302);
    expect((await get(t, `/approve${t1}`)).status).toBe(404);
  });

  it("D84 complete over HTTP: slow_down, then expired_token", async () => {
    const t = await boot();
    const a = await d84(t);
    expect((await a.done()).status).toBe(202);
    const fast = await a.done();
    expect(fast.status).toBe(429);
    expect(await fast.json()).toEqual({ error: "slow_down" });
    now += 601;
    const gone = await a.done();
    expect(gone.status).toBe(410);
    expect(await gone.json()).toEqual({ error: "expired_token" });
  });

  it("D84: a name another Orcie holds is refused at approve; the instance hears 409 name_taken", async () => {
    const t = await boot();
    const other = instance(t);
    firstName(t, other, "alice"); // D99: approved at once
    const a = await d84(t, "alice");
    const p = await approvePage(t, new URL(a.approve_url).pathname + new URL(a.approve_url).search);
    expect(p.page.status).toBe(409); // D94: checked on Google's return, which now registers
    expect(await p.page.text()).toContain("Another Orcie has this address now");
    const c = await a.done();
    expect(c.status).toBe(409);
    expect(await c.json()).toEqual({ error: "name_taken" });
    expect(t.registry.instance(other.id)).toBeDefined();
  });

  // #301 (D99): an unlink's hold is the Google account's too. Author: automapal-orcie-fe-2.
  it("D99: after an unlink, the same key registering with its name under another Google account is refused; the same account gets it (mutation: drop owner from freeFor)", async () => {
    const t = await boot();
    const k = generateKeyPairSync("ed25519");
    const s = t.registry.start(rawX(k.publicKey), "test");
    const a = s.ok ? t.registry.approve(s.requestId, "google:google-sub-1") : undefined;
    if (!a?.ok) throw new Error("approve");
    firstName(t, { id: a.instanceId, key: k.privateKey }, "alice");
    const raw = Buffer.from(JSON.stringify({ instance_id: a.instanceId, nonce: randomBytes(16).toString("base64url"), iat: now }));
    expect(t.names.deleteInstance(raw, sign(null, Buffer.concat([Buffer.from(SIGN_DELETE), raw]), k.privateKey).toString("base64url")).status).toBe(200);
    // Another account: the name is held for the one that unlinked it.
    const other = await d84(t, "alice", k);
    const p = await approvePage(t, new URL(other.approve_url).pathname + new URL(other.approve_url).search, { sub: "google-sub-2", email: "eve@example.com" });
    expect(p.page.status).toBe(409);
    expect(await p.page.text()).toContain("Another Orcie has this address now");
    expect(((await (await other.done()).json()) as { error: string }).error).toBe("name_taken");
    // The account that unlinked it: not refused.
    const same = await d84(t, "alice", k);
    const q = await approvePage(t, new URL(same.approve_url).pathname + new URL(same.approve_url).search);
    expect(q.page.status).not.toBe(409);
  });

  it("registration denied: the instance hears 403; an unknown or expired request gets no Google step", async () => {
    const t = await boot();
    const k = generateKeyPairSync("ed25519");
    const s = t.registry.start(rawX(k.publicKey), "x");
    if (!s.ok) throw new Error();
    const p = await approvePage(t, `/approve?request=${s.requestId}`);
    expect((await answer(t, p.cookie, { decision: "deny", csrf: p.csrf! })).status).toBe(200);
    expect(t.registry.complete(s.requestId, sign(null, Buffer.from(SIGN_REGISTER + s.challenge), k.privateKey).toString("base64url"))).toEqual({ status: "denied" });
    for (const u of ["/approve?request=AAAAAAAAAAAAAAAAAAAAAA", "/approve", "/approve?request=x", "/approve?purpose=other&request=AAAAAAAAAAAAAAAAAAAAAA", "/approve?purpose=name&request=AAAAAAAAAAAAAAAAAAAAAA"]) {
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
    firstName(t, inst, "first1"); // D99: a first name needs no /approve, so the claim below is a rename, pending
    const rid = claim(t, inst, "alpha");
    // Someone else's Google account: refused, nothing decided.
    const other = await approvePage(t, `/approve?purpose=name&request=${rid}`, { sub: "google-sub-2", email: "eve@example.com" });
    expect(other.page.status).toBe(403);
    expect(other.csrf).toBeUndefined();
    expect(t.names.pending(rid)).toBeDefined();
    const p = await approvePage(t, `/approve?purpose=name&request=${rid}`);
    expect(p.page.status).toBe(200);
    expect(await p.page.text()).toContain("https://alpha.user.orcie.automapal.com");
    expect((await answer(t, p.cookie, { decision: "approve", csrf: p.csrf! })).status).toBe(200);
    expect(poll(t, inst, rid)).toEqual({ status: 200, body: { name: "alpha", name_changed: true } }); // replaced first1
    // Denying a second claim: the instance hears 403.
    const rid2 = claim(t, inst, "stevie");
    const p2 = await approvePage(t, `/approve?request=${rid2}&purpose=name`);
    expect((await answer(t, p2.cookie, { decision: "deny", csrf: p2.csrf! })).status).toBe(200);
    expect(poll(t, inst, rid2).status).toBe(403);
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

// QA on c0-cloud, option (b): a sign-in that returns to a public name stops after Google on a page that names the address and
// the account, every time; only a same-origin form post with the flow's CSRF token issues the code. Loopback goes straight on.
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

describe("C0 public-name sign-in: the confirmation page", () => {
  const PUBLIC = "https://alpha.user.orcie.automapal.com/api/auth/cloud/callback";
  async function named(t: T) {
    const inst = instance(t);
    firstName(t, inst, "alpha"); // D99: approved at once
    return inst;
  }
  async function confirmPage(t: T, inst: { id: string }) {
    const s = await signIn(t, inst, { redirect_uri: PUBLIC });
    const html = await s.back.clone().text();
    return { ...s, html, csrf: /name="csrf" value="([^"]+)"/.exec(html)?.[1] };
  }
  const confirm = (t: T, cookie: string | undefined, form: Record<string, string>, origin: string | undefined = ORIGIN) =>
    fetch(`${t.base}/signin/confirm`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie: `${FLOW_COOKIE}=${cookie}` } : {}), ...(origin ? { origin } : {}) }, body: new URLSearchParams(form).toString() });

  it("the callback answers 200 with the page, no Location and no code; the page names the address and account, Cancel first, unframeable", async () => {
    const t = await boot();
    const inst = await named(t);
    const p = await confirmPage(t, inst);
    expect(p.back.status).toBe(200);
    expect(p.back.headers.get("location")).toBeNull();
    expect(t.webSizes().codes).toBe(0);
    expect(p.html).toContain("https://alpha.user.orcie.automapal.com");
    expect(p.html).toContain("owner@example.com");
    expect(p.html).toContain("It will see your email and name.");
    expect(p.html.indexOf('value="cancel"')).toBeLessThan(p.html.indexOf('value="continue"'));
    expect(p.html).toMatch(/action="\/signin\/confirm"/);
    // Exactly the pages' CSP, with form-action widened to the one origin the post redirects to (browsers apply form-action to
    // that redirect; with 'self' alone the person is stuck on Sign in: QA on db6d365).
    expect(p.back.headers.get("content-security-policy")).toBe(`${PAGE_CSP.replace("form-action 'self'", "form-action 'self' https://alpha.user.orcie.automapal.com")}`);
    expect(p.back.headers.get("x-frame-options")).toBe("DENY");
    // A form page: same-origin, so the browser's post carries this Origin (no-referrer makes it `Origin: null`, refused).
    expect(p.back.headers.get("referrer-policy")).toBe("same-origin");
    expect(p.back.headers.get("cache-control")).toBe("no-store");
  });

  it("no code without a same-origin post carrying the flow's CSRF token", async () => {
    const t = await boot();
    const inst = await named(t);
    const p = await confirmPage(t, inst);
    expect((await get(t, "/signin/confirm", p.cookie)).status).toBe(405); // a link can't confirm
    expect((await confirm(t, p.cookie, { decision: "continue" })).status).toBe(400);
    expect((await confirm(t, p.cookie, { decision: "continue", csrf: "x".repeat(43) })).status).toBe(400);
    expect((await confirm(t, p.cookie, { decision: "continue", csrf: p.csrf! }, "https://evil.example")).status).toBe(403);
    expect((await confirm(t, undefined, { decision: "continue", csrf: p.csrf! })).status).toBe(400);
    expect((await confirm(t, p.cookie, { decision: "maybe", csrf: p.csrf! })).status).toBe(400);
    expect(t.webSizes().codes).toBe(0);
  });

  it("a good post sends the code to exactly the stored address; it exchanges once, and a second post finds nothing", async () => {
    const t = await boot();
    const inst = await named(t);
    const p = await confirmPage(t, inst);
    // A redirect_uri in the form is ignored: the code goes only to the address stored with the flow.
    const ok = await confirm(t, p.cookie, { decision: "continue", csrf: p.csrf!, redirect_uri: "https://evil.example/api/auth/cloud/callback" });
    expect(ok.status).toBe(302);
    expect(ok.headers.get("set-cookie")).toContain("Max-Age=0");
    const cb = new URL(ok.headers.get("location")!);
    expect(cb.origin + cb.pathname).toBe(PUBLIC);
    expect(cb.searchParams.get("state")).toBe("s".repeat(32));
    expect(ok.headers.get("referrer-policy")).toBe("no-referrer"); // nothing of the cloud's addresses goes to the instance
    const code = cb.searchParams.get("code")!;
    expect((await exchange(t, inst, { code, nonce: "n".repeat(32) })).status).toBe(200);
    expect((await exchange(t, inst, { code, nonce: "n".repeat(32) })).status).toBe(400);
    const again = await confirm(t, p.cookie, { decision: "continue", csrf: p.csrf! });
    expect(again.status).toBe(400);
    expect(again.headers.get("location")).toBeNull();
  });

  it("Cancel issues no code and ends the flow", async () => {
    const t = await boot();
    const inst = await named(t);
    const p = await confirmPage(t, inst);
    const c = await confirm(t, p.cookie, { decision: "cancel", csrf: p.csrf! });
    expect(c.status).toBe(200);
    expect(c.headers.get("location")).toBeNull();
    expect(t.webSizes()).toEqual({ flows: 0, codes: 0 });
    expect((await confirm(t, p.cookie, { decision: "continue", csrf: p.csrf! })).status).toBe(400);
  });

  it("every other page keeps form-action 'self' only", async () => {
    const t = await boot();
    const inst = await named(t);
    const p = await confirmPage(t, inst);
    for (const r of [await confirm(t, p.cookie, { decision: "cancel", csrf: p.csrf! }), await get(t, "/signin"), await get(t, "/approve?request=AAAAAAAAAAAAAAAAAAAAAA")]) {
      expect(r.headers.get("content-security-policy")).toBe(PAGE_CSP);
    }
    const k = generateKeyPairSync("ed25519");
    const reg = await (await fetch(`${t.base}/api/v1/instances`, { method: "POST", body: JSON.stringify({ public_key: rawX(k.publicKey) }) })).json() as Record<string, string>;
    const start = await get(t, `/approve?request=${reg["request_id"]}`);
    const ap = await get(t, `/auth/google/callback?${new URLSearchParams(t.g.consent(start.headers.get("location")!, {}))}`, cookieFrom(start));
    expect(ap.status).toBe(200);
    expect(ap.headers.get("content-security-policy")).toBe(PAGE_CSP);
  });

  it("loopback still goes straight from the callback to the instance", async () => {
    const t = await boot();
    const inst = await named(t);
    const s = await signIn(t, inst);
    expect(s.back.status).toBe(302);
    expect(new URL(s.loc!).origin).toBe("http://127.0.0.1:7821");
  });

  it("a second sign-in shows the page again", async () => {
    const t = await boot();
    const inst = await named(t);
    const p1 = await confirmPage(t, inst);
    expect((await confirm(t, p1.cookie, { decision: "continue", csrf: p1.csrf! })).status).toBe(302);
    const p2 = await confirmPage(t, inst);
    expect(p2.back.status).toBe(200);
    expect(p2.back.headers.get("location")).toBeNull();
    expect(p2.csrf).toBeDefined();
    expect(p2.csrf).not.toBe(p1.csrf);
  });

  it("refuses at confirmation if the name was taken away after Google", async () => {
    const t = await boot();
    const inst = await named(t);
    const p = await confirmPage(t, inst);
    t.registry.revoke(inst.id);
    const r = await confirm(t, p.cookie, { decision: "continue", csrf: p.csrf! });
    expect(r.status).toBe(400);
    expect(r.headers.get("location")).toBeNull();
    expect(t.webSizes().codes).toBe(0);
  });
});
