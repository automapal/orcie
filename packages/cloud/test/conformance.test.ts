// D92: the real cloud against the shared conformance checks (contract/conformance/cloud-conformance.ts). In orcie-cloud's private CI this
// is the guard that keeps the public fake honest. One cloud has certificates off (the route is closed), one has them on with an ACME
// stand-in. Author: automapal-backend-dev-2.
import { createPrivateKey, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NAME_DOMAIN } from "@orcie/contract";
import { afterAll, beforeAll, describe, it } from "vitest";
import { buildCsr, cloudCertFlows, cloudConformance, cloudInviteFlows, cloudRelayFlows, cloudSignedFlows, type CloudUnderTest } from "./public.js";
import { CertOrders } from "../src/cert-orders.js";
import { createGoogleClient } from "../src/google.js";
import { Invites } from "../src/invites.js";
import { KeyStore } from "../src/keystore.js";
import { Names } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { newWrappingKey, wrappingPublicFromRaw } from "../src/seal.js";
import { createCloudServer } from "../src/server.js";
import { FLOW_COOKIE } from "../src/web.js";
import { makeFakeGoogle } from "./fake-google.js";
import { macKey, makeRoot } from "./helpers.js";

const DAY = 86_400, nowS = () => Math.floor(Date.now() / 1000);
const CLIENT = "1234567890-conformance.apps.googleusercontent.com";
const CHAIN = "-----BEGIN CERTIFICATE-----\nQ09ORk9STUFOQ0U=\n-----END CERTIFICATE-----\n";

async function startReal(withCerts: boolean): Promise<{ cloud: CloudUnderTest; close: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), "orcie-conf-")), db = join(dir, "c.db");
  // The approve links carry the cloud's origin, so its port is chosen before the server is built.
  const port = await new Promise<number>((r) => { const t = createNetServer(); t.listen(0, "127.0.0.1", () => { const p = (t.address() as AddressInfo).port; t.close(() => r(p)); }); });
  const origin = `http://127.0.0.1:${port}`;
  const root = makeRoot(), wrap = newWrappingKey();
  const store = new KeyStore({ dbPath: db, wrappingPrivatePem: wrap.privatePem, root: root.publicKey, issuer: origin });
  const k = macKey(wrappingPublicFromRaw(wrap.publicRaw)!, "k1", nowS() + 6 * DAY);
  store.importRun({ wrapping_key_id: wrap.id, keys: [k], lists: [root.signList({ iss: origin, version: nowS() * 100, iat: nowS() - 60, keys: [{ kid: "k1", x: k.x, exp: k.exp }] })] });
  const relayKey = generateKeyPairSync("ed25519"), registry = new Registry({ dbPath: db });
  const certs = withCerts ? new CertOrders({ dns: { addTxt: async () => "rec", removeRecord: async () => undefined }, acme: { order: async () => { await new Promise((r) => setTimeout(r, 300)); return CHAIN; }, revoke: async () => undefined } }) : undefined;
  const names = new Names({ dbPath: db, registry, origin, nameDomain: NAME_DOMAIN, relayPublic: relayKey.publicKey, onNameGone: (n) => { void certs?.revokeName(`${n}.${NAME_DOMAIN}`); } });
  const invites = new Invites({ dbPath: db, registry, names });
  const secret = randomBytes(8).toString("hex"), g = makeFakeGoogle({ clientId: CLIENT, secret, nowS });
  const { server } = createCloudServer({ store, registry, names, invites, ...(certs ? { certs } : {}), publicOrigin: origin, subSecret: randomBytes(32), nameDomain: NAME_DOMAIN, ratePerMinute: 100_000, google: createGoogleClient({ clientId: CLIENT, clientSecret: () => secret, doFetch: g.doFetch }) } as never);
  const http = server as Server;
  await new Promise<void>((r) => http.listen(port, "127.0.0.1", r));
  // The owner's consent: the cloud's link, Google's consent (the fake), back to the cloud's callback.
  const approve: NonNullable<CloudUnderTest["approve"]> = async (approveUrl, who) => {
    const start = await fetch(approveUrl, { redirect: "manual" });
    const cookie = new RegExp(`${FLOW_COOKIE}=([^;]+)`).exec(start.headers.get("set-cookie") ?? "")?.[1];
    if (start.status !== 302 || !cookie) throw new Error(`the approve link answered ${start.status}`);
    const back = await fetch(`${origin}/auth/google/callback?${new URLSearchParams(g.consent(start.headers.get("location")!, who))}`, { headers: { cookie: `${FLOW_COOKIE}=${cookie}` } });
    if (back.status !== 200) throw new Error(`the callback answered ${back.status}`);
  };
  return {
    cloud: { base: origin, root: root.publicKey, approve, relayKey: relayKey.privateKey, makeCsr: (key: KeyObject, name: string) => buildCsr(createPrivateKey(key.export({ type: "pkcs8", format: "pem" })), name) },
    close: async () => { await new Promise((r) => http.close(r)); invites.close(); names.close(); registry.close(); store.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

let off: Awaited<ReturnType<typeof startReal>>, on: Awaited<ReturnType<typeof startReal>>;
beforeAll(async () => { off = await startReal(false); on = await startReal(true); });
afterAll(async () => { await off?.close(); await on?.close(); });
describe("the real cloud meets the conformance checks", () => {
  for (const c of [...cloudConformance, ...cloudSignedFlows, ...cloudInviteFlows, ...cloudRelayFlows]) it(c.name, () => c.run(off.cloud));
  for (const c of cloudCertFlows) it(c.name, () => c.run(on.cloud));
});
