// Member access (D78): other people use the owner's Orcie through its public address. Shapes only; the rules are in
// docs/design and GAPS. Hand-written like cloud-disconnect.ts.
//
// Who is who: a stranger who signs in with Google on the public address becomes a `pending` member. A pending, denied or
// not-yet-enrolled session is a member session with no grants: same Host, Origin and CSRF rules as any member, never an owner
// cookie, and no body names the owner (no name, email or instance details).

/** What the waiting page branches on. `approved` = signed in, grants apply. Members sign in with Google alone (D83): no authenticator. */
export type MemberStatus = "pending" | "denied" | "approved";

/**
 * GET /api/session for a member answers 200 with `status` (never a 403, so the page reads one body).
 * `retryAfter`: seconds until a denied person may ask again (status `denied`).
 */
export interface MemberSessionState {
  readonly status: MemberStatus;
  readonly retryAfter?: number;
}

/** Every other route, for a member who is not `approved` yet: 403 `{ error, code }`. */
export type MemberGateCode = "pending" | "denied";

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

/** Removed by D83, never sent; kept only until the web drops its last reference. */
export type MemberResetResult = { readonly reset: true };
export interface PersonTwoFactor { readonly twoFactor: boolean }

/** Invites: POST /api/invites {email, role?, canSend?, rooms?, agents?}, GET /api/invites, PUT /api/invites/:id (replaces an open invite's grants), DELETE /api/invites/:id (owner, two-step). */
export type InviteStatus = "open" | "used" | "expired";
export interface Invite {
  readonly id: string;
  readonly email: string;
  readonly status: InviteStatus;
  readonly createdAt: string;
  readonly expiresAt: string; // 14 days after creation; single use
  /** What the invite grants, so the owner can edit it. Owner-only list; absent from older servers. */
  readonly grants?: { readonly role: "member" | "viewer"; readonly canSend: boolean; readonly rooms: readonly string[]; readonly agents: readonly string[] };
}
export interface InvitesBody { readonly invites: readonly Invite[] }
export interface InviteCreate extends ApproveBody { readonly email: string }
/** PUT /api/invites/:id: the grants as on create, without `email`; they replace the invite's grants as a whole. 200 returns the {@link Invite}; 409 `invite_not_open` for a used or expired one. */
export type InviteEdit = ApproveBody;

/** Errors on the owner routes above. */
export type MemberAccessError = "not_found" | "not_pending" | "bad_email" | "invite_exists" | "bad_grants" | "invite_not_open" | "2fa_required";
