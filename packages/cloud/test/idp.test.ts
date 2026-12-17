// D137 cloud slice 1: the Identity Platform ID-token check, against a locally generated key pair (design "Tests that must fail
// when a guard is removed"). Author: automapal-backend-dev.
import { createHmac, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkIdpToken, createIdpChecker, createReplaySet, IDP_KEYS_URL } from "../src/idp.js";

const PROJECT = "orcie-test-project";
const NOW = 1_900_000_000;
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "k1";
const keys: ReadonlyMap<string, KeyObject> = new Map([[KID, rsa.publicKey]]);
const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const good = (over: Record<string, unknown> = {}) => ({
  iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, iat: NOW - 10, exp: NOW + 3600, auth_time: NOW - 20,
  sub: "uid-123", user_id: "uid-123", email: "Person@Example.com", email_verified: true,
  firebase: { sign_in_provider: "password", identities: { email: ["person@example.com"] } }, ...over,
});
const tok = (claims: Record<string, unknown>, head: Record<string, unknown> = { alg: "RS256", kid: KID, typ: "JWT" }, key = rsa.privateKey) => {
  const h = `${enc(head)}.${enc(claims)}`;
  return `${h}.${sign("RSA-SHA256", Buffer.from(h), key).toString("base64url")}`;
};
const check = (t: string, nowS = NOW) => checkIdpToken(t, { keys, project: PROJECT, nowS });

describe("checkIdpToken", () => {
  it("accepts a fresh password sign-in and returns the uid and the lower-cased email", () => {
    expect(check(tok(good()))).toEqual({ uid: "uid-123", email: "person@example.com" });
    expect(check(tok(good({ name: " Pat " })))?.name).toBe("Pat");
  });

  it("refuses the header: alg none, HS256 with any key, an unknown kid, no kid, a key the token carries", () => {
    const c = good();
    const none = `${enc({ alg: "none", kid: KID })}.${enc(c)}.`;
    expect(check(none)).toBeUndefined();
    expect(check(`${enc({ alg: "none", kid: KID })}.${enc(c)}.x`)).toBeUndefined();
    const hsHead = `${enc({ alg: "HS256", kid: KID })}.${enc(c)}`;
    const pem = rsa.publicKey.export({ type: "spki", format: "pem" });
    expect(check(`${hsHead}.${createHmac("sha256", pem).update(hsHead).digest("base64url")}`)).toBeUndefined();
    expect(check(tok(c, { alg: "RS256", kid: "other" }))).toBeUndefined();
    expect(check(tok(c, { alg: "RS256" }))).toBeUndefined();
    expect(check(tok(c, { alg: "RS256", kid: KID, jwk: other.publicKey.export({ format: "jwk" }) }, other.privateKey))).toBeUndefined();
    expect(check(tok(c, { alg: "RS512", kid: KID }))).toBeUndefined();
  });

  it("refuses a bad signature, a changed payload, and malformed tokens", () => {
    expect(check(tok(good(), undefined, other.privateKey))).toBeUndefined();
    const [h, , s] = tok(good()).split(".");
    expect(check(`${h}.${enc(good({ sub: "x", user_id: "x" }))}.${s}`)).toBeUndefined();
    for (const t of ["", "a.b", "a.b.c.d", `${h}..${s}`, "x".repeat(20_000)]) expect(check(t)).toBeUndefined();
  });

  it("refuses a non-canonical copy of a good token: padding, stray characters, a flipped spare bit (QA on d2c81ef3)", () => {
    const t = tok(good());
    expect(check(t)).toBeDefined();
    const [h, b, sig] = t.split(".") as [string, string, string];
    // The signature's last character carries spare bits (256 bytes -> 342 chars, 4 spare bits): set one, same bytes.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = alphabet.indexOf(sig.at(-1)!);
    const flipped = sig.slice(0, -1) + alphabet[last ^ 1]!;
    expect(Buffer.from(flipped, "base64url").equals(Buffer.from(sig, "base64url"))).toBe(true); // Node decodes it the same
    for (const v of [`${t}=`, `${t}==`, `${t}!`, `${t}\n`, `${h}.${b}.${flipped}`, `${h}=.${b}.${sig}`, `${h}.${b}=.${sig}`, ` ${t}`]) expect(check(v), JSON.stringify(v.slice(-3))).toBeUndefined();
  });

  it("refuses the wrong issuer or audience, exactly (also an aud array that contains the project)", () => {
    expect(check(tok(good({ iss: "https://securetoken.google.com/other" })))).toBeUndefined();
    expect(check(tok(good({ iss: `https://securetoken.google.com/${PROJECT}/` })))).toBeUndefined();
    expect(check(tok(good({ iss: "https://accounts.google.com" })))).toBeUndefined();
    expect(check(tok(good({ aud: "other" })))).toBeUndefined();
    expect(check(tok(good({ aud: [PROJECT] })))).toBeUndefined();
    // An unset project never matches, even a token made for "no project".
    expect(checkIdpToken(tok(good({ iss: "https://securetoken.google.com/", aud: "" })), { keys, project: "", nowS: NOW })).toBeUndefined();
  });

  it("refuses expired, issued in the future, and a sign-in older than 5 minutes (30 s drift)", () => {
    expect(check(tok(good({ exp: NOW - 31 })))).toBeUndefined();
    expect(check(tok(good({ exp: NOW - 29 })))).toBeDefined(); // within drift
    expect(check(tok(good({ exp: undefined })))).toBeUndefined();
    expect(check(tok(good({ iat: NOW + 31 })))).toBeUndefined();
    expect(check(tok(good({ iat: undefined })))).toBeUndefined();
    expect(check(tok(good({ auth_time: NOW - 301 })))).toBeUndefined();
    expect(check(tok(good({ auth_time: NOW - 299 })))).toBeDefined();
    expect(check(tok(good({ auth_time: NOW + 31 })))).toBeUndefined();
    expect(check(tok(good({ auth_time: undefined })))).toBeUndefined();
    // D143 (lead): issued at most 10 minutes ago, as in the server's copy (auth_time alone would allow an old refreshed token).
    expect(check(tok(good({ iat: NOW - 601, auth_time: NOW - 20 })))).toBeUndefined();
    expect(check(tok(good({ iat: NOW - 599, auth_time: NOW - 20 })))).toBeDefined();
  });

  it("refuses a sub that is empty, too long or not the user_id", () => {
    expect(check(tok(good({ sub: "", user_id: "" })))).toBeUndefined();
    expect(check(tok(good({ sub: "u".repeat(129), user_id: "u".repeat(129) })))).toBeUndefined();
    expect(check(tok(good({ sub: "u".repeat(128), user_id: "u".repeat(128) })))).toBeDefined();
    expect(check(tok(good({ user_id: "uid-999" })))).toBeUndefined();
    expect(check(tok(good({ sub: 5, user_id: 5 })))).toBeUndefined();
  });

  it("refuses an unverified, missing or oversized email", () => {
    expect(check(tok(good({ email_verified: false })))).toBeUndefined();
    expect(check(tok(good({ email_verified: "true" })))).toBeUndefined();
    expect(check(tok(good({ email_verified: undefined })))).toBeUndefined();
    expect(check(tok(good({ email: undefined })))).toBeUndefined();
    expect(check(tok(good({ email: `${"a".repeat(250)}@b.co` })))).toBeUndefined();
    expect(check(tok(good({ email: "not an email" })))).toBeUndefined();
  });

  it("refuses every provider but password: google.com, anonymous, phone, custom, none", () => {
    for (const p of ["google.com", "anonymous", "phone", "custom", "Password"]) expect(check(tok(good({ firebase: { sign_in_provider: p } })))).toBeUndefined();
    expect(check(tok(good({ firebase: undefined })))).toBeUndefined();
    expect(check(tok(good({ firebase: "password" })))).toBeUndefined();
  });
});

