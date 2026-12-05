import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
/** Browser sign-ins kept in the database, so they survive a restart (`./orcie down` then `up`). */
export function openSqliteWebSessions(dataDir, workspaceId) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(dataDir, "orcie.db"));
    db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS web_sessions (
      workspace_id TEXT NOT NULL, key_hash TEXT NOT NULL, csrf TEXT NOT NULL, created INTEGER NOT NULL, last INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, key_hash));
  `);
    const cols = db.prepare("PRAGMA table_info(web_sessions)").all().map((c) => c.name);
    if (!cols.includes("passed"))
        db.exec("ALTER TABLE web_sessions ADD COLUMN passed INTEGER NOT NULL DEFAULT 0");
    // People (L2.2): sign-ins made before them were the owner's.
    if (!cols.includes("person_id"))
        db.exec("ALTER TABLE web_sessions ADD COLUMN person_id TEXT NOT NULL DEFAULT 'owner'");
    if (!cols.includes("public_id")) {
        db.exec("ALTER TABLE web_sessions ADD COLUMN public_id TEXT NOT NULL DEFAULT ''");
        for (const r of db.prepare("SELECT rowid AS id FROM web_sessions").all())
            db.prepare("UPDATE web_sessions SET public_id=? WHERE rowid=?").run(randomBytes(16).toString("base64url"), r.id);
    }
    const row = (r) => ({ keyHash: r.key_hash, csrf: r.csrf, created: Number(r.created), last: Number(r.last), passed: Number(r.passed) === 1, personId: r.person_id, publicId: r.public_id });
    const q = (sql) => db.prepare(sql);
    return {
        get(keyHash) {
            const r = q("SELECT * FROM web_sessions WHERE workspace_id=? AND key_hash=?").get(workspaceId, keyHash);
            if (!r)
                return undefined;
            const { keyHash: _k, ...rest } = row(r);
            return rest;
        },
        add(keyHash, s, max) {
            q("INSERT OR REPLACE INTO web_sessions (workspace_id, key_hash, csrf, created, last, passed, person_id, public_id) VALUES (?,?,?,?,?,?,?,?)")
                .run(workspaceId, keyHash, s.csrf, s.created, s.last, s.passed ? 1 : 0, s.personId, s.publicId);
            // Oldest first by the order they were added (rowid), not by their clock time: a clock set back must not make the new
            // sign-in look oldest. The one just added is never removed.
            q(`DELETE FROM web_sessions WHERE workspace_id=? AND person_id=? AND key_hash<>? AND key_hash NOT IN
           (SELECT key_hash FROM web_sessions WHERE workspace_id=? AND person_id=? ORDER BY rowid DESC LIMIT ?)`).run(workspaceId, s.personId, keyHash, workspaceId, s.personId, Math.max(1, max));
        },
        touch(keyHash, last) { q("UPDATE web_sessions SET last=MAX(last, ?) WHERE workspace_id=? AND key_hash=?").run(last, workspaceId, keyHash); },
        delete(keyHash) { q("DELETE FROM web_sessions WHERE workspace_id=? AND key_hash=?").run(workspaceId, keyHash); },
        // 2FA is the owner's: passing or enrolling ends only the owner's other sign-ins, never a member's.
        deleteOthers(keep, unpassedOnly) { q(`DELETE FROM web_sessions WHERE workspace_id=? AND person_id='owner' AND key_hash<>?${unpassedOnly ? " AND passed=0" : ""}`).run(workspaceId, keep); },
        list() { return q("SELECT * FROM web_sessions WHERE workspace_id=? ORDER BY rowid").all(workspaceId).map(row); },
        byPublicId(publicId) { const r = q("SELECT * FROM web_sessions WHERE workspace_id=? AND public_id=?").get(workspaceId, publicId); return r ? row(r) : undefined; },
        deletePerson(personId) {
            const keys = q("SELECT key_hash FROM web_sessions WHERE workspace_id=? AND person_id=?").all(workspaceId, personId).map((r) => r.key_hash);
            q("DELETE FROM web_sessions WHERE workspace_id=? AND person_id=?").run(workspaceId, personId);
            return keys;
        },
        purge(now, idleMs, maxMs) { q("DELETE FROM web_sessions WHERE workspace_id=? AND (? - last > ? OR ? - created > ?)").run(workspaceId, now, idleMs, now, maxMs); },
        close() { db.close(); },
    };
}
