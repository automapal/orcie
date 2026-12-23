// [automapal-orcie-be-2] The test stand-ins' RSA keys are made once per process and role (they were 3 keygens per server boot).
import { describe, expect, it } from "vitest";
import { testRsaKey } from "../../src/adapters/test-rsa.js";
import { createFakeIdp } from "../../src/adapters/google-idp.js";

describe("testRsaKey", () => {
  it("gives the same RSA-2048 key for a role every time, and a different key to each role", () => {
    const g = testRsaKey("cloud-google");
    expect(testRsaKey("cloud-google")).toBe(g);
    expect(g.publicKey.asymmetricKeyDetails?.modulusLength).toBe(2048);
    const keys = (["cloud-google", "cloud-securetoken", "fake-idp"] as const).map((r) => testRsaKey(r).publicKey.export({ type: "spki", format: "pem" }));
    expect(new Set(keys).size).toBe(3);
  });
  it("two fake issuers in one process still refuse each other's tokens: they share the key, not the kid", async () => {
    const now = () => new Date();
    const a = createFakeIdp({ now }), b = createFakeIdp({ now });
    const [ka] = [...(await a.keys()).keys()], [kb] = [...(await b.keys()).keys()];
    expect(ka).not.toBe(kb); // a token is checked against the issuer's key for its kid, so b has no key for a's tokens
    expect((await b.keys()).has(ka!)).toBe(false);
  });
});
