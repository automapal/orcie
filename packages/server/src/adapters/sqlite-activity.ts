import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ACTIVITY_MAX_ROWS, ACTIVITY_RETENTION_DAYS, type ActivityEntry } from "@orcie/contract";
import type { ActivityLog } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** The activity feed (U11). Only what the live event already shows is stored: tool label, safe summary, times and outcome. */
export function openSqliteActivity(dataDir: string, workspaceId: string): ActivityLog & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS activity_log (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, call_id TEXT NOT NULL,
      agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, tool TEXT NOT NULL, summary TEXT NOT NULL, started_at TEXT NOT NULL,
      ended_at TEXT, ok INTEGER);
    CREATE INDEX IF NOT EXISTS activity_log_call ON activity_log (workspace_id, call_id);
  `);
  let inserts = 0;
  const prune = (now: Date) => {
    const cutoff = new Date(now.getTime() - ACTIVITY_RETENTION_DAYS * 86_400_000).toISOString();
    db.prepare("DELETE FROM activity_log WHERE workspace_id=? AND started_at<?").run(workspaceId, cutoff);
    db.prepare("DELETE FROM activity_log WHERE workspace_id=? AND id <= (SELECT id FROM activity_log WHERE workspace_id=? ORDER BY id DESC LIMIT 1 OFFSET ?)")
      .run(workspaceId, workspaceId, ACTIVITY_MAX_ROWS);
  };
  type Row = { id: number; agent_id: string; conversation_id: string; tool: string; summary: string; started_at: string; ended_at: string | null; ok: number | null };
  return {
    start(e, at) {
      db.prepare("INSERT INTO activity_log (workspace_id, call_id, agent_id, conversation_id, tool, summary, started_at) VALUES (?,?,?,?,?,?,?)")
        .run(workspaceId, e.callId, e.agentId, e.conversationId, e.tool.slice(0, 64), e.summary.slice(0, 200), at.toISOString());
      if (++inserts % 200 === 1) prune(at);
    },
    end(callId, ok, at) {
      db.prepare("UPDATE activity_log SET ended_at=?, ok=? WHERE workspace_id=? AND call_id=? AND ended_at IS NULL").run(at.toISOString(), ok ? 1 : 0, workspaceId, callId);
    },
    page({ limit, before, agentId, conversationId }) {
      const where = ["workspace_id=?"]; const args: Array<string | number> = [workspaceId];
      if (before !== undefined) { where.push("id<?"); args.push(before); }
      if (agentId !== undefined) { where.push("agent_id=?"); args.push(agentId); }
      if (conversationId !== undefined) { where.push("conversation_id=?"); args.push(conversationId); }
      args.push(Math.min(Math.max(1, limit), 500));
      return (db.prepare(`SELECT id, agent_id, conversation_id, tool, summary, started_at, ended_at, ok FROM activity_log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`).all(...args) as Row[])
        .map((r): ActivityEntry => ({ id: Number(r.id), agentId: r.agent_id, conversationId: r.conversation_id, tool: r.tool, summary: r.summary, startedAt: r.started_at,
          ...(r.ended_at ? { endedAt: r.ended_at } : {}), ...(r.ok !== null ? { ok: r.ok === 1 } : {}) }));
    },
    close: () => db.close(),
  };
}
