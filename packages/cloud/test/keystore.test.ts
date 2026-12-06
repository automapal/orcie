import { sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyAssertion, verifyKeyList, ed25519Key } from "../../server/src/domain/cloud-signin.js";
import { KeyStore, parseList } from "../src/keystore.js";
import { newWrappingKey, seal, unseal, wrappingPublicFromRaw } from "../src/seal.js";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { macKey, makeCloud, makeRoot } from "./helpers.js";

const NOW = 1_800_000_000;
const DAY = 86_400;
const run = (c: ReturnType<typeof makeCloud>, version: number, iat: number, keys: ReturnType<typeof macKey>[], listKeys = keys) => ({
  wrapping_key_id: c.wrap.id,
  keys,
  lists: [c.root.signList({ version, iat, keys: listKeys.map((k) => ({ kid: k.kid, x: k.x, exp: k.exp })) })],
});

describe("sealed box", () => {
  it("opens only with the wrapping key it was made for", () => {
    const a = newWrappingKey(), b = newWrappingKey();
    const pubA = wrappingPublicFromRaw(a.publicRaw)!, pubB = wrappingPublicFromRaw(b.publicRaw)!;
    const box = seal(Buffer.from("secret half"), pubA);
    expect(unseal(box, createPrivateKey(a.privatePem), pubA)?.toString()).toBe("secret half");
    expect(unseal(box, createPrivateKey(b.privatePem), pubB)).toBeUndefined();
    expect(unseal(box, createPrivateKey(a.privatePem), pubB)).toBeUndefined(); // the key id is bound in
    const bad = Buffer.from(box); bad[bad.length - 1]! ^= 1;
    expect(unseal(bad, createPrivateKey(a.privatePem), pubA)).toBeUndefined();
    expect(unseal(Buffer.alloc(10), createPrivateKey(a.privatePem), pubA)).toBeUndefined();
  });
});

