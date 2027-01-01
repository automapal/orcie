// People, sessions and Google sign-in (spec 04 section 1, L2.2). Generated from proto/orcie/v1/people.proto; the comments
// there are the contract.
import type {
  AuthMethodsJson, GoogleSettingsJson, GoogleSettingsUpdateJson, PersonPatchJson, PersonViewJson, SessionViewJson,
  SigninGroupRoleJson, SigninSourceSettingJson, SigninSourceUpdateJson, SigninSourceViewJson,
} from "../gen/orcie/v1/people_pb.js";
import type {
  PeopleRefusalError, PersonPatchState, PersonViewRole, PersonViewState, SigninOutcomeSignin,
  SigninSourceSettingKind, SigninSourceSettingState, SigninSourceViewKind, SigninSourceViewState,
} from "../gen/rules.js";
import type { Wire } from "./wire.js";
import type { PersonManages } from "./org-managers.js";

export type PersonState = PersonViewState;
export type PersonView = Omit<Wire<PersonViewJson>, "state" | "role" | "lastSeenAt"> & {
  readonly state: PersonState; readonly role: PersonViewRole; readonly lastSeenAt?: string;
  /** D78: this person has set up their own two-step sign-in. */
  /** D78: ISO time until which this pending person is denied (they cannot ask again before it). Absent when not denied. */
  readonly deniedUntil?: string;
  /** Removed by D83 (members have no two-step); never sent. Kept only until the web drops its last reference. */
  readonly twoFactor?: boolean;
  /** Owner-only list: for a non-owner, whether they may post, and the room and agent ids they were granted. Absent for the owner. */
  readonly canSend?: boolean;
  readonly grants?: { readonly rooms: readonly string[]; readonly agents: readonly string[] };
  /** D125 (proposed): owner's list only, for a person who manages agents; absent otherwise. */
  readonly manages?: PersonManages;
};
/** GET /api/people. #1633 gap 7: `nextCursor` is there only when ?limit= cut the list short; pass it back as ?cursor=. */
export interface PeopleListBody { readonly people: readonly PersonView[]; readonly nextCursor?: string }
/** #1633 gap 7: PUT /api/people/access. `role` is member, viewer or a custom role's name; at most 500 ids, no owner. Send
 * is kept or lost, never given: a member keeps their canSend, a viewer loses it, and a viewer moved to member stays unable to send
 * until their own access is set (PUT /api/people/:id/access). */
export interface PeopleBulkAccess { readonly ids: readonly string[]; readonly role: string }
export interface PeopleBulkAccessBody { readonly people: ReadonlyArray<{ readonly id: string; readonly role: PersonViewRole; readonly customRole?: string; readonly canSend: boolean }> }
export type PersonPatch = Omit<Wire<PersonPatchJson>, "state"> & { readonly state: PersonPatchState };
export type SessionView = Wire<SessionViewJson>;
export interface SessionListBody { readonly sessions: readonly SessionView[] }
/** #1632 slice 2 (d1632 §1): one enabled sign-in source on the sign-in page. */
export type SigninSourceView = Omit<Wire<SigninSourceViewJson>, "kind" | "state"> & { readonly kind: SigninSourceViewKind; readonly state: SigninSourceViewState };
export type AuthMethods = Omit<Wire<AuthMethodsJson>, "sources"> & { readonly sources?: readonly SigninSourceView[] };
/** #1632 slice 2: GET /api/settings/signin, and the answer to PUT /api/settings/signin/:id. */
export type SigninSourceSetting = Omit<Wire<SigninSourceSettingJson>, "kind" | "state"> & { readonly kind: SigninSourceSettingKind; readonly state: SigninSourceSettingState };
export interface SigninSettings { readonly sources: readonly SigninSourceSetting[] }
export type SigninSourceUpdate = Wire<SigninSourceUpdateJson>;
/** #1632 slice 4 (d1632 §3): one entry of a source's group-to-role map: member, viewer or (#1672 slice 4 [automapal-orcie-be-3]) a custom role's name. */
export type SigninGroupRole = Wire<SigninGroupRoleJson>;
/** GET /api/settings/signin/:id/groups, and the body and answer of PUT (which replaces the map whole, at most 200 entries). */
export interface SigninGroupRoles { readonly groups: readonly SigninGroupRole[] }
export type GoogleSettings = Omit<Wire<GoogleSettingsJson>, "clientId"> & { readonly clientId?: string };
export type GoogleSettingsUpdate = Wire<GoogleSettingsUpdateJson>;
/** The `?signin=` code a failed Google callback adds to its redirect to "/". */
export type SigninOutcome = SigninOutcomeSignin;
/**
 * d1632 §4 [automapal-orcie-be-3]: GET /api/auth/signin-outcome/:id, a sign-in plugin's refusal (404 once taken or after 2 minutes).
 * `source` is the button's label, `code` the plugin's code; each `message` text is plain text of at most 200 characters, shown as text.
 */
export interface SigninOutcomeView {
  readonly source: string;
  readonly code: string;
  readonly message?: { readonly en?: string; readonly "zh-CN"?: string };
}
export type PeopleRefusal = PeopleRefusalError;

/**
 * D153: the 409 `scope_confirm` body. An edit that puts agents in a scoped owner's reach (an owner invite or invite link with
 * `ownerScope`, PUT /api/invites/:id, PATCH /api/people/:id {ownerScope}, a full owner's PATCH /api/agents/:id {org: {manager}})
 * needs the owner's confirm: repeat the same request with `confirmScope` = exactly `agents`' ids, in any order. A list that is no
 * longer exact answers 409 again. Narrowing a scope is not asked; making a scoped owner full is (it gains every agent a scope
 * can hold). A new full-owner invite is not asked (D115).
 */
export interface ScopeConfirm {
  readonly error: string;
  readonly code: "scope_confirm";
  /** The agents gained: what the owner confirms (`confirmScope` = these ids). */
  readonly agents: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** Each existing scoped owner whose reach widens, with the agent ids they gain (PATCH people and agent moves). Absent for invites. */
  readonly gains?: ReadonlyArray<{ readonly personId: string; readonly agents: readonly string[] }>;
}
