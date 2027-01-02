// #1672 slice 2 [automapal-orcie-be-3] (docs/design/d1672-policies.md §7): the policy store. `policies`, `custom_roles` and
// `policy_version` in orcie.db; every write bumps the version and rows() re-reads only when the version moved, so a write from
// any connection is seen on the next request. The #1633 role_perms_off rows migrate once into role denies on `*`, and the
// RolePermsStore shim keeps /api/roles and the legacy key gate working on top of those denies.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { LEGACY_KEY, SHARER_WRITABLE_VERBS, isPermissionKey, type CustomRole, type EditableRole, type Permission, type PermissionKey } from "@orcie/contract";
import { beginSetup } from "./sqlite-setup.js";
import type { PolicyRow } from "../domain/policies.js";
import type { RolePermsStore } from "../domain/role-perms.js";

/** A custom role as stored: the base may still be the legacy `viewer` (d3667 §5, moved to member by Q193). */
export type StoredCustomRole = Omit<CustomRole, "base"> & { readonly base: "member" | "viewer" };

const SHARE_VERBS: readonly string[] = SHARER_WRITABLE_VERBS;

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

// #1659 slice 2 [automapal-orcie-be-4] (d1659 §4, §5.1): `room` and `workspace` principals, and replaceAgentShares, the
// sharer's one-transaction write of an agent's share rows.
export interface PolicyInput { principalKind: "person" | "role" | "group" | "room" | "workspace"; principalId: string; effect: "allow" | "deny"; perm: Permission; resource: string; createdBy: string }

export interface PoliciesStore extends RolePermsStore {
  /** Every row of the workspace, fresh as of the current version. */
  rows(): readonly PolicyRow[];
  version(): number;
  /** Inserts (or keeps, if the same row exists) and bumps the version. Returns the row id. */
  add(p: PolicyInput, at: Date): string;
  /** Deletes by id and bumps the version. False when no such row. */
  remove(id: string): boolean;
  /**
   * d1659 §5.1: replaces the sharer-writable rows of `agent:<agentId>` (person, room and workspace principals; allow;
   * view, talk, execute) with `next`, in one transaction and one version bump. Other rows on the agent are kept.
   * Returns what was added and removed, for the audit.
   */
  replaceAgentShares(agentId: string, next: readonly Omit<PolicyInput, "createdBy" | "effect">[], by: string, at: Date): { added: PolicyRow[]; removed: PolicyRow[] };
  /** #1672 slice 4 (d1672 §2, §7): the custom roles, oldest first. */
  /** D3667 slice 1 (Q192) [automapal-orcie-fe]: a stored base may still be the legacy viewer; GET /api/roles sends it as member. */
  customRoles(): StoredCustomRole[];
  /** Adds a custom role and bumps the version; false when the name is taken. The caller checks the name. */
  addCustomRole(r: CustomRole, at: Date): boolean;
  /** Deletes a custom role and every policy naming it, in one transaction; the removed policies (for the audit), or null when no such role. */
  removeCustomRole(name: string): PolicyRow[] | null;
  /** #1672 slice 4: the role an approval gives when none is chosen and the group map suggests none (default viewer). */
  defaultRole(): string;
  setDefaultRole(role: string, at: Date): void;
  close(): void;
}

