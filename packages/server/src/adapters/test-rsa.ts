// [automapal-orcie-be-2] RSA-2048 keys for the test stand-ins (the in-process cloud's Google and securetoken issuers, the fake
// Google IdP). Making one takes ~50-100 ms of CPU, and every test server boot made three: over half of startServer's time, and the
// reason boots crawl on a loaded machine. They are throwaway test keys, so each role's key is made once per process. Tokens are still
// told apart by their kid, which stays random per instance, and each role keeps its own key.
import { generateKeyPairSync, type KeyPairKeyObjectResult } from "node:crypto";

export type TestRsaRole = "cloud-google" | "cloud-securetoken" | "fake-idp";
const made = new Map<TestRsaRole, KeyPairKeyObjectResult>();
export function testRsaKey(role: TestRsaRole): KeyPairKeyObjectResult {
  let k = made.get(role);
  if (!k) { k = generateKeyPairSync("rsa", { modulusLength: 2048 }); made.set(role, k); }
  return k;
}
