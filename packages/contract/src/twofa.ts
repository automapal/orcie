// Owner two-factor, TOTP (spec 04 section 2). All routes need a signed-in owner session; they work before the second factor.

/**
 * GET /api/2fa: details for the 2FA screens only. Which screen to show (required, enrolled, passed) comes from GET /api/session
 * alone, so the gate and the UI read one answer. After a 403 `2fa_required`, fetch the session again and follow it.
 */
export interface TwoFactorStatus {
  /** Unused recovery codes; 0 when not enrolled. Warn at 2 or fewer. */
  readonly recoveryCodesLeft: number;
}

/**
 * POST /api/2fa/enroll, body {}. Shown once: the secret (base32) and an otpauth URI for a QR code drawn in the browser.
 * Calling it again before confirming replaces the pending secret. Refused with 409 `already_enrolled` once confirmed.
 */
export interface TwoFactorEnrollBody {
  readonly secret: string;
  readonly otpauthUri: string;
}

/** POST /api/2fa/confirm {code}: the first code from the new authenticator. */
export interface TwoFactorConfirmRequest { readonly code: string }
/**
 * Answer to a good confirm: 10 one-time recovery codes, shown once. The session is rotated (new cookie, new CSRF token: read
 * GET /api/session again) and the owner's other sessions are signed out.
 */
export interface TwoFactorConfirmBody {
  readonly recoveryCodes: readonly string[];
}

/** POST /api/2fa/verify: exactly one of the two. A recovery code is consumed when used. */
export type TwoFactorVerifyRequest = { readonly code: string } | { readonly recoveryCode: string };
// A good verify answers 204 and rotates the session (new cookie, new CSRF token); the owner's other sessions that have not
// passed 2FA are signed out.

/**
 * Refusals, as `{ error, code }`:
 * - 400 `bad_code`: wrong or reused code, or a malformed body (counts toward the lockout).
 * - 429 `locked`: too many failures. Always `retryAfter: 900` (seconds), whichever limit tripped; show a fixed message, never a
 *   countdown.
 * - 409 `not_enrolled` (verify before enrolling) or `already_enrolled` (enroll after confirming).
 * - 503 `2fa_key_unavailable`: the server key cannot decrypt the stored secret; the owner runs `orcie 2fa-reset` locally.
 * - 403 `2fa_required` on any other route while the second factor is required and not passed.
 */
export type TwoFactorRefusal = "bad_code" | "locked" | "not_enrolled" | "already_enrolled" | "2fa_key_unavailable" | "2fa_required";

/** Seconds in the uniform `retryAfter` of a lockout refusal. */
export const TWO_FACTOR_RETRY_AFTER = 900;
