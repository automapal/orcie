// D92: the real cloud against the shared conformance checks (contract/test/cloud-conformance.ts). In orcie-cloud's private CI this
// is the guard that keeps the public fake honest. Author: automapal-backend-dev-2.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NAME_DOMAIN } from "@orcie/contract";
import { afterAll, beforeAll, describe, it } from "vitest";
import { cloudConformance, type CloudUnderTest } from "../../contract/test/cloud-conformance.js";
import { createGoogleClient } from "../src/google.js";
import { Invites } from "../src/invites.js";
import { KeyStore } from "../src/keystore.js";
import { Names } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { newWrappingKey, wrappingPublicFromRaw } from "../src/seal.js";
import { createCloudServer } from "../src/server.js";
import { makeFakeGoogle } from "./fake-google.js";
import { macKey, makeRoot } from "./helpers.js";

const DAY = 86_400, nowS = () => Math.floor(Date.now() / 1000);
let cloud: CloudUnderTest, close: () => Promise<void>;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "orcie-conf-")), db = join(dir, "c.db");
  const root = makeRoot(), wrap = newWrappingKey();
  const store = new KeyStore({ dbPath: db, wrappingPrivatePem: wrap.privatePem, root: root.publicKey });
  const k = macKey(wrappingPublicFromRaw(wrap.publicRaw)!, "k1", nowS() + 6 * DAY);
  store.importRun({ wrapping_key_id: wrap.id, keys: [k], lists: [root.signList({ version: nowS() * 100, iat: nowS() - 60, keys: [{ kid: "k1", x: k.x, exp: k.exp }] })] });
  const relayKey = generateKeyPairSync("ed25519"), registry = new Registry({ dbPath: db });
  const names = new Names({ dbPath: db, registry, origin: "http://127.0.0.1", nameDomain: NAME_DOMAIN, relayPublic: relayKey.publicKey });
  const invites = new Invites({ dbPath: db, registry, names });
  const secret = randomBytes(8).toString("hex"), g = makeFakeGoogle({ clientId: "1234567890-conformance.apps.googleusercontent.com", secret, nowS });
  const { server } = createCloudServer({ store, registry, names, invites, google: createGoogleClient({ clientId: "1234567890-conformance.apps.googleusercontent.com", clientSecret: () => secret, doFetch: g.doFetch }) } as never);
  const http = server as Server;
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  cloud = { base: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, root: root.publicKey };
  close = async () => { await new Promise((r) => http.close(r)); invites.close(); names.close(); registry.close(); store.close(); rmSync(dir, { recursive: true, force: true }); };
});
afterAll(async () => { await close?.(); });
describe("the real cloud meets the conformance checks", () => { for (const c of cloudConformance) it(c.name, () => c.run(cloud)); });
