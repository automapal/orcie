// #1632 slice 2 (d1632 §1) [automapal-orcie-be-4]: the owner's switch for each sign-in source. A source with no row keeps its default
// (domain/signin-sources.ts): today's built-in sign-ins on, a new plugin source off. `join_policy` and `join_role` are slice 3's, kept
// NULL here.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { beginSetup } from "./sqlite-setup.js";
import type { SigninSourceStore } from "../domain/signin-sources.js";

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
  `);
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
    close() { db.close(); },
  };
}
