// Sealing the signing keys' private halves (lead's ruling, docs/design/cloud-connect.md). The owner's Mac seals each Ed25519 seed
// to the cloud's wrapping public key; only the cloud's wrapping private key opens it. node:crypto only.
//   plaintext  the 32-byte Ed25519 seed
//   key        HKDF-SHA256(ikm = X25519(eph_priv, wrap_pub), salt = eph_pub | wrap_pub, info = "orcie-c0-wrap-v1") -> 32 bytes
//   cipher     AES-256-GCM, random 12-byte nonce, 16-byte tag appended to ct
//   AAD        "orcie-c0-wrap-v1\n<kid>\n<wkid>\n<exp>": a seal never opens under another kid, wrapping key or expiry
//   output     {v:1, wkid, epk, nonce, ct}, the last three base64url
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from "node:crypto";

export const SEAL_INFO = "orcie-c0-wrap-v1";
export interface Sealed { readonly v: 1; readonly wkid: string; readonly epk: string; readonly nonce: string; readonly ct: string }

const rawPublic = (k: KeyObject): Buffer => Buffer.from(k.export({ format: "jwk" }).x as string, "base64url");
const x25519Public = (raw: Buffer): KeyObject => createPublicKey({ key: { kty: "OKP", crv: "X25519", x: raw.toString("base64url") }, format: "jwk" });
const B64U = /^[A-Za-z0-9_-]+$/;

/** The id of a wrapping public key: the first 16 bytes of its SHA-256, base64url. */
export const wrappingKeyId = (pub: KeyObject): string => createHash("sha256").update(rawPublic(pub)).digest().subarray(0, 16).toString("base64url");

export function newWrappingKey(): { privatePem: string; publicRaw: string; id: string } {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return { privatePem: privateKey.export({ type: "pkcs8", format: "pem" }) as string, publicRaw: rawPublic(publicKey).toString("base64url"), id: wrappingKeyId(publicKey) };
}

export function wrappingPublicFromRaw(x: string): KeyObject | undefined {
  if (!B64U.test(x) || Buffer.from(x, "base64url").length !== 32) return undefined;
  try { return x25519Public(Buffer.from(x, "base64url")); } catch { return undefined; }
}

const aad = (kid: string, wkid: string, exp: number): Buffer => Buffer.from(`${SEAL_INFO}\n${kid}\n${wkid}\n${exp}`);
const derive = (shared: Buffer, eph: Buffer, wrap: Buffer): Buffer => Buffer.from(hkdfSync("sha256", shared, Buffer.concat([eph, wrap]), Buffer.from(SEAL_INFO), 32));

/** `fixed` is for the shared test vector only; real seals use a fresh ephemeral key and a random nonce. */
export function seal(seed: Buffer, o: { kid: string; exp: number }, wrappingPublic: KeyObject, fixed?: { ephemeralPrivate: KeyObject; nonce: Buffer }): Sealed {
  if (seed.length !== 32) throw new Error("seed must be 32 bytes");
  const wkid = wrappingKeyId(wrappingPublic);
  const eph = fixed ? { privateKey: fixed.ephemeralPrivate, publicKey: createPublicKey(fixed.ephemeralPrivate) } : generateKeyPairSync("x25519");
  const epk = rawPublic(eph.publicKey);
  const key = derive(diffieHellman({ privateKey: eph.privateKey, publicKey: wrappingPublic }), epk, rawPublic(wrappingPublic));
  const nonce = fixed?.nonce ?? randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(aad(o.kid, wkid, o.exp));
  const ct = Buffer.concat([c.update(seed), c.final(), c.getAuthTag()]);
  return { v: 1, wkid, epk: epk.toString("base64url"), nonce: nonce.toString("base64url"), ct: ct.toString("base64url") };
}

export type UnsealCode = "malformed" | "wrapping_key_retired" | "failed";

/** The seed, or a code. A failed decryption never says why. */
export function unseal(s: unknown, o: { kid: string; exp: number }, wrappingPrivate: KeyObject, wrappingPublic: KeyObject): { ok: true; seed: Buffer } | { ok: false; code: UnsealCode } {
  if (typeof s !== "object" || s === null) return { ok: false, code: "malformed" };
  const b = s as Record<string, unknown>;
  if (b["v"] !== 1) return { ok: false, code: "wrapping_key_retired" }; // an unknown version is refused like a retired key
  if (typeof b["wkid"] !== "string" || typeof b["epk"] !== "string" || typeof b["nonce"] !== "string" || typeof b["ct"] !== "string") return { ok: false, code: "malformed" };
  if (![b["epk"], b["nonce"], b["ct"]].every((v) => B64U.test(v as string))) return { ok: false, code: "malformed" };
  const wkid = wrappingKeyId(wrappingPublic);
  if (b["wkid"] !== wkid) return { ok: false, code: "wrapping_key_retired" };
  try {
    const epk = Buffer.from(b["epk"], "base64url"), nonce = Buffer.from(b["nonce"], "base64url"), ct = Buffer.from(b["ct"], "base64url");
    if (epk.length !== 32 || nonce.length !== 12 || ct.length !== 32 + 16) return { ok: false, code: "failed" };
    const key = derive(diffieHellman({ privateKey: wrappingPrivate, publicKey: x25519Public(epk) }), epk, rawPublic(wrappingPublic));
    const d = createDecipheriv("aes-256-gcm", key, nonce);
    d.setAAD(aad(o.kid, wkid, o.exp));
    d.setAuthTag(ct.subarray(32));
    return { ok: true, seed: Buffer.concat([d.update(ct.subarray(0, 32)), d.final()]) };
  } catch { return { ok: false, code: "failed" }; }
}

export const loadWrappingPrivate = (pem: string): KeyObject => createPrivateKey(pem);

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
/** The Ed25519 private key for a 32-byte seed. */
export const ed25519FromSeed = (seed: Buffer): KeyObject => createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
