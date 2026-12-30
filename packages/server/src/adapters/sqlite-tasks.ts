// The task queue (spec 06.3). Timestamps are UTC ISO strings compared as text.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { TASK_LIMITS, type TaskSource, type TaskState, type TaskView } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

type Row = { id: string; agent_id: string; source: string; state: string; attempts: number; due_at: string; title: string; text: string; result: string | null; evidence: string | null; held: number; cancelled: number; created_at: string; updated_at: string; created_by?: string | null };

export interface TaskStore {
  /** `source` and `held` come from the server, never from a body. "limit" when the agent already has too many open tasks. */
  /** byo-agents §9.4: `createdBy` is the person who made the task (the session's), so an external ask can reach them. */
  add(t: { agentId: string; source: TaskSource; title: string; text: string; dueAt: Date; held: boolean; createdBy?: string | undefined }, now: Date): TaskView | "limit";
  get(id: string): TaskView | undefined;
  /** #1317: `agentIds` keeps only those agents' tasks (a manager's view); empty means none. */
  list(q: { agentId?: string | undefined; state?: TaskState | undefined; agentIds?: readonly string[] | undefined }): TaskView[];
  /** Atomically takes the agent's oldest queued, due, not-held, not-cancelled task: running, attempts + 1. */
  take(agentId: string, now: Date): TaskView | undefined;
  /** Only the task's own agent, only while running. A failure re-queues until the third attempt, then blocks. */
  finish(agentId: string, id: string, f: { ok: boolean; result: string; evidence?: string | undefined }, now: Date): { task: TaskView; blocked: boolean } | "not_yours" | "not_running";
  /** #393: tasks that ended done at or after `sinceIso`, with what the agent gave as result and evidence. */
  doneSince(sinceIso: string): Array<{ agentId: string; result: string; evidence: string }>;
  cancel(id: string, now: Date): TaskView | undefined;
  approve(id: string, now: Date): TaskView | undefined;
  retry(id: string, now: Date): TaskView | undefined;
  close(): void;
}

