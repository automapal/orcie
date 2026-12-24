// C0 (D40): the instance's checks on the cloud's key list and sign-in assertion, every refusal QA's design names.
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTestCloud, jws } from "../../src/adapters/test-cloud.js";
import { acceptsKeyList, CLOUD_ISSUER, DRIFT_S, KEY_LIST_MAX_AGE_S, KEY_LIST_MIN_VERSION, liveKeys, verifyAssertion, verifyKeyList, type KeyList } from "../../src/domain/cloud-signin.js";

const T0 = 1_800_000_000;
const INSTANCE = "inst_abc123";
const NONCE = "n".repeat(32);

function world() {
  let now = T0;
  const cloud = createTestCloud(() => now);
  const seen = new Set<string>();
  const useJti = (j: string) => (seen.has(j) ? false : (seen.add(j), true));
  const list = (): KeyList => { const r = verifyKeyList(cloud.keyList().token, cloud.rootPublic, now); if (!r.ok) throw new Error(r.reason); return r.value; };
  const check = (token: string, o: { purpose?: "signin" | "link"; nonce?: string; instanceId?: string; keys?: KeyList } = {}) =>
    verifyAssertion(token, { keys: liveKeys(o.keys ?? list(), now), instanceId: o.instanceId ?? INSTANCE, purpose: o.purpose ?? "signin", nonce: o.nonce ?? NONCE, nowS: now, useJti });
  const good = (over: Record<string, unknown> = {}, extra: Partial<Parameters<typeof cloud.assertion>[0]> = {}) =>
    cloud.assertion({ instanceId: INSTANCE, purpose: "signin", nonce: NONCE, sub: "pairwise_sub_1", email: "Ada@Example.com", over, ...extra });
  return { cloud, check, good, list, seen, at: (s: number) => { now = s; }, now: () => now };
}
const reason = (r: { ok: boolean; reason?: string }) => (r.ok ? "ok" : r.reason);

