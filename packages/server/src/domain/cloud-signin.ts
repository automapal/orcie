// C0 (D40, docs/design/cloud-connect.md): Google sign-in through the Automapal cloud, the instance's checks. Pure: no I/O.
//
// Two signed objects reach the instance, both compact JWS with EdDSA (Ed25519) only:
//   - the cloud's signing-key list, signed by the root key pinned in the release (`typ: orcie-keys+jwt`). Each key carries its
//     own expiry, at most 8 days after the list was signed; the list carries a version that only goes up.
//   - the sign-in assertion (`typ: orcie-signin+jwt`), signed by a current key of that list, `kid` required. Keys or key
//     addresses in a token header are never used. `iss` the cloud, `aud` this instance's id, `purpose` signin or link (never
//     interchangeable), the flow's nonce, `jti` used once, `exp - iat` at most 120 s, 30 s allowed for drift.
// Any failed check is a refusal with a short reason for the audit row; there is no weaker fallback.
import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { checkName, NAME_STATEMENT_TTL_S, NAME_STATEMENT_TYP } from "@orcie/contract";

export const CLOUD_ISSUER = "https://orcie.automapal.com";
export const KEY_MAX_LIFETIME_S = 8 * 24 * 3600;
export const ASSERTION_MAX_LIFETIME_S = 120;
export const DRIFT_S = 30;
/**
 * D69 (QA): a list signed more than 48 hours ago is refused, when fetched and when held. The cloud serves a list signed for each
 * day, so an instance that can't refresh for two days stops offering Google sign-in rather than trust old keys.
 */
export const KEY_LIST_MAX_AGE_S = 48 * 3600;
/**
 * D69 (QA): the lowest list version this release accepts, when fetched and when held. Versions are the signing time in Unix
 * seconds × 100 plus the day's index (tools/cloud-root.mjs). Raise it in a release after a revocation, so a list from before
 * it is refused even by an instance that holds one. 179608320000 is 2026-12-01T00:00Z: no list was signed before that.
 */
export const KEY_LIST_MIN_VERSION = 179_608_320_000;
export const KID = /^[A-Za-z0-9_-]{1,64}$/;
export const JTI = /^[A-Za-z0-9_-]{16,128}$/;
const SUB = /^[A-Za-z0-9_-]{1,255}$/;
export const INSTANCE = /^[A-Za-z0-9_-]{1,64}$/;
const B64U = /^[A-Za-z0-9_-]*$/;

export type Purpose = "signin" | "link";
export interface CloudKey { readonly kid: string; readonly key: KeyObject; /** Seconds since the epoch. */ readonly exp: number }
export interface KeyList { readonly version: number; readonly iat: number; readonly keys: readonly CloudKey[] }
export interface CloudClaims { readonly sub: string; readonly email: string; readonly emailVerified: boolean; readonly name: string; readonly jti: string; readonly exp: number }
export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** An Ed25519 public key from its raw 32 bytes (base64url). */
export function ed25519Key(x: string): KeyObject | undefined {
  if (!B64U.test(x)) return undefined;
  const raw = Buffer.from(x, "base64url");
  if (raw.length !== 32) return undefined;
  try { return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }); } catch { return undefined; }
}

/** Splits and checks a compact JWS's form; the signature is checked by the caller with the key it chooses. */
/** The shape checks every cloud JWS shares; exported for the chat push envelope (cloud-push.ts). */
export function parseJws(token: string, typ: string): Checked<{ header: Record<string, unknown>; payload: Record<string, unknown>; signed: Buffer; sig: Buffer }> {
  if (typeof token !== "string" || token.length > 16_384) return no("malformed");
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((p) => p.length > 0 && B64U.test(p))) return no("malformed");
  let header: unknown, payload: unknown;
  try { header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")); payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")); } catch { return no("malformed"); }
  if (!isObj(header) || !isObj(payload)) return no("malformed");
  if (header["alg"] !== "EdDSA") return no("alg");
  if (header["typ"] !== typ) return no("typ");
  if ("crit" in header) return no("crit");
  const sig = Buffer.from(parts[2]!, "base64url");
  if (sig.length !== 64) return no("signature");
  return { ok: true, value: { header, payload, signed: Buffer.from(`${parts[0]}.${parts[1]}`), sig } };
}

