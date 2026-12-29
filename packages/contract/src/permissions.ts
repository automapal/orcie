// D1632 §5 (#1633): permission keys, one per menu or settings area. Web and server share this list.
// A role holds a set of keys. `owner` holds every key and cannot be edited. `member` and `viewer` start at defaults equal
// to what their access levels allowed before keys existed; the owner may remove keys and add back only keys from the
// role's ceiling (its defaults). Keys in OWNER_ONLY_PERMISSIONS are never grantable to a non-owner in v1.
// Plugins have no call that reads or writes roles or keys.

export const PERMISSION_KEYS = [
  "rooms.read",
  "rooms.post",
  "agents.view",
  "agents.manage",
  "people.view",
  "people.manage",
  // D1660 §5 [automapal-orcie-be-4]: force sign-out (POST /api/people/:id/signout). Owner-only in v1 (open choice 3).
  "people.signout",
  "vault.use",
  "settings.signin",
  "settings.plugins",
  "settings.billing",
  "audit.view",
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

/** Never held by a member or viewer: owner-only areas (Settings, people, vault, audit). */
export const OWNER_ONLY_PERMISSIONS: readonly PermissionKey[] = [
  "people.view",
  "people.manage",
  "people.signout",
  "vault.use",
  "settings.signin",
  "settings.plugins",
  "settings.billing",
  "audit.view",
];

/** Roles the owner may edit. `owner` is fixed. */
export type EditableRole = "member" | "viewer";
export const EDITABLE_ROLES: readonly EditableRole[] = ["member", "viewer"];

export function isPermissionKey(v: unknown): v is PermissionKey {
  return typeof v === "string" && (PERMISSION_KEYS as readonly string[]).includes(v);
}

/** 403 body when the route's key is not held by the session's role. */
export interface ForbiddenPerm {
  readonly error: "forbidden_perm";
  readonly code: "forbidden_perm";
  readonly perm: PermissionKey;
}

/** One role in GET /api/roles (owner only). `perms` is what the role holds now; `ceiling` is what may be added back. */
export interface RolePerms {
  readonly role: "owner" | EditableRole;
  readonly perms: readonly PermissionKey[];
  readonly ceiling: readonly PermissionKey[];
  /** true for owner: it holds every key and cannot be edited. */
  readonly fixed: boolean;
}

/** GET /api/roles. */
export interface RolesBody {
  readonly roles: readonly RolePerms[];
}

/** PUT /api/roles/:role body: the full new key set. Keys outside the ceiling answer 400 `outside_ceiling`. */
export interface RolePermsUpdate {
  readonly perms: readonly PermissionKey[];
}

// ---------------------------------------------------------------------------------------------------------------------
// #1672 slice 1 [automapal-orcie-be-3] (docs/design/d1672-policies.md §2-§4, §8): IAM-style policies, contract only.
// A policy is (principal, effect, permission, resource). Nothing in the server reads these types yet (slice 2): the
// route check above still uses PermissionKey and role_perms_off, so behaviour is unchanged.

/** §3: today's workspace keys stay as they are; `rooms.*` and `agents.*` split into per-resource verbs. */
export const PERMISSION_VERBS = [
  "room.read",
  "room.post",
  "room.manage",
  "agent.view",
  "agent.configure",
  "agent.run",
  "people.view",
  "people.manage",
  "people.signout",
  "vault.use",
  "settings.signin",
  "settings.plugins",
  "settings.billing",
  "audit.view",
] as const;

export type Permission = (typeof PERMISSION_VERBS)[number];

/** What a policy's resource may name. `workspace` is `*` only (the workspace keys). */
export type ResourceKind = "room" | "agent" | "workspace";

export interface PermissionInfo {
  /** Short English label; the web has its own i18n keys. */
  readonly label: string;
  /** The menu or settings area it belongs to. */
  readonly area: "rooms" | "agents" | "people" | "vault" | "settings" | "audit";
  /** The resource kinds a policy for this permission may name (besides `*`, which every permission takes). */
  readonly resourceKinds: readonly ResourceKind[];
}

export const PERMISSIONS: Readonly<Record<Permission, PermissionInfo>> = {
  "room.read": { label: "Read the room", area: "rooms", resourceKinds: ["room"] },
  "room.post": { label: "Post in the room", area: "rooms", resourceKinds: ["room"] },
  "room.manage": { label: "Manage the room's people and agents", area: "rooms", resourceKinds: ["room"] },
  "agent.view": { label: "See the agent", area: "agents", resourceKinds: ["agent"] },
  "agent.configure": { label: "Configure the agent", area: "agents", resourceKinds: ["agent"] },
  "agent.run": { label: "Run, stop and answer the agent", area: "agents", resourceKinds: ["agent"] },
  "people.view": { label: "See people", area: "people", resourceKinds: ["workspace"] },
  "people.manage": { label: "Manage people", area: "people", resourceKinds: ["workspace"] },
  "people.signout": { label: "Sign people out", area: "people", resourceKinds: ["workspace"] },
  "vault.use": { label: "Use the vault", area: "vault", resourceKinds: ["workspace"] },
  "settings.signin": { label: "Sign-in settings", area: "settings", resourceKinds: ["workspace"] },
  "settings.plugins": { label: "Plugins", area: "settings", resourceKinds: ["workspace"] },
  "settings.billing": { label: "Billing and platform keys", area: "settings", resourceKinds: ["workspace"] },
  "audit.view": { label: "Audit log", area: "audit", resourceKinds: ["workspace"] },
};

/**
 * §3/§7: each stored key and the permissions it becomes. The migration turns a `role_perms_off (role, key)` row into a
 * role deny on `*` for each of these. `agents.manage` includes `room.manage` because `POST /api/rooms/:id/agents` is
 * under `agents.manage` today, so a workspace that turned it off keeps that route off.
 */
export const LEGACY_KEY: Readonly<Record<PermissionKey, readonly Permission[]>> = {
  "rooms.read": ["room.read"],
  "rooms.post": ["room.post"],
  "agents.view": ["agent.view"],
  "agents.manage": ["agent.configure", "agent.run", "room.manage"],
  "people.view": ["people.view"],
  "people.manage": ["people.manage"],
  "people.signout": ["people.signout"],
  "vault.use": ["vault.use"],
  "settings.signin": ["settings.signin"],
  "settings.plugins": ["settings.plugins"],
  "settings.billing": ["settings.billing"],
  "audit.view": ["audit.view"],
};

/** §5 ceiling 4: the owner-only keys in the new names. No policy for these may be written in v1 (400 `outside_ceiling`). */
export const OWNER_ONLY_VERBS: readonly Permission[] = OWNER_ONLY_PERMISSIONS.flatMap((k) => LEGACY_KEY[k]);

export function isPermission(v: unknown): v is Permission {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(PERMISSIONS, v);
}

/** §4: the "ones I own or manage" scopes, resolved at check time from grants and D125 managers. */
export const RESOURCE_SCOPES = ["room:granted", "agent:granted", "agent:managed"] as const;
export type ResourceScope = (typeof RESOURCE_SCOPES)[number];

/** §4: a policy resource. `room:<id>`, `agent:<id>`, a scope, or `*`. */
export type Resource = "*" | ResourceScope | `room:${string}` | `agent:${string}`;

export type ParsedResource =
  | { readonly kind: "all" }
  | { readonly kind: "room" | "agent"; readonly scope: "granted" | "managed" }
  | { readonly kind: "room" | "agent"; readonly id: string };

/** Same id rule as ids.ts (kept local so this file has no imports). */
const RESOURCE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Parses a policy resource, or null when it is not one. Route-only kinds (`todo:`, `request:`, `task:`, `conv:`,
 * `file:`) and later kinds (`connector:`, `plugin:`, `vault:`) are not policy resources in v1 (400 `bad_request`).
 * Whether a `room:<id>` is a DM is a server check (§5 ceiling 1), not a grammar one.
 */
export function parseResource(v: unknown): ParsedResource | null {
  if (v === "*") return { kind: "all" };
  if (typeof v !== "string") return null;
  if (v === "room:granted" || v === "agent:granted") return { kind: v === "room:granted" ? "room" : "agent", scope: "granted" };
  if (v === "agent:managed") return { kind: "agent", scope: "managed" };
  const m = /^(room|agent):(.+)$/.exec(v);
  if (!m || !RESOURCE_ID.test(m[2]!) || m[2] === "managed") return null;
  return { kind: m[1] as "room" | "agent", id: m[2]! };
}

/** Whether a policy may pair this permission with this resource (§3 resource kinds; `*` fits every permission). */
export function resourceFits(perm: Permission, resource: string): resource is Resource {
  const r = parseResource(resource);
  if (!r) return false;
  if (r.kind === "all") return true;
  return PERMISSIONS[perm].resourceKinds.includes(r.kind);
}

/** §2. `group` is later (#1632); the grammar has it so no migration is needed. */
export type PrincipalKind = "person" | "role" | "group";
/** `person:<id>`, `role:<name>` or `group:<sourceId>:<group>`. */
export type Principal = `person:${string}` | `role:${string}` | `group:${string}`;

/** Built-in role names. `owner` is fixed: a policy naming it is 400 `fixed_role`. */
export const BUILTIN_ROLES = ["owner", "member", "viewer"] as const;
export type BuiltinRole = (typeof BUILTIN_ROLES)[number];

/** §8: a custom role name; a built-in name is 409 at the API, not a grammar error. */
export const CUSTOM_ROLE_NAME = /^[a-z][a-z0-9-]{1,30}$/;

export function isCustomRoleName(v: unknown): v is string {
  return typeof v === "string" && CUSTOM_ROLE_NAME.test(v) && !(BUILTIN_ROLES as readonly string[]).includes(v);
}

export function parsePrincipal(v: unknown): { readonly kind: PrincipalKind; readonly id: string } | null {
  if (typeof v !== "string") return null;
  const m = /^(person|role|group):(.+)$/.exec(v);
  if (!m) return null;
  const kind = m[1] as PrincipalKind, id = m[2]!;
  if (kind === "person" && !RESOURCE_ID.test(id)) return null;
  if (kind === "role" && !(BUILTIN_ROLES as readonly string[]).includes(id) && !CUSTOM_ROLE_NAME.test(id)) return null;
  if (kind === "group" && !/^[A-Za-z0-9_-]{1,64}:[^\s:][^\s]{0,127}$/.test(id)) return null;
  return { kind, id };
}

export type PolicyEffect = "allow" | "deny";

/** §8 `POST /api/policies` body. */
export interface PolicyInput {
  readonly principal: Principal;
  readonly effect: PolicyEffect;
  readonly perm: Permission;
  readonly resource: Resource;
}

/** One policy. Built-in role defaults (code, §7) come with `builtin: true` and no id. */
export interface Policy extends PolicyInput {
  readonly id?: string;
  readonly builtin?: true;
  readonly createdBy?: string;
  readonly createdAt?: number;
}

/** §8 `GET /api/policies`. */
export interface PoliciesBody {
  readonly policies: readonly Policy[];
  readonly version: number;
}

/** §2: a custom role. Its base decides the route `access` levels that have no `perm`. */
export interface CustomRole {
  readonly name: string;
  readonly label: string;
  readonly base: EditableRole;
}

/** §8 `GET /api/access?resource=`: one row of "who can do what here". */
export interface AccessRow {
  readonly principal: Principal | "role:owner";
  readonly name: string;
  readonly perm: Permission;
  readonly effect: PolicyEffect;
  readonly via: "owner" | "role" | "person" | "scope";
  readonly policyId?: string;
}

export interface AccessBody {
  readonly rows: readonly AccessRow[];
}

/** §8 `GET /api/access/me?resource=`. */
export interface AccessMeBody {
  readonly perms: readonly Permission[];
}

/**
 * §4: which path param names a route's resource. The router resolves `request:id` and `task:id` to the agent,
 * `todo:id` to the to-do's room (plus the recipient rule), `conv:id` to the room (DMs: §5 ceiling 1) and `file:id` to
 * the file's conversation, so a request, task, to-do or file id is never read as an agent or room id.
 * `file:id` is not in the note's list of six; it is added for `GET /api/files/:id`.
 */
export type RouteResource = "agent:id" | "room:id" | "conv:id" | "request:id" | "task:id" | "todo:id" | "file:id";
export const ROUTE_RESOURCES: readonly RouteResource[] = ["agent:id", "room:id", "conv:id", "request:id", "task:id", "todo:id", "file:id"];
