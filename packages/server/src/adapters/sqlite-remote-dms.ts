// C3 part 3b (D82, docs/design/c3-shared-agents.md §7), the asker side of a pairing's DM: the messages this owner sent to an agent
// another Orcie shares, and what came back (a reply or a refusal). One row per message sent; the reply lives on the same row.
// Cutting a pairing keeps the history (the owner wrote it) but ends anything still waiting. [automapal-orcie-be]
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { RemoteDmMessage, SharedAgentRefusal } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface RemoteDmStore {
  add(d: { dmId: string; peerId: string; ref: string; text: string; at: string }): void;
  /** The conversation with one shared agent, oldest first: my message, then the agent's reply when it came. */
  messages(peerId: string, ref: string): RemoteDmMessage[];
  /** The row a frame answers, for that pairing only; undefined for an unknown dmId, another pairing's, or one already answered. */
  pending(peerId: string, dmId: string): { ref: string } | undefined;
  answer(dmId: string, text: string, at: string): void;
  refuse(dmId: string, reason: SharedAgentRefusal, at: string): void;
  /** Ends every message still waiting on a pairing as refused `unavailable`. Returns them, for the event. */
  endPending(peerId: string, at: string): Array<{ dmId: string; ref: string }>;
  /** Messages sent to one pairing since `sinceMs`, for the asker's own send limit. */
  sentSince(peerId: string, sinceIso: string): number;
  close(): void;
}

export function openSqliteRemoteDms(dataDir: string, workspaceId: string): RemoteDmStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS remote_dms (workspace_id TEXT NOT NULL, dm_id TEXT NOT NULL, peer_id TEXT NOT NULL, ref TEXT NOT NULL, text TEXT NOT NULL,
      at TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, reply_text TEXT, reply_at TEXT, PRIMARY KEY (workspace_id, dm_id));
    CREATE INDEX IF NOT EXISTS remote_dms_peer ON remote_dms (workspace_id, peer_id, ref, at);
  `);
  // §13 test 11: a reply from another Orcie is stored tainted (D44.4). Rows from before this column count as tainted too.
  const cols = db.prepare("PRAGMA table_info(remote_dms)").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "tainted")) db.exec("ALTER TABLE remote_dms ADD COLUMN tainted INTEGER NOT NULL DEFAULT 1");
  const q = (sql: string) => db.prepare(sql);
  type R = { dm_id: string; ref: string; text: string; at: string; state: string; reason: string | null; reply_text: string | null; reply_at: string | null; tainted: number };
  setupDone();
  return {
    add: (d) => { q("INSERT INTO remote_dms (workspace_id, dm_id, peer_id, ref, text, at, state, tainted) VALUES (?,?,?,?,?,?, 'sent', 1)").run(workspaceId, d.dmId, d.peerId, d.ref, d.text, d.at); },
    messages(peerId, ref) {
      const out: RemoteDmMessage[] = [];
      for (const r of q("SELECT * FROM remote_dms WHERE workspace_id=? AND peer_id=? AND ref=? ORDER BY at, rowid").all(workspaceId, peerId, ref) as R[]) {
        out.push({ dmId: r.dm_id, from: "me", text: r.text, at: r.at, state: r.state === "refused" ? "refused" : r.state === "answered" ? "answered" : "sent", ...(r.state === "refused" && r.reason ? { reason: r.reason as SharedAgentRefusal } : {}) });
        if (r.state === "answered" && r.reply_text !== null) out.push({ dmId: r.dm_id, from: "agent", text: r.reply_text, at: r.reply_at ?? r.at, state: "answered", ...(r.tainted === 1 ? { tainted: true as const } : {}) });
      }
      return out;
    },
    pending(peerId, dmId) {
      const r = q("SELECT ref FROM remote_dms WHERE workspace_id=? AND dm_id=? AND peer_id=? AND state='sent'").get(workspaceId, dmId, peerId) as { ref: string } | undefined;
      return r ? { ref: r.ref } : undefined;
    },
    answer: (dmId, text, at) => { q("UPDATE remote_dms SET state='answered', reply_text=?, reply_at=?, tainted=1 WHERE workspace_id=? AND dm_id=? AND state='sent'").run(text, at, workspaceId, dmId); },
    refuse: (dmId, reason, at) => { q("UPDATE remote_dms SET state='refused', reason=?, reply_at=? WHERE workspace_id=? AND dm_id=? AND state='sent'").run(reason, at, workspaceId, dmId); },
    endPending(peerId, at) {
      const rows = q("SELECT dm_id, ref FROM remote_dms WHERE workspace_id=? AND peer_id=? AND state='sent'").all(workspaceId, peerId) as Array<{ dm_id: string; ref: string }>;
      if (rows.length) q("UPDATE remote_dms SET state='refused', reason='unavailable', reply_at=? WHERE workspace_id=? AND peer_id=? AND state='sent'").run(at, workspaceId, peerId);
      return rows.map((r) => ({ dmId: r.dm_id, ref: r.ref }));
    },
    sentSince: (peerId, sinceIso) => Number((q("SELECT COUNT(*) AS n FROM remote_dms WHERE workspace_id=? AND peer_id=? AND at>=?").get(workspaceId, peerId, sinceIso) as { n: number }).n),
    close() { db.close(); },
  };
}
