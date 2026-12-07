// D84: Google's own ID token, checked by the instance itself. The cloud runs Google's sign-in with Automapal's OAuth client and
// passes the token through unchanged; the owner is bound by, and later matched on, the `sub` this check accepts, never on
// anything the cloud signs. Pure: the keys come in from the caller (adapters/google-keys.ts fetches them).
//
// Rules (docs/design/d84-connect.md, QA):
//   - the header's `alg` is exactly RS256 (`none`, HS256 and everything else refused) and `kid` names a key in Google's set;
//   - `iss` is Google, `aud` is the pinned client id (a one-element array too), `azp`, if present, is the same id;
//   - `exp` in the future, `iat` at most 10 minutes old and not in the future (30 s drift), `email_verified === true`;
//   - `nonce` equals the flow's nonce (the caller spends it, once).
// Any failed check is a refusal with a short reason for the audit; there is no weaker fallback.
import { verify, type KeyObject } from "node:crypto";

/**
 * Automapal's Google OAuth client id: the `aud` of every token the instance accepts. Public (it is in every sign-in URL), not
 * a secret; the secret stays on the cloud. Pinned in the release like CLOUD_ROOT_PUBLIC; it equals the cloud's ORCIE_CLOUD_GOOGLE_CLIENT_ID.
 */
export const GOOGLE_CLIENT_ID = "504378860279-n2suloh25ueqf8i4riha8kgg43vmr4ij.apps.googleusercontent.com";
export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"] as const;
/** D84: a token older than this is refused even while Google's `exp` (an hour) still holds. */
export const ID_TOKEN_MAX_AGE_S = 10 * 60;
export const ID_TOKEN_DRIFT_S = 30;
const KID = /^[A-Za-z0-9_-]{1,128}$/;
const B64U = /^[A-Za-z0-9_-]+$/;
const SUB = /^[0-9]{1,64}$/;

export interface GoogleIdentity { readonly sub: string; readonly email: string; readonly name: string; readonly iat: number }
export type IdTokenCheck = { ok: true; value: GoogleIdentity } | { ok: false; reason: string; kid?: string };

const no = (reason: string, kid?: string): IdTokenCheck => ({ ok: false, reason, ...(kid ? { kid } : {}) });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const part = (s: string): Record<string, unknown> | undefined => {
  if (!B64U.test(s)) return undefined;
  try { const v: unknown = JSON.parse(Buffer.from(s, "base64url").toString("utf8")); return isObj(v) ? v : undefined; } catch { return undefined; }
};

/** The `kid` a token names, for the key fetcher, only when the header is well formed and asks for RS256. */
export function idTokenKid(token: string): string | undefined {
  const h = part(token.split(".")[0] ?? "");
  return h && h["alg"] === "RS256" && typeof h["kid"] === "string" && KID.test(h["kid"]) ? h["kid"] : undefined;
}

export function verifyGoogleIdToken(token: string, o: { keys: ReadonlyMap<string, KeyObject>; clientId: string; nonce: string; nowS: number }): IdTokenCheck {
  if (typeof token !== "string" || token.length > 8192) return no("format");
  const parts = token.split(".");
  if (parts.length !== 3 || !B64U.test(parts[2]!)) return no("format");
  const header = part(parts[0]!), payload = part(parts[1]!);
  if (!header || !payload) return no("format");
  if (header["alg"] !== "RS256") return no("alg");
  const kid = header["kid"];
  if (typeof kid !== "string" || !KID.test(kid)) return no("kid");
  const key = o.keys.get(kid);
  if (!key) return no("unknown_kid", kid);
  if (key.asymmetricKeyType !== "rsa") return no("key");
  if (!verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, "base64url"))) return no("signature");
  const b = payload;
  if (!GOOGLE_ISSUERS.includes(b["iss"] as (typeof GOOGLE_ISSUERS)[number])) return no("iss");
  if (!o.clientId) return no("no_client_id");
  const aud = b["aud"];
  if (!(aud === o.clientId || (Array.isArray(aud) && aud.length === 1 && aud[0] === o.clientId))) return no("aud");
  if (b["azp"] !== undefined && b["azp"] !== o.clientId) return no("azp");
  const { iat, exp } = b;
  if (!int(iat) || !int(exp) || exp <= iat) return no("time");
  if (exp + ID_TOKEN_DRIFT_S <= o.nowS) return no("expired");
  if (iat > o.nowS + ID_TOKEN_DRIFT_S) return no("not_yet_valid");
  if (o.nowS - iat > ID_TOKEN_MAX_AGE_S) return no("stale");
  if (typeof b["nonce"] !== "string" || o.nonce.length < 16 || b["nonce"] !== o.nonce) return no("nonce");
  if (b["email_verified"] !== true) return no("email_unverified");
  if (typeof b["sub"] !== "string" || !SUB.test(b["sub"])) return no("sub");
  const email = b["email"];
  if (typeof email !== "string" || email.length > 320 || !/^[^@\s]+@[^@\s]+$/.test(email)) return no("email");
  const name = typeof b["name"] === "string" && b["name"].trim() ? b["name"].trim().slice(0, 80) : email.split("@")[0]!;
  return { ok: true, value: { sub: b["sub"], email: email.toLowerCase(), name, iat } };
}
