// #1669 [automapal-orcie-be] personal to-dos (docs/design/d1669-personal-todos.md §8): the table and its queries. The checks,
// actions, withdrawal and sweeps that use them are in domain/todos.ts.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { TODO_STATES, type TodoCard, type TodoLink, type TodoResultMeta, type TodoState } from "@orcie/contract";
import { beginSetup } from "./sqlite-setup.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** One row of `todos`, as stored. `links` is JSON text; `tainted` is 0 or 1. */
export type TodoRow = {
  workspace_id: string; id: string; conversation_id: string; agent_id: string; on_behalf_of: string | null; recipient_id: string;
  state: string; title: string; body: string | null; action: string | null; links: string | null; due: string | null;
  idem_key: string | null; tainted: number; created_at: string; handled_by: string | null; handled_at: string | null; note: string | null;
};

/** The names the card shows come from the room and the people/agent stores, so the caller passes them in. */
export type TodoNames = { roomTitle: string; agentName: string; onBehalfOfName?: string };

export function todoCard(r: TodoRow, names: TodoNames): TodoCard {
  return {
    id: r.id, state: r.state as TodoState,
    source: {
      conversationId: r.conversation_id, roomTitle: names.roomTitle, agentId: r.agent_id, agentName: names.agentName,
      ...(r.on_behalf_of ? { onBehalfOf: { id: r.on_behalf_of, name: names.onBehalfOfName ?? r.on_behalf_of } } : {}),
    },
    recipientId: r.recipient_id, title: r.title,
    ...(r.body !== null ? { body: r.body } : {}), ...(r.action !== null ? { action: r.action } : {}),
    ...(r.links !== null ? { links: JSON.parse(r.links) as TodoLink[] } : {}), ...(r.due !== null ? { due: r.due } : {}),
    createdAt: r.created_at,
    ...(r.handled_by !== null ? { handledBy: r.handled_by } : {}), ...(r.handled_at !== null ? { handledAt: r.handled_at } : {}),
    ...(r.note !== null ? { note: r.note } : {}), ...(r.tainted ? { tainted: true as const } : {}),
  };
}

/** #1669 [automapal-orcie-be]: the stored meta of a to-do result, or nothing when absent or not the expected shape. */
export function todoMetaOf(raw: string | null | undefined): { meta?: TodoResultMeta } {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as { todoId?: unknown; state?: unknown };
    return typeof v.todoId === "string" && typeof v.state === "string" && v.state !== "open" && (TODO_STATES as readonly string[]).includes(v.state)
      ? { meta: { todoId: v.todoId, state: v.state as TodoResultMeta["state"] } } : {};
  } catch { return {}; }
}

export interface TodoTable {
  /** One row of this workspace, or undefined. */
  row(id: string): TodoRow | undefined;
  /** B's open rows, for the queue: soonest due first, then those without a due date, oldest first. */
  openFor(recipientId: string): TodoRow[];
  /** Stores a new row; false when its key is already taken (the unique index), so the caller returns the first one. */
  insert(r: TodoRow): boolean;
  byKey(agentId: string, key: string): TodoRow | undefined;
  /** The open to-do of this agent with this title for this recipient (§4 dedupe without a key). */
  openByTitle(agentId: string, recipientId: string, title: string): TodoRow | undefined;
  /** open → state, once: false when the row was no longer open (a double click records one result). */
  setState(id: string, state: TodoState, handledBy: string, at: string, note?: string): boolean;
  countOpenByAgent(agentId: string): number;
  countOpenByRecipient(recipientId: string): number;
  /** Rows this agent created since `iso` (assignsPerHour). */
  countSince(agentId: string, iso: string): number;
  /** Every open row (sweeps). */
  openAll(): TodoRow[];
  openByAgent(agentId: string): TodoRow[];
  openOnBehalfOf(personId: string): TodoRow[];
  close(): void;
}

