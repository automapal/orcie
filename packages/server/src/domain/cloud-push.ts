// [automapal-orcie-fe-3] Q150c (#2038 §5): the instance's checks on a chat push envelope from the cloud. Pure: no I/O.
//
// The cloud relays a shared-mode chat event (or a pairing message) over the tunnel with a compact JWS, `typ:
// orcie-chat-push+jwt`, EdDSA only, `kid` required and one of the live C0 signing keys. Claims: `iss` the cloud, `aud` this
// instance's id, `jti` used once (kept until it expires), `iat`/`exp` at most 60 s apart (30 s drift), `kind` event or pair,
// `provider`, `space`, `binding_ref` (required on an event, absent on a pair) and `body_sha256`, the hex hash of the body
// bytes that came with it. Any failed check is a refusal with a short reason; there is no weaker fallback.
import { createHash, timingSafeEqual, verify } from "node:crypto";
import { CLOUD_ISSUER, DRIFT_S, INSTANCE, JTI, KID, parseJws, type Checked, type CloudKey } from "./cloud-signin.js";

export const CHAT_PUSH_TYP = "orcie-chat-push+jwt";
export const PUSH_MAX_LIFETIME_S = 60;
const TOKEN = /^[A-Za-z0-9_.:/@-]{1,256}$/;
const HEX64 = /^[0-9a-f]{64}$/;

export type PushKind = "event" | "pair";
export interface PushClaims {
  readonly jti: string;
  readonly exp: number;
  readonly kind: PushKind;
  readonly provider: string;
  readonly space: string;
  /** Set on an event, unset on a pair. */
  readonly bindingRef?: string;
}

const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const int = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** The envelope's claims, if every §5 check passes. The jti is spent last, so a refused envelope never uses one up. */
export function verifyPushEnvelope(token: string, body: Buffer, o: { keys: readonly CloudKey[]; instanceId: string; nowS: number; useJti(jti: string, exp: number): boolean; issuer?: string }): Checked<PushClaims> {
  const p = parseJws(token, CHAT_PUSH_TYP);
  if (!p.ok) return p;
  const kid = p.value.header["kid"];
  if (typeof kid !== "string" || !KID.test(kid)) return no("kid");
  const key = o.keys.find((k) => k.kid === kid && k.exp > o.nowS);
  if (!key) return no("unknown_kid");
  if (!verify(null, p.value.signed, key.key, p.value.sig)) return no("signature");
  const b = p.value.payload;
  if (b["iss"] !== (o.issuer ?? CLOUD_ISSUER)) return no("iss");
  if (!INSTANCE.test(o.instanceId) || b["aud"] !== o.instanceId) return no("aud");
  const { iat, exp } = b;
  if (!int(iat) || !int(exp)) return no("time");
  if (exp <= iat || exp - iat > PUSH_MAX_LIFETIME_S) return no("lifetime");
  if (iat > o.nowS + DRIFT_S) return no("not_yet_valid");
  if (exp + DRIFT_S <= o.nowS) return no("expired");
  const jti = b["jti"];
  if (typeof jti !== "string" || !JTI.test(jti)) return no("jti");
  const kind = b["kind"];
  if (kind !== "event" && kind !== "pair") return no("kind");
  const provider = b["provider"], space = b["space"], ref = b["binding_ref"];
  if (typeof provider !== "string" || !TOKEN.test(provider)) return no("provider");
  if (typeof space !== "string" || !TOKEN.test(space)) return no("space");
  if (kind === "event" ? typeof ref !== "string" || !TOKEN.test(ref) : ref !== undefined) return no("binding_ref");
  const hash = b["body_sha256"];
  if (typeof hash !== "string" || !HEX64.test(hash)) return no("body_sha256");
  if (!timingSafeEqual(Buffer.from(hash, "hex"), createHash("sha256").update(body).digest())) return no("body_sha256");
  if (!o.useJti(jti, exp + DRIFT_S)) return no("replay");
  return { ok: true, value: { jti, exp, kind, provider, space, ...(kind === "event" ? { bindingRef: ref as string } : {}) } };
}
