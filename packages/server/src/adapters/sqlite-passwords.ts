// D109: members' passwords and reset links, and the sign-in failure counters. Only hashes are stored (the password never, the reset token
// as a SHA-256 hash like a D113 link). A reset is single use and lasts 24 hours.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export const RESET_TTL_MS = 24 * 3_600_000;
export const EMAIL_FAILS = { max: 5, windowMs: 15 * 60_000 } as const;
export const ADDRESS_FAILS = { max: 20, windowMs: 3_600_000 } as const;
export const BACKOFF_BASE_MS = 15 * 60_000;
export const BACKOFF_CAP_MS = 24 * 3_600_000;
export const BACKOFF_RESET_MS = 24 * 3_600_000;
export const normalizeLogin = (e: string) => e.trim().toLowerCase();
const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const RESET_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export interface PasswordStore {
  /** The stored hash of a person, if they have a password. */
  hashOf(personId: string): string | undefined;
  /** Sets or replaces a person's password hash. */
  set(personId: string, hash: string, at: Date): void;
  has(personId: string): boolean;
  /** A reset link for a person with a password: the token comes back once. */
  createReset(personId: string, at: Date): string;
  /** Uses a reset token: the person it belongs to, or undefined (unknown, used, expired). One guarded statement. */
  useReset(token: string, at: Date): string | undefined;
  /** Whether the token names a reset that can still be used. Takes nothing. */
  resetUsable(token: string, at: Date): boolean;
  /** Counts a failed sign-in against an email and an address. */
  fail(email: string, address: string, at: Date): void;
  /** Whether sign-in is closed to this email (5 failures in 15 minutes) or this address (20 in an hour). */
  locked(email: string, address: string, at: Date): boolean;
  /** A success clears the email's own failures. */
  clearFailures(email: string): void;
  /** D137: the owner's login name (an email, never verified or mailed), or undefined. At most one. */
  ownerLogin(): string | undefined;
  setOwnerLogin(email: string): void;
  /** D137: removes the owner's login name and the backoff state (the password hash is removed with `remove`). */
  clearOwnerLogin(): void;
  remove(personId: string): void;
  /**
   * D137: the owner's lock escalates. After the failures that would close the email (5 in 15 minutes) a lock starts: 15 minutes, and each
   * further lock within 24 hours of the last one doubles it (30, 60, ... capped at 24 hours). Never permanent. Returns the lock's end.
   */
  escalate(email: string, at: Date): number | undefined;
  /** The end of an active escalated lock, in ms, or undefined. */
  lockedUntil(email: string, at: Date): number | undefined;
  /** A success clears the email's escalation (the next lock is 15 minutes again). */
  clearBackoff(email: string): void;
  close(): void;
}