export function openSqliteTodos(dataDir: string, workspaceId: string): TodoTable {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  // §8: a new table, so the migration is CREATE … IF NOT EXISTS only.
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS todos (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT NOT NULL, agent_id TEXT NOT NULL,
      on_behalf_of TEXT, recipient_id TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL, body TEXT, action TEXT,
      links TEXT, due TEXT, idem_key TEXT, tainted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
      handled_by TEXT, handled_at TEXT, note TEXT, PRIMARY KEY (workspace_id, id));
    CREATE UNIQUE INDEX IF NOT EXISTS todos_key ON todos (workspace_id, agent_id, idem_key) WHERE idem_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS todos_open ON todos (workspace_id, recipient_id, state);
  `);
  setupDone();
  const q = (sql: string) => db.prepare(sql);
  return {
    row(id) { return q("SELECT * FROM todos WHERE workspace_id=? AND id=?").get(workspaceId, id) as TodoRow | undefined; },
    openFor(recipientId) {
      return q("SELECT * FROM todos WHERE workspace_id=? AND recipient_id=? AND state='open' ORDER BY due IS NULL, due, created_at, id")
        .all(workspaceId, recipientId) as TodoRow[];
    },
    insert(r) {
      return Number(q(`INSERT OR IGNORE INTO todos (workspace_id, id, conversation_id, agent_id, on_behalf_of, recipient_id, state, title, body,
        action, links, due, idem_key, tainted, created_at, handled_by, handled_at, note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(workspaceId, r.id, r.conversation_id, r.agent_id, r.on_behalf_of, r.recipient_id, r.state, r.title, r.body, r.action, r.links,
          r.due, r.idem_key, r.tainted, r.created_at, r.handled_by, r.handled_at, r.note).changes) === 1;
    },
    byKey(agentId, key) { return q("SELECT * FROM todos WHERE workspace_id=? AND agent_id=? AND idem_key=?").get(workspaceId, agentId, key) as TodoRow | undefined; },
    openByTitle(agentId, recipientId, title) {
      return q("SELECT * FROM todos WHERE workspace_id=? AND agent_id=? AND recipient_id=? AND title=? AND state='open' ORDER BY created_at LIMIT 1")
        .get(workspaceId, agentId, recipientId, title) as TodoRow | undefined;
    },
    setState(id, state, handledBy, at, note) {
      const n = note ?? null;
      return Number(q("UPDATE todos SET state=?, handled_by=?, handled_at=?, note=?, tainted=MAX(tainted, ?) WHERE workspace_id=? AND id=? AND state='open'")
        .run(state, handledBy, at, n, n === null ? 0 : 1, workspaceId, id).changes) === 1;
    },
    countOpenByAgent: (a) => (q("SELECT COUNT(*) AS n FROM todos WHERE workspace_id=? AND agent_id=? AND state='open'").get(workspaceId, a) as { n: number }).n,
    countOpenByRecipient: (r) => (q("SELECT COUNT(*) AS n FROM todos WHERE workspace_id=? AND recipient_id=? AND state='open'").get(workspaceId, r) as { n: number }).n,
    countSince: (a, iso) => (q("SELECT COUNT(*) AS n FROM todos WHERE workspace_id=? AND agent_id=? AND created_at>=?").get(workspaceId, a, iso) as { n: number }).n,
    openAll() { return q("SELECT * FROM todos WHERE workspace_id=? AND state='open' ORDER BY created_at, id").all(workspaceId) as TodoRow[]; },
    openByAgent(a) { return q("SELECT * FROM todos WHERE workspace_id=? AND agent_id=? AND state='open' ORDER BY created_at, id").all(workspaceId, a) as TodoRow[]; },
    openOnBehalfOf(p) { return q("SELECT * FROM todos WHERE workspace_id=? AND on_behalf_of=? AND state='open' ORDER BY created_at, id").all(workspaceId, p) as TodoRow[]; },
    close() { db.close(); },
  };
}