describe("the cloud's key list", () => {
  it("accepts a root-signed list and keeps each key's expiry", () => {
    const w = world();
    const l = w.list();
    expect(l.version).toBe(KEY_LIST_MIN_VERSION + 1);
    expect(l.keys.map((k) => k.kid)).toEqual([w.cloud.firstKid]);
    expect(l.keys[0]!.exp).toBe(T0 + 7 * 24 * 3600);
  });
  it("refuses a list not signed by the pinned root, a key without an expiry or one valid over 8 days, and a bad form", () => {
    const w = world();
    const other = generateKeyPairSync("ed25519");
    const tok = w.cloud.keyList().token;
    expect(reason(verifyKeyList(tok, other.publicKey, T0))).toBe("signature");
    expect(reason(verifyKeyList(w.cloud.keyList({ lifeS: 8 * 24 * 3600 + 1 }).token, w.cloud.rootPublic, T0))).toBe("key_lifetime");
    expect(reason(verifyKeyList(w.cloud.keyList({ keys: [{ kid: "k1", x: "A".repeat(43) }] }).token, w.cloud.rootPublic, T0))).toBe("key_exp");
    expect(reason(verifyKeyList(w.cloud.keyList({ keys: [] }).token, w.cloud.rootPublic, T0))).toBe("keys");
    expect(reason(verifyKeyList(w.cloud.keyList({ keys: [{ kid: "k1", x: "short", exp: T0 + 60 }] }).token, w.cloud.rootPublic, T0))).toBe("key");
    expect(reason(verifyKeyList("a.b", w.cloud.rootPublic, T0))).toBe("malformed");
    // Signed by the root, but as an assertion (wrong typ) or with another algorithm named.
    const [, body] = tok.split(".");
    const rs = `${Buffer.from(JSON.stringify({ alg: "RS256", typ: "orcie-keys+jwt" })).toString("base64url")}.${body}.${tok.split(".")[2]}`;
    expect(reason(verifyKeyList(rs, w.cloud.rootPublic, T0))).toBe("alg");
  });
  it("only a higher version, or the same list again, replaces the one held (no rollback)", () => {
    expect(acceptsKeyList(undefined, { version: 1, token: "a" })).toBe(true);
    expect(acceptsKeyList({ version: 3, token: "a" }, { version: 4, token: "b" })).toBe(true);
    expect(acceptsKeyList({ version: 3, token: "a" }, { version: 3, token: "a" })).toBe(true);
    expect(acceptsKeyList({ version: 3, token: "a" }, { version: 3, token: "b" })).toBe(false);
    expect(acceptsKeyList({ version: 3, token: "a" }, { version: 2, token: "c" })).toBe(false);
  });
  it("an expired key stops counting, so a list held past its keys' expiry offers nothing", () => {
    const w = world();
    const r = verifyKeyList(w.cloud.keyList({ lifeS: 3600 }).token, w.cloud.rootPublic, T0);
    if (!r.ok) throw new Error(r.reason);
    expect(liveKeys(r.value, T0 + 3599)).toHaveLength(1);
    expect(liveKeys(r.value, T0 + 3600)).toHaveLength(0);
    expect(liveKeys(undefined, T0)).toHaveLength(0);
  });
  it("D69: a list signed in the future beyond the drift is refused", () => {
    const w = world();
    const tok = w.cloud.keyList().token; // signed at T0
    expect(reason(verifyKeyList(tok, w.cloud.rootPublic, T0 - DRIFT_S))).toBe("ok");
    expect(reason(verifyKeyList(tok, w.cloud.rootPublic, T0 - DRIFT_S - 1))).toBe("iat");
    const l = w.list();
    expect(liveKeys(l, T0 - DRIFT_S - 1)).toHaveLength(0); // held, and the clock is behind it
  });
  it("D69: a list over 48 hours old is refused when fetched, and a held one stops counting", () => {
    const w = world();
    const tok = w.cloud.keyList().token;
    const l = w.list();
    expect(reason(verifyKeyList(tok, w.cloud.rootPublic, T0 + KEY_LIST_MAX_AGE_S))).toBe("ok");
    expect(reason(verifyKeyList(tok, w.cloud.rootPublic, T0 + KEY_LIST_MAX_AGE_S + 1))).toBe("stale");
    expect(liveKeys(l, T0 + KEY_LIST_MAX_AGE_S)).toHaveLength(1);
    expect(liveKeys(l, T0 + KEY_LIST_MAX_AGE_S + 1)).toHaveLength(0); // its keys still have 5 days, the list doesn't
  });
  it("D69: a list below this release's minimum version is refused when fetched, and a held one stops counting", () => {
    const w = world();
    const low = w.cloud.keyList({ version: -1 }).token; // KEY_LIST_MIN_VERSION - 1
    expect(reason(verifyKeyList(low, w.cloud.rootPublic, T0))).toBe("version_min");
    const l = w.list();
    expect(reason(verifyKeyList(w.cloud.keyList({ version: 5 }).token, w.cloud.rootPublic, T0, KEY_LIST_MIN_VERSION + 6))).toBe("version_min");
    expect(liveKeys(l, T0)).toHaveLength(1);
    expect(liveKeys(l, T0, l.version + 1)).toHaveLength(0); // a later release raised the minimum: the held list is out
  });
});

