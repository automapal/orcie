import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ACTIVITY_DETAIL_MAX_BYTES, ACTIVITY_DETAIL_WITHHELD, ACTIVITY_MAX_ROWS, ACTIVITY_RETENTION_DAYS, isActivityEndReason, type ActivityDetailBody, type ActivityEntry } from "@orcie/contract";
import { capUtf8 } from "../domain/scrub-tokens.js";
import type { ActivityLog } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** The activity feed (U11). Only what the live event already shows is stored: tool label, safe summary, times and outcome. */
export function openSqliteActivity(dataDir: string, workspaceId: string): ActivityLog & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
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
  if (!cols.includes("reason")) db.exec("ALTER TABLE activity_log ADD COLUMN reason TEXT");
  if (!cols.includes("tainted")) db.exec("ALTER TABLE activity_log ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0"); // D77
  if (!cols.includes("exit_code")) db.exec("ALTER TABLE activity_log ADD COLUMN exit_code INTEGER"); // D150: dsh bash end status
  if (!cols.includes("signal")) db.exec("ALTER TABLE activity_log ADD COLUMN signal TEXT");
  if (!cols.includes("error_summary")) db.exec("ALTER TABLE activity_log ADD COLUMN error_summary TEXT"); // D150: dsh errorSummary
  db.exec("CREATE INDEX IF NOT EXISTS activity_log_turn ON activity_log (workspace_id, turn_id)"); // calls() and attachReply
  // D77: a call's redacted input and output, apart from the feed's line so nothing that lists the feed ever reads them.
  db.exec(`CREATE TABLE IF NOT EXISTS activity_detail (workspace_id TEXT NOT NULL, call_id TEXT NOT NULL,
    input TEXT, input_bytes INTEGER NOT NULL DEFAULT 0, input_truncated INTEGER NOT NULL DEFAULT 0,
    output TEXT, output_bytes INTEGER NOT NULL DEFAULT 0, output_truncated INTEGER NOT NULL DEFAULT 0,
    withheld INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id, call_id))`);
  let inserts = 0;
  const prune = (now: Date) => {
    const cutoff = new Date(now.getTime() - ACTIVITY_RETENTION_DAYS * 86_400_000).toISOString();
    db.prepare("DELETE FROM activity_log WHERE workspace_id=? AND started_at<?").run(workspaceId, cutoff);
    db.prepare("DELETE FROM activity_log WHERE workspace_id=? AND id <= (SELECT id FROM activity_log WHERE workspace_id=? ORDER BY id DESC LIMIT 1 OFFSET ?)")
      .run(workspaceId, workspaceId, ACTIVITY_MAX_ROWS);
    // Detail goes with its feed line: kept no longer than the feed (30 days, D77).
    db.prepare("DELETE FROM activity_detail WHERE workspace_id=? AND call_id NOT IN (SELECT call_id FROM activity_log WHERE workspace_id=?)").run(workspaceId, workspaceId);
  };
  type Row = { id: number; agent_id: string; conversation_id: string; tool: string; summary: string; started_at: string; ended_at: string | null; ok: number | null; reason: string | null; exit_code: number | null; signal: string | null; error_summary: string | null; reply_seq: number | null; tainted: number; has_detail: number };
  setupDone();
  return {
    start(e, at) {
      db.prepare("INSERT INTO activity_log (workspace_id, call_id, turn_id, agent_id, conversation_id, tool, summary, started_at, args_hash, tainted) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(workspaceId, e.callId, e.turnId, e.agentId, e.conversationId, e.tool.slice(0, 64), e.summary.slice(0, 200), at.toISOString(), e.argsHash ?? null, e.tainted ? 1 : 0);
      if (++inserts % 200 === 1) prune(at);
    },
    calls(turnId, agentId, conversationId) {
      return (db.prepare("SELECT tool, summary, args_hash, ok FROM activity_log WHERE workspace_id=? AND turn_id=? AND agent_id=? AND conversation_id=? ORDER BY id").all(workspaceId, turnId, agentId, conversationId) as Array<{ tool: string; summary: string; args_hash: string | null; ok: number | null }>)
        .map((r) => ({ tool: r.tool, summary: r.summary, argsHash: r.args_hash, ok: r.ok === null ? null : r.ok === 1 }));
    },
    end(callId, ok, at, reason, tainted, outcome) {
      // Taint only ever turns on: a call that started tainted stays tainted.
      const exit = outcome?.exitCode !== undefined && Number.isSafeInteger(outcome.exitCode) && outcome.exitCode !== 0 ? outcome.exitCode : null;
      const sig = outcome?.signal !== undefined && /^[A-Za-z0-9+_-]{1,32}$/.test(outcome.signal) ? outcome.signal : null;
      const err = !ok && reason !== "refused" && outcome?.errorSummary !== undefined && outcome.errorSummary.trim() !== "" ? outcome.errorSummary.slice(0, 200) : null;
      db.prepare("UPDATE activity_log SET ended_at=?, ok=?, reason=?, tainted=MAX(tainted, ?), exit_code=?, signal=?, error_summary=? WHERE workspace_id=? AND call_id=? AND ended_at IS NULL").run(at.toISOString(), ok ? 1 : 0, !ok && reason ? reason : null, tainted ? 1 : 0, exit, sig, err, workspaceId, callId);
    },
    attachReply(turnId, replySeq) {
      db.prepare("UPDATE activity_log SET reply_seq=? WHERE workspace_id=? AND turn_id=?").run(replySeq, workspaceId, turnId);
    },
    page({ limit, before, agentId, conversationId, replySeq, agentIds, conversationIds }) {
      const where = ["workspace_id=?"]; const args: Array<string | number> = [workspaceId];
      for (const [col, ids] of [["agent_id", agentIds], ["conversation_id", conversationIds]] as const) {
        if (ids === undefined) continue;
        if (ids.length === 0) return [];
        where.push(`${col} IN (${ids.map(() => "?").join(",")})`); args.push(...ids);
      }
      if (before !== undefined) { where.push("id<?"); args.push(before); }
      if (agentId !== undefined) { where.push("agent_id=?"); args.push(agentId); }
      if (conversationId !== undefined) { where.push("conversation_id=?"); args.push(conversationId); }
      if (replySeq !== undefined) { where.push("reply_seq=?"); args.push(replySeq); }
      args.push(Math.min(Math.max(1, limit), 500));
      // hasDetail is worked out as the feed is read: a pruned detail row reads false.
      return (db.prepare(`SELECT id, agent_id, conversation_id, tool, summary, started_at, ended_at, ok, reason, exit_code, signal, error_summary, reply_seq, tainted,
        EXISTS (SELECT 1 FROM activity_detail d WHERE d.workspace_id=activity_log.workspace_id AND d.call_id=activity_log.call_id) AS has_detail
        FROM activity_log WHERE ${where.map((w) => w.replace(/^(\w+)/, "activity_log.$1")).join(" AND ")} ORDER BY id DESC LIMIT ?`).all(...args) as Row[])
        .map((r): ActivityEntry => ({ id: Number(r.id), agentId: r.agent_id, conversationId: r.conversation_id, tool: r.tool, summary: r.summary, startedAt: r.started_at,
          ...(r.ended_at ? { endedAt: r.ended_at } : {}), ...(r.ok !== null ? { ok: r.ok === 1 } : {}), ...(r.ok === 0 && isActivityEndReason(r.reason) ? { reason: r.reason } : {}), ...(r.reply_seq !== null ? { replySeq: Number(r.reply_seq) } : {}),
          ...(r.ok === 0 && typeof r.exit_code === "number" && Number.isSafeInteger(r.exit_code) && r.exit_code !== 0 ? { exitCode: r.exit_code } : {}),
          ...(r.ok === 0 && typeof r.signal === "string" && /^[A-Za-z0-9+_-]{1,32}$/.test(r.signal) ? { signal: r.signal } : {}),
          ...(r.ok === 0 && r.reason !== "refused" && typeof r.error_summary === "string" && r.error_summary.trim() !== "" ? { errorSummary: r.error_summary.slice(0, 200) } : {}),
          hasDetail: r.has_detail === 1, tainted: r.tainted === 1 }));
    },
    detail(callId, part) {
      db.prepare("INSERT OR IGNORE INTO activity_detail (workspace_id, call_id) VALUES (?, ?)").run(workspaceId, callId);
      if ("input" in part) {
        const c = capUtf8(part.input, ACTIVITY_DETAIL_MAX_BYTES);
        db.prepare("UPDATE activity_detail SET input=?, input_bytes=?, input_truncated=? WHERE workspace_id=? AND call_id=?").run(c.text, c.bytes, c.truncated ? 1 : 0, workspaceId, callId);
      } else if ("output" in part) {
        const c = capUtf8(part.output, ACTIVITY_DETAIL_MAX_BYTES);
        // A withheld call keeps its marker: nothing written later replaces it.
        db.prepare("UPDATE activity_detail SET output=?, output_bytes=?, output_truncated=? WHERE workspace_id=? AND call_id=? AND withheld=0").run(c.text, c.bytes, c.truncated ? 1 : 0, workspaceId, callId);
      } else if ("outputBytes" in part) {
        // A withheld call's output: its size only, the text never reaches this store.
        db.prepare("UPDATE activity_detail SET output_bytes=? WHERE workspace_id=? AND call_id=? AND withheld=1").run(Math.max(0, Math.floor(part.outputBytes)), workspaceId, callId);
      } else {
        db.prepare("UPDATE activity_detail SET withheld=1, output=?, output_bytes=0, output_truncated=0 WHERE workspace_id=? AND call_id=?").run(ACTIVITY_DETAIL_WITHHELD, workspaceId, callId);
      }
    },
    getDetail(id) {
      const byNumber = /^[0-9]{1,15}$/.test(id);
      const r = db.prepare(`SELECT l.id, l.agent_id, l.conversation_id, l.tool, l.started_at, l.ended_at, l.ok, d.input, d.input_bytes, d.input_truncated, d.output, d.output_bytes, d.output_truncated, d.withheld
        FROM activity_log l JOIN activity_detail d ON d.workspace_id=l.workspace_id AND d.call_id=l.call_id
        WHERE l.workspace_id=? AND ${byNumber ? "l.id=?" : "l.call_id=?"} LIMIT 1`).get(workspaceId, byNumber ? Number(id) : id) as
        { id: number; agent_id: string; conversation_id: string; tool: string; started_at: string; ended_at: string | null; ok: number | null; input: string | null; input_bytes: number | null; input_truncated: number | null; output: string | null; output_bytes: number | null; output_truncated: number | null; withheld: number | null } | undefined;
      if (!r) return undefined;
      const out: ActivityDetailBody = {
        id: Number(r.id), agentId: r.agent_id, conversationId: r.conversation_id, tool: r.tool, startedAt: r.started_at,
        ...(r.ended_at ? { endedAt: r.ended_at } : {}), ...(r.ok !== null ? { ok: r.ok === 1 } : {}),
        input: r.input ?? null, inputBytes: Number(r.input_bytes ?? 0), inputTruncated: r.input_truncated === 1,
        output: r.output ?? null, outputBytes: Number(r.output_bytes ?? 0), outputTruncated: r.output_truncated === 1,
        withheld: r.withheld === 1,
      };
      return out;
    },
    close: () => db.close(),
  };
}
