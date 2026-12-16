// People, sessions and Google sign-in (spec 04 section 1, L2.2). Generated from proto/orcie/v1/people.proto; the comments
// there are the contract.
import type {
  AuthMethodsJson, GoogleSettingsJson, GoogleSettingsUpdateJson, PersonPatchJson, PersonViewJson, SessionViewJson,
} from "../gen/orcie/v1/people_pb.js";
import type {
  PeopleRefusalError, PersonPatchState, PersonViewRole, PersonViewState, SigninOutcomeSignin,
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
export interface PeopleListBody { readonly people: readonly PersonView[] }
export type PersonPatch = Omit<Wire<PersonPatchJson>, "state"> & { readonly state: PersonPatchState };
export type SessionView = Wire<SessionViewJson>;
export interface SessionListBody { readonly sessions: readonly SessionView[] }
export type AuthMethods = Wire<AuthMethodsJson>;
export type GoogleSettings = Omit<Wire<GoogleSettingsJson>, "clientId"> & { readonly clientId?: string };
export type GoogleSettingsUpdate = Wire<GoogleSettingsUpdateJson>;
/** The `?signin=` code a failed Google callback adds to its redirect to "/". */
export type SigninOutcome = SigninOutcomeSignin;
export type PeopleRefusal = PeopleRefusalError;
