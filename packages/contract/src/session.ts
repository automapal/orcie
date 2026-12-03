// GET /api/session: who am I. Callable before the second factor. A revoked, expired or
// unknown session gets the same 401 with no body (spec 04 sections 1 and 4).

export type PersonRole = "owner" | "member" | "viewer";

export interface SessionBody {
  readonly personId: string;
  readonly displayName: string;
  readonly role: PersonRole;
  /** False until the owner passes the second factor; most routes answer "2FA required". */
  readonly secondFactorPassed: boolean;
  /** Per-session anti-forgery token. Sent as X-CSRF-Token on every write; never put in a URL. */
  readonly csrfToken: string;
}

/** Sent as `X-CSRF-Token`. */
export const CSRF_HEADER = "x-csrf-token";
