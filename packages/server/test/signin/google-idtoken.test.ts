// D84: the instance's own check of Google's ID token (docs/design/d84-connect.md). Real RSA keys and real signatures; the JWKS
// fetcher gets a stand-in fetch.
import { createHmac, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GOOGLE_CLIENT_ID, ID_TOKEN_MAX_AGE_S, verifyGoogleIdToken } from "../../src/domain/google-idtoken.js";
import { GOOGLE_JWKS_URL, JWKS_MIN_REFRESH_MS, openGoogleKeys } from "../../src/adapters/google-keys.js";

const CLIENT = "123-abc.apps.googleusercontent.com";
const NONCE = "n".repeat(43);
const NOW = 1_800_000_000;
const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const A = pair(), B = pair();
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const claims = (over: Record<string, unknown> = {}) => ({ iss: "https://accounts.google.com", aud: CLIENT, azp: CLIENT, sub: "112233445566778899", email: "Owner@Example.com", email_verified: true, nonce: NONCE, iat: NOW - 5, exp: NOW + 3595, name: "Owner", ...over });
function token(over: Record<string, unknown> = {}, h: Record<string, unknown> = {}, key: KeyObject = A.privateKey) {
  const head = b64({ alg: "RS256", kid: "k1", typ: "JWT", ...h }), body = b64(claims(over));
  return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
}
const keys = new Map<string, KeyObject>([["k1", A.publicKey]]);
const check = (t: string, o: Partial<{ clientId: string; nonce: string; nowS: number }> = {}) => verifyGoogleIdToken(t, { keys, clientId: CLIENT, nonce: NONCE, nowS: NOW, ...o });
const reason = (r: ReturnType<typeof check>) => (r.ok ? "ok" : r.reason);

describe("Google's ID token, checked by the instance (D84)", () => {
  it("pins Automapal's client id in the release, not from config", () => {
    expect(GOOGLE_CLIENT_ID).toBe("504378860279-n2suloh25ueqf8i4riha8kgg43vmr4ij.apps.googleusercontent.com");
  });

  it("a good token gives Google's own sub and the email in lower case", () => {
    expect(check(token())).toEqual({ ok: true, value: { sub: "112233445566778899", email: "owner@example.com", name: "Owner", iat: NOW - 5 } });
    expect(reason(check(token({ aud: [CLIENT] })))).toBe("ok");
    expect(reason(check(token({ azp: undefined })))).toBe("ok");
    expect(reason(check(token({ iss: "accounts.google.com" })))).toBe("ok");
  });
  it("alg must be RS256: none and HS256 (signed with Google's public key as the secret) are refused", () => {
    const body = b64(claims());
    expect(reason(check(`${b64({ alg: "none", kid: "k1" })}.${body}.`))).toBe("format");
    expect(reason(check(`${b64({ alg: "none", kid: "k1" })}.${body}.AA`))).toBe("alg");
    const pem = A.publicKey.export({ type: "spki", format: "pem" });
    const head = b64({ alg: "HS256", kid: "k1" });
    expect(reason(check(`${head}.${body}.${createHmac("sha256", pem).update(`${head}.${body}`).digest("base64url")}`))).toBe("alg");
    expect(reason(check(token({}, { alg: "RS512" })))).toBe("alg");
    expect(reason(check(token({}, { alg: "PS256" })))).toBe("alg");
  });
  it("the key: unknown kid, another key's signature, a changed payload", () => {
    expect(check(token({}, { kid: "k9" }))).toMatchObject({ ok: false, reason: "unknown_kid", kid: "k9" });
    expect(reason(check(token({}, {}, B.privateKey)))).toBe("signature");
    const [h, , s] = token().split(".");
    expect(reason(check(`${h}.${b64(claims({ sub: "999" }))}.${s}`))).toBe("signature");
  });
  it("issuer, audience and azp", () => {
    expect(reason(check(token({ iss: "https://orcie.automapal.com" })))).toBe("iss");
    expect(reason(check(token({ aud: "someone-else.apps.googleusercontent.com" })))).toBe("aud");
    expect(reason(check(token({ aud: [CLIENT, "other"] })))).toBe("aud");
    expect(reason(check(token({ azp: "other" })))).toBe("azp");
    expect(reason(check(token(), { clientId: "" }))).toBe("no_client_id");
  });
  it("time: expired, from the future, and iat older than 10 minutes even while exp holds", () => {
    expect(reason(check(token({ iat: NOW - 4000, exp: NOW - 31 })))).toBe("expired");
    expect(reason(check(token({ iat: NOW + 31 })))).toBe("not_yet_valid");
    expect(reason(check(token({ iat: NOW - ID_TOKEN_MAX_AGE_S })))).toBe("ok");
    expect(reason(check(token({ iat: NOW - ID_TOKEN_MAX_AGE_S - 1 })))).toBe("stale");
    expect(reason(check(token({ iat: "1" })))).toBe("time");
  });
  it("nonce: only this flow's", () => {
    expect(reason(check(token({ nonce: "m".repeat(43) })))).toBe("nonce");
    expect(reason(check(token({ nonce: undefined })))).toBe("nonce");
    expect(reason(check(token({ nonce: "short" }), { nonce: "short" }))).toBe("nonce");
  });
  it("email_verified must be exactly true; sub and email must be well formed", () => {
    expect(reason(check(token({ email_verified: false })))).toBe("email_unverified");
    expect(reason(check(token({ email_verified: "true" })))).toBe("email_unverified");
    expect(reason(check(token({ sub: "abc" })))).toBe("sub");
    expect(reason(check(token({ email: "nope" })))).toBe("email");
  });
});