describe("the sign-in assertion", () => {
  it("a good one gives the pairwise sub, the email in lower case, verified, and the name", () => {
    const w = world();
    const r = w.check(w.good());
    expect(r).toMatchObject({ ok: true, value: { sub: "pairwise_sub_1", email: "ada@example.com", emailVerified: true, name: "Ada" } });
  });
  it("is used once, also with a fresh nonce", () => {
    const w = world();
    const t = w.good();
    expect(reason(w.check(t))).toBe("ok");
    expect(reason(w.check(t))).toBe("replay");
  });
  it("refuses a failed check of any kind, and records no jti for it", () => {
    const w = world();
    const cases: Array<[string, () => ReturnType<typeof w.check>]> = [
      ["aud", () => w.check(w.good({ aud: "someone_else" }))],
      ["aud", () => w.check(w.good({ aud: [INSTANCE] }))],
      ["iss", () => w.check(w.good({ iss: "https://evil.example" }))],
      ["purpose", () => w.check(w.good(), { purpose: "link" })],
      ["purpose", () => w.check(w.good({ purpose: "link" }))],
      ["nonce", () => w.check(w.good(), { nonce: "m".repeat(32) })],
      ["lifetime", () => w.check(w.good({ exp: T0 + 121 }))],
      ["lifetime", () => w.check(w.good({ exp: T0 }))],
      ["not_yet_valid", () => w.check(w.good({ iat: T0 + 31, nbf: T0 + 31, exp: T0 + 100 }))],
      ["expired", () => w.check(w.good({ iat: T0 - 200, nbf: T0 - 200, exp: T0 - 80 }))],
      ["jti", () => w.check(w.good({ jti: "short" }))],
      ["sub", () => w.check(w.good({ sub: "has space" }))],
      ["email", () => w.check(w.good({ email: "not-an-email" }))],
      ["email_verified", () => w.check(w.good({ email_verified: "true" }))],
      ["unknown_kid", () => { const k = w.cloud.addKey(); return w.check(w.good({}, { kid: k }), { keys: (() => { const l = w.list(); return { ...l, keys: l.keys.filter((x) => x.kid !== k) }; })() }); }],
    ];
    for (const [want, run] of cases) expect(reason(run()), want).toBe(want);
    expect(w.seen.size).toBe(0);
  });
  it("drift: 30 s either side is allowed", () => {
    const w = world();
    expect(reason(w.check(w.good({ iat: T0 + 30, nbf: T0 + 30, exp: T0 + 120 })))).toBe("ok");
    expect(reason(w.check(w.good({ iat: T0 - 140, nbf: T0 - 140, exp: T0 - 20 })))).toBe("ok");
  });
  it("needs a kid, uses only the list's keys (never one named in the header), EdDSA only, and the assertion typ", () => {
    const w = world();
    const l = w.list();
    const attacker = generateKeyPairSync("ed25519");
    const forged = jws("orcie-signin+jwt", { iss: CLOUD_ISSUER, aud: INSTANCE, purpose: "signin", nonce: NONCE, jti: "j".repeat(24), iat: T0, nbf: T0, exp: T0 + 60, sub: "s", email: "a@b.c", email_verified: true },
      attacker.privateKey, w.cloud.firstKid, { jwk: attacker.publicKey.export({ format: "jwk" }) });
    expect(reason(w.check(forged, { keys: l }))).toBe("signature");
    const noKid = jws("orcie-signin+jwt", { iss: CLOUD_ISSUER }, attacker.privateKey);
    expect(reason(w.check(noKid, { keys: l }))).toBe("kid");
    // The key list itself is not an assertion.
    expect(reason(w.check(w.cloud.keyList().token, { keys: l }))).toBe("typ");
    // A key the cloud has dropped from a newer list is refused from then on.
    const kid = w.cloud.addKey();
    const t = w.good({}, { kid });
    w.cloud.dropKey(kid);
    expect(reason(w.check(t))).toBe("unknown_kid");
  });
  it("a key that expired is refused even if the held list still names it", () => {
    const w = world();
    const l = w.list();
    const t = w.good();
    w.at(T0 + 7 * 24 * 3600 + 1);
    expect(reason(verifyAssertion(t, { keys: liveKeys(l, w.now()), instanceId: INSTANCE, purpose: "signin", nonce: NONCE, nowS: w.now(), useJti: () => true }))).toBe("unknown_kid");
  });
});
