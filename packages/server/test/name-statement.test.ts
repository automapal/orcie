// D101 (c4-rooms.md §3.2, test 2): the instance's check on the cloud's name statement. Accepted only when a key from a live
// root-signed list signed it for the name asked; every other case is refused with its own reason.
import { generateKeyPairSync } from "node:crypto";
import { NAME_STATEMENT_TTL_S } from "@orcie/contract";
import { describe, expect, it } from "vitest";
import { createTestCloud, jws } from "../src/adapters/test-cloud.js";
import { CLOUD_ISSUER, DRIFT_S, KEY_LIST_MAX_AGE_S, liveKeys, verifyKeyList, verifyNameStatement, type KeyList } from "../src/domain/cloud-signin.js";

const T0 = 1_800_000_000;
const NAME = "judy-two";
const INSTANCE = "inst_peer42";
const PEER_X = (generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x as string);

function world() {
  let now = T0;
  const cloud = createTestCloud(() => now);
  const list = (life?: number): KeyList => { const r = verifyKeyList(cloud.keyList(life ? { lifeS: life } : {}).token, cloud.rootPublic, now); if (!r.ok) throw new Error(r.reason); return r.value; };
  const check = (token: string, o: { name?: string; keys?: KeyList } = {}) => verifyNameStatement(token, { keys: liveKeys(o.keys ?? list(), now), name: o.name ?? NAME, nowS: now });
  const good = (over: Record<string, unknown> = {}, extra: { kid?: string; typ?: string } = {}) => cloud.statement({ name: NAME, instanceId: INSTANCE, publicKey: PEER_X, over, ...extra });
  return { cloud, check, good, list, at: (s: number) => { now = s; } };
}
const reason = (r: { ok: boolean; reason?: string }) => (r.ok ? "ok" : r.reason);

describe("D101: the cloud's name statement, checked by the asking Orcie", () => {
  it("accepts a statement from a live listed key and returns the instance id and key to pin", () => {
    const w = world();
    expect(w.check(w.good())).toEqual({ ok: true, value: { name: NAME, instanceId: INSTANCE, publicKey: PEER_X, iat: T0, exp: T0 + NAME_STATEMENT_TTL_S } });
  });
  it("refuses another typ (a sign-in assertion or a key list can't pass as a statement), and a statement as an assertion", () => {
    const w = world();
    expect(reason(w.check(w.good({}, { typ: "orcie-signin+jwt" })))).toBe("typ");
    expect(reason(w.check(w.cloud.keyList().token))).toBe("typ");
  });
  it("refuses a key in no live list, a key from the header, a bad signature, and a list not signed by the root", () => {
    const w = world();
    const later = w.cloud.addKey();
    const before = w.list(); // every new list carries `later`; this copy leaves it out
    const without: KeyList = { ...before, keys: before.keys.filter((k) => k.kid !== later) };
    expect(reason(w.check(w.good({}, { kid: later }), { keys: without }))).toBe("unknown_kid");
    const stranger = generateKeyPairSync("ed25519");
    const x = stranger.publicKey.export({ format: "jwk" }).x as string;
    const forged = jws("orcie-name+jwt", { iss: CLOUD_ISSUER, name: NAME, instance_id: INSTANCE, public_key: PEER_X, iat: T0, exp: T0 + 60 }, stranger.privateKey, w.cloud.firstKid, { jwk: { kty: "OKP", crv: "Ed25519", x } });
    expect(reason(w.check(forged))).toBe("signature");
    const t = w.good(); const parts = t.split(".");
    expect(reason(w.check(`${parts[0]}.${Buffer.from(JSON.stringify({ iss: CLOUD_ISSUER, name: NAME, instance_id: "inst_other", public_key: PEER_X, iat: T0, exp: T0 + 60 })).toString("base64url")}.${parts[2]}`))).toBe("signature");
    expect(verifyKeyList(w.cloud.keyList().token, stranger.publicKey, T0).ok).toBe(false);
    expect(reason(w.check(jws("orcie-name+jwt", {}, stranger.privateKey)))).toBe("kid");
  });
  it("refuses a statement for another name, another issuer, or a bad instance id or key", () => {
    const w = world();
    expect(reason(w.check(w.good(), { name: "judy-three" }))).toBe("name");
    expect(reason(w.check(w.good({ name: "Judy_Two" }), { name: "Judy_Two" }))).toBe("name");
    expect(reason(w.check(w.good({ iss: "https://evil.example" })))).toBe("iss");
    expect(reason(w.check(w.good({ instance_id: "bad id!" })))).toBe("instance_id");
    expect(reason(w.check(w.good({ public_key: "A".repeat(10) })))).toBe("public_key");
    expect(reason(w.check(w.good({ public_key: undefined })))).toBe("public_key");
  });
  it("refuses a lifetime over an hour or past the signing key's expiry, a future one, and an expired one", () => {
    const w = world();
    expect(reason(w.check(w.good({ exp: T0 + NAME_STATEMENT_TTL_S + 1 })))).toBe("lifetime");
    expect(reason(w.check(w.good({ exp: T0 })))).toBe("lifetime");
    const short = w.list(600); // every key expires 10 minutes from now
    expect(reason(w.check(w.good({ exp: T0 + 601 }), { keys: short }))).toBe("lifetime");
    expect(reason(w.check(w.good({ exp: T0 + 600 }), { keys: short }))).toBe("ok");
    expect(reason(w.check(w.good({ iat: T0 + DRIFT_S + 1, exp: T0 + DRIFT_S + 60 })))).toBe("not_yet_valid");
    const old = w.good({ iat: T0 - 3600, exp: T0 - DRIFT_S });
    expect(reason(w.check(old))).toBe("expired");
    expect(reason(w.check(w.good({ iat: "now" })))).toBe("time");
  });
  it("refuses everything once the held list is too old: no live keys", () => {
    const w = world();
    const l = w.list();
    w.at(T0 + KEY_LIST_MAX_AGE_S + 1);
    expect(reason(w.check(w.good(), { keys: l }))).toBe("unknown_kid");
  });
});
