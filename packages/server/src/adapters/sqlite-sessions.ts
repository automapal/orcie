import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { SessionStore } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export function openSqliteSessions(dataDir: string, workspaceId: string): SessionStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS sessions (
      workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      provider_id TEXT NOT NULL, session_ref TEXT NOT NULL, taint_fresh INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, agent_id, conversation_id));
  `);
  // The profile frame a session was made under (spec 02.3); sessions from before profiles had none.
  if (!(db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).some((c) => c.name === "profile_hash")) db.exec("ALTER TABLE sessions ADD COLUMN profile_hash TEXT NOT NULL DEFAULT ''");
  // P0 (spec 04.5): before this, every session was saved as untainted, including ones that hold a member's text. Once, when
  // the marker column is added, every existing session is marked tainted, so each resumes only after the owner's own batch
  // (which starts it fresh). Costs one fresh session per existing conversation; nothing is lost but the old context.
  if (!(db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).some((c) => c.name === "taint_tracked")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      // Checked again under the write lock: the server and the CLI may open the database at the same moment (backend).
      if (!(db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).some((c) => c.name === "taint_tracked")) {
        db.exec("ALTER TABLE sessions ADD COLUMN taint_tracked INTEGER NOT NULL DEFAULT 1");
        db.exec("UPDATE sessions SET taint_fresh=1");
      }
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }
  return {
    get(agentId, conversationId) {
      const r = db.prepare("SELECT provider_id, session_ref, taint_fresh, profile_hash FROM sessions WHERE workspace_id=? AND agent_id=? AND conversation_id=?")
        .get(workspaceId, agentId, conversationId) as { provider_id: string; session_ref: string; taint_fresh: number; profile_hash: string } | undefined;
      // An ended session that had held tainted text keeps its row with no ref: nothing resumes, the taint stays (04.5).
      return r && { ...(r.session_ref ? { ref: { providerId: r.provider_id, value: r.session_ref } } : {}), taintFresh: r.taint_fresh === 1, profileHash: r.profile_hash };
    },
    put(agentId, conversationId, ref, taintFresh, profileHash = "") {
      db.prepare(`INSERT INTO sessions (workspace_id, agent_id, conversation_id, provider_id, session_ref, taint_fresh, profile_hash) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT (workspace_id, agent_id, conversation_id) DO UPDATE SET provider_id=excluded.provider_id, session_ref=excluded.session_ref, taint_fresh=excluded.taint_fresh, profile_hash=excluded.profile_hash`)
        .run(workspaceId, agentId, conversationId, ref.providerId, ref.value, taintFresh ? 1 : 0, profileHash);
    },
    // Ending a session never ends its taint (04.5: only the owner does): a tainted row loses its ref but keeps the flag.
    end(agentId, conversationId) {
      db.prepare("DELETE FROM sessions WHERE workspace_id=? AND agent_id=? AND conversation_id=? AND taint_fresh=0").run(workspaceId, agentId, conversationId);
      db.prepare("UPDATE sessions SET session_ref='' WHERE workspace_id=? AND agent_id=? AND conversation_id=?").run(workspaceId, agentId, conversationId);
    },
    endForProvider(providerId) {
      const n = Number(db.prepare("DELETE FROM sessions WHERE workspace_id=? AND provider_id=? AND taint_fresh=0").run(workspaceId, providerId).changes);
      return n + Number(db.prepare("UPDATE sessions SET session_ref='' WHERE workspace_id=? AND provider_id=? AND session_ref != ''").run(workspaceId, providerId).changes);
    },
    close: () => db.close(),
  };
}
