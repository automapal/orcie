// Owner two-factor (spec 04 section 2): enrollment, verification, recovery codes and lockouts. The HTTP layer maps results
// to the contract's shapes; this module never sees a request.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { AuditLog, Clock } from "../ports.js";
import type { TwoFactorStore } from "../adapters/sqlite-twofa.js";
import { derive, keyFingerprint, type ServerKey } from "../adapters/server-key.js";
import { base32Decode, matchStep, newTotpSecret, otpauthUri } from "./totp.js";

export const LOCK_WINDOW_MS = 15 * 60_000;
export const LIMITS = { account: 5, session: 5, client: 10 } as const;
const RECOVERY_COUNT = 10;
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export type Scopes = { session: string; client: string };
export type Refusal = "bad_code" | "too_many_attempts" | "not_enrolled" | "already_enrolled" | "2fa_key_unavailable";

function seal(key: Buffer, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", derive(key, "totp-secret"), iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString("base64")).join(".");
}
function open(key: Buffer, sealed: string): string | undefined {
  try {
    const [iv, tag, body] = sealed.split(".").map((p) => Buffer.from(p, "base64"));
    const d = createDecipheriv("aes-256-gcm", derive(key, "totp-secret"), iv!);
    d.setAuthTag(tag!);
    return Buffer.concat([d.update(body!), d.final()]).toString("utf8");
  } catch { return undefined; }
}
const recoveryHash = (key: Buffer, code: string) => createHmac("sha256", derive(key, "recovery-codes")).update(code.toLowerCase().replace(/-/g, "")).digest("hex");
function newRecoveryCode(): string {
  const b = randomBytes(12);
  const s = [...b].map((x) => RECOVERY_ALPHABET[x % RECOVERY_ALPHABET.length]).join("");
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

export interface TwoFactor {
  enrolled(): boolean;
  /** Configured, public mode, or enrolled: from then on every owner session must pass it. */
  required(): boolean;
  recoveryCodesLeft(): number;
  enroll(): { ok: true; secret: string; otpauthUri: string } | { ok: false; refusal: Refusal };
  confirm(code: unknown, scopes: Scopes): { ok: true; recoveryCodes: string[] } | { ok: false; refusal: Refusal };
  verify(body: unknown, scopes: Scopes): { ok: true; method: "code" | "recovery" } | { ok: false; refusal: Refusal };
  reset(): void;
}

export function createTwoFactor(d: { store: TwoFactorStore; key: ServerKey; clock: Clock; audit: AuditLog; alwaysRequired: boolean; label?: string }): TwoFactor {
  const now = () => d.clock.now().getTime();
  const audit = (kind: string, detail = "") => d.audit.record({ kind, detail }, d.clock.now());
  const locked = (s: Scopes) => {
    const since = now() - LOCK_WINDOW_MS;
    d.store.purgeAttempts(now() - 2 * LOCK_WINDOW_MS);
    return d.store.failures("account", "owner", since) >= LIMITS.account || d.store.failures("session", s.session, since) >= LIMITS.session
      || d.store.failures("client", s.client, since) >= LIMITS.client;
  };
  const fail = (s: Scopes, what: string): { ok: false; refusal: Refusal } => {
    d.store.recordFailure([["account", "owner"], ["session", s.session], ["client", s.client]], now());
    audit("2fa.failed", what);
    if (locked(s)) audit("2fa.locked");
    return { ok: false, refusal: "bad_code" };
  };
  /** The key that sealed the stored secret, or undefined if it is missing or was replaced. Never makes a new one. */
  const keyFor = (fp: string | null) => {
    let k: Buffer | undefined;
    try { k = d.key.load(false); } catch { k = undefined; }
    if (!k || !fp || keyFingerprint(k) !== fp) { audit("2fa.key_unavailable", k ? "the server key does not match" : "the server key is missing"); return undefined; }
    return k;
  };
  return {
    enrolled: () => d.store.get().enrolled,
    required: () => d.alwaysRequired || d.store.get().enrolled,
    recoveryCodesLeft: () => (d.store.get().enrolled ? d.store.unusedRecovery().length : 0),
    enroll() {
      const row = d.store.get();
      if (row.enrolled) return { ok: false, refusal: "already_enrolled" };
      const key = d.key.load(true);
      if (!key) return { ok: false, refusal: "2fa_key_unavailable" };
      const secret = newTotpSecret();
      d.store.setPending(seal(key, secret), keyFingerprint(key));
      audit("2fa.enroll_started");
      return { ok: true, secret, otpauthUri: otpauthUri(secret, d.label ?? "owner") };
    },
    confirm(code, scopes) {
      const row = d.store.get();
      if (row.enrolled) return { ok: false, refusal: "already_enrolled" };
      if (!row.pendingEnc) return { ok: false, refusal: "not_enrolled" };
      const key = keyFor(row.keyFp);
      if (!key) return { ok: false, refusal: "2fa_key_unavailable" };
      if (locked(scopes)) return { ok: false, refusal: "too_many_attempts" };
      const secret = open(key, row.pendingEnc);
      if (!secret) return { ok: false, refusal: "2fa_key_unavailable" };
      const step = typeof code === "string" ? matchStep(base32Decode(secret), code, now(), 0) : undefined;
      if (step === undefined) return fail(scopes, "confirm");
      const codes = Array.from({ length: RECOVERY_COUNT }, newRecoveryCode);
      d.store.confirm(step, codes.map((c) => recoveryHash(key, c)));
      audit("2fa.enrolled");
      return { ok: true, recoveryCodes: codes };
    },
    verify(body, scopes) {
      const row = d.store.get();
      if (!row.enrolled || !row.secretEnc) return { ok: false, refusal: "not_enrolled" };
      // A missing or replaced key is checked first: it does not depend on the code, and the owner must learn to run 2fa-reset.
      const key = keyFor(row.keyFp);
      if (!key) return { ok: false, refusal: "2fa_key_unavailable" };
      // A lockout refuses everything, a correct code and a recovery code included, with one answer whichever limit tripped.
      if (locked(scopes)) { audit("2fa.refused_locked"); return { ok: false, refusal: "too_many_attempts" }; }
      const b = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
      const keys = Object.keys(b);
      if (keys.length === 1 && keys[0] === "code" && typeof b["code"] === "string") {
        const secret = open(key, row.secretEnc);
        if (!secret) return { ok: false, refusal: "2fa_key_unavailable" };
        const step = matchStep(base32Decode(secret), b["code"], now(), row.lastStep);
        if (step === undefined || !d.store.useStep(step)) return fail(scopes, "code");
        audit("2fa.passed", "code");
        return { ok: true, method: "code" };
      }
      if (keys.length === 1 && keys[0] === "recoveryCode" && typeof b["recoveryCode"] === "string" && /^[A-Za-z0-9-]{8,32}$/.test(b["recoveryCode"])) {
        const want = Buffer.from(recoveryHash(key, b["recoveryCode"]));
        let match: string | undefined;
        for (const h of d.store.unusedRecovery()) if (timingSafeEqual(Buffer.from(h), want) && match === undefined) match = h; // every hash compared
        if (!match || !d.store.useRecovery(match, now())) return fail(scopes, "recovery code");
        audit("2fa.passed", `recovery code, ${d.store.unusedRecovery().length} left`);
        return { ok: true, method: "recovery" };
      }
      return fail(scopes, "malformed");
    },
    reset() { d.store.reset(); audit("2fa.reset"); },
  };
}