describe("the replay set and the checker", () => {
  it("accepts a token once, until it expires", () => {
    const r = createReplaySet();
    expect(r.once("t1", NOW + 60, NOW)).toBe(true);
    expect(r.once("t1", NOW + 60, NOW)).toBe(false);
    expect(r.once("t2", NOW + 60, NOW)).toBe(true);
    expect(r.once("t3", NOW + 120, NOW + 61)).toBe(true);
    expect(r.size()).toBe(1); // t1 and t2 expired and were dropped; only t3 is kept
  });

  it("checks with Google's keys (no redirects), refuses a replay, and refetches an unknown kid at most once a minute", async () => {
    let t = NOW * 1000;
    const calls: Array<{ url: string; redirect?: string }> = [];
    let served: Array<{ kid: string; key: KeyObject }> = [{ kid: KID, key: rsa.publicKey }];
    const doFetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), redirect: init?.redirect });
      return Response.json({ keys: served.map((k) => ({ ...k.key.export({ format: "jwk" }), kid: k.kid, kty: "RSA", alg: "RS256" })) });
    }) as typeof fetch;
    const c = createIdpChecker({ project: PROJECT, doFetch, nowMs: () => t });
    const t1 = tok(good());
    expect(await c.check(t1)).toEqual({ uid: "uid-123", email: "person@example.com" });
    expect(calls).toEqual([{ url: IDP_KEYS_URL, redirect: "manual" }]);
    expect(await c.check(t1)).toBeUndefined(); // the same token again
    expect(await c.check(`${t1}=`)).toBeUndefined(); // nor a padded copy of it
    expect(await c.check(tok(good({ iat: NOW - 9 })))).toBeDefined(); // another token, cached keys
    expect(calls.length).toBe(1);
    // A rotated key: an unknown kid within a minute uses the cache (refused), after a minute fetches once.
    served = [{ kid: "k2", key: other.publicKey }];
    const t2 = tok(good(), { alg: "RS256", kid: "k2" }, other.privateKey);
    expect(await c.check(t2)).toBeUndefined();
    expect(calls.length).toBe(1);
    t += 61_000;
    expect(await c.check(tok(good({ iat: NOW + 50, auth_time: NOW + 40, exp: NOW + 3700 }), { alg: "RS256", kid: "k2" }, other.privateKey))).toBeDefined();
    expect(calls.length).toBe(2);
  });

  it("Google's keys unreachable: refused, not thrown", async () => {
    const c = createIdpChecker({ project: PROJECT, doFetch: (async () => new Response("", { status: 500 })) as typeof fetch, nowMs: () => NOW * 1000 });
    expect(await c.check(tok(good()))).toBeUndefined();
  });
});
