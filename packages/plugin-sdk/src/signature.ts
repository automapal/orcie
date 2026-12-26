// #1440 slice 1: package signatures (docs/design/plugin-host.md §8). The author signs the package's SHA-256 with its id and
// version (Ed25519); Orcie counter-signs the same plus the author's key after review. Signatures are checked, not required:
//   - both valid: "verified"; the author's only: "unverified"; no `.sig`: "unsigned" (installable, with a warning).
//   - a bad author signature or a malformed `.sig` is a refusal: a package that claims an author and can't prove it is never
//     shown as merely unsigned.
//   - a bad or unknown Orcie signature drops to "unverified", with the reason.
//   - once an author key is pinned (first install), an unsigned package or another key is refused. [automapal-orcie-be]
import { createHash, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { PLUGIN_LIMITS, pluginAuthorMessage, pluginOrcieMessage, type PluginBadge, type PluginSignatureFile } from "@orcie/contract";

/** A current key of the Orcie plugin key list (`PLUGIN_KEY_LIST_TYP`); the list itself is fetched and checked by the host. */
export interface OrciePluginKey { readonly kid: string; readonly key: KeyObject }
export type SignatureCheck =
  | { ok: true; badge: PluginBadge; authorKey?: string; orcieKid?: string; reason?: string }
  | { ok: false; code: string; detail: string };

const B64U = /^[A-Za-z0-9_-]+$/;
const KID = /^[A-Za-z0-9_-]{1,64}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const sig64 = (s: unknown): Buffer | undefined => {
  if (typeof s !== "string" || !B64U.test(s)) return undefined;
  const b = Buffer.from(s, "base64url");
  return b.length === 64 && b.toString("base64url") === s ? b : undefined;
};

export const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** An Ed25519 public key from its raw 32 bytes in base64url (the form in `.sig` files and key lists). */
export function ed25519PublicKey(x: string): KeyObject | undefined {
  if (typeof x !== "string" || !B64U.test(x)) return undefined;
  const raw = Buffer.from(x, "base64url");
  if (raw.length !== 32 || raw.toString("base64url") !== x) return undefined;
  try { return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }); } catch { return undefined; }
}
/** The raw base64url form of an Ed25519 key (public, or the public half of a private one). */
export function ed25519Raw(key: KeyObject): string {
  const pub = key.type === "private" ? createPublicKey(key) : key;
  const jwk = pub.export({ format: "jwk" });
  if (jwk.crv !== "Ed25519" || typeof jwk.x !== "string") throw new Error("not an Ed25519 key");
  return jwk.x;
}

/** Parses a `.sig` file's bytes; undefined if it isn't exactly the v1 form. */
export function parseSignatureFile(bytes: Uint8Array): PluginSignatureFile | undefined {
  if (bytes.length > PLUGIN_LIMITS.signatureBytes) return undefined;
  let v: unknown;
  try { v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return undefined; }
  if (!isObj(v) || !onlyKeys(v, ["v", "author", "orcie"]) || v["v"] !== 1) return undefined;
  const a = v["author"], o = v["orcie"];
  if (!isObj(a) || !onlyKeys(a, ["key", "sig"]) || typeof a["key"] !== "string" || typeof a["sig"] !== "string") return undefined;
  if (o !== undefined && (!isObj(o) || !onlyKeys(o, ["kid", "sig"]) || typeof o["kid"] !== "string" || typeof o["sig"] !== "string")) return undefined;
  return v as unknown as PluginSignatureFile;
}

/**
 * Checks a package's signatures. `digest` is the SHA-256 (hex) of the package file exactly as uploaded; `id` and `version`
 * come from its validated manifest. `signature` is the `.sig` file's bytes, if there is one.
 */
export function verifyPackageSignatures(o: {
  id: string; version: string; digest: string; signature?: Uint8Array;
  orcieKeys?: readonly OrciePluginKey[]; pinnedAuthorKey?: string;
}): SignatureCheck {
  if (o.signature === undefined) {
    if (o.pinnedAuthorKey !== undefined) return { ok: false, code: "author_key_missing", detail: "this plugin was installed signed by its author, and this package isn't signed" };
    return { ok: true, badge: "unsigned" };
  }
  const f = parseSignatureFile(o.signature);
  if (!f) return { ok: false, code: "signature_malformed", detail: "the signature file isn't a valid v1 plugin signature" };
  const authorKey = ed25519PublicKey(f.author.key);
  const authorSig = sig64(f.author.sig);
  if (!authorKey || !authorSig) return { ok: false, code: "signature_malformed", detail: "the author key or signature isn't valid Ed25519" };
  if (!verify(null, Buffer.from(pluginAuthorMessage(o.id, o.version, o.digest)), authorKey, authorSig)) {
    return { ok: false, code: "author_signature_invalid", detail: "the author's signature doesn't match this package" };
  }
  if (o.pinnedAuthorKey !== undefined && o.pinnedAuthorKey !== f.author.key) {
    return { ok: false, code: "author_key_changed", detail: "this package is signed by a different author key than the installed version" };
  }
  if (!f.orcie) return { ok: true, badge: "unverified", authorKey: f.author.key };
  const unverified = (reason: string): SignatureCheck => ({ ok: true, badge: "unverified", authorKey: f.author.key, reason });
  const kid = f.orcie.kid;
  const key = KID.test(kid) ? (o.orcieKeys ?? []).find((k) => k.kid === kid) : undefined;
  if (!key) return unverified("orcie_unknown_kid");
  const orcieSig = sig64(f.orcie.sig);
  if (!orcieSig || !verify(null, Buffer.from(pluginOrcieMessage(o.id, o.version, o.digest, f.author.key)), key.key, orcieSig)) {
    return unverified("orcie_signature_invalid");
  }
  return { ok: true, badge: "verified", authorKey: f.author.key, orcieKid: kid };
}

/** The author's side: signs a package file (the exact bytes that will be uploaded) and returns the `.sig` contents. */
export function signPackage(o: { id: string; version: string; bytes: Uint8Array; privateKey: KeyObject }): PluginSignatureFile {
  const digest = sha256Hex(o.bytes);
  const sig = sign(null, Buffer.from(pluginAuthorMessage(o.id, o.version, digest)), o.privateKey).toString("base64url");
  return { v: 1, author: { key: ed25519Raw(o.privateKey), sig } };
}

/** Orcie's side, after review: adds the counter-signature to an author-signed `.sig`. */
export function countersignPackage(o: { id: string; version: string; bytes: Uint8Array; signature: PluginSignatureFile; kid: string; privateKey: KeyObject }): PluginSignatureFile {
  if (!KID.test(o.kid)) throw new Error("bad kid");
  const digest = sha256Hex(o.bytes);
  const sig = sign(null, Buffer.from(pluginOrcieMessage(o.id, o.version, digest, o.signature.author.key)), o.privateKey).toString("base64url");
  return { v: 1, author: o.signature.author, orcie: { kid: o.kid, sig } };
}

/** A `.sig` file's bytes, as `checkPackage` reads them. */
export const encodeSignatureFile = (f: PluginSignatureFile): Uint8Array => Buffer.from(`${JSON.stringify(f)}\n`);