export function openSqliteTasks(dataDir: string, workspaceId: string): TaskStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS tasks (workspace_id TEXT NOT NULL, id TEXT NOT NULL, agent_id TEXT NOT NULL, source TEXT NOT NULL, state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, due_at TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, result TEXT, evidence TEXT,
      held INTEGER NOT NULL DEFAULT 0, cancelled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, id));
    CREATE INDEX IF NOT EXISTS tasks_pull ON tasks (workspace_id, agent_id, state, due_at);
  `);
  // byo-agents §9.4 [automapal-orcie-be-4]: who created the task (a person id), added in place; NULL for agent and older tasks.
  if (!(db.prepare("PRAGMA table_info(tasks)").all() as Array<{ name: string }>).some((c) => c.name === "created_by")) db.exec("ALTER TABLE tasks ADD COLUMN created_by TEXT");
  const q = (sql: string) => db.prepare(sql);
  const view = (r: Row): TaskView => ({ id: r.id, agentId: r.agent_id, source: r.source as TaskSource, state: r.state as TaskState, attempts: r.attempts, dueAt: r.due_at, title: r.title, text: r.text,
    ...(r.result ? { result: r.result } : {}), ...(r.evidence ? { evidence: r.evidence } : {}), held: r.held === 1, cancelled: r.cancelled === 1, ...(r.created_by ? { createdBy: r.created_by } : {}), createdAt: r.created_at, updatedAt: r.updated_at });
  const row = (id: string) => q("SELECT * FROM tasks WHERE workspace_id=? AND id=?").get(workspaceId, id) as Row | undefined;
  const tx = <T>(f: () => T): T => { db.exec("BEGIN IMMEDIATE"); try { const r = f(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } };
  setupDone();
  return {
    add(t, now) {
      return tx(() => {
        const n = (q("SELECT COUNT(*) AS n FROM tasks WHERE workspace_id=? AND agent_id=? AND state IN ('queued','blocked','running')").get(workspaceId, t.agentId) as { n: number }).n;
        if (n >= TASK_LIMITS.queuedPerAgent) return "limit" as const;
        const id = `t-${randomBytes(6).toString("hex")}`;
        // A held task is blocked as well: it cannot start, and only an approval releases it.
        q("INSERT INTO tasks (workspace_id, id, agent_id, source, state, due_at, title, text, held, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(workspaceId, id, t.agentId, t.source, t.held ? "blocked" : "queued", t.dueAt.toISOString(), t.title, t.text, t.held ? 1 : 0, t.createdBy ?? null, now.toISOString(), now.toISOString());
        return view(row(id)!);
      });
    },
    get: (id) => { const r = row(id); return r ? view(r) : undefined; },
    list({ agentId, state, agentIds }) {
      const where = ["workspace_id=?"], args: string[] = [workspaceId];
      if (agentId) { where.push("agent_id=?"); args.push(agentId); }
      if (agentIds !== undefined) {
        if (agentIds.length === 0) return [];
        where.push(`agent_id IN (${agentIds.map(() => "?").join(",")})`); args.push(...agentIds);
      }
      if (state) { where.push("state=?"); args.push(state); }
      return (q(`SELECT * FROM tasks WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT 200`).all(...args) as Row[]).map(view);
    },
    doneSince(sinceIso) {
      return (q("SELECT agent_id, result, evidence FROM tasks WHERE workspace_id=? AND state='done' AND updated_at>=?").all(workspaceId, sinceIso) as Array<{ agent_id: string; result: string | null; evidence: string | null }>)
        .map((r) => ({ agentId: r.agent_id, result: r.result ?? "", evidence: r.evidence ?? "" }));
    },
    take(agentId, now) {
      return tx(() => {
        const r = q("SELECT * FROM tasks WHERE workspace_id=? AND agent_id=? AND state='queued' AND held=0 AND cancelled=0 AND due_at<=? ORDER BY due_at, created_at, id LIMIT 1").get(workspaceId, agentId, now.toISOString()) as Row | undefined;
        if (!r) return undefined;
        q("UPDATE tasks SET state='running', attempts=attempts+1, updated_at=? WHERE workspace_id=? AND id=?").run(now.toISOString(), workspaceId, r.id);
        return view(row(r.id)!);
      });
    },
    finish(agentId, id, f, now) {
      return tx(() => {
        const r = row(id);
        if (!r || r.agent_id !== agentId) return "not_yours" as const;
        if (r.state !== "running") return "not_running" as const;
        const ok = f.ok, last = r.attempts >= TASK_LIMITS.maxAttempts;
        const state: TaskState = ok ? "done" : last ? "blocked" : "queued";
        q("UPDATE tasks SET state=?, result=?, evidence=?, updated_at=? WHERE workspace_id=? AND id=?").run(state, f.result, f.evidence ?? null, now.toISOString(), workspaceId, id);
        return { task: view(row(id)!), blocked: state === "blocked" };
      });
    },
    // Cancel is the owner's alone: an agent's result text never reaches this. A cancelled task never runs, whatever its state.
    cancel(id, now) {
      return tx(() => {
        const r = row(id);
        if (!r) return undefined;
        q("UPDATE tasks SET cancelled=1, state=CASE WHEN state IN ('queued','running') THEN 'blocked' ELSE state END, updated_at=? WHERE workspace_id=? AND id=?").run(now.toISOString(), workspaceId, id);
        return view(row(id)!);
      });
    },
    approve(id, now) {
      return tx(() => {
        const r = row(id);
        if (!r) return undefined;
        // Clears the hold; a held task was blocked, so it is queued now (unless the owner cancelled it).
        q("UPDATE tasks SET held=0, state=CASE WHEN state='blocked' AND cancelled=0 THEN 'queued' ELSE state END, updated_at=? WHERE workspace_id=? AND id=?").run(now.toISOString(), workspaceId, id);
        return view(row(id)!);
      });
    },
    retry(id, now) {
      return tx(() => {
        const r = row(id);
        if (!r) return undefined;
        // Retry clears cancel and a block; a hold stays (the task stays blocked until it is approved). Attempts start again.
        q("UPDATE tasks SET cancelled=0, attempts=0, state=CASE WHEN held=1 THEN 'blocked' WHEN state IN ('blocked','failed','done') THEN 'queued' ELSE state END, updated_at=? WHERE workspace_id=? AND id=?").run(now.toISOString(), workspaceId, id);
        return view(row(id)!);
      });
    },
    close() { db.close(); },
  };
}
