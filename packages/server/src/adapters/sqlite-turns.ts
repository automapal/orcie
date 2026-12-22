import { mkdirSync } from "node:fs";
import { beginSetup } from "./sqlite-setup.js";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TurnLog, TurnRow } from "../ports.js";

/** Turns in flight (G4): see TurnLog in ports.ts. Same database file as the rest of the workspace's state. */
export function openSqliteTurns(dataDir: string, workspaceId: string): TurnLog & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS turns_in_flight (workspace_id TEXT NOT NULL, turn_key TEXT NOT NULL, agent_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL, upto INTEGER NOT NULL, attempt INTEGER NOT NULL, tainted INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL, charged_tokens INTEGER NOT NULL DEFAULT 0, charged_actions INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, turn_key));
  `);
  // D91: the peer ids that tainted the turn (JSON array), so a retry stamps the same taint_orgs.
  if (!(db.prepare("PRAGMA table_info(turns_in_flight)").all() as Array<{ name: string }>).some((c) => c.name === "taint_orgs")) db.exec("ALTER TABLE turns_in_flight ADD COLUMN taint_orgs TEXT");
  const orgsJson = (o: readonly string[] | undefined) => (o && o.length > 0 ? JSON.stringify([...new Set(o)].sort()) : null);
  const orgsOf = (v: string | null): string[] => {
    if (!v) return [];
    try { const l = JSON.parse(v) as unknown; return Array.isArray(l) ? l.filter((x): x is string => typeof x === "string" && x !== "") : ["label:"]; } catch { return ["label:"]; }
  };
  type Row = { turn_key: string; agent_id: string; conversation_id: string; upto: number; attempt: number; tainted: number; started_at: string; charged_tokens: number; charged_actions: number; taint_orgs: string | null };
  const cols: Record<string, string> = { upto: "upto", attempt: "attempt", tainted: "tainted", chargedTokens: "charged_tokens", chargedActions: "charged_actions" };
  setupDone();
  return {
    begin(r) {
      db.prepare(`INSERT INTO turns_in_flight (workspace_id, turn_key, agent_id, conversation_id, upto, attempt, tainted, started_at, charged_tokens, charged_actions, taint_orgs)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (workspace_id, turn_key) DO UPDATE SET upto=excluded.upto, attempt=excluded.attempt,
        tainted=MAX(tainted, excluded.tainted), charged_tokens=MAX(charged_tokens, excluded.charged_tokens), charged_actions=MAX(charged_actions, excluded.charged_actions),
        taint_orgs=COALESCE(excluded.taint_orgs, taint_orgs)`)
        .run(workspaceId, r.turnKey, r.agentId, r.conversationId, r.upto, r.attempt, r.tainted ? 1 : 0, r.startedAt, r.chargedTokens, r.chargedActions, orgsJson(r.taintOrgs));
    },
    update(turnKey, patch) {
      if (patch.taintOrgs && patch.taintOrgs.length > 0) {
        // Orgs only grow (fail-safe), like tainted.
        const cur = orgsOf((db.prepare("SELECT taint_orgs FROM turns_in_flight WHERE workspace_id=? AND turn_key=?").get(workspaceId, turnKey) as { taint_orgs: string | null } | undefined)?.taint_orgs ?? null);
        db.prepare("UPDATE turns_in_flight SET taint_orgs=? WHERE workspace_id=? AND turn_key=?").run(orgsJson([...cur, ...patch.taintOrgs]), workspaceId, turnKey);
      }
      for (const [k, v] of Object.entries(patch)) {
        const c = cols[k];
        if (c === undefined || v === undefined || Array.isArray(v)) continue;
        // Tainted never goes back to clean (fail-safe), and charges only grow.
        const set = c === "tainted" || c.startsWith("charged_") ? `${c}=MAX(${c}, ?)` : `${c}=?`;
        db.prepare(`UPDATE turns_in_flight SET ${set} WHERE workspace_id=? AND turn_key=?`).run(typeof v === "boolean" ? (v ? 1 : 0) : v as number, workspaceId, turnKey);
      }
    },
    end(turnKey) { db.prepare("DELETE FROM turns_in_flight WHERE workspace_id=? AND turn_key=?").run(workspaceId, turnKey); },
    leftover() {
      return (db.prepare("SELECT * FROM turns_in_flight WHERE workspace_id=? ORDER BY started_at, turn_key").all(workspaceId) as Row[]).map((r): TurnRow => ({
        turnKey: r.turn_key, agentId: r.agent_id, conversationId: r.conversation_id, upto: r.upto, attempt: r.attempt, tainted: r.tainted === 1,
        startedAt: r.started_at, chargedTokens: r.charged_tokens, chargedActions: r.charged_actions,
        ...(orgsOf(r.taint_orgs).length > 0 ? { taintOrgs: orgsOf(r.taint_orgs) } : {}),
      }));
    },
    close() { db.close(); },
  };
}
