import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { SessionStore } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export function openSqliteSessions(dataDir: string, workspaceId: string): SessionStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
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
  // D91: the peer ids whose text a tainted session holds (JSON array); only the owner's @mention of the agent clears them.
  if (!(db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).some((c) => c.name === "taint_orgs")) db.exec("ALTER TABLE sessions ADD COLUMN taint_orgs TEXT");
  // D100: an agent can switch provider, so each provider keeps its own session per conversation (switching back resumes it).
  // Once, the key gains provider_id; existing rows keep the provider they were made on, and their taint columns as they are.
  const pk = (db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string; pk: number }>).filter((c) => c.pk > 0).map((c) => c.name);
  if (!pk.includes("provider_id")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const again = (db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string; pk: number }>).filter((c) => c.pk > 0).map((c) => c.name);
      if (!again.includes("provider_id")) {
        db.exec(`CREATE TABLE sessions_d100 (
          workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
          provider_id TEXT NOT NULL, session_ref TEXT NOT NULL, taint_fresh INTEGER NOT NULL DEFAULT 0,
          profile_hash TEXT NOT NULL DEFAULT '', taint_tracked INTEGER NOT NULL DEFAULT 1, taint_orgs TEXT,
          PRIMARY KEY (workspace_id, agent_id, conversation_id, provider_id))`);
        db.exec(`INSERT INTO sessions_d100 (workspace_id, agent_id, conversation_id, provider_id, session_ref, taint_fresh, profile_hash, taint_tracked, taint_orgs)
          SELECT workspace_id, agent_id, conversation_id, provider_id, session_ref, taint_fresh, profile_hash, taint_tracked, taint_orgs FROM sessions`);
        db.exec("DROP TABLE sessions");
        db.exec("ALTER TABLE sessions_d100 RENAME TO sessions");
      }
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }
  // D100: the newest message in the conversation when the session's last turn ended. On a resume, the messages after it and
  // before the batch are ones this session never saw (another provider's turns): they come as a history block.
  if (!(db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).some((c) => c.name === "last_seq")) db.exec("ALTER TABLE sessions ADD COLUMN last_seq INTEGER");
  const orgsOf = (v: string | null): string[] => {
    if (!v) return [];
    try { const l = JSON.parse(v) as unknown; return Array.isArray(l) ? l.filter((x): x is string => typeof x === "string" && x !== "") : ["label:"]; } catch { return ["label:"]; }
  };
  setupDone();
  return {
    get(agentId, conversationId, providerId) {
      const r = db.prepare("SELECT provider_id, session_ref, taint_fresh, profile_hash, taint_orgs, last_seq FROM sessions WHERE workspace_id=? AND agent_id=? AND conversation_id=? AND provider_id=?")
        .get(workspaceId, agentId, conversationId, providerId) as { provider_id: string; session_ref: string; taint_fresh: number; profile_hash: string; taint_orgs: string | null; last_seq: number | null } | undefined;
      const orgs = r && r.taint_fresh === 1 ? orgsOf(r.taint_orgs) : [];
      // An ended session that had held tainted text keeps its row with no ref: nothing resumes, the taint stays (04.5).
      return r && { ...(r.session_ref ? { ref: { providerId: r.provider_id, value: r.session_ref } } : {}), taintFresh: r.taint_fresh === 1, profileHash: r.profile_hash, ...(orgs.length > 0 ? { taintOrgs: orgs } : {}), ...(r.session_ref && r.last_seq !== null ? { lastSeq: Number(r.last_seq) } : {}) };
    },
    put(agentId, conversationId, ref, taintFresh, profileHash = "", taintOrgs) {
      const orgs = taintFresh && taintOrgs && taintOrgs.length > 0 ? JSON.stringify([...new Set(taintOrgs)].sort()) : null;
      // The same session keeps its last_seq; a new one has none until its turn ends (seen).
      db.prepare(`INSERT INTO sessions (workspace_id, agent_id, conversation_id, provider_id, session_ref, taint_fresh, profile_hash, taint_orgs, last_seq) VALUES (?,?,?,?,?,?,?,?,NULL)
        ON CONFLICT (workspace_id, agent_id, conversation_id, provider_id) DO UPDATE SET session_ref=excluded.session_ref, taint_fresh=excluded.taint_fresh, profile_hash=excluded.profile_hash, taint_orgs=excluded.taint_orgs,
          last_seq=CASE WHEN excluded.session_ref=sessions.session_ref THEN sessions.last_seq ELSE NULL END`)
        .run(workspaceId, agentId, conversationId, ref.providerId, ref.value, taintFresh ? 1 : 0, profileHash, orgs);
    },
    seen(agentId, conversationId, providerId, seq) {
      db.prepare("UPDATE sessions SET last_seq=? WHERE workspace_id=? AND agent_id=? AND conversation_id=? AND provider_id=? AND session_ref<>''").run(seq, workspaceId, agentId, conversationId, providerId);
    },
    // Ending a session never ends its taint (04.5: only the owner does): a tainted row loses its ref but keeps the flag.
    // Ends the conversation's session on every provider (an agent leaving a room leaves it on all of them).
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
