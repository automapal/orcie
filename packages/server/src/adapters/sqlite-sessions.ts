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
  return {
    get(agentId, conversationId) {
      const r = db.prepare("SELECT provider_id, session_ref, taint_fresh FROM sessions WHERE workspace_id=? AND agent_id=? AND conversation_id=?")
        .get(workspaceId, agentId, conversationId) as { provider_id: string; session_ref: string; taint_fresh: number } | undefined;
      return r && { ref: { providerId: r.provider_id, value: r.session_ref }, taintFresh: r.taint_fresh === 1 };
    },
    put(agentId, conversationId, ref, taintFresh) {
      db.prepare(`INSERT INTO sessions (workspace_id, agent_id, conversation_id, provider_id, session_ref, taint_fresh) VALUES (?,?,?,?,?,?)
        ON CONFLICT (workspace_id, agent_id, conversation_id) DO UPDATE SET provider_id=excluded.provider_id, session_ref=excluded.session_ref, taint_fresh=excluded.taint_fresh`)
        .run(workspaceId, agentId, conversationId, ref.providerId, ref.value, taintFresh ? 1 : 0);
    },
    end(agentId, conversationId) {
      db.prepare("DELETE FROM sessions WHERE workspace_id=? AND agent_id=? AND conversation_id=?").run(workspaceId, agentId, conversationId);
    },
    endForProvider(providerId) {
      return Number(db.prepare("DELETE FROM sessions WHERE workspace_id=? AND provider_id=?").run(workspaceId, providerId).changes);
    },
    close: () => db.close(),
  };
}