describe("Google's key set (D84)", () => {
  const jwks = (...ks: Array<[string, KeyObject]>) => JSON.stringify({ keys: ks.map(([kid, k]) => ({ ...k.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" })) });
  function stand(body: () => string) {
    const calls: Array<{ url: string; redirect?: string }> = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), ...(init?.redirect ? { redirect: init.redirect } : {}) }); return new Response(body(), { status: 200 }); }) as typeof fetch;
    return { calls, f };
  }
  it("fetched only from Google's fixed address, redirects refused; a known kid needs no fetch", async () => {
    const { calls, f } = stand(() => jwks(["k1", A.publicKey]));
    let t = 0; const g = openGoogleKeys({ fetch: f, nowMs: () => t });
    expect((await g.check(token(), { clientId: CLIENT, nonce: NONCE, nowS: NOW })).ok).toBe(true);
    expect((await g.check(token(), { clientId: CLIENT, nonce: NONCE, nowS: NOW })).ok).toBe(true);
    expect(calls).toEqual([{ url: GOOGLE_JWKS_URL, redirect: "error" }]);
  });
  it("a burst of unknown kids refreshes at most once a minute", async () => {
    const { calls, f } = stand(() => jwks(["k1", A.publicKey]));
    let t = 0; const g = openGoogleKeys({ fetch: f, nowMs: () => t });
    for (let i = 0; i < 50; i++) expect(await g.check(token({}, { kid: `r${i}` }), { clientId: CLIENT, nonce: NONCE, nowS: NOW })).toMatchObject({ ok: false, reason: "unknown_kid" });
    expect(calls).toHaveLength(1);
    t += JWKS_MIN_REFRESH_MS;
    await g.check(token({}, { kid: "r99" }), { clientId: CLIENT, nonce: NONCE, nowS: NOW });
    expect(calls).toHaveLength(2);
  });
  it("Google's rotation: a new kid is fetched once and then accepted", async () => {
    let set = jwks(["k1", A.publicKey]);
    const { calls, f } = stand(() => set);
    let t = 0; const g = openGoogleKeys({ fetch: f, nowMs: () => t });
    await g.check(token(), { clientId: CLIENT, nonce: NONCE, nowS: NOW });
    set = jwks(["k2", B.publicKey]); t += JWKS_MIN_REFRESH_MS;
    expect((await g.check(token({}, { kid: "k2" }, B.privateKey), { clientId: CLIENT, nonce: NONCE, nowS: NOW })).ok).toBe(true);
    expect(calls).toHaveLength(2);
  });
  it("only RSA signing keys are taken from the set; a bad answer keeps the keys held", async () => {
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
    let body = JSON.stringify({ keys: [{ ...ec.publicKey.export({ format: "jwk" }), kid: "k1", alg: "ES256" }, { ...A.publicKey.export({ format: "jwk" }), kid: "k1x", use: "enc" }] });
    const { f } = stand(() => body);
    let t = 0; const g = openGoogleKeys({ fetch: f, nowMs: () => t });
    expect(await g.check(token(), { clientId: CLIENT, nonce: NONCE, nowS: NOW })).toMatchObject({ ok: false, reason: "unknown_kid" });
    body = jwks(["k1", A.publicKey]); t += JWKS_MIN_REFRESH_MS;
    expect((await g.check(token(), { clientId: CLIENT, nonce: NONCE, nowS: NOW })).ok).toBe(true);
    body = "not json"; t += JWKS_MIN_REFRESH_MS;
    await g.check(token({}, { kid: "zz" }), { clientId: CLIENT, nonce: NONCE, nowS: NOW });
    expect((await g.check(token(), { clientId: CLIENT, nonce: NONCE, nowS: NOW })).ok).toBe(true);
  });
});
