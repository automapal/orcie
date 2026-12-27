// Reminders and promises (spec 03.3-03.4, U7). Times are UTC ISO strings, compared as text (same format, so order holds).
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { PROMISE_LIMITS, REMINDER_LIMITS, type PromiseView, type ReminderView } from "@orcie/contract";
import type { ReminderStore } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

type RRow = { id: string; agent_id: string; note: string; due_at: string; created_at: string; state: string; ended_at: string | null };
type PRow = { id: string; agent_id: string; text: string; due_at: string | null; created_at: string; state: string; ended_at: string | null };

export function openSqliteReminders(dataDir: string, workspaceId: string): ReminderStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS reminders (workspace_id TEXT NOT NULL, id TEXT NOT NULL, agent_id TEXT NOT NULL, note TEXT NOT NULL,
      due_at TEXT NOT NULL, created_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', ended_at TEXT, PRIMARY KEY (workspace_id, id));
    CREATE INDEX IF NOT EXISTS reminders_due ON reminders (workspace_id, state, due_at);
    CREATE TABLE IF NOT EXISTS promises (workspace_id TEXT NOT NULL, id TEXT NOT NULL, agent_id TEXT NOT NULL, text TEXT NOT NULL,
      due_at TEXT, created_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', ended_at TEXT, PRIMARY KEY (workspace_id, id));
  `);
  const q = (sql: string) => db.prepare(sql);
  if (!(db.prepare("PRAGMA table_info(reminders)").all() as Array<{ name: string }>).some((c) => c.name === "conversation_id")) db.exec("ALTER TABLE reminders ADD COLUMN conversation_id TEXT"); // D115
  const rView = (r: RRow): ReminderView => ({ id: r.id, agentId: r.agent_id, note: r.note, dueAt: r.due_at, createdAt: r.created_at, state: r.state as ReminderView["state"], ...(r.ended_at ? { endedAt: r.ended_at } : {}) });
  const pView = (r: PRow, now: Date): PromiseView => ({
    id: r.id, agentId: r.agent_id, text: r.text, ...(r.due_at ? { dueAt: r.due_at } : {}), createdAt: r.created_at, state: r.state as PromiseView["state"],
    ...(r.ended_at ? { endedAt: r.ended_at } : {}), overdue: r.state === "open" && r.due_at !== null && r.due_at <= now.toISOString(),
  });
  const newId = (prefix: string) => `${prefix}-${randomBytes(6).toString("hex")}`;
  const agentFilter = (agentId?: string) => (agentId ? { sql: " AND agent_id=?", args: [agentId] } : { sql: "", args: [] as string[] });
  /** #1317: one agent and/or a set of agents (a manager's view); undefined when the set is empty, so nothing matches. */
  const listFilter = (agentId: string | undefined, agentIds: readonly string[] | undefined) => {
    const f = agentFilter(agentId);
    if (agentIds === undefined) return f;
    if (agentIds.length === 0) return undefined;
    return { sql: `${f.sql} AND agent_id IN (${agentIds.map(() => "?").join(",")})`, args: [...f.args, ...agentIds] };
  };
  setupDone();
  return {
    reminderConversation(id) { return (q("SELECT conversation_id FROM reminders WHERE workspace_id=? AND id=?").get(workspaceId, id) as { conversation_id: string | null } | undefined)?.conversation_id ?? undefined; },
    addReminder(agentId, note, dueAt, now, conversationId) {
      const n = (q("SELECT COUNT(*) AS n FROM reminders WHERE workspace_id=? AND agent_id=? AND state='pending'").get(workspaceId, agentId) as { n: number }).n;
      if (n >= REMINDER_LIMITS.pendingPerAgent) return "limit";
      const id = newId("r");
      q("INSERT INTO reminders (workspace_id, id, agent_id, note, due_at, created_at, conversation_id) VALUES (?,?,?,?,?,?,?)").run(workspaceId, id, agentId, note, dueAt.toISOString(), now.toISOString(), conversationId ?? null);
      return rView(q("SELECT * FROM reminders WHERE workspace_id=? AND id=?").get(workspaceId, id) as RRow);
    },
    reminder(id) {
      const r = q("SELECT * FROM reminders WHERE workspace_id=? AND id=?").get(workspaceId, id) as RRow | undefined;
      return r ? rView(r) : undefined;
    },
    reminders({ agentId, all, agentIds, conversationIds }) {
      const g = listFilter(agentId, agentIds);
      if (!g) return [];
      // #1317 (lead #5892): a reminder set in a conversation the viewer can't see stays hidden; one set outside any conversation stays shown.
      const f = conversationIds === undefined ? g : { sql: `${g.sql} AND (conversation_id IS NULL${conversationIds.length ? ` OR conversation_id IN (${conversationIds.map(() => "?").join(",")})` : ""})`, args: [...g.args, ...conversationIds] };
      const rows = all
        ? q(`SELECT * FROM reminders WHERE workspace_id=?${f.sql} ORDER BY created_at DESC, id LIMIT 500`).all(workspaceId, ...f.args)
        : q(`SELECT * FROM reminders WHERE workspace_id=? AND state='pending'${f.sql} ORDER BY due_at, id LIMIT 500`).all(workspaceId, ...f.args);
      return (rows as RRow[]).map(rView);
    },
    endReminder(id, state, now, agentId) {
      const f = agentFilter(agentId);
      const r = q(`UPDATE reminders SET state=?, ended_at=? WHERE workspace_id=? AND id=? AND state='pending'${f.sql}`).run(state, now.toISOString(), workspaceId, id, ...f.args);
      return Number(r.changes) === 1;
    },
    due(now) {
      return (q("SELECT * FROM reminders WHERE workspace_id=? AND state='pending' AND due_at<=? ORDER BY due_at, id LIMIT 100").all(workspaceId, now.toISOString()) as RRow[]).map(rView);
    },
    addPromise(agentId, text, dueAt, now) {
      const n = (q("SELECT COUNT(*) AS n FROM promises WHERE workspace_id=? AND agent_id=? AND state='open'").get(workspaceId, agentId) as { n: number }).n;
      if (n >= PROMISE_LIMITS.openPerAgent) return "limit";
      const id = newId("p");
      q("INSERT INTO promises (workspace_id, id, agent_id, text, due_at, created_at) VALUES (?,?,?,?,?,?)").run(workspaceId, id, agentId, text, dueAt?.toISOString() ?? null, now.toISOString());
      return pView(q("SELECT * FROM promises WHERE workspace_id=? AND id=?").get(workspaceId, id) as PRow, now);
    },
    promises({ agentId, all, agentIds }, now) {
      const f = listFilter(agentId, agentIds);
      if (!f) return [];
      const rows = all
        ? q(`SELECT * FROM promises WHERE workspace_id=?${f.sql} ORDER BY created_at DESC, id LIMIT 500`).all(workspaceId, ...f.args)
        : q(`SELECT * FROM promises WHERE workspace_id=? AND state='open'${f.sql} ORDER BY due_at IS NULL, due_at, created_at, id LIMIT 500`).all(workspaceId, ...f.args);
      return (rows as PRow[]).map((r) => pView(r, now));
    },
    endPromise(agentId, id, state, now) {
      const r = q("UPDATE promises SET state=?, ended_at=? WHERE workspace_id=? AND id=? AND agent_id=? AND state='open'").run(state, now.toISOString(), workspaceId, id, agentId);
      return Number(r.changes) === 1;
    },
    close: () => db.close(),
  };
}
