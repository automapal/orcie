// Durable 2FA state (spec 04 section 2): the encrypted secret, the last used step, recovery-code hashes and failed attempts.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface TwoFactorRow { secretEnc: string | null; pendingEnc: string | null; keyFp: string | null; enrolled: boolean; lastStep: number }

export interface TwoFactorStore {
  get(): TwoFactorRow;
  setPending(pendingEnc: string, keyFp: string): void;
  /** Makes the pending secret the enrolled one and stores the recovery-code hashes, in one transaction. */
  confirm(lastStep: number, recoveryHashes: readonly string[]): void;
  /** Moves the last used step forward only (never back), so a step is never accepted twice, also after a restart. */
  useStep(step: number): boolean;
  unusedRecovery(): string[];
  useRecovery(hash: string, at: number): boolean;
  failures(scope: "account" | "session" | "client", key: string, since: number): number;
  recordFailure(keys: ReadonlyArray<["account" | "session" | "client", string]>, at: number): void;
  purgeAttempts(before: number): void;
  /** Removes the enrollment, recovery codes and attempts (orcie 2fa-reset). */
  reset(): void;
  close(): void;
}

export function openSqliteTwoFactor(dataDir: string, workspaceId: string): TwoFactorStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS twofa (
      workspace_id TEXT PRIMARY KEY, secret_enc TEXT, pending_enc TEXT, key_fp TEXT, enrolled INTEGER NOT NULL DEFAULT 0, last_step INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS twofa_recovery (
      workspace_id TEXT NOT NULL, hash TEXT NOT NULL, used_at INTEGER, PRIMARY KEY (workspace_id, hash));
    CREATE TABLE IF NOT EXISTS twofa_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, scope TEXT NOT NULL, k TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS twofa_attempts_k ON twofa_attempts (workspace_id, scope, k, at);
  `);
  const q = (sql: string) => db.prepare(sql);
  q("INSERT OR IGNORE INTO twofa (workspace_id) VALUES (?)").run(workspaceId);
  const tx = (f: () => void) => { db.exec("BEGIN IMMEDIATE"); try { f(); db.exec("COMMIT"); } catch (e) { try { db.exec("ROLLBACK"); } catch { /* gone */ } throw e; } };
  setupDone();
  return {
    get() {
      const r = q("SELECT secret_enc, pending_enc, key_fp, enrolled, last_step FROM twofa WHERE workspace_id=?").get(workspaceId) as any;
      return { secretEnc: r.secret_enc ?? null, pendingEnc: r.pending_enc ?? null, keyFp: r.key_fp ?? null, enrolled: Number(r.enrolled) === 1, lastStep: Number(r.last_step) };
    },
    setPending(pendingEnc, keyFp) { q("UPDATE twofa SET pending_enc=?, key_fp=? WHERE workspace_id=? AND enrolled=0").run(pendingEnc, keyFp, workspaceId); },
    confirm(lastStep, hashes) {
      tx(() => {
        q("UPDATE twofa SET secret_enc=pending_enc, pending_enc=NULL, enrolled=1, last_step=? WHERE workspace_id=?").run(lastStep, workspaceId);
        q("DELETE FROM twofa_recovery WHERE workspace_id=?").run(workspaceId);
        for (const h of hashes) q("INSERT INTO twofa_recovery (workspace_id, hash) VALUES (?, ?)").run(workspaceId, h);
      });
    },
    useStep(step) { return Number(q("UPDATE twofa SET last_step=? WHERE workspace_id=? AND last_step < ?").run(step, workspaceId, step).changes) === 1; },
    unusedRecovery() { return (q("SELECT hash FROM twofa_recovery WHERE workspace_id=? AND used_at IS NULL").all(workspaceId) as Array<{ hash: string }>).map((r) => r.hash); },
    useRecovery(hash, at) { return Number(q("UPDATE twofa_recovery SET used_at=? WHERE workspace_id=? AND hash=? AND used_at IS NULL").run(at, workspaceId, hash).changes) === 1; },
    failures(scope, key, since) {
      return Number((q("SELECT COUNT(*) AS n FROM twofa_attempts WHERE workspace_id=? AND scope=? AND k=? AND at>=?").get(workspaceId, scope, key, since) as { n: number }).n);
    },
    recordFailure(keys, at) { tx(() => { for (const [scope, k] of keys) q("INSERT INTO twofa_attempts (workspace_id, scope, k, at) VALUES (?,?,?,?)").run(workspaceId, scope, k, at); }); },
    purgeAttempts(before) { q("DELETE FROM twofa_attempts WHERE workspace_id=? AND at<?").run(workspaceId, before); },
    reset() {
      tx(() => {
        q("UPDATE twofa SET secret_enc=NULL, pending_enc=NULL, key_fp=NULL, enrolled=0, last_step=0 WHERE workspace_id=?").run(workspaceId);
        q("DELETE FROM twofa_recovery WHERE workspace_id=?").run(workspaceId);
        q("DELETE FROM twofa_attempts WHERE workspace_id=?").run(workspaceId);
      });
    },
    close() { db.close(); },
  };
}

/**
 * D83: members no longer have a two-step of their own. Deletes the rows an earlier version kept for them (one per member, keyed
 * `<workspace>:member:<id>`), with their recovery codes and attempt counters. The owner's row is never matched.
 */
export function dropMemberTwoFactor(dataDir: string, workspaceId: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    const like = `${workspaceId.replace(/[\\%_]/g, "\\$&")}:member:%`;
    for (const t of ["twofa", "twofa_recovery", "twofa_attempts"]) {
      try { db.prepare(`DELETE FROM ${t} WHERE workspace_id LIKE ? ESCAPE '\\'`).run(like); } catch { /* table not created yet */ }
    }
  } finally { db.close(); }
}
