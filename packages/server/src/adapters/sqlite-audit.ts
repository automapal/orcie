import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import type { AuditEvent, AuditLog } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** D115: the co-owner whose request is running; every audit row it causes says so, with no change to the 100 call sites. */
export const auditActor = new AsyncLocalStorage<{ id: string }>();

export function openSqliteAudit(dataDir: string, workspaceId: string): AuditLog & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, agent_id TEXT, conversation_id TEXT, detail TEXT NOT NULL);
  `);
  setupDone();
  return {
    record(e, at) {
      // A detail that already ends with the actor's id (#1440 §7 `by co-owner <id>`) [automapal-orcie-be-2] doesn't name them twice.
      const actor = auditActor.getStore()?.id;
      const detail = actor && !e.detail.endsWith(` ${actor}`) ? `${e.detail.slice(0, 260)} (by ${actor})` : e.detail;
      return Number(db.prepare("INSERT INTO audit (workspace_id, at, kind, agent_id, conversation_id, detail) VALUES (?,?,?,?,?,?)")
        .run(workspaceId, at.toISOString(), e.kind.slice(0, 80), e.agentId ?? null, e.conversationId ?? null, detail.slice(0, 300)).lastInsertRowid);
    },
    bump(id, detail) {
      db.prepare("UPDATE audit SET detail=? WHERE id=? AND workspace_id=?").run(detail.slice(0, 300), id, workspaceId);
    },
    recent(limit) {
      return (db.prepare("SELECT at, kind, agent_id, conversation_id, detail FROM audit WHERE workspace_id=? ORDER BY id DESC LIMIT ?").all(workspaceId, Math.max(1, limit)) as Array<{ at: string; kind: string; agent_id: string | null; conversation_id: string | null; detail: string }>)
        .map((r) => ({ at: r.at, kind: r.kind, detail: r.detail, ...(r.agent_id ? { agentId: r.agent_id } : {}), ...(r.conversation_id ? { conversationId: r.conversation_id } : {}) }));
    },
    page({ limit, before, kind, exclude, agentIds, hidePrefixes }) {
      const where = ["workspace_id=?"]; const args: Array<string | number> = [workspaceId];
      if (before !== undefined) { where.push("id<?"); args.push(before); }
      if (kind !== undefined) {
        if (kind.endsWith(".")) { where.push("substr(kind, 1, ?)=?"); args.push(kind.length, kind); } else { where.push("kind=?"); args.push(kind); }
      }
      if (exclude !== undefined) {
        if (exclude.endsWith(".")) { where.push("substr(kind, 1, ?)!=?"); args.push(exclude.length, exclude); } else { where.push("kind!=?"); args.push(exclude); }
      }
      if (agentIds !== undefined) {
        if (agentIds.length === 0) return [];
        where.push(`agent_id IN (${agentIds.map(() => "?").join(",")})`); args.push(...agentIds);
      }
      for (const h of hidePrefixes ?? []) { where.push("substr(kind, 1, ?)!=?"); args.push(h.length, h); }
      args.push(Math.min(Math.max(1, limit), 500));
      return (db.prepare(`SELECT id, at, kind, agent_id, conversation_id, detail FROM audit WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`).all(...args) as Array<{ id: number; at: string; kind: string; agent_id: string | null; conversation_id: string | null; detail: string }>)
        .map((r) => ({ id: Number(r.id), at: r.at, kind: r.kind, detail: r.detail, ...(r.agent_id ? { agentId: r.agent_id } : {}), ...(r.conversation_id ? { conversationId: r.conversation_id } : {}) }));
    },
    close: () => db.close(),
  };
}