export function openSqlitePasswords(dataDir: string, workspaceId: string): PasswordStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS member_passwords (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, hash TEXT NOT NULL, set_at TEXT NOT NULL, PRIMARY KEY (workspace_id, person_id));
    CREATE TABLE IF NOT EXISTS password_resets (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, person_id TEXT NOT NULL, token_hash TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT,
      PRIMARY KEY (workspace_id, id));
    CREATE UNIQUE INDEX IF NOT EXISTS password_resets_hash ON password_resets (token_hash);
    CREATE TABLE IF NOT EXISTS password_failures (workspace_id TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, at_ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS password_failures_by_key ON password_failures (workspace_id, scope, key, at_ms);
    CREATE TABLE IF NOT EXISTS owner_login (workspace_id TEXT PRIMARY KEY, email TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS password_backoff (workspace_id TEXT NOT NULL, key TEXT NOT NULL, level INTEGER NOT NULL, until_ms INTEGER NOT NULL, last_ms INTEGER NOT NULL, PRIMARY KEY (workspace_id, key));
  `);
  const q = (sql: string) => db.prepare(sql);
  const count = (scope: string, key: string, since: number) => Number((q("SELECT COUNT(*) AS n FROM password_failures WHERE workspace_id=? AND scope=? AND key=? AND at_ms>?").get(workspaceId, scope, key, since) as { n: number }).n);
  setupDone();
  return {
    hashOf: (id) => (q("SELECT hash FROM member_passwords WHERE workspace_id=? AND person_id=?").get(workspaceId, id) as { hash: string } | undefined)?.hash,
    set(id, hash, at) { q("INSERT INTO member_passwords (workspace_id, person_id, hash, set_at) VALUES (?,?,?,?) ON CONFLICT (workspace_id, person_id) DO UPDATE SET hash=excluded.hash, set_at=excluded.set_at").run(workspaceId, id, hash, at.toISOString()); },
    has: (id) => !!q("SELECT 1 AS x FROM member_passwords WHERE workspace_id=? AND person_id=?").get(workspaceId, id),
    createReset(personId, at) {
      const token = randomBytes(32).toString("base64url");
      q("UPDATE password_resets SET used_at=? WHERE workspace_id=? AND person_id=? AND used_at IS NULL").run(at.toISOString(), workspaceId, personId); // a new link replaces the old one
      q("INSERT INTO password_resets (workspace_id, id, person_id, token_hash, created_at, expires_at) VALUES (?,?,?,?,?,?)")
        .run(workspaceId, randomUUID(), personId, hashToken(token), at.toISOString(), new Date(at.getTime() + RESET_TTL_MS).toISOString());
      return token;
    },
    useReset(token, at) {
      const r = q("UPDATE password_resets SET used_at=? WHERE workspace_id=? AND token_hash=? AND used_at IS NULL AND expires_at>? RETURNING person_id")
        .get(at.toISOString(), workspaceId, hashToken(token), at.toISOString()) as { person_id: string } | undefined;
      return r?.person_id;
    },
    resetUsable: (token, at) => !!q("SELECT 1 AS x FROM password_resets WHERE workspace_id=? AND token_hash=? AND used_at IS NULL AND expires_at>?").get(workspaceId, hashToken(token), at.toISOString()),
    fail(email, address, at) {
      const t = at.getTime();
      q("DELETE FROM password_failures WHERE workspace_id=? AND at_ms<=?").run(workspaceId, t - ADDRESS_FAILS.windowMs);
      q("INSERT INTO password_failures (workspace_id, scope, key, at_ms) VALUES (?,?,?,?)").run(workspaceId, "email", normalizeLogin(email), t);
      q("INSERT INTO password_failures (workspace_id, scope, key, at_ms) VALUES (?,?,?,?)").run(workspaceId, "address", address, t);
    },
    locked: (email, address, at) => count("email", normalizeLogin(email), at.getTime() - EMAIL_FAILS.windowMs) >= EMAIL_FAILS.max || count("address", address, at.getTime() - ADDRESS_FAILS.windowMs) >= ADDRESS_FAILS.max,
    clearFailures(email) { q("DELETE FROM password_failures WHERE workspace_id=? AND scope='email' AND key=?").run(workspaceId, normalizeLogin(email)); },
    ownerLogin: () => (q("SELECT email FROM owner_login WHERE workspace_id=?").get(workspaceId) as { email: string } | undefined)?.email,
    setOwnerLogin(email) { q("INSERT INTO owner_login (workspace_id, email) VALUES (?,?) ON CONFLICT (workspace_id) DO UPDATE SET email=excluded.email").run(workspaceId, normalizeLogin(email)); },
    clearOwnerLogin() { q("DELETE FROM owner_login WHERE workspace_id=?").run(workspaceId); q("DELETE FROM password_backoff WHERE workspace_id=?").run(workspaceId); },
    remove(id) { q("DELETE FROM member_passwords WHERE workspace_id=? AND person_id=?").run(workspaceId, id); },
    escalate(email, at) {
      const key = normalizeLogin(email), t = at.getTime();
      const cur = q("SELECT level, until_ms, last_ms FROM password_backoff WHERE workspace_id=? AND key=?").get(workspaceId, key) as { level: number; until_ms: number; last_ms: number } | undefined;
      if (cur && cur.until_ms > t) return cur.until_ms;
      if (count("email", key, t - EMAIL_FAILS.windowMs) < EMAIL_FAILS.max) return undefined;
      const level = cur && t - cur.last_ms < BACKOFF_RESET_MS ? cur.level + 1 : 0;
      const until = t + Math.min(BACKOFF_BASE_MS * 2 ** level, BACKOFF_CAP_MS);
      q("INSERT INTO password_backoff (workspace_id, key, level, until_ms, last_ms) VALUES (?,?,?,?,?) ON CONFLICT (workspace_id, key) DO UPDATE SET level=excluded.level, until_ms=excluded.until_ms, last_ms=excluded.last_ms").run(workspaceId, key, level, until, t);
      q("DELETE FROM password_failures WHERE workspace_id=? AND scope='email' AND key=?").run(workspaceId, key); // the next lock needs 5 fresh failures
      return until;
    },
    lockedUntil(email, at) { const r = q("SELECT until_ms FROM password_backoff WHERE workspace_id=? AND key=?").get(workspaceId, normalizeLogin(email)) as { until_ms: number } | undefined; return r && r.until_ms > at.getTime() ? r.until_ms : undefined; },
    clearBackoff(email) { q("DELETE FROM password_backoff WHERE workspace_id=? AND key=?").run(workspaceId, normalizeLogin(email)); },
    close: () => db.close(),
  };
}
