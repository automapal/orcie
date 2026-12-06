// Sealed box for the signing keys' private halves. The Mac (tools/cloud-root.mjs) seals each one to the cloud's wrapping
// public key; only the cloud's wrapping private key opens it. X25519 ephemeral key, HKDF-SHA256, AES-256-GCM.
// Format: ephemeral public key (32 raw bytes) | iv (12) | ciphertext | tag (16). The wrapping key id is bound in as AAD, so a
// box made for one wrapping key never opens under another.
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from "node:crypto";

const INFO = Buffer.from("orcie-cloud-seal-v1");
const rawPublic = (k: KeyObject): Buffer => Buffer.from(k.export({ format: "jwk" }).x as string, "base64url");
const publicFromRaw = (raw: Buffer): KeyObject => createPublicKey({ key: { kty: "OKP", crv: "X25519", x: raw.toString("base64url") }, format: "jwk" });

/** The id of a wrapping public key: the first 16 bytes of its SHA-256, base64url. Stored with every sealed key. */
export const wrappingKeyId = (pub: KeyObject): string => createHash("sha256").update(rawPublic(pub)).digest().subarray(0, 16).toString("base64url");

export function newWrappingKey(): { privatePem: string; publicRaw: string; id: string } {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return { privatePem: privateKey.export({ type: "pkcs8", format: "pem" }) as string, publicRaw: rawPublic(publicKey).toString("base64url"), id: wrappingKeyId(publicKey) };
}

export function wrappingPublicFromRaw(x: string): KeyObject | undefined {
  const raw = Buffer.from(x, "base64url");
  if (raw.length !== 32 || !/^[A-Za-z0-9_-]+$/.test(x)) return undefined;
  try { return publicFromRaw(raw); } catch { return undefined; }
}

const keyFor = (shared: Buffer, eph: Buffer, wrapId: string): Buffer => Buffer.from(hkdfSync("sha256", shared, eph, Buffer.concat([INFO, Buffer.from(wrapId)]), 32));

export function seal(plain: Buffer, wrappingPublic: KeyObject): Buffer {
  const id = wrappingKeyId(wrappingPublic);
  const eph = generateKeyPairSync("x25519");
  const ephRaw = rawPublic(eph.publicKey);
  const key = keyFor(diffieHellman({ privateKey: eph.privateKey, publicKey: wrappingPublic }), ephRaw, id);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(id));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([ephRaw, iv, ct, c.getAuthTag()]);
}

/** The plain bytes, or undefined when the box is malformed or wasn't made for this key. */
export function unseal(box: Buffer, wrappingPrivate: KeyObject, wrappingPublic: KeyObject): Buffer | undefined {
  if (box.length < 32 + 12 + 16) return undefined;
  const id = wrappingKeyId(wrappingPublic);
  try {
    const eph = box.subarray(0, 32);
    const key = keyFor(diffieHellman({ privateKey: wrappingPrivate, publicKey: publicFromRaw(Buffer.from(eph)) }), Buffer.from(eph), id);
    const d = createDecipheriv("aes-256-gcm", key, box.subarray(32, 44));
    d.setAAD(Buffer.from(id));
    d.setAuthTag(box.subarray(box.length - 16));
    return Buffer.concat([d.update(box.subarray(44, box.length - 16)), d.final()]);
  } catch { return undefined; }
}

export const loadWrappingPrivate = (pem: string): KeyObject => createPrivateKey(pem);
