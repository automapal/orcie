// GET /api/session: who am I. Callable before the second factor. A revoked, expired or
// unknown session gets the same 401 with no body (spec 04 sections 1 and 4).

import type { SessionBodyJson, TooManyAttemptsJson } from "../gen/orcie/v1/session_pb.js";
import type { SessionBodyPersonState, SessionBodyRole, TooManyAttemptsError } from "../gen/rules.js";
import type { Wire } from "./wire.js";

export type PersonRole = SessionBodyRole;

/** Generated from proto/orcie/v1/session.proto; see the comments there. */
export type SessionBody = Omit<Wire<SessionBodyJson>, "role" | "personState"> & { readonly role: PersonRole; readonly personState: SessionBodyPersonState };

/** Every locked 2FA attempt, whichever limit tripped: 429 with this body (spec 04 section 2). */
export type TooManyAttempts = Omit<Wire<TooManyAttemptsJson>, "error"> & { readonly error: TooManyAttemptsError };

/** Sent as `X-CSRF-Token`. */
export const CSRF_HEADER = "x-csrf-token";
