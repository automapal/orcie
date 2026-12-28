// #1633 [automapal-orcie-be-4]: the keys the owner turned off for member and viewer (d1632-signin-plugins.md §5a). An empty table
// means every role holds its defaults. Keyed by role name, so custom roles fit later without a migration.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { beginSetup } from "./sqlite-setup.js";
import type { RolePermsStore } from "../domain/role-perms.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export function openSqliteRolePerms(dataDir: string, workspaceId: string): RolePermsStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS role_perms_off (workspace_id TEXT NOT NULL, role TEXT NOT NULL, perm TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, role, perm));
  `);
  setupDone();
  const list = db.prepare("SELECT perm FROM role_perms_off WHERE workspace_id=? AND role=?");
  const clear = db.prepare("DELETE FROM role_perms_off WHERE workspace_id=? AND role=?");
  const add = db.prepare("INSERT INTO role_perms_off (workspace_id, role, perm, updated_at) VALUES (?,?,?,?)");
  return {
    off: (role) => (list.all(workspaceId, role) as Array<{ perm: string }>).map((r) => r.perm),
    setOff: (role, off, at) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        clear.run(workspaceId, role);
        for (const k of off) add.run(workspaceId, role, k, at.toISOString());
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    close: () => db.close(),
  };
}
