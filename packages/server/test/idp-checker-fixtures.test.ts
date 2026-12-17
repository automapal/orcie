// D143: the server's copy of the Identity Platform token check and the cloud's original (packages/cloud/src/idp.ts) must give the same
// verdict on the same tokens. Any drift in either shows up here. One deliberate difference: the server also refuses a token whose iat is
// more than 10 minutes old (the lead's rule), which the cloud's copy does not check (it checks auth_time), so that case is pinned apart.
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkIdpToken as cloudCheck, createReplaySet as cloudReplay } from "../../cloud/src/idp.js";
import { checkIdpToken as ourCheck, createIdpChecker, createReplaySet as ourReplay, IDP_PROJECT } from "../src/adapters/idp-checker.js";

const kp = generateKeyPairSync("rsa", { modulusLength: 2048 });
const NOW = 1_800_000_000, P = "automapal-orcie";
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const mk = (over: Record<string, unknown> = {}, head: Record<string, unknown> = {}) => {
  const h = b64({ alg: "RS256", kid: "k1", typ: "JWT", ...head });
  const b = b64({ iss: `https://securetoken.google.com/${P}`, aud: P, sub: "u1", user_id: "u1", email: "A@Example.com", email_verified: true, iat: NOW - 10, auth_time: NOW - 20, exp: NOW + 3000, firebase: { sign_in_provider: "password" }, ...over });
  return `${h}.${b}.${sign("RSA-SHA256", Buffer.from(`${h}.${b}`), kp.privateKey).toString("base64url")}`;
};
const keys = new Map([["k1", kp.publicKey]]);
const both = (t: string, project = P) => [cloudCheck(t, { keys, project, nowS: NOW }), ourCheck(t, { keys, project, nowS: NOW })];

describe("the two Identity Platform checkers agree", () => {
  const cases: Array<[string, string, boolean]> = [
    ["a good token", mk(), true],
    ["wrong audience", mk({ aud: "other" }), false],
    ["wrong issuer", mk({ iss: "https://securetoken.google.com/other" }), false],
    ["expired", mk({ exp: NOW - 60 }), false],
    ["unverified email", mk({ email_verified: false }), false],
    ["not a password sign-in", mk({ firebase: { sign_in_provider: "google.com" } }), false],
    ["sign-in older than 5 minutes", mk({ auth_time: NOW - 400 }), false],
    ["alg none", mk({}, { alg: "none" }), false],
    ["a padded copy", mk() + "=", false],
  ];
  for (const [what, t, ok] of cases) {
    it(`${what}: both ${ok ? "accept" : "refuse"}`, () => {
      const [c, o] = both(t);
      expect(c !== undefined).toBe(ok);
      expect(o).toEqual(c);
    });
  }
  it("a token issued more than 10 minutes ago: the server refuses, the cloud (auth_time only) does not", () => {
    const t = mk({ iat: NOW - 11 * 60, auth_time: NOW - 20 });
    expect(cloudCheck(t, { keys, project: P, nowS: NOW })).toBeDefined();
    expect(ourCheck(t, { keys, project: P, nowS: NOW })).toBeUndefined();
  });
  it("a replayed token: both sets accept it once", () => {
    for (const set of [cloudReplay(), ourReplay()]) {
      const t = mk();
      expect(set.once(t, NOW + 3000, NOW)).toBe(true);
      expect(set.once(t, NOW + 3000, NOW)).toBe(false);
    }
  });
  it("the project this release pins is automapal-orcie, and a default install accepts a token for it", async () => {
    expect(IDP_PROJECT).toBe("automapal-orcie");
    const c = createIdpChecker({ project: IDP_PROJECT!, nowMs: () => NOW * 1000, doFetch: (async () => Response.json({ keys: [{ ...kp.publicKey.export({ format: "jwk" }), kid: "k1", kty: "RSA" }] })) as typeof fetch });
    expect(await c.check(mk())).toEqual({ uid: "u1", email: "a@example.com" });
    expect(await c.check(mk({ aud: "someone-else", iss: "https://securetoken.google.com/someone-else" }))).toBeUndefined();
  });
});
