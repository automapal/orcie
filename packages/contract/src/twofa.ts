// Owner two-factor, TOTP (spec 04 section 2). Generated from proto/orcie/v1/twofa.proto; the comments there are the contract.
// Which screen to show comes from SessionBody alone; these are the 2FA routes' own shapes.
import type {
  TwoFactorConfirmBodyJson, TwoFactorConfirmRequestJson, TwoFactorEnrollBodyJson, TwoFactorStatusJson, TwoFactorVerifyRequestJson,
} from "../gen/orcie/v1/twofa_pb.js";
import type { TooManyAttemptsError, TwoFactorRefusalError } from "../gen/rules.js";
import type { Wire } from "./wire.js";

/** GET /api/2fa. */
export type TwoFactorStatus = Wire<TwoFactorStatusJson>;
/** POST /api/2fa/enroll, body {}. */
export type TwoFactorEnrollBody = Wire<TwoFactorEnrollBodyJson>;
/** POST /api/2fa/confirm. */
export type TwoFactorConfirmRequest = Wire<TwoFactorConfirmRequestJson>;
export type TwoFactorConfirmBody = Wire<TwoFactorConfirmBodyJson>;
/** POST /api/2fa/verify: exactly one of the two. */
export type TwoFactorVerifyRequest =
  | Pick<Wire<TwoFactorVerifyRequestJson>, "code">
  | Pick<Wire<TwoFactorVerifyRequestJson>, "recoveryCode">;

/** `error` of a refused 2FA call: a TwoFactorRefusal, or too_many_attempts (TooManyAttempts, always 429). */
export type TwoFactorRefusal = TwoFactorRefusalError | TooManyAttemptsError;

/** The uniform `retryAfter` of TooManyAttempts, in seconds. */
export const TWO_FACTOR_RETRY_AFTER = 900;
