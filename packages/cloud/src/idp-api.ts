// D139(a): the cloud's own calls to Identity Platform (Identity Toolkit REST), so a browser never talks to Google: in China
// googleapis.com is blocked, and the email page only ever reaches orcie.automapal.com. The password passes through here
// in transit, once, to Google; it is never logged, stored or returned. The web key stays on the server (it is fetched at
// deploy and never committed). Author: automapal-backend-dev.

export const IDP_API = "https://identitytoolkit.googleapis.com/v1/accounts:";

/** Why a sign-up failed, as far as the page needs to know. Google's own messages are never shown. */
export type SignUpRefusal = "exists" | "weak" | "invalid" | "unavailable";

export interface IdpApi {
  /** A fresh ID token for this email and password, or undefined for any refusal (wrong password, no account, locked). */
  signIn(email: string, password: string): Promise<string | undefined>;
  signUp(email: string, password: string): Promise<{ ok: true; idToken: string } | { ok: false; code: SignUpRefusal }>;
  /** Sends the "verify your address" email for the account behind this ID token, in `locale` (D140) when given. */
  sendVerify(idToken: string, locale?: string): Promise<boolean>;
  /** Sends the password reset email, in `locale` when given; the answer never says whether the address has an account. */
  sendReset(email: string, locale?: string): Promise<boolean>;
  /** Applies the code from a verify email's link. */
  applyVerify(oobCode: string): Promise<boolean>;
  /** Sets a new password with the code from a reset email's link. */
  resetPassword(oobCode: string, newPassword: string): Promise<boolean>;
}

export function createIdpApi(o: { apiKey: string; doFetch?: typeof fetch; timeoutMs?: number }): IdpApi {
  const doFetch = o.doFetch ?? fetch;
  const call = async (op: string, body: Record<string, unknown>, locale?: string): Promise<{ ok: boolean; j: Record<string, unknown> }> => {
    try {
      // No redirects (an answer elsewhere is a failure) and a short timeout: a slow Google must not hold sign-in open.
      const r = await doFetch(`${IDP_API}${op}?key=${encodeURIComponent(o.apiKey)}`, {
        method: "POST", redirect: "manual", // D140: X-Firebase-Locale picks the email template's language (English when that language has no template).
        headers: { "content-type": "application/json", ...(locale ? { "x-firebase-locale": locale } : {}) }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
      });
      const v: unknown = await r.json().catch(() => ({}));
      const j = v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
      return { ok: r.status === 200, j };
    } catch {
      return { ok: false, j: {} };
    }
  };
  const errorOf = (j: Record<string, unknown>): string => {
    const e = j["error"];
    const m = e && typeof e === "object" ? (e as Record<string, unknown>)["message"] : undefined;
    return typeof m === "string" ? m : "";
  };
  const tokenOf = (r: { ok: boolean; j: Record<string, unknown> }): string | undefined => {
    const t = r.j["idToken"];
    return r.ok && typeof t === "string" && t.length > 0 && t.length < 8192 ? t : undefined;
  };
  return {
    async signIn(email, password) { return tokenOf(await call("signInWithPassword", { email, password, returnSecureToken: true })); },
    async signUp(email, password) {
      const r = await call("signUp", { email, password, returnSecureToken: true });
      const t = tokenOf(r);
      if (t) return { ok: true, idToken: t };
      const m = errorOf(r.j);
      const code: SignUpRefusal = m.startsWith("EMAIL_EXISTS") ? "exists" : m.startsWith("WEAK_PASSWORD") ? "weak" : m.startsWith("INVALID_EMAIL") || m.startsWith("MISSING_") ? "invalid" : "unavailable";
      return { ok: false, code };
    },
    async sendVerify(idToken, locale) { return (await call("sendOobCode", { requestType: "VERIFY_EMAIL", idToken }, locale)).ok; },
    async sendReset(email, locale) { return (await call("sendOobCode", { requestType: "PASSWORD_RESET", email }, locale)).ok; },
    async applyVerify(oobCode) { return (await call("update", { oobCode })).ok; },
    async resetPassword(oobCode, newPassword) { return (await call("resetPassword", { oobCode, newPassword })).ok; },
  };
}

/** A fixed-window count per key (a client address, an email): at most `max` tries per `windowMs`, bounded in memory. */
export function createLimiter(o: { max: number; windowMs: number; nowMs: () => number; maxKeys?: number }) {
  const hits = new Map<string, { n: number; until: number }>();
  const cap = o.maxKeys ?? 20_000;
  return {
    /** Counts one try; false once the key is over its limit for this window. */
    take(key: string): boolean {
      const now = o.nowMs();
      let h = hits.get(key);
      if (!h || h.until <= now) {
        if (hits.size >= cap) for (const [k, v] of hits) if (v.until <= now || hits.size >= cap) hits.delete(k); else break;
        h = { n: 0, until: now + o.windowMs };
        hits.set(key, h);
      }
      h.n += 1;
      return h.n <= o.max;
    },
    size: () => hits.size,
  };
}