describe("key store import", () => {
  it("stores a run and serves the highest version whose iat has come, never a future one", () => {
    const c = makeCloud();
    const k1 = macKey(c.wrappingPub, "k1", NOW + 5 * DAY);
    const body = {
      wrapping_key_id: c.wrap.id, keys: [k1],
      lists: [0, 1, 2].map((d) => c.root.signList({ version: NOW * 100 + d, iat: NOW + d * DAY, keys: [{ kid: k1.kid, x: k1.x, exp: k1.exp }] })),
    };
    expect(c.store.importRun(body)).toEqual({ ok: true, lists: 3, keys: 1 });
    expect(c.store.currentList(NOW - 1)).toBeUndefined();
    expect(c.store.currentList(NOW)?.version).toBe(NOW * 100);
    expect(c.store.currentList(NOW + DAY + 5)?.version).toBe(NOW * 100 + 1);
    expect(c.store.currentList(NOW + 9 * DAY)?.version).toBe(NOW * 100 + 2); // later days fall back on the last list, not a future one
  });

  it("serves lists the instance's own verifier accepts, and an assertion signed with the cloud's key passes it", () => {
    const c = makeCloud();
    const k = macKey(c.wrappingPub, "k1", NOW + 6 * DAY);
    expect(c.store.importRun(run(c, NOW * 100, NOW, [k])).ok).toBe(true);
    const cur = c.store.currentList(NOW + 10)!;
    const list = verifyKeyList(cur.token, c.root.publicKey, NOW + 10);
    expect(list.ok).toBe(true);
    const sk = c.store.signingKey(NOW + 10)!;
    expect(sk.kid).toBe("k1");
    const nonce = "n".repeat(32);
    const head = `${Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "orcie-signin+jwt", kid: sk.kid })).toString("base64url")}.${Buffer.from(JSON.stringify({
      iss: "https://orcie.automapal.com", aud: "inst1", purpose: "signin", nonce, jti: "j".repeat(24), iat: NOW + 10, nbf: NOW + 10, exp: NOW + 70,
      sub: "s1", email: "a@b.co", email_verified: true, name: "A",
    })).toString("base64url")}`;
    const token = `${head}.${sign(null, Buffer.from(head), sk.key).toString("base64url")}`;
    if (!list.ok) throw new Error("unreachable");
    const r = verifyAssertion(token, { keys: list.value.keys, instanceId: "inst1", purpose: "signin", nonce, nowS: NOW + 10, useJti: () => true });
    expect(r.ok).toBe(true);
    expect(ed25519Key(k.x)).toBeDefined();
  });

  it("refuses a list the root did not sign, a wrong typ, and a key living past 8 days", () => {
    const c = makeCloud();
    const k = macKey(c.wrappingPub, "k1", NOW + 5 * DAY);
    const other = makeRoot();
    expect(c.store.importRun({ ...run(c, 1, NOW, [k]), lists: [other.signList({ version: 1, iat: NOW, keys: [{ kid: "k1", x: k.x, exp: k.exp }] })] })).toEqual({ ok: false, code: "list_invalid" });
    expect(c.store.importRun({ ...run(c, 1, NOW, [k]), lists: [c.root.signList({ version: 1, iat: NOW, keys: [{ kid: "k1", x: k.x, exp: k.exp }] }, "other+jwt")] })).toEqual({ ok: false, code: "list_invalid" });
    const long = macKey(c.wrappingPub, "k2", NOW + 9 * DAY);
    expect(c.store.importRun(run(c, 1, NOW, [long]))).toEqual({ ok: false, code: "list_invalid" });
    expect(c.store.highestVersion()).toBe(0);
    expect(parseList("not.a.token", c.root.publicKey)).toBeUndefined();
  });

  it("gives the cloud no way to get a key of its own into a signed list", () => {
    const c = makeCloud();
    const good = macKey(c.wrappingPub, "k1", NOW + 5 * DAY);
    const evil = macKey(c.wrappingPub, "evil", NOW + 5 * DAY);
    // The root signed a list naming a key the upload doesn't carry: refused.
    expect(c.store.importRun(run(c, 1, NOW, [good], [good, evil]))).toEqual({ ok: false, code: "list_key_unknown" });
    // An uploaded key whose private half doesn't match its public half is refused.
    expect(c.store.importRun(run(c, 1, NOW, [{ ...good, x: evil.x }]))).toEqual({ ok: false, code: "key_invalid" });
    // A sealed key made for another wrapping key is refused.
    const other = newWrappingKey();
    const foreign = macKey(wrappingPublicFromRaw(other.publicRaw)!, "k3", NOW + 5 * DAY);
    expect(c.store.importRun(run(c, 1, NOW, [foreign]))).toEqual({ ok: false, code: "key_invalid" });
    expect(c.store.highestVersion()).toBe(0);
    expect(c.store.signingKey(NOW)).toBeUndefined();
  });

  it("refuses a retired wrapping key", () => {
    const c = makeCloud();
    const k = macKey(c.wrappingPub, "k1", NOW + 5 * DAY);
    expect(c.store.importRun({ ...run(c, 1, NOW, [k]), wrapping_key_id: newWrappingKey().id })).toEqual({ ok: false, code: "wrapping_key_retired" });
  });

  it("only goes up: a version at or below the highest is refused, and a failed run leaves nothing behind", () => {
    const c = makeCloud();
    const k = macKey(c.wrappingPub, "k1", NOW + 5 * DAY);
    expect(c.store.importRun(run(c, 100, NOW, [k])).ok).toBe(true);
    expect(c.store.importRun(run(c, 100, NOW + 1, [k]))).toEqual({ ok: false, code: "version_not_higher" });
    expect(c.store.importRun(run(c, 99, NOW + 1, [k]))).toEqual({ ok: false, code: "version_not_higher" });
    // All or nothing: the second list is bad (not higher), so the first, valid one isn't stored either.
    const k2 = macKey(c.wrappingPub, "k2", NOW + 5 * DAY);
    const mixed = { wrapping_key_id: c.wrap.id, keys: [k2], lists: [
      c.root.signList({ version: 200, iat: NOW, keys: [{ kid: "k2", x: k2.x, exp: k2.exp }] }),
      c.root.signList({ version: 50, iat: NOW, keys: [{ kid: "k2", x: k2.x, exp: k2.exp }] }),
    ] };
    expect(c.store.importRun(mixed)).toEqual({ ok: false, code: "version_not_higher" });
    expect(c.store.highestVersion()).toBe(100);
    expect(c.store.currentList(NOW + 10)?.version).toBe(100);
    // Nor was key k2 stored: a later list naming it is refused as unknown.
    expect(c.store.importRun({ wrapping_key_id: c.wrap.id, keys: [], lists: [c.root.signList({ version: 300, iat: NOW, keys: [{ kid: "k2", x: k2.x, exp: k2.exp }] })] })).toEqual({ ok: false, code: "list_key_unknown" });
  });

  it("a revocation run outranks every pre-signed list and drops the leaked key", () => {
    const c = makeCloud();
    const leaked = macKey(c.wrappingPub, "leaked", NOW + 5 * DAY);
    const body = { wrapping_key_id: c.wrap.id, keys: [leaked], lists: [0, 1, 2].map((d) => c.root.signList({ version: NOW * 100 + d, iat: NOW + d * DAY, keys: [{ kid: "leaked", x: leaked.x, exp: leaked.exp }] })) };
    expect(c.store.importRun(body).ok).toBe(true);
    const fresh = macKey(c.wrappingPub, "fresh", NOW + 5 * DAY);
    expect(c.store.importRun({ wrapping_key_id: c.wrap.id, keys: [fresh], lists: [0, 1, 2].map((d) => c.root.signList({ version: (NOW + 60) * 100 + d, iat: NOW + 60 + d * DAY, keys: [{ kid: "fresh", x: fresh.x, exp: fresh.exp }] })) }).ok).toBe(true);
    const cur = c.store.currentList(NOW + 3 * DAY)!;
    expect(cur.version).toBe((NOW + 60) * 100 + 2);
    expect(parseList(cur.token, c.root.publicKey)!.keys.map((k) => k.kid)).toEqual(["fresh"]);
  });

  it("signingKey picks the earliest-expiring key with margin left, and none when all are about to expire", () => {
    const c = makeCloud();
    const a = macKey(c.wrappingPub, "a", NOW + 100), b = macKey(c.wrappingPub, "b", NOW + 3 * DAY);
    expect(c.store.importRun(run(c, 1, NOW, [a, b])).ok).toBe(true);
    expect(c.store.signingKey(NOW + 10)?.kid).toBe("b"); // a has under 5 minutes left
    expect(c.store.signingKey(NOW + 3 * DAY)).toBeUndefined();
    const mine = c.store.signingKey(NOW + 10)!;
    expect(createPublicKey(mine.key).export({ format: "jwk" }).x).toBe(b.x);
  });

  it("keeps working after a restart with the same wrapping key, and cannot open keys under a different one", () => {
    const c = makeCloud();
    const k = macKey(c.wrappingPub, "k1", NOW + 5 * DAY);
    expect(c.store.importRun(run(c, 1, NOW, [k])).ok).toBe(true);
    c.store.close();
    
    const again = new KeyStore({ dbPath: `${c.dir}/cloud.db`, wrappingPrivatePem: c.wrap.privatePem, root: c.root.publicKey, nowMs: () => NOW * 1000 });
    expect(again.signingKey(NOW + 10)?.kid).toBe("k1");
    again.close();
    const swapped = new KeyStore({ dbPath: `${c.dir}/cloud.db`, wrappingPrivatePem: newWrappingKey().privatePem, root: c.root.publicKey, nowMs: () => NOW * 1000 });
    expect(swapped.signingKey(NOW + 10)).toBeUndefined();
    swapped.close();
  });
});