/**
 * The signing-key list, if the pinned root key signed it, every key has an expiry within 8 days of signing, it was signed at
 * most 48 hours ago and not in the future (beyond the drift), and its version is at least this release's minimum.
 */
export function verifyKeyList(token: string, root: KeyObject, nowS: number, minVersion = KEY_LIST_MIN_VERSION, issuer = CLOUD_ISSUER): Checked<KeyList> {
  const p = parseJws(token, "orcie-keys+jwt");
  if (!p.ok) return p;
  if (!verify(null, p.value.signed, root, p.value.sig)) return no("signature");
  const b = p.value.payload;
  if (b["iss"] !== issuer) return no("iss");
  if (!int(b["version"]) || b["version"] < 1) return no("version");
  if (b["version"] < minVersion) return no("version_min");
  if (!int(b["iat"]) || b["iat"] > nowS + DRIFT_S) return no("iat");
  if (b["iat"] < nowS - KEY_LIST_MAX_AGE_S) return no("stale");
  const raw = b["keys"];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) return no("keys");
  const keys: CloudKey[] = [];
  for (const k of raw) {
    if (!isObj(k) || typeof k["kid"] !== "string" || !KID.test(k["kid"]) || typeof k["x"] !== "string") return no("key");
    if (!int(k["exp"])) return no("key_exp");
    if (k["exp"] > b["iat"] + KEY_MAX_LIFETIME_S) return no("key_lifetime");
    if (keys.some((x) => x.kid === k["kid"])) return no("key_duplicate");
    const key = ed25519Key(k["x"]);
    if (!key) return no("key");
    keys.push({ kid: k["kid"], key, exp: k["exp"] });
  }
  return { ok: true, value: { version: b["version"], iat: b["iat"], keys } };
}

/**
 * Whether a newly fetched list may replace the one held: only a higher version, or the very same list again. A stale cache or
 * proxy can't bring back revoked keys.
 */
export function acceptsKeyList(held: { version: number; token: string } | undefined, next: { version: number; token: string }): boolean {
  if (!held) return true;
  return next.version > held.version || (next.version === held.version && next.token === held.token);
}

/**
 * The list's keys that haven't expired. Sign-in with Google is offered only while there is one. A held list is checked again
 * here, every time (D69): one signed over 48 hours ago, in the future beyond the drift, or below this release's minimum
 * version has no live keys.
 */
export const liveKeys = (list: KeyList | undefined, nowS: number, minVersion = KEY_LIST_MIN_VERSION): readonly CloudKey[] => {
  if (!list || list.version < minVersion || list.iat > nowS + DRIFT_S || list.iat < nowS - KEY_LIST_MAX_AGE_S) return [];
  return list.keys.filter((k) => k.exp > nowS);
};

/**
 * The sign-in assertion. `useJti` is called last, only when everything else holds: it records the id until `exp` and returns
 * false if it was seen before (single use, surviving restarts: the store is SQLite).
 */
