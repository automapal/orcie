// GET /api/session: who am I. Callable before the second factor. A revoked, expired or
// unknown session gets the same 401 with no body (spec 04 sections 1 and 4).

import type { SessionBodyJson, TooManyAttemptsJson } from "../gen/orcie/v1/session_pb.js";
import type { SessionBodyPersonState, SessionBodyRole, TooManyAttemptsError } from "../gen/rules.js";
import type { Wire } from "./wire.js";
import type { MemberStatus } from "./member-access.js";
import type { PermissionKey } from "./permissions.js";

export type PersonRole = SessionBodyRole;

/** Generated from proto/orcie/v1/session.proto; see the comments there. */
export type SessionBody = Omit<Wire<SessionBodyJson>, "role" | "personState" | "locale" | "scopedOwner"> & {
  /** D140: the language this person chose (PATCH /api/me); absent until they pick one. */
  readonly locale?: "en" | "zh-CN";
  readonly role: PersonRole; readonly personState: SessionBodyPersonState;
  /** #1633 (D1632 §5) [automapal-orcie-fe-3]: the keys this session's role holds; the web hides menus without them. Absent from an older server: show today's view. */
  readonly perms?: readonly PermissionKey[];
  /** D153 (#484 follow-up): on a scoped owner's session only; absent for everyone else. */
  readonly scopedOwner?: true;
  /** D78: on every member session (never on the owner's). `approved` with `secondFactorPassed: false` means: ask for the code. */
  readonly status?: MemberStatus;
  /** D78: seconds until a denied person may ask again (status denied). */
  readonly retryAfter?: number;
  /** On an approved member's session only (never the owner's): whether they may post. false for a viewer. Lets the page show the read-only note before a first refused post. */
  readonly canSend?: boolean;
  /** D94: who is signed in, on every session whose person has an email. */
  readonly me?: { readonly email: string; readonly role: PersonRole };
  /** D94, owner's session only (never sent to a member or viewer): the owner's Google email, if one is bound. */
  readonly owner?: { readonly email: string };
  /**
   * D94, owner's session only: the cloud connection. `name` is the full `<name>.user.orcie.automapal.com` while this Orcie holds
   * a name the cloud approved, else null; `email` is the Google account it was connected with, if known.
   * D99: `linked` once this Orcie has an approved registration at the cloud (link first, then name); `account` is that Google
   * account (the web masks it); `nameState` is the claim as the cloud answered it: `active` (the only state with an address),
   * `pending` (waiting for the owner on the cloud's approve page, a rename) or `refused`; absent when there is no claim.
   */
  readonly cloud?: { readonly name: string | null; readonly email: string | null; readonly linked?: boolean; readonly account?: string; readonly nameState?: "active" | "pending" | "refused" };
};

/** Every locked 2FA attempt, whichever limit tripped: 429 with this body (spec 04 section 2). */
export type TooManyAttempts = Omit<Wire<TooManyAttemptsJson>, "error"> & { readonly error: TooManyAttemptsError };

/** Sent as `X-CSRF-Token`. */
export const CSRF_HEADER = "x-csrf-token";
