import type { Permission, PermissionKey, RouteResource } from "./permissions.js";

// Shared wire contract. Written from docs/spec (04 sections 3-4, 09 section 5b, 03 section 5).

/** Who may call a route. Anything not registered is treated as "owner". */
export type Access =
  | "owner" // owner session that passed the second factor
  | "member" // approved person with a grant for the target conversation
  | "viewer" // read-only member
  | "session" // any signed-in session (profile, sign-out)
  | "health" // data-free health check
  | "public" // no session needed: sign-in methods and the Google sign-in flow (spec 04 section 1)
  | "local"; // loopback socket, local Host, no proxy headers (04 section 4)

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface RoutePolicy {
  readonly method: HttpMethod;
  /** Path pattern such as "/api/conversations/:id/messages". */
  readonly pattern: string;
  readonly access: Access;
  /** D1632 §5 (#1633): the permission key a non-owner's role must hold, checked after `access` (403 forbidden_perm). */
  readonly perm?: PermissionKey;
  /**
   * #1672 slice 1 [automapal-orcie-be-3] (d1672 §3): the permission the policy check will need. Not read by the server
   * yet (slice 2); always one of LEGACY_KEY[perm]. Omitted where the key maps to exactly one permission.
   */
  readonly verb?: Permission;
  /** #1672 slice 1 (d1672 §4): which path param names the resource. Required on every `:id` route with a `perm`. */
  readonly resource?: RouteResource;
}

/** Same body for every locked attempt, whichever scope tripped (spec 04 section 2). */
export interface TooManyAttempts {
  readonly error: "too_many_attempts";
}

/** Status route body: release version and build id, nothing else (scenario 30). */
export interface StatusBody {
  readonly version: string;
  readonly build: string;
}

/** Upload response: final address and the type the server detected (spec 03 section 5). */
export interface UploadResponse {
  readonly url: string;
  readonly contentType: string;
  readonly name: string;
  readonly size: number;
}

export * from "./ids.js";
export * from "./events.js";
export * from "./session.js";
export * from "./permissions.js";
export * from "./session-policy.js";
export * from "./session-devices.js";
export * from "./twofa.js";
export * from "./people.js";
export * from "./vault.js";
export * from "./rooms.js";
export * from "./routes.js";
export * from "./harness.js";
export * from "./conversations.js";
export * from "./agents.js";
export * from "./org-managers.js";
export * from "./reminders.js";
export * from "./todos.js";
export * from "./requests.js";
export * from "./search.js";
export * from "./files.js";
export * from "./autonomy.js";
export * from "./tasks.js";
export * from "./external.js";
export * from "./peers.js";
export * from "./room-frames.js";
export * from "./cloud-connect.js";
export * from "./room-views.js";
export * from "./shared-agents.js";
export * from "./sharing.js";
export * from "./browser.js";
export * from "./delivery.js";
export * from "./providers.js";
export * from "./names.js";
export * from "./usage.js";
export * from "./agent-activity.js";
export * from "./invite-request.js";
export * from "./seal-vector.js";
export * from "./pair-vector.js";
export * from "./system-vm.js";
export * from "./cloud-disconnect.js";
export * from "./member-access.js";
export * from "./doctor.js";
export * from "./notice-reasons.js";
export * from "./export-bundle.js";
export * from "./self-edit.js";
export * from "./plugins.js";
export * from "./space-roles.js";
