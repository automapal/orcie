import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** One browser sign-in. Only the sha256 of the cookie token is stored, never the token. Times are epoch milliseconds. */
export interface WebSession {
  csrf: string; created: number; last: number;
  /** Passed the second factor (spec 04 section 2). */ passed: boolean;
  /** Whose sign-in it is ("owner" for the owner). */ personId: string;
  /** A random id the owner sees in the sessions list; never the cookie or its hash. */ publicId: string;
  /** C1 (QA): the public Host it was made on, or "" for the local address. It works only there. */ host?: string;
  /** D94: the browser and system it was made from ("Chrome on Android"), for the owner's notice. */ device?: string;
  /** D94: made on a device that had never signed in before. */ deviceNew?: boolean;
  /** D1660 §1: how it signed in (`google`, `password`, `lan`, `automapal` or `<pluginId>--<signinId>`); `legacy` for old rows. */
  source?: string;
  /** D1660 §1: the provider subject at sign-in, for the identity re-check. Never shown in an API. */ sub?: string;
  /** D1660 §4: the client address at sign-in and at the last touch. Never leaves the server. */ firstIp?: string; lastIp?: string;
  /** D1660 §3 [automapal-orcie-be-4]: when the identity re-check last passed; unset for rows from before it (checked at once). */
  checkedAt?: number;
  /** D1660 §3: when a plugin re-check first failed (the grace start), and when one was last tried; unset while checks pass. */
  checkFailedAt?: number; checkTriedAt?: number;
}
/** D1660 §2: the limits one source's sessions run under. With `renew` off, idle is counted from sign-in. */
export interface SessionLimits { idleMs: number; maxMs: number; renew: boolean }
export interface WebSessionRow extends WebSession { keyHash: string }

export interface WebSessionStore {
  get(keyHash: string): WebSession | undefined;
  /** Adds a sign-in and ends that person's earliest-added ones beyond `max` (spec 04 section 1: per person). */
  add(keyHash: string, s: WebSession, max: number): void;
  /** Moves `last`; with `ip`, also records the client address (D1660 §4). */
  touch(keyHash: string, last: number, ip?: string): void;
  /**
   * D1660 §3 [automapal-orcie-be-4]: records a re-check. `passed`: `checked_at = at` and the grace ends. Otherwise (the plugin
   * couldn't answer) `checked_at` stays, `check_failed_at` is set if it isn't yet, and `check_tried_at = at`.
   */
  checked(keyHash: string, at: number, passed: boolean): void;
  delete(keyHash: string): void;
  /** Ends every sign-in but `keep`; with `unpassedOnly`, only those that have not passed 2FA. */
  deleteOthers(keep: string, unpassedOnly: boolean): void;
  /** The same for one member: passing or enrolling ends only that person's other sign-ins (D78). */
  list(): WebSessionRow[];
  byPublicId(publicId: string): WebSessionRow | undefined;
  /** Ends every sign-in of a person; returns their key hashes, so live streams can be cut. */
  deletePerson(personId: string): string[];
  /** D109: end a person's other sign-ins (keeps the one making the change); returns the ended keys. */
  deletePersonExcept(personId: string, keep: string): string[];
  /** Ends every sign-in (C1: the instance's name changed); returns their key hashes, so live streams can be cut. */
  deleteAll(): string[];
  /** Disconnect: ends every sign-in made through a public address (a non-empty Host); local ones stay. Returns their key hashes. */
  deletePublic(): string[];
  /** D136/D107: ends every sign-in made on one listener's host (turning that listener off); returns their key hashes. */
  deleteHost(host: string): string[];
  /** #82: ends every sign-in whose host starts with `prefix`, except those on `keep`; returns their key hashes. */
  deleteHostPrefix(prefix: string, keep?: string): string[];
  /** D94: records a device id (its hash) and says whether it had signed in before (the install's first device counts as known). */
  /** Records the device; true when it signed in before. `firstIsKnown`: the person's very first device counts as known (lead:
   * only when it signs in on 127.0.0.1; a headless install's first sign-in through the public address raises the notice). */
  knownDevice(personId: string, idHash: string, at: number, firstIsKnown: boolean): boolean;
  /** Removes every sign-in past the idle or absolute limit of its source's policy (D1660 §2). */
  purge(now: number, limitsOf: (source: string) => SessionLimits): void;
  close(): void;
}

