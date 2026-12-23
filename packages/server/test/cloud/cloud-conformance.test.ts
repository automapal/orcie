// D92: the public fake cloud against the shared conformance checks (the real cloud runs the same ones in orcie-cloud's CI).
import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { afterAll, beforeAll, describe, it } from "vitest";
import { cloudConformance, cloudCertFlows, cloudSignedFlows, cloudInviteFlows, cloudRelayFlows, type CloudUnderTest } from "../../../contract/test/cloud-conformance.js";
import { buildCsr } from "../../src/adapters/instance-tls-csr.js";
import { startHttpTestCloud, type HttpTestCloud } from "../../src/adapters/test-cloud-http.js";

const CHAIN = "-----BEGIN CERTIFICATE-----\nQ09ORk9STUFOQ0U=\n-----END CERTIFICATE-----\n";
let off: HttpTestCloud, on: HttpTestCloud, offCloud: CloudUnderTest, onCloud: CloudUnderTest;
function under(f: HttpTestCloud, relayKey: KeyObject): CloudUnderTest {
  return { base: f.base, root: f.cloud.cloud.rootPublic, relayKey, makeCsr: (key, name) => buildCsr(createPrivateKey(key.export({ type: "pkcs8", format: "pem" })), name),
    approve: async (_url, who) => { if (!f.cloud.names.approveConnect({ sub: who.sub, email: who.email })) throw new Error("no registration is waiting for consent"); } };
}
beforeAll(async () => {
  const relayKey = generateKeyPairSync("ed25519");
  off = await startHttpTestCloud(undefined, { selfIssuer: true, uniqueIds: true, relayPublic: relayKey.publicKey }); offCloud = under(off, relayKey.privateKey);
  on = await startHttpTestCloud(undefined, { selfIssuer: true, uniqueIds: true, relayPublic: relayKey.publicKey, certs: { issue: async () => { await new Promise((r) => setTimeout(r, 300)); return CHAIN; } } }); onCloud = under(on, relayKey.privateKey);
});
afterAll(async () => { await off?.close(); await on?.close(); });
describe("the public fake cloud meets the conformance checks", () => {
  for (const c of [...cloudConformance, ...cloudSignedFlows, ...cloudInviteFlows, ...cloudRelayFlows]) it(c.name, () => c.run(offCloud));
  for (const c of cloudCertFlows) it(c.name, () => c.run(onCloud));
});