export function openSqlitePolicies(dataDir: string, workspaceId: string): PoliciesStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS policies (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL,
      principal_kind TEXT NOT NULL CHECK (principal_kind IN ('person','role','group','room','workspace')), principal_id TEXT NOT NULL,
      effect TEXT NOT NULL CHECK (effect IN ('allow','deny')), perm TEXT NOT NULL, resource TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, id),
      UNIQUE (workspace_id, principal_kind, principal_id, effect, perm, resource));
    CREATE TABLE IF NOT EXISTS custom_roles (workspace_id TEXT NOT NULL, name TEXT NOT NULL, label TEXT NOT NULL,
      base TEXT NOT NULL CHECK (base IN ('member','viewer')), created_at INTEGER NOT NULL, PRIMARY KEY (workspace_id, name));
    CREATE TABLE IF NOT EXISTS policy_version (workspace_id TEXT PRIMARY KEY, version INTEGER NOT NULL);
    -- #1672 slice 4 [automapal-orcie-be-3]: the default role for new members (built-in or custom).
    CREATE TABLE IF NOT EXISTS role_default (workspace_id TEXT PRIMARY KEY, role TEXT NOT NULL, updated_at INTEGER NOT NULL);
    -- #1633's table stays (read once by the migration below, never written or emptied again).
    CREATE TABLE IF NOT EXISTS role_perms_off (workspace_id TEXT NOT NULL, role TEXT NOT NULL, perm TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, role, perm));
  `);
  // d1659 §4: a table made before the room and workspace kinds has the narrower CHECK; SQLite can't alter one, so copy it.
  // The check runs again inside the write lock, so two stores opening at once copy it once.
  const made = () => (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='policies'").get() as { sql: string } | undefined)?.sql ?? "";
  if (!made().includes("'workspace'")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!made().includes("'workspace'")) db.exec(`
        CREATE TABLE policies_new (
          workspace_id TEXT NOT NULL, id TEXT NOT NULL,
          principal_kind TEXT NOT NULL CHECK (principal_kind IN ('person','role','group','room','workspace')), principal_id TEXT NOT NULL,
          effect TEXT NOT NULL CHECK (effect IN ('allow','deny')), perm TEXT NOT NULL, resource TEXT NOT NULL,
          created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
          PRIMARY KEY (workspace_id, id),
          UNIQUE (workspace_id, principal_kind, principal_id, effect, perm, resource));
        INSERT INTO policies_new SELECT workspace_id, id, principal_kind, principal_id, effect, perm, resource, created_by, created_at FROM policies;
        DROP TABLE policies;
        ALTER TABLE policies_new RENAME TO policies;`);
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }
  const getVersion = db.prepare("SELECT version FROM policy_version WHERE workspace_id=?");
  const setVersion = db.prepare("INSERT INTO policy_version (workspace_id, version) VALUES (?, ?) ON CONFLICT(workspace_id) DO UPDATE SET version=excluded.version");
  const bump = db.prepare("INSERT INTO policy_version (workspace_id, version) VALUES (?, 1) ON CONFLICT(workspace_id) DO UPDATE SET version=version+1");
  const insert = db.prepare(`INSERT OR IGNORE INTO policies (workspace_id, id, principal_kind, principal_id, effect, perm, resource, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  const findId = db.prepare("SELECT id FROM policies WHERE workspace_id=? AND principal_kind=? AND principal_id=? AND effect=? AND perm=? AND resource=?");
  const del = db.prepare("DELETE FROM policies WHERE workspace_id=? AND id=?");
  const delRoleDeny = db.prepare("DELETE FROM policies WHERE workspace_id=? AND principal_kind='role' AND principal_id=? AND effect='deny' AND perm=? AND resource='*'");
  const all = db.prepare("SELECT id, principal_kind, principal_id, effect, perm, resource FROM policies WHERE workspace_id=? ORDER BY created_at, id");
  // #1672 slice 4 [automapal-orcie-be-3] (d1672 §2, §7, §8): custom roles and the default role.
  const roleList = db.prepare("SELECT name, label, base FROM custom_roles WHERE workspace_id=? ORDER BY created_at, name");
  const roleIns = db.prepare("INSERT OR IGNORE INTO custom_roles (workspace_id, name, label, base, created_at) VALUES (?,?,?,?,?)");
  const roleDel = db.prepare("DELETE FROM custom_roles WHERE workspace_id=? AND name=?");
  const roleRows = db.prepare("SELECT id, principal_kind, principal_id, effect, perm, resource FROM policies WHERE workspace_id=? AND principal_kind='role' AND principal_id=?");
  const roleRowsDel = db.prepare("DELETE FROM policies WHERE workspace_id=? AND principal_kind='role' AND principal_id=?");
  const defGet = db.prepare("SELECT role FROM role_default WHERE workspace_id=?");
  const defSet = db.prepare("INSERT INTO role_default (workspace_id, role, updated_at) VALUES (?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET role=excluded.role, updated_at=excluded.updated_at");
  const tx = <T>(f: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try { const v = f(); db.exec("COMMIT"); return v; } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  const put = (p: PolicyInput, at: Date): string => {
    insert.run(workspaceId, randomUUID(), p.principalKind, p.principalId, p.effect, p.perm, p.resource, p.createdBy, at.getTime());
    return (findId.get(workspaceId, p.principalKind, p.principalId, p.effect, p.perm, p.resource) as { id: string }).id;
  };

  // §7 migration: once, when the version row is absent. Idempotent (INSERT OR IGNORE), in one transaction.
  tx(() => {
    if (getVersion.get(workspaceId)) return;
    const off = db.prepare("SELECT role, perm FROM role_perms_off WHERE workspace_id=?").all(workspaceId) as Array<{ role: string; perm: string }>;
    const at = new Date();
    for (const { role, perm: key } of off) {
      if (!isPermissionKey(key)) continue;
      for (const perm of LEGACY_KEY[key]) put({ principalKind: "role", principalId: role, effect: "deny", perm, resource: "*", createdBy: "migration" }, at);
    }
    setVersion.run(workspaceId, 1);
  });
  setupDone();

  let cachedAt = -1, cached: PolicyRow[] = [];
  const version = () => (getVersion.get(workspaceId) as { version: number } | undefined)?.version ?? 0;
  const rows = (): readonly PolicyRow[] => {
    const v = version();
    if (v !== cachedAt) {
      cached = (all.all(workspaceId) as Array<{ id: string; principal_kind: string; principal_id: string; effect: string; perm: string; resource: string }>)
        .map((r) => ({ id: r.id, principalKind: r.principal_kind, principalId: r.principal_id, effect: r.effect, perm: r.perm, resource: r.resource }));
      cachedAt = v;
    }
    return cached;
  };
  /** A legacy key is off for a role when every one of its permissions carries a role deny on `*`. */
  const keyOff = (role: string, key: PermissionKey, rs: readonly PolicyRow[]) =>
    LEGACY_KEY[key].every((perm) => rs.some((r) => r.principalKind === "role" && r.principalId === role && r.effect === "deny" && r.perm === perm && r.resource === "*"));

  return {
    rows,
    version,
    add: (p, at) => tx(() => { const id = put(p, at); bump.run(workspaceId); return id; }),
    replaceAgentShares: (agentId, next, by, at) => tx(() => {
      const resource = `agent:${agentId}`;
      const share = (r: { principalKind: string; perm: string }) =>
        (r.principalKind === "person" || r.principalKind === "room" || r.principalKind === "workspace") && SHARE_VERBS.includes(r.perm);
      const key = (r: { principalKind: string; principalId: string; perm: string }) => `${r.principalKind}:${r.principalId}:${r.perm}`;
      const have = rows().filter((r) => r.resource === resource && r.effect === "allow" && share(r));
      const want = new Map(next.filter((r) => share(r)).map((r) => [key(r), r] as const));
      const removed = have.filter((r) => !want.has(key(r)));
      for (const r of removed) del.run(workspaceId, r.id!);
      const haveKeys = new Set(have.map(key));
      const added: PolicyRow[] = [];
      for (const r of want.values()) {
        if (haveKeys.has(key(r))) continue;
        const id = put({ ...r, resource, effect: "allow", createdBy: by }, at);
        added.push({ id, principalKind: r.principalKind, principalId: r.principalId, effect: "allow", perm: r.perm, resource });
      }
      if (added.length || removed.length) bump.run(workspaceId);
      return { added, removed };
    }),
    customRoles: () => (roleList.all(workspaceId) as Array<{ name: string; label: string; base: string }>)
      .map((r): StoredCustomRole => ({ name: r.name, label: r.label, base: r.base === "member" ? "member" : "viewer" })),
    addCustomRole: (r, at) => tx(() => {
      const n = Number(roleIns.run(workspaceId, r.name, r.label, r.base, at.getTime()).changes);
      if (n) bump.run(workspaceId);
      return n > 0;
    }),
    removeCustomRole: (name) => tx(() => {
      if (!Number(roleDel.run(workspaceId, name).changes)) return null;
      const gone = (roleRows.all(workspaceId, name) as Array<{ id: string; principal_kind: string; principal_id: string; effect: string; perm: string; resource: string }>)
        .map((r) => ({ id: r.id, principalKind: r.principal_kind, principalId: r.principal_id, effect: r.effect, perm: r.perm, resource: r.resource }));
      roleRowsDel.run(workspaceId, name);
      bump.run(workspaceId);
      return gone;
    }),
    defaultRole: () => (defGet.get(workspaceId) as { role: string } | undefined)?.role ?? "viewer",
    setDefaultRole: (role, at) => { defSet.run(workspaceId, role, at.getTime()); },
    remove: (id) => tx(() => { const n = Number(del.run(workspaceId, id).changes); if (n) bump.run(workspaceId); return n > 0; }),
    // §7 shim: /api/roles reads and writes its keys as role denies on `*`.
    off: (role: EditableRole) => { const rs = rows(); return (Object.keys(LEGACY_KEY) as PermissionKey[]).filter((k) => keyOff(role, k, rs)); },
    setOff: (role, offKeys, at) => tx(() => {
      const rs = rows();
      for (const key of Object.keys(LEGACY_KEY) as PermissionKey[]) {
        const want = offKeys.includes(key);
        if (want === keyOff(role, key, rs)) continue;
        for (const perm of LEGACY_KEY[key]) {
          if (want) put({ principalKind: "role", principalId: role, effect: "deny", perm, resource: "*", createdBy: "owner" }, at);
          else delRoleDeny.run(workspaceId, role, perm);
        }
      }
      bump.run(workspaceId);
    }),
    close: () => db.close(),
  };
}