/** Browser sign-ins kept in the database, so they survive a restart (`./orcie down` then `up`). */
export function openSqliteWebSessions(dataDir: string, workspaceId: string): WebSessionStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS web_sessions (
      workspace_id TEXT NOT NULL, key_hash TEXT NOT NULL, csrf TEXT NOT NULL, created INTEGER NOT NULL, last INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, key_hash));
  `);
  const cols = (db.prepare("PRAGMA table_info(web_sessions)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!cols.includes("passed")) db.exec("ALTER TABLE web_sessions ADD COLUMN passed INTEGER NOT NULL DEFAULT 0");
  // People (L2.2): sign-ins made before them were the owner's.
  if (!cols.includes("person_id")) db.exec("ALTER TABLE web_sessions ADD COLUMN person_id TEXT NOT NULL DEFAULT 'owner'");
  if (!cols.includes("public_id")) {
    db.exec("ALTER TABLE web_sessions ADD COLUMN public_id TEXT NOT NULL DEFAULT ''");
    for (const r of db.prepare("SELECT rowid AS id FROM web_sessions").all() as Array<{ id: number }>) db.prepare("UPDATE web_sessions SET public_id=? WHERE rowid=?").run(randomBytes(16).toString("base64url"), r.id);
  }
  // C1: sign-ins made before it have no Host: they keep working on the local address and are refused on a public name.
  if (!cols.includes("host")) db.exec("ALTER TABLE web_sessions ADD COLUMN host TEXT NOT NULL DEFAULT ''");
  // D94: sign-ins from before it count as known devices (no notice for them).
  if (!cols.includes("device")) db.exec("ALTER TABLE web_sessions ADD COLUMN device TEXT NOT NULL DEFAULT ''");
  if (!cols.includes("device_new")) db.exec("ALTER TABLE web_sessions ADD COLUMN device_new INTEGER NOT NULL DEFAULT 0");
  // D1660 §1, §4 [automapal-orcie-be-4]: sign-ins from before it read as `legacy` (the workspace policy) with no subject or IP.
  if (!cols.includes("source")) db.exec("ALTER TABLE web_sessions ADD COLUMN source TEXT NOT NULL DEFAULT 'legacy'");
  if (!cols.includes("sub")) db.exec("ALTER TABLE web_sessions ADD COLUMN sub TEXT");
  if (!cols.includes("first_ip")) db.exec("ALTER TABLE web_sessions ADD COLUMN first_ip TEXT NOT NULL DEFAULT ''");
  if (!cols.includes("last_ip")) db.exec("ALTER TABLE web_sessions ADD COLUMN last_ip TEXT NOT NULL DEFAULT ''");
  // D1660 §3 [automapal-orcie-be-4]: rows from before it were never checked, so their first request re-checks.
  if (!cols.includes("checked_at")) db.exec("ALTER TABLE web_sessions ADD COLUMN checked_at INTEGER");
  if (!cols.includes("check_failed_at")) db.exec("ALTER TABLE web_sessions ADD COLUMN check_failed_at INTEGER");
  if (!cols.includes("check_tried_at")) db.exec("ALTER TABLE web_sessions ADD COLUMN check_tried_at INTEGER");
  // D94 (QA): devices are known per person, so a browser that once asked for access as a stranger is still new for the owner.
  db.exec("CREATE TABLE IF NOT EXISTS web_person_devices (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, id_hash TEXT NOT NULL, first_seen INTEGER NOT NULL, PRIMARY KEY (workspace_id, person_id, id_hash))");
  const row = (r: any): WebSessionRow => ({ keyHash: r.key_hash, csrf: r.csrf, created: Number(r.created), last: Number(r.last), passed: Number(r.passed) === 1, personId: r.person_id, publicId: r.public_id, host: String(r.host ?? ""), device: String(r.device ?? ""), deviceNew: Number(r.device_new) === 1, source: String(r.source ?? "legacy"), ...(r.sub == null ? {} : { sub: String(r.sub) }), firstIp: String(r.first_ip ?? ""), lastIp: String(r.last_ip ?? ""), ...(r.checked_at == null ? {} : { checkedAt: Number(r.checked_at) }), ...(r.check_failed_at == null ? {} : { checkFailedAt: Number(r.check_failed_at) }), ...(r.check_tried_at == null ? {} : { checkTriedAt: Number(r.check_tried_at) }) });
  const q = (sql: string) => db.prepare(sql);
  setupDone();
  return {
    get(keyHash) {
      const r = q("SELECT * FROM web_sessions WHERE workspace_id=? AND key_hash=?").get(workspaceId, keyHash) as any;
      if (!r) return undefined;
      const { keyHash: _k, ...rest } = row(r);
      return rest;
    },
    add(keyHash, s, max) {
      q("INSERT OR REPLACE INTO web_sessions (workspace_id, key_hash, csrf, created, last, passed, person_id, public_id, host, device, device_new, source, sub, first_ip, last_ip, checked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(workspaceId, keyHash, s.csrf, s.created, s.last, s.passed ? 1 : 0, s.personId, s.publicId, s.host ?? "", s.device ?? "", s.deviceNew ? 1 : 0, s.source ?? "legacy", s.sub ?? null, s.firstIp ?? "", s.lastIp ?? s.firstIp ?? "", s.checkedAt ?? null);
      // Oldest first by the order they were added (rowid), not by their clock time: a clock set back must not make the new
      // sign-in look oldest. The one just added is never removed.
      q(`DELETE FROM web_sessions WHERE workspace_id=? AND person_id=? AND key_hash<>? AND key_hash NOT IN
           (SELECT key_hash FROM web_sessions WHERE workspace_id=? AND person_id=? ORDER BY rowid DESC LIMIT ?)`).run(workspaceId, s.personId, keyHash, workspaceId, s.personId, Math.max(1, max));
    },
    knownDevice(personId, idHash, at, firstIsKnown) {
      // The first device an install ever sees (its owner's, at setup on this computer) has nothing to be new against.
      const first = !q("SELECT 1 FROM web_person_devices WHERE workspace_id=? AND person_id=? LIMIT 1").get(workspaceId, personId);
      const added = Number(q("INSERT OR IGNORE INTO web_person_devices (workspace_id, person_id, id_hash, first_seen) VALUES (?,?,?,?)").run(workspaceId, personId, idHash, at).changes) === 1;
      return (first && firstIsKnown) || !added;
    },
    touch(keyHash, last, ip) {
      if (ip === undefined) q("UPDATE web_sessions SET last=MAX(last, ?) WHERE workspace_id=? AND key_hash=?").run(last, workspaceId, keyHash);
      else q("UPDATE web_sessions SET last=MAX(last, ?), last_ip=? WHERE workspace_id=? AND key_hash=?").run(last, ip, workspaceId, keyHash);
    },
    checked(keyHash, at, passed) {
      if (passed) q("UPDATE web_sessions SET checked_at=?, check_failed_at=NULL, check_tried_at=NULL WHERE workspace_id=? AND key_hash=?").run(at, workspaceId, keyHash);
      else q("UPDATE web_sessions SET check_failed_at=COALESCE(check_failed_at, ?), check_tried_at=? WHERE workspace_id=? AND key_hash=?").run(at, at, workspaceId, keyHash);
    },
    delete(keyHash) { q("DELETE FROM web_sessions WHERE workspace_id=? AND key_hash=?").run(workspaceId, keyHash); },
    // 2FA is the owner's: passing or enrolling ends only the owner's other sign-ins, never a member's.
    deleteOthers(keep, unpassedOnly) { q(`DELETE FROM web_sessions WHERE workspace_id=? AND person_id='owner' AND key_hash<>?${unpassedOnly ? " AND passed=0" : ""}`).run(workspaceId, keep); },
    list() { return (q("SELECT * FROM web_sessions WHERE workspace_id=? ORDER BY rowid").all(workspaceId) as any[]).map(row); },
    byPublicId(publicId) { const r = q("SELECT * FROM web_sessions WHERE workspace_id=? AND public_id=?").get(workspaceId, publicId); return r ? row(r) : undefined; },
    deletePerson(personId) {
      const keys = (q("SELECT key_hash FROM web_sessions WHERE workspace_id=? AND person_id=?").all(workspaceId, personId) as Array<{ key_hash: string }>).map((r) => r.key_hash);
      q("DELETE FROM web_sessions WHERE workspace_id=? AND person_id=?").run(workspaceId, personId);
      return keys;
    },
    deletePersonExcept(personId, keep) {
      const keys = (q("SELECT key_hash FROM web_sessions WHERE workspace_id=? AND person_id=? AND key_hash<>?").all(workspaceId, personId, keep) as Array<{ key_hash: string }>).map((r) => r.key_hash);
      q("DELETE FROM web_sessions WHERE workspace_id=? AND person_id=? AND key_hash<>?").run(workspaceId, personId, keep);
      return keys;
    },
    deleteAll() {
      const keys = (q("SELECT key_hash FROM web_sessions WHERE workspace_id=?").all(workspaceId) as Array<{ key_hash: string }>).map((r) => r.key_hash);
      q("DELETE FROM web_sessions WHERE workspace_id=?").run(workspaceId);
      return keys;
    },
    deletePublic() {
      const keys = (q("SELECT key_hash FROM web_sessions WHERE workspace_id=? AND host<>''").all(workspaceId) as Array<{ key_hash: string }>).map((r) => r.key_hash);
      q("DELETE FROM web_sessions WHERE workspace_id=? AND host<>''").run(workspaceId);
      return keys;
    },
    deleteHost(host) {
      if (host === "") return []; // never the local address's sign-ins
      const keys = (q("SELECT key_hash FROM web_sessions WHERE workspace_id=? AND host=?").all(workspaceId, host) as Array<{ key_hash: string }>).map((r) => r.key_hash);
      q("DELETE FROM web_sessions WHERE workspace_id=? AND host=?").run(workspaceId, host);
      return keys;
    },
    deleteHostPrefix(prefix, keep) {
      if (prefix === "") return []; // never every sign-in, nor the local address's
      const where = "workspace_id=? AND substr(host,1,?)=? AND host<>?";
      const args = [workspaceId, prefix.length, prefix, keep ?? ""] as const;
      const keys = (q(`SELECT key_hash FROM web_sessions WHERE ${where}`).all(...args) as Array<{ key_hash: string }>).map((r) => r.key_hash);
      q(`DELETE FROM web_sessions WHERE ${where}`).run(...args);
      return keys;
    },
    purge(now, limitsOf) {
      const sources = (q("SELECT DISTINCT source FROM web_sessions WHERE workspace_id=?").all(workspaceId) as Array<{ source: string }>).map((r) => r.source);
      for (const source of sources) {
        const { idleMs, maxMs, renew } = limitsOf(source);
        q(`DELETE FROM web_sessions WHERE workspace_id=? AND source=? AND (? - ${renew ? "last" : "created"} > ? OR ? - created > ?)`).run(workspaceId, source, now, idleMs, now, maxMs);
      }
    },
    close() { db.close(); },
  };
}
