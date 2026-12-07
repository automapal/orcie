// Member access (D78): other people use the owner's Orcie through its public address. Shapes only; the rules are in
// docs/design and GAPS. Hand-written like cloud-disconnect.ts.
//
// Who is who: a stranger who signs in with Google on the public address becomes a `pending` member. A pending, denied or
// not-yet-enrolled session is a member session with no grants: same Host, Origin and CSRF rules as any member, never an owner
// cookie, and no body names the owner (no name, email or instance details).

/**
 * What the waiting page branches on. `approved` = signed in, grants apply. D83 (owner decision): members and invitees sign in with
 * Google alone, so the server never answers `needs_enrol` or `needs_owner` any more; they stay in the types only until the web drops
 * its two-step screens (then these, `approvedUntil` and `enrolExpired` are deleted).
 */
export type MemberStatus = "pending" | "denied" | "needs_enrol" | "approved";

/**
 * GET /api/session for a member answers 200 with `status` (never a 403, so the page reads one body).
 * `retryAfter`: seconds until a denied person may ask again (status `denied`).
 * `approvedUntil`: ISO time by which an approved member must have set up two-step; after it they go back to `pending`
 * (status `needs_enrol`).
 */
export interface MemberSessionState {
  readonly status: MemberStatus;
  readonly retryAfter?: number;
  readonly approvedUntil?: string;
}

/** Every other route, for a member who is not `approved` yet: 403 `{ error, code }`. Enrolment routes stay open for `needs_enrol`. */
export type MemberGateCode = "pending" | "denied" | "needs_enrol" | "needs_owner";

/** The landing code (`/?signin=requests_full`) when 20 requests are already waiting; that stranger gets no row and no session. */
export type MemberSigninCode = "requests_full";

/** GET /api/people/requests (owner, two-step). The same items also appear in the Needs-you feed. Sorted oldest first. */
export interface AccessRequest {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly requestedAt: string;
  readonly expiresAt: string; // pending rows are deleted after 14 days
}
export interface AccessRequestsBody { readonly requests: readonly AccessRequest[]; readonly full: boolean }

/** POST /api/people/:id/approve (owner, two-step, CSRF). Defaults are the safest: read-only, no rooms, no agents. */
export interface ApproveBody {
  readonly role?: "member" | "viewer";
  readonly canSend?: boolean;
  readonly rooms?: readonly string[];
  readonly agents?: readonly string[];
}
// POST /api/people/:id/deny blocks the same Google account for 7 days (`retryAfter` on their session).

/** POST /api/people/:id/2fa/reset (owner, two-step, CSRF): deletes that person's secret and recovery codes and ends their sessions. */
export type MemberResetResult = { readonly reset: true };

/** One more field on each person in GET /api/people. */
export interface PersonTwoFactor { readonly twoFactor: boolean }

/** Invites: POST /api/invites {email, role?, canSend?, rooms?, agents?}, GET /api/invites, DELETE /api/invites/:id (owner, two-step). */
export type InviteStatus = "open" | "used" | "expired";
export interface Invite {
  readonly id: string;
  readonly email: string;
  readonly status: InviteStatus;
  readonly createdAt: string;
  readonly expiresAt: string; // 14 days after creation; single use
}
export interface InvitesBody { readonly invites: readonly Invite[] }
export interface InviteCreate extends ApproveBody { readonly email: string }

/** Errors on the owner routes above. */
export type MemberAccessError = "not_found" | "not_pending" | "bad_email" | "invite_exists" | "bad_grants" | "2fa_required" | "not_expired";
