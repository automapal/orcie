// What the owner's Mac does (tools/cloud-root.mjs): make signing keys, seal their private halves to the cloud's wrapping key,
// and sign one list per day with the root key. Test-only; the real root key never exists in the repo.
import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeyStore, CLOUD_ISSUER } from "../src/keystore.js";
import { newWrappingKey, seal, wrappingPublicFromRaw } from "../src/seal.js";

export const rawX = (k: KeyObject): string => k.export({ format: "jwk" }).x as string;
const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");

export function makeRoot() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const signList = (payload: Record<string, unknown>, typ = "orcie-keys+jwt"): string => {
    const head = `${b64({ alg: "EdDSA", typ })}.${b64({ iss: CLOUD_ISSUER, ...payload })}`;
    return `${head}.${sign(null, Buffer.from(head), privateKey).toString("base64url")}`;
  };
  return { publicKey, signList };
}

export const TEST_NOW = 1_800_000_000;
export function makeCloud(root = makeRoot()) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-cloud-"));
  const wrap = newWrappingKey();
  const store = new KeyStore({ dbPath: join(dir, "cloud.db"), wrappingPrivatePem: wrap.privatePem, root: root.publicKey, nowMs: () => TEST_NOW * 1000 });
  const wrappingPub = wrappingPublicFromRaw(wrap.publicRaw)!;
  return { dir, wrap, store, root, wrappingPub };
}

export interface MacKey { kid: string; x: string; exp: number; sealed: string }
export function macKey(wrappingPub: KeyObject, kid: string, exp: number): MacKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { kid, x: rawX(publicKey), exp, sealed: seal(privateKey.export({ type: "pkcs8", format: "der" }) as Buffer, wrappingPub).toString("base64url") };
}

export const writeSecret = (dir: string, name: string, body: string, mode = 0o600): string => { const p = join(dir, name); writeFileSync(p, body, { mode }); return p; };
export { createPublicKey };
