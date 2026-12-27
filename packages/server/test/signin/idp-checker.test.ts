// D143: the instance's own check of Identity Platform (email account) tokens. Same fixture cases as the cloud's copy (packages/cloud),
// so a drift in either shows up: good, wrong audience, wrong issuer, expired, unverified, not a password sign-in, stale sign-in,
// a padded copy, and the same token a second time.
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkIdpToken, createIdpChecker, isIdpToken } from "../../src/adapters/idp-checker.js";

const kp = generateKeyPairSync("rsa", { modulusLength: 2048 });
const NOW = 1_800_000_000, P = "proj-test";
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const mk = (over: Record<string, unknown> = {}, head: Record<string, unknown> = {}) => {
  const h = b64({ alg: "RS256", kid: "k1", typ: "JWT", ...head });
  const b = b64({ iss: `https://securetoken.google.com/${P}`, aud: P, sub: "u1", user_id: "u1", email: "A@Example.com", email_verified: true, iat: NOW - 10, auth_time: NOW - 20, exp: NOW + 3000, firebase: { sign_in_provider: "password" }, ...over });
  return `${h}.${b}.${sign("RSA-SHA256", Buffer.from(`${h}.${b}`), kp.privateKey).toString("base64url")}`;
};
const keys = new Map([["k1", kp.publicKey]]);
const check = (t: string) => checkIdpToken(t, { keys, project: P, nowS: NOW });

describe("checkIdpToken", () => {
  it("the project pinned in this release is the cloud's", async () => { expect((await import("../../src/adapters/idp-checker.js")).IDP_PROJECT).toBe("automapal-orcie"); });
  it("a good token gives the uid and the lower-cased email", () => expect(check(mk())).toEqual({ uid: "u1", email: "a@example.com" }));
  const bad: Array<[string, string]> = [
    ["wrong audience", mk({ aud: "other" })], ["wrong issuer", mk({ iss: "https://securetoken.google.com/other" })],
    ["expired", mk({ exp: NOW - 60 })], ["unverified email", mk({ email_verified: false })],
    ["not a password sign-in", mk({ firebase: { sign_in_provider: "google.com" } })], ["sign-in older than 5 minutes", mk({ auth_time: NOW - 400 })],
    ["issued in the future", mk({ iat: NOW + 120 })], ["issued more than 10 minutes ago", mk({ iat: NOW - 11 * 60, auth_time: NOW - 20 })], ["user_id differs from sub", mk({ user_id: "u2" })],
    ["alg none", mk({}, { alg: "none" })], ["unknown key", mk({}, { kid: "zz" })], ["a padded copy", mk() + "="],
  ];
  for (const [what, t] of bad) it(`refuses ${what}`, () => expect(check(t)).toBeUndefined());
  it("a token signed by another key is refused", () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(checkIdpToken(mk(), { keys: new Map([["k1", other.publicKey]]), project: P, nowS: NOW })).toBeUndefined();
  });
});

// D149 PR 2 (nonce nit): an email token carries no nonce, so it is bound to the flow by time. Fails without notBeforeS.
describe("checkIdpToken: notBeforeS binds the token to the flow", () => {
  const at = (notBeforeS: number) => checkIdpToken(mk(), { keys, project: P, nowS: NOW, notBeforeS });
  it("a sign-in after the flow started passes", () => expect(at(NOW - 60)).toEqual({ uid: "u1", email: "a@example.com" }));
  it("a sign-in within the 30 s drift of the start passes", () => expect(at(NOW - 20 + 30)).toEqual({ uid: "u1", email: "a@example.com" }));
  it("a sign-in made before the flow started is refused", () => expect(at(NOW - 20 + 31)).toBeUndefined());
  it("createIdpChecker passes it through", async () => {
    const c = createIdpChecker({ project: P, nowMs: () => NOW * 1000, doFetch: (async () => Response.json({ keys: [{ ...kp.publicKey.export({ format: "jwk" }), kid: "k1", kty: "RSA" }] })) as typeof fetch });
    expect(await c.check(mk(), { notBeforeS: NOW + 60 })).toBeUndefined();
    expect(await c.check(mk(), { notBeforeS: NOW - 60 })).toEqual({ uid: "u1", email: "a@example.com" });
  });
});

describe("createIdpChecker: each token works once", () => {
  it("the same token a second time is refused", async () => {
    const c = createIdpChecker({ project: P, nowMs: () => NOW * 1000, doFetch: (async () => Response.json({ keys: [{ ...kp.publicKey.export({ format: "jwk" }), kid: "k1", kty: "RSA" }] })) as typeof fetch });
    const t = mk();
    expect(await c.check(t)).toEqual({ uid: "u1", email: "a@example.com" });
    expect(await c.check(t)).toBeUndefined();
    expect(await c.check(mk({ sub: "u2", user_id: "u2" }))).toEqual({ uid: "u2", email: "a@example.com" });
  });
  it("keys that can't be fetched mean no owner (never trusted)", async () => {
    const c = createIdpChecker({ project: P, nowMs: () => NOW * 1000, doFetch: (async () => new Response("", { status: 503 })) as typeof fetch });
    expect(await c.check(mk())).toBeUndefined();
  });
  it("isIdpToken tells the issuer only", () => { expect(isIdpToken(mk())).toBe(true); expect(isIdpToken(mk({ iss: "https://accounts.google.com" }))).toBe(false); expect(isIdpToken("x")).toBe(false); });
});
