// Sealing a signing key's private half to the cloud's wrapping key (lead's ruling, 2026-12-05; cloud-connect.md C0). The
// Mac (tools/cloud-root.mjs) seals; the cloud (packages/cloud/src/seal.ts) opens. Both must match byte for byte, which
// packages/contract's SEAL_VECTOR checks.
//
//   plaintext  the 32-byte Ed25519 seed
//   key        HKDF-SHA256(ikm = X25519(eph, wrap), salt = eph_pub || wrap_pub, info = "orcie-c0-wrap-v1"), 32 bytes
//   cipher     AES-256-GCM, 12-byte nonce, the 16-byte tag appended to the ciphertext
//   AAD        "orcie-c0-wrap-v1\n<kid>\n<wkid>\n<exp>", so a seal moved to another kid or exp doesn't open
//   output     {v: 1, wkid, epk, nonce, ct}, base64url; wkid = the first 16 bytes of SHA-256(wrap_pub), base64url
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";

const INFO = "orcie-c0-wrap-v1";
const b64u = (b) => Buffer.from(b).toString("base64url");
const raw32 = (s, what) => { const b = Buffer.from(String(s), "base64url"); if (b.length !== 32 || b.toString("base64url") !== s) throw new Error(`${what} must be 32 bytes, base64url`); return b; };
const x25519Pub = (raw) => createPublicKey({ key: { kty: "OKP", crv: "X25519", x: b64u(raw) }, format: "jwk" });
const X25519_PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex"); // RFC 8410 prefix for a raw private key
const x25519Priv = (raw) => createPrivateKey({ key: Buffer.concat([X25519_PKCS8, raw]), format: "der", type: "pkcs8" });

export const wrappingKeyId = (wrapPubB64u) => b64u(createHash("sha256").update(raw32(wrapPubB64u, "the wrapping key")).digest().subarray(0, 16));
const aad = (kid, wkid, exp) => Buffer.from(`${INFO}\n${kid}\n${wkid}\n${exp}`);
const derive = (shared, epkRaw, wrapRaw) => Buffer.from(hkdfSync("sha256", shared, Buffer.concat([epkRaw, wrapRaw]), Buffer.from(INFO), 32));

/** Seals `seed` (32 bytes) for key `kid` expiring at `exp` to the wrapping public key. `fixed` (tests only): {ephPriv, nonce}. */
export function seal({ seed, kid, exp, wrapPub, fixed }) {
  const wrapRaw = raw32(wrapPub, "the wrapping key");
  if (!Buffer.isBuffer(seed) || seed.length !== 32) throw new Error("the seed must be 32 bytes");
  const wkid = wrappingKeyId(wrapPub);
  const eph = fixed?.ephPriv ? x25519Priv(raw32(fixed.ephPriv, "the ephemeral key")) : generateKeyPairSync("x25519").privateKey;
  const epkRaw = Buffer.from(createPublicKey(eph).export({ format: "jwk" }).x, "base64url");
  const shared = diffieHellman({ privateKey: eph, publicKey: x25519Pub(wrapRaw) });
  const nonce = fixed?.nonce ? Buffer.from(fixed.nonce, "base64url") : randomBytes(12);
  if (nonce.length !== 12) throw new Error("the nonce must be 12 bytes");
  const c = createCipheriv("aes-256-gcm", derive(shared, epkRaw, wrapRaw), nonce);
  c.setAAD(aad(kid, wkid, exp));
  const ct = Buffer.concat([c.update(seed), c.final(), c.getAuthTag()]);
  return { v: 1, wkid, epk: b64u(epkRaw), nonce: b64u(nonce), ct: b64u(ct) };
}

/** Opens a seal with the wrapping private key: the cloud's side, here only so the Mac's tests can round-trip. */
export function open({ sealed, kid, exp, wrapPriv }) {
  const priv = x25519Priv(raw32(wrapPriv, "the wrapping private key"));
  const wrapRaw = Buffer.from(createPublicKey(priv).export({ format: "jwk" }).x, "base64url");
  if (sealed.v !== 1 || sealed.wkid !== wrappingKeyId(b64u(wrapRaw))) throw new Error("wrapping_key_retired");
  const epkRaw = raw32(sealed.epk, "epk");
  const shared = diffieHellman({ privateKey: priv, publicKey: x25519Pub(epkRaw) });
  const ct = Buffer.from(sealed.ct, "base64url");
  const d = createDecipheriv("aes-256-gcm", derive(shared, epkRaw, wrapRaw), Buffer.from(sealed.nonce, "base64url"));
  d.setAAD(aad(kid, sealed.wkid, exp));
  d.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
}

/** A fresh Ed25519 signing key: {kid, x, seed}. */
export function newSigningKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { kid: b64u(randomBytes(9)), x: publicKey.export({ format: "jwk" }).x, seed: Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url") };
}
