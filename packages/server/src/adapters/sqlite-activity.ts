import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ACTIVITY_END_REASONS, ACTIVITY_MAX_ROWS, ACTIVITY_RETENTION_DAYS, type ActivityEndReason, type ActivityEntry } from "@orcie/contract";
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
  const cols = (db.prepare("PRAGMA table_info(activity_log)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!cols.includes("turn_id")) db.exec("ALTER TABLE activity_log ADD COLUMN turn_id TEXT");
  if (!cols.includes("reply_seq")) db.exec("ALTER TABLE activity_log ADD COLUMN reply_seq INTEGER");
  if (!cols.includes("args_hash")) db.exec("ALTER TABLE activity_log ADD COLUMN args_hash TEXT");
  if (!cols.includes("end_reason")) db.exec("ALTER TABLE activity_log ADD COLUMN end_reason TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS activity_log_turn ON activity_log (workspace_id, turn_id)"); // calls() and attachReply
  let inserts = 0;
  const prune = (now: Date) => {
    const cutoff = new Date(now.getTime() - ACTIVITY_RETENTION_DAYS * 86_400_000).toISOString();
    db.prepare("DELETE FROM activity_log WHERE workspace_id=? AND started_at<?").run(workspaceId, cutoff);
    db.prepare("DELETE FROM activity_log WHERE workspace_id=? AND id <= (SELECT id FROM activity_log WHERE workspace_id=? ORDER BY id DESC LIMIT 1 OFFSET ?)")
      .run(workspaceId, workspaceId, ACTIVITY_MAX_ROWS);
  };
  type Row = { id: number; agent_id: string; conversation_id: string; tool: string; summary: string; started_at: string; ended_at: string | null; ok: number | null; end_reason: string | null; reply_seq: number | null };
  return {
    start(e, at) {
      db.prepare("INSERT INTO activity_log (workspace_id, call_id, turn_id, agent_id, conversation_id, tool, summary, started_at, args_hash) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(workspaceId, e.callId, e.turnId, e.agentId, e.conversationId, e.tool.slice(0, 64), e.summary.slice(0, 200), at.toISOString(), e.argsHash ?? null);
      if (++inserts % 200 === 1) prune(at);
    },
    calls(turnId, agentId, conversationId) {
      return (db.prepare("SELECT tool, summary, args_hash, ok FROM activity_log WHERE workspace_id=? AND turn_id=? AND agent_id=? AND conversation_id=? ORDER BY id").all(workspaceId, turnId, agentId, conversationId) as Array<{ tool: string; summary: string; args_hash: string | null; ok: number | null }>)
        .map((r) => ({ tool: r.tool, summary: r.summary, argsHash: r.args_hash, ok: r.ok === null ? null : r.ok === 1 }));
    },
    end(callId, ok, at, reason) {
      const r = !ok && reason !== undefined && ACTIVITY_END_REASONS.includes(reason) ? reason : null;
      db.prepare("UPDATE activity_log SET ended_at=?, ok=?, end_reason=? WHERE workspace_id=? AND call_id=? AND ended_at IS NULL").run(at.toISOString(), ok ? 1 : 0, r, workspaceId, callId);
    },
    attachReply(turnId, replySeq) {
      db.prepare("UPDATE activity_log SET reply_seq=? WHERE workspace_id=? AND turn_id=?").run(replySeq, workspaceId, turnId);
    },
    page({ limit, before, agentId, conversationId, replySeq }) {
      const where = ["workspace_id=?"]; const args: Array<string | number> = [workspaceId];
      if (before !== undefined) { where.push("id<?"); args.push(before); }
      if (agentId !== undefined) { where.push("agent_id=?"); args.push(agentId); }
      if (conversationId !== undefined) { where.push("conversation_id=?"); args.push(conversationId); }
      if (replySeq !== undefined) { where.push("reply_seq=?"); args.push(replySeq); }
      args.push(Math.min(Math.max(1, limit), 500));
      return (db.prepare(`SELECT id, agent_id, conversation_id, tool, summary, started_at, ended_at, ok, end_reason, reply_seq FROM activity_log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`).all(...args) as Row[])
        .map((r): ActivityEntry => ({ id: Number(r.id), agentId: r.agent_id, conversationId: r.conversation_id, tool: r.tool, summary: r.summary, startedAt: r.started_at,
          ...(r.ended_at ? { endedAt: r.ended_at } : {}), ...(r.ok !== null ? { ok: r.ok === 1 } : {}), ...(r.ok === 0 && r.end_reason && (ACTIVITY_END_REASONS as readonly string[]).includes(r.end_reason) ? { reason: r.end_reason as ActivityEndReason } : {}), ...(r.reply_seq !== null ? { replySeq: Number(r.reply_seq) } : {}) }));
    },
    close: () => db.close(),
  };
}
