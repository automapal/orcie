import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** One browser sign-in. Only the sha256 of the cookie token is stored, never the token. Times are epoch milliseconds. */
export interface WebSession { csrf: string; created: number; last: number; /** Passed the second factor (spec 04 section 2). */ passed: boolean }

export interface WebSessionStore {
  get(keyHash: string): WebSession | undefined;
  /** Adds a sign-in and ends the oldest ones beyond `max` (spec 04 section 1). */
  add(keyHash: string, s: WebSession, max: number): void;
  touch(keyHash: string, last: number): void;
  delete(keyHash: string): void;
  /** Ends every sign-in but `keep`; with `unpassedOnly`, only those that have not passed 2FA. */
  deleteOthers(keep: string, unpassedOnly: boolean): void;
  /** Removes every sign-in past the idle or absolute limit. */
  purge(now: number, idleMs: number, maxMs: number): void;
  close(): void;
}

/** Browser sign-ins kept in the database, so they survive a restart (`./orcie down` then `up`). */
export function openSqliteWebSessions(dataDir: string, workspaceId: string): WebSessionStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS web_sessions (
      workspace_id TEXT NOT NULL, key_hash TEXT NOT NULL, csrf TEXT NOT NULL, created INTEGER NOT NULL, last INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, key_hash));
  `);
  if (!(db.prepare("PRAGMA table_info(web_sessions)").all() as Array<{ name: string }>).some((c) => c.name === "passed")) db.exec("ALTER TABLE web_sessions ADD COLUMN passed INTEGER NOT NULL DEFAULT 0");
  const q = (sql: string) => db.prepare(sql);
  return {
    get(keyHash) {
      const r = q("SELECT csrf, created, last, passed FROM web_sessions WHERE workspace_id=? AND key_hash=?").get(workspaceId, keyHash) as any;
      return r && { csrf: r.csrf, created: Number(r.created), last: Number(r.last), passed: Number(r.passed) === 1 };
    },
    add(keyHash, s, max) {
      q("INSERT OR REPLACE INTO web_sessions (workspace_id, key_hash, csrf, created, last, passed) VALUES (?,?,?,?,?,?)").run(workspaceId, keyHash, s.csrf, s.created, s.last, s.passed ? 1 : 0);
      // Oldest first by the order they were added (rowid), not by their clock time: a clock set back must not make the new
      // sign-in look oldest. The one just added is never removed.
      q(`DELETE FROM web_sessions WHERE workspace_id=? AND key_hash<>? AND key_hash NOT IN
           (SELECT key_hash FROM web_sessions WHERE workspace_id=? ORDER BY rowid DESC LIMIT ?)`).run(workspaceId, keyHash, workspaceId, Math.max(1, max));
    },
    touch(keyHash, last) { q("UPDATE web_sessions SET last=MAX(last, ?) WHERE workspace_id=? AND key_hash=?").run(last, workspaceId, keyHash); },
    delete(keyHash) { q("DELETE FROM web_sessions WHERE workspace_id=? AND key_hash=?").run(workspaceId, keyHash); },
    deleteOthers(keep, unpassedOnly) { q(`DELETE FROM web_sessions WHERE workspace_id=? AND key_hash<>?${unpassedOnly ? " AND passed=0" : ""}`).run(workspaceId, keep); },
    purge(now, idleMs, maxMs) { q("DELETE FROM web_sessions WHERE workspace_id=? AND (? - last > ? OR ? - created > ?)").run(workspaceId, now, idleMs, now, maxMs); },
    close() { db.close(); },
  };
}