export function verifyAssertion(token: string, o: { keys: readonly CloudKey[]; instanceId: string; purpose: Purpose; nonce: string; nowS: number; useJti(jti: string, exp: number): boolean; /** D92: the cloud's issuer, if it isn't the pinned one. */ issuer?: string }): Checked<CloudClaims> {
  const p = parseJws(token, "orcie-signin+jwt");
  if (!p.ok) return p;
  const kid = p.value.header["kid"];
  if (typeof kid !== "string" || !KID.test(kid)) return no("kid");
  const key = o.keys.find((k) => k.kid === kid && k.exp > o.nowS);
  if (!key) return no("unknown_kid");
  if (!verify(null, p.value.signed, key.key, p.value.sig)) return no("signature");
  const b = p.value.payload;
  if (b["iss"] !== (o.issuer ?? CLOUD_ISSUER)) return no("iss");
  if (!INSTANCE.test(o.instanceId) || b["aud"] !== o.instanceId) return no("aud");
  if (b["purpose"] !== o.purpose) return no("purpose");
  if (typeof b["nonce"] !== "string" || o.nonce.length < 16 || b["nonce"] !== o.nonce) return no("nonce");
  const { iat, nbf, exp } = b;
  if (!int(iat) || !int(nbf) || !int(exp)) return no("time");
  if (exp <= iat || exp - iat > ASSERTION_MAX_LIFETIME_S || nbf > exp) return no("lifetime");
  if (iat > o.nowS + DRIFT_S || nbf > o.nowS + DRIFT_S) return no("not_yet_valid");
  if (exp + DRIFT_S <= o.nowS) return no("expired");
  if (typeof b["jti"] !== "string" || !JTI.test(b["jti"])) return no("jti");
  if (typeof b["sub"] !== "string" || !SUB.test(b["sub"])) return no("sub");
  const email = b["email"];
  if (typeof email !== "string" || email.length > 320 || !/^[^@\s]+@[^@\s]+$/.test(email)) return no("email");
  if (typeof b["email_verified"] !== "boolean") return no("email_verified");
  const name = typeof b["name"] === "string" && b["name"].trim() ? b["name"].trim().slice(0, 80) : email.split("@")[0]!;
  if (!o.useJti(b["jti"], exp + DRIFT_S)) return no("replay");
  return { ok: true, value: { sub: b["sub"], email: email.toLowerCase(), emailVerified: b["email_verified"], name, jti: b["jti"], exp } };
}

export interface NameStatement { readonly name: string; readonly instanceId: string; readonly publicKey: string; readonly iat: number; readonly exp: number }

/**
 * D101 (c4-rooms.md §3.2): the cloud's name statement for `name`, checked through the same chain as a sign-in assertion: a
 * key from a live root-signed list (`liveKeys`), its `kid` required and never a key from the header. Refused: another `typ`,
 * an unknown or expired key, a bad signature, another issuer or name, a malformed instance id or public key, a lifetime over
 * an hour or past the signing key's expiry, issued in the future or expired. The caller pins `instanceId` and `publicKey`.
 */
export function verifyNameStatement(token: string, o: { keys: readonly CloudKey[]; name: string; nowS: number; issuer?: string }): Checked<NameStatement> {
  const p = parseJws(token, NAME_STATEMENT_TYP);
  if (!p.ok) return p;
  const kid = p.value.header["kid"];
  if (typeof kid !== "string" || !KID.test(kid)) return no("kid");
  const key = o.keys.find((k) => k.kid === kid && k.exp > o.nowS);
  if (!key) return no("unknown_kid");
  if (!verify(null, p.value.signed, key.key, p.value.sig)) return no("signature");
  const b = p.value.payload;
  if (b["iss"] !== (o.issuer ?? CLOUD_ISSUER)) return no("iss");
  if (b["name"] !== o.name || checkName(o.name) !== "ok") return no("name");
  const instanceId = b["instance_id"], publicKey = b["public_key"];
  if (typeof instanceId !== "string" || !INSTANCE.test(instanceId)) return no("instance_id");
  if (typeof publicKey !== "string" || !ed25519Key(publicKey)) return no("public_key");
  const { iat, exp } = b;
  if (!int(iat) || !int(exp)) return no("time");
  if (exp <= iat || exp - iat > NAME_STATEMENT_TTL_S || exp > key.exp) return no("lifetime");
  if (iat > o.nowS + DRIFT_S) return no("not_yet_valid");
  if (exp + DRIFT_S <= o.nowS) return no("expired");
  return { ok: true, value: { name: o.name, instanceId, publicKey, iat, exp } };
}
