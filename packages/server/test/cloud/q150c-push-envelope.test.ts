// [automapal-orcie-fe-3] Q150c (#2038 §5): the instance's checks on the cloud's chat push envelope, every refusal by name.
import { describe, expect, it } from "vitest";
import { createTestCloud } from "../../src/adapters/test-cloud.js";
import { DRIFT_S, liveKeys, verifyKeyList, type KeyList } from "../../src/domain/cloud-signin.js";
import { verifyPushEnvelope } from "../../src/domain/cloud-push.js";

const T0 = 1_800_000_000;
const INSTANCE = "inst_abc123";
const BODY = Buffer.from(JSON.stringify({ type: "MESSAGE", text: "hi" }));

function world() {
  let now = T0;
  const cloud = createTestCloud(() => now);
  const seen = new Set<string>();
  const useJti = (j: string) => (seen.has(j) ? false : (seen.add(j), true));
  const list = (): KeyList => { const r = verifyKeyList(cloud.keyList().token, cloud.rootPublic, now); if (!r.ok) throw new Error(r.reason); return r.value; };
  const keys = list();
  const check = (token: string, body: Buffer = BODY, instanceId = INSTANCE) => verifyPushEnvelope(token, body, { keys: liveKeys(keys, now), instanceId, nowS: now, useJti });
  const good = (o: Partial<Parameters<typeof cloud.push>[0]> = {}) => cloud.push({ instanceId: INSTANCE, body: BODY, ...o });
  return { cloud, check, good, seen, at: (s: number) => { now = s; } };
}
const reason = (r: { ok: boolean; reason?: string }) => (r.ok ? "ok" : r.reason);

describe("the chat push envelope", () => {
  it("accepts an event for this instance and names its space and binding", () => {
    const w = world();
    const r = w.check(w.good({ space: "spaces/XYZ", bindingRef: "bref_9" }));
    expect(r.ok && r.value).toMatchObject({ kind: "event", provider: "chat-test", space: "spaces/XYZ", bindingRef: "bref_9" });
    expect(w.seen.size).toBe(1);
  });
  it("accepts a pair push without a binding_ref, and refuses one with it (or an event without it)", () => {
    const w = world();
    const r = w.check(w.good({ kind: "pair" }));
    expect(r.ok && r.value.kind).toBe("pair");
    expect(r.ok && "bindingRef" in r.value).toBe(false);
    expect(reason(w.check(w.good({ kind: "pair", over: { binding_ref: "bref_1" } })))).toBe("binding_ref");
    expect(reason(w.check(w.good({ over: { binding_ref: undefined } })))).toBe("binding_ref");
    expect(reason(w.check(w.good({ over: { kind: "other" } })))).toBe("kind");
  });
  it("refuses a kid it doesn't hold, a bad kid and another key's signature", () => {
    const w = world();
    const later = w.cloud.addKey();
    expect(reason(w.check(w.good({ kid: later })))).toBe("unknown_kid");
    const tok = w.good();
    const [h, p] = tok.split(".");
    const forged = `${h}.${p}.${w.good({ kid: later }).split(".")[2]}`;
    expect(reason(w.check(forged))).toBe("signature");
    const badKid = `${Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "orcie-chat-push+jwt", kid: "bad kid" })).toString("base64url")}.${p}.${tok.split(".")[2]}`;
    expect(reason(w.check(badKid))).toBe("kid");
    expect(reason(w.check(w.good({ typ: "orcie-signin+jwt" })))).toBe("typ");
  });
  it("refuses another instance's envelope and another issuer", () => {
    const w = world();
    expect(reason(w.check(w.good({ instanceId: "inst_other" })))).toBe("aud");
    expect(reason(w.check(w.good({ over: { iss: "https://evil.example" } })))).toBe("iss");
  });
  it("refuses an expired envelope, one valid over 60 s and one from the future", () => {
    const w = world();
    const tok = w.good();
    w.at(T0 + 60 + DRIFT_S);
    expect(reason(w.check(tok))).toBe("expired");
    w.at(T0);
    expect(reason(w.check(w.good({ over: { exp: T0 + 61 } })))).toBe("lifetime");
    expect(reason(w.check(w.good({ over: { iat: T0 + DRIFT_S + 1, exp: T0 + DRIFT_S + 30 } })))).toBe("not_yet_valid");
    expect(w.seen.size).toBe(0);
  });
  it("refuses a replayed jti", () => {
    const w = world();
    const tok = w.good();
    expect(reason(w.check(tok))).toBe("ok");
    expect(reason(w.check(tok))).toBe("replay");
  });
  it("refuses a body that isn't the one hashed, and spends no jti on it", () => {
    const w = world();
    const tok = w.good();
    expect(reason(w.check(tok, Buffer.from("{}")))).toBe("body_sha256");
    expect(reason(w.check(w.good({ over: { body_sha256: "AB" } })))).toBe("body_sha256");
    expect(w.seen.size).toBe(0);
    expect(reason(w.check(tok))).toBe("ok");
  });
});
