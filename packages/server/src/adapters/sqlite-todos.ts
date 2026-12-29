// #1669 [automapal-orcie-be] personal to-dos (docs/design/d1669-personal-todos.md §8). Slice 1: the table and a read-only
// skeleton. Slice 2 adds assign, the actions, withdrawal and the expiry sweep on top of the same table.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TodoCard, TodoLink, TodoState } from "@orcie/contract";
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

export interface TodoTable {
  /** One row of this workspace, or undefined. */
  row(id: string): TodoRow | undefined;
  /** B's open rows, for the queue: soonest due first, then those without a due date, oldest first. */
  openFor(recipientId: string): TodoRow[];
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
    close() { db.close(); },
  };
}
