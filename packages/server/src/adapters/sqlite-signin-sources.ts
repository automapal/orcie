// #1632 slice 2 (d1632 §1) [automapal-orcie-be-4]: the owner's switch for each sign-in source. A source with no row keeps its default
// (domain/signin-sources.ts): today's built-in sign-ins on, a new plugin source off. `join_policy` and `join_role` are slice 3's, kept
// NULL here.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { beginSetup } from "./sqlite-setup.js";
import type { JoinSetting, SigninSourceStore } from "../domain/signin-sources.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export function openSqliteSigninSources(dataDir: string, workspaceId: string): SigninSourceStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS signin_sources (workspace_id TEXT NOT NULL, id TEXT NOT NULL, enabled INTEGER NOT NULL, join_policy TEXT, join_role TEXT,
      updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, id));
    CREATE TABLE IF NOT EXISTS signin_group_roles (workspace_id TEXT NOT NULL, source_id TEXT NOT NULL, grp TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role <> 'owner'), updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, source_id, grp));
    CREATE TABLE IF NOT EXISTS signin_auto_joins (workspace_id TEXT NOT NULL, source_id TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS signin_auto_joins_at ON signin_auto_joins (workspace_id, source_id, at);
    CREATE TABLE IF NOT EXISTS signin_person_groups (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, source_id TEXT NOT NULL, grp TEXT NOT NULL,
      at TEXT NOT NULL, PRIMARY KEY (workspace_id, person_id, source_id, grp));
    CREATE INDEX IF NOT EXISTS signin_person_groups_by_source ON signin_person_groups (workspace_id, source_id);
  `);
  // #1672 slice 4 [automapal-orcie-be-3] (d1672 §12 item 4): the map may name a custom role, so a table made with the old
  // CHECK (role IN ('member','viewer')) is rebuilt with one that only keeps owner out. The server checks the role exists.
  const made = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='signin_group_roles'").get() as { sql: string } | undefined;
  if (made?.sql.includes("IN ('member','viewer')")) {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE signin_group_roles_new (workspace_id TEXT NOT NULL, source_id TEXT NOT NULL, grp TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role <> 'owner'), updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, source_id, grp));
      INSERT INTO signin_group_roles_new SELECT workspace_id, source_id, grp, role, updated_at FROM signin_group_roles;
      DROP TABLE signin_group_roles;
      ALTER TABLE signin_group_roles_new RENAME TO signin_group_roles;
      COMMIT;`);
  }
  const q = (sql: string) => db.prepare(sql);
  setupDone();
  return {
    enabled(id) {
      const r = q("SELECT enabled FROM signin_sources WHERE workspace_id=? AND id=?").get(workspaceId, id) as { enabled: number } | undefined;
      return r === undefined ? undefined : r.enabled === 1;
    },
    setEnabled(id, enabled, now) {
      q(`INSERT INTO signin_sources (workspace_id, id, enabled, updated_at) VALUES (?,?,?,?)
         ON CONFLICT (workspace_id, id) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at`).run(workspaceId, id, enabled ? 1 : 0, now.toISOString());
    },
    // #1632 slice 4 [automapal-orcie-be-4]: the group-to-role map; the CHECK keeps owner out even if a caller slips.
    groupRoles(id) {
      return (q("SELECT grp, role FROM signin_group_roles WHERE workspace_id=? AND source_id=? ORDER BY grp").all(workspaceId, id) as { grp: string; role: string }[])
        .map((r) => ({ group: r.grp, role: r.role }));
    },
    setGroupRoles(id, entries, now) {
      db.exec("BEGIN IMMEDIATE");
      try {
        q("DELETE FROM signin_group_roles WHERE workspace_id=? AND source_id=?").run(workspaceId, id);
        const ins = q("INSERT OR REPLACE INTO signin_group_roles (workspace_id, source_id, grp, role, updated_at) VALUES (?,?,?,?,?)");
        for (const e of entries) ins.run(workspaceId, id, e.group, e.role, now.toISOString());
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    // #1632 slice 3 [automapal-orcie-be-4]: an unknown stored policy, or an auto without member/viewer, reads as unset (the default).
    join(id) {
      const r = q("SELECT join_policy, join_role FROM signin_sources WHERE workspace_id=? AND id=?").get(workspaceId, id) as
        { join_policy: string | null; join_role: string | null } | undefined;
      if (r?.join_policy === "invite" || r?.join_policy === "pending") return { policy: r.join_policy };
      if (r?.join_policy === "auto" && (r.join_role === "member" || r.join_role === "viewer")) return { policy: "auto", role: r.join_role };
      return undefined;
    },
    setJoin(id, j: JoinSetting, enabledIfNew, now) {
      const role = j.policy === "auto" ? j.role : null;
      q(`INSERT INTO signin_sources (workspace_id, id, enabled, join_policy, join_role, updated_at) VALUES (?,?,?,?,?,?)
         ON CONFLICT (workspace_id, id) DO UPDATE SET join_policy=excluded.join_policy, join_role=excluded.join_role, updated_at=excluded.updated_at`)
        .run(workspaceId, id, enabledIfNew ? 1 : 0, j.policy, role, now.toISOString());
    },
    takeAutoJoin(id, at, max, windowMs) {
      const t = at.getTime();
      db.exec("BEGIN IMMEDIATE");
      try {
        q("DELETE FROM signin_auto_joins WHERE workspace_id=? AND source_id=? AND at<=?").run(workspaceId, id, t - windowMs);
        const n = (q("SELECT COUNT(*) AS n FROM signin_auto_joins WHERE workspace_id=? AND source_id=?").get(workspaceId, id) as { n: number }).n;
        const ok = n < max;
        if (ok) q("INSERT INTO signin_auto_joins (workspace_id, source_id, at) VALUES (?,?,?)").run(workspaceId, id, t);
        db.exec("COMMIT");
        return ok;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    // #1672 criterion 5 [automapal-orcie-be-4]: each person's groups from their last sign-in per source, replaced whole.
    signinGroups(personId) {
      return (q("SELECT source_id, grp FROM signin_person_groups WHERE workspace_id=? AND person_id=? ORDER BY source_id, grp").all(workspaceId, personId) as { source_id: string; grp: string }[])
        .map((r) => ({ source: r.source_id, group: r.grp }));
    },
    setSigninGroups(sourceId, personId, groups, now) {
      db.exec("BEGIN IMMEDIATE");
      try {
        q("DELETE FROM signin_person_groups WHERE workspace_id=? AND person_id=? AND source_id=?").run(workspaceId, personId, sourceId);
        const ins = q("INSERT OR IGNORE INTO signin_person_groups (workspace_id, person_id, source_id, grp, at) VALUES (?,?,?,?,?)");
        for (const g of groups) ins.run(workspaceId, personId, sourceId, g, now.toISOString());
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    dropPersonGroups(personId) { q("DELETE FROM signin_person_groups WHERE workspace_id=? AND person_id=?").run(workspaceId, personId); },
    // A plugin id has no "--" (contract PLUGIN_ID), so the prefix names only this plugin's sources.
    dropPluginGroups(pluginId) { q("DELETE FROM signin_person_groups WHERE workspace_id=? AND substr(source_id, 1, ?)=?").run(workspaceId, pluginId.length + 2, `${pluginId}--`); },
    close() { db.close(); },
  };
}
