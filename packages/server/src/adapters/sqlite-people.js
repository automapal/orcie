// People (spec 04 section 1, L2.2): the owner and everyone who signed in with Google. Bound by Google's account id (sub), never
// by email.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
export const OWNER_ID = "owner";
export function openSqlitePeople(dataDir, workspaceId, now) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(dataDir, "orcie.db"));
    db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS people (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, display_name TEXT NOT NULL, email TEXT NOT NULL, state TEXT NOT NULL, role TEXT NOT NULL,
      google_sub TEXT, created_at TEXT NOT NULL, last_seen_at TEXT, PRIMARY KEY (workspace_id, id));
    CREATE UNIQUE INDEX IF NOT EXISTS people_sub ON people (workspace_id, google_sub) WHERE google_sub IS NOT NULL;
  `);
    const q = (sql) => db.prepare(sql);
    // The owner always exists, approved; its record is never changed through the API.
    q("INSERT OR IGNORE INTO people (workspace_id, id, display_name, email, state, role, created_at) VALUES (?, ?, 'Owner', '', 'approved', 'owner', ?)").run(workspaceId, OWNER_ID, now.toISOString());
    const row = (r) => ({ id: r.id, displayName: r.display_name, email: r.email, state: r.state, role: r.role, googleSub: r.google_sub ?? null, createdAt: r.created_at, lastSeenAt: r.last_seen_at ?? null });
    return {
        get(id) { const r = q("SELECT * FROM people WHERE workspace_id=? AND id=?").get(workspaceId, id); return r ? row(r) : undefined; },
        bySub(sub) { const r = q("SELECT * FROM people WHERE workspace_id=? AND google_sub=?").get(workspaceId, sub); return r ? row(r) : undefined; },
        list() { return q("SELECT * FROM people WHERE workspace_id=? ORDER BY role='owner' DESC, created_at, id").all(workspaceId).map(row); },
        create(p, at) {
            const id = `p_${randomBytes(9).toString("base64url")}`;
            q("INSERT INTO people (workspace_id, id, display_name, email, state, role, google_sub, created_at) VALUES (?,?,?,?, 'pending', 'member', ?, ?)")
                .run(workspaceId, id, p.displayName, p.email, p.googleSub, at.toISOString());
            return this.get(id);
        },
        setState(id, state) { q("UPDATE people SET state=? WHERE workspace_id=? AND id=? AND role<>'owner'").run(state, workspaceId, id); },
        setSub(id, sub, email) {
            q("UPDATE people SET google_sub=? WHERE workspace_id=? AND id=?").run(sub, workspaceId, id);
            if (email !== undefined)
                q("UPDATE people SET email=? WHERE workspace_id=? AND id=?").run(email, workspaceId, id);
        },
        seen(id, at) { q("UPDATE people SET last_seen_at=? WHERE workspace_id=? AND id=?").run(at.toISOString(), workspaceId, id); },
        close() { db.close(); },
    };
}
