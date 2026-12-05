import { test } from "node:test";
import assert from "node:assert/strict";
import { base32, unbase32, hotp, verifyCode, stepOf, newSecret, otpauthUrl, seal, open, newRecoveryCodes, hashRecovery, RECOVERY_RE, STEP_S } from "../src/totp.ts";

test("RFC 4226 / 6238 test vectors (SHA-1, secret '12345678901234567890')", () => {
  const secret = base32(Buffer.from("12345678901234567890")); 
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => hotp(secret, i)), ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"]);
  assert.equal(hotp(secret, Math.floor(59 / 30)), "287082"); assert.equal(hotp(secret, Math.floor(1111111109 / 30)), "081804"); assert.equal(hotp(secret, Math.floor(2000000000 / 30)), "279037"); 
});
test("base32 round trip", () => { const b = Buffer.from([0, 1, 2, 250, 255, 7, 8, 9, 10, 11]); assert.deepEqual(unbase32(base32(b)), b); assert.throws(() => unbase32("not*base32")); });
test("window: current, previous and next step pass; two steps away fails, in both directions (skewed clock)", () => {
  const sec = newSecret(), now = 1_700_000_000_000, t = stepOf(now);
  for (const d of [-1, 0, 1]) assert.equal(verifyCode(sec, hotp(sec, t + d), now), t + d, String(d));
  for (const d of [-3, -2, 2, 3, 100]) assert.equal(verifyCode(sec, hotp(sec, t + d), now), null, String(d));
  assert.equal(verifyCode(sec, hotp(sec, t), now + 2 * STEP_S * 1000 + 1000), null); 
  assert.equal(verifyCode(sec, hotp(sec, t), now + 25 * 1000), t); 
});
test("codes must be exactly six digits: no letters, spaces, short, long, or numbers", () => {
  const sec = newSecret(), now = Date.now(), good = hotp(sec, stepOf(now));
  for (const bad of ["", " " + good, good + " ", good.slice(1), good + "0", "abcdef", "12345a", "１２３４５６", "0".repeat(7), 123456 as any, null as any, undefined as any, {} as any]) assert.equal(verifyCode(sec, bad, now), null, String(bad));
  assert.equal(verifyCode(sec, good, now), stepOf(now));
});
test("otpauth URL carries issuer and account but is the only place the secret appears with them", () => { const u = otpauthUrl("ABCDEFGH", "owner@x.test"); assert.match(u, /^otpauth:\/\/totp\/Orcie:owner%40x\.test\?secret=ABCDEFGH&issuer=Orcie&algorithm=SHA1&digits=6&period=30$/); });
test("sealing at rest: round trip, random IV, wrong key and tampering fail", () => {
  const s1 = seal("server-secret", "JBSWY3DPEHPK3PXP"), s2 = seal("server-secret", "JBSWY3DPEHPK3PXP"); assert.notEqual(s1, s2); assert.equal(open("server-secret", s1), "JBSWY3DPEHPK3PXP"); assert.doesNotMatch(s1, /JBSWY3DP/);
  assert.throws(() => open("other-secret", s1)); const parts = s1.split("."); parts[3] = Buffer.from("x").toString("base64"); assert.throws(() => open("server-secret", parts.join("."))); assert.throws(() => open("server-secret", "garbage"));
});
test("recovery codes: 10 distinct, well-formed, hashed with a server-keyed HMAC (case-insensitive)", () => {
  const c = newRecoveryCodes(); assert.equal(c.length, 10); assert.equal(new Set(c).size, 10); for (const x of c) assert.match(x, RECOVERY_RE);
  assert.equal(hashRecovery("s", c[0]), hashRecovery("s", c[0].toUpperCase())); assert.notEqual(hashRecovery("s", c[0]), hashRecovery("t", c[0])); assert.notEqual(hashRecovery("s", c[0]), hashRecovery("s", c[1])); assert.match(hashRecovery("s", c[0]), /^[0-9a-f]{64}$/);
});
