// C1 signatures (cloud-connect.md, "C1 interface"): Ed25519 over a labelled message, so a signature made for one purpose is
// never valid for another. Keys are raw 32-byte Ed25519 public keys in base64url.
import { createPublicKey, sign, verify, type KeyObject } from "node:crypto";

export const LABEL_TUNNEL = "orcie-c1-tunnel\n";
export const LABEL_LOOKUP = "orcie-c1-lookup\n";
export const LABEL_SEEN = "orcie-c1-seen\n";
/** #2038 §5: the cloud's push to the relay's loopback listener, signed over this label and the raw body. */
export const LABEL_PUSH = "orcie-c1-push\n";

/** An Ed25519 public key from its raw 32 bytes (base64url), or undefined. */
export function rawKey(x: unknown): KeyObject | undefined {
  if (typeof x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(x) || Buffer.from(x, "base64url").length !== 32) return undefined;
  try { return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }); } catch { return undefined; }
}
export const rawOf = (k: KeyObject): string => k.export({ format: "jwk" }).x as string;

export const tunnelMessage = (challenge: string): Buffer => Buffer.from(LABEL_TUNNEL + challenge);
export const lookupMessage = (name: string, iat: number): Buffer => Buffer.from(`${LABEL_LOOKUP}${name}\n${iat}`);

/** D135: the relay tells the cloud which instances have an open tunnel. Signed over the issue time and the body's SHA-256. */
export const seenMessage = (iat: number, bodySha256Hex: string): Buffer => Buffer.from(`${LABEL_SEEN}${iat}\n${bodySha256Hex}`);

export function signWith(key: KeyObject, msg: Buffer): string { return sign(null, msg, key).toString("base64url"); }
export function verifyWith(key: KeyObject, msg: Buffer, sig: unknown): boolean {
  if (typeof sig !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(sig)) return false;
  try { return verify(null, msg, key, Buffer.from(sig, "base64url")); } catch { return false; }
}
