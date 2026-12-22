// Autonomous mode storage (spec 06.1.1, #576): runbooks, profile versions, held proposals and the daily self-edit count. [automapal-orcie-be-4]
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { runbookBytes, type HeldProposal, type HeldProposalReason, type HeldProposalState, type ProfileVersion, type Runbook, type RunbookSummary, type SelfEditField } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type Target = { readonly field: SelfEditField } | { readonly runbook: string };
type VRow = { v: number; at: string; by: string; field: string | null; runbook: string | null; from_text: string | null; to_text: string | null; revert_of: number | null };
type PRow = { id: string; agent_id: string; created_at: string; reason: string; state: string; field: string | null; runbook: string | null; from_text: string | null; to_text: string | null; decided_at: string | null };

export interface SelfEditStore {
  runbooks(agentId: string): RunbookSummary[];
  runbook(agentId: string, name: string): Runbook | undefined;
  /** Writes (text) or deletes (null) a runbook. */
  setRunbook(agentId: string, name: string, text: string | null, now: Date): void;
  addVersion(agentId: string, v: { at: Date; by: "agent" | "owner"; target: Target; from: string | null; to: string | null; revertOf?: number }): ProfileVersion;
  versions(agentId: string): ProfileVersion[];
  version(agentId: string, v: number): ProfileVersion | undefined;
  addProposal(p: { agentId: string; at: Date; reason: HeldProposalReason; target: Target; from: string | null; to: string | null }): HeldProposal;
  proposal(agentId: string, id: string): HeldProposal | undefined;
  proposals(agentId: string, state: HeldProposalState): HeldProposal[];
  decide(agentId: string, id: string, state: "approved" | "rejected", now: Date): HeldProposal | undefined;
  /** Self-edits (applied or held) counted against the daily cap. */
  noteEdit(agentId: string, now: Date): void;
  editsSince(agentId: string, sinceIso: string): number;
  close(): void;
}

export function openSqliteSelfEdit(dataDir: string, workspaceId: string): SelfEditStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS runbooks (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id, name));
    CREATE TABLE IF NOT EXISTS profile_versions (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, v INTEGER NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL, field TEXT, runbook TEXT,
      from_text TEXT, to_text TEXT, revert_of INTEGER, PRIMARY KEY (workspace_id, agent_id, v));
    CREATE TABLE IF NOT EXISTS held_proposals (workspace_id TEXT NOT NULL, id TEXT NOT NULL, agent_id TEXT NOT NULL, created_at TEXT NOT NULL, reason TEXT NOT NULL, state TEXT NOT NULL,
      field TEXT, runbook TEXT, from_text TEXT, to_text TEXT, decided_at TEXT, PRIMARY KEY (workspace_id, id));
    CREATE TABLE IF NOT EXISTS self_edits (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS self_edits_day ON self_edits (workspace_id, agent_id, at);
  `);
  const q = (sql: string) => db.prepare(sql);
  const tx = <T>(f: () => T): T => { db.exec("BEGIN IMMEDIATE"); try { const r = f(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } };
  const tcols = (t: Target) => ("field" in t ? [t.field, null] : [null, t.runbook]) as [string | null, string | null];
  const vview = (r: VRow): ProfileVersion => ({ v: r.v, at: r.at, by: r.by as "agent" | "owner", ...(r.field ? { field: r.field as SelfEditField } : {}), ...(r.runbook ? { runbook: r.runbook } : {}),
    from: r.from_text, to: r.to_text, ...(r.revert_of ? { revertOf: r.revert_of } : {}) });
  const pview = (r: PRow): HeldProposal => ({ id: r.id, agentId: r.agent_id, createdAt: r.created_at, reason: r.reason as HeldProposalReason, state: r.state as HeldProposalState,
    ...(r.field ? { field: r.field as SelfEditField } : {}), ...(r.runbook ? { runbook: r.runbook } : {}), from: r.from_text, to: r.to_text, ...(r.decided_at ? { decidedAt: r.decided_at } : {}) });
  const prow = (a: string, id: string) => q("SELECT * FROM held_proposals WHERE workspace_id=? AND agent_id=? AND id=?").get(workspaceId, a, id) as PRow | undefined;
  setupDone();
  return {
    runbooks: (a) => (q("SELECT name, text, updated_at FROM runbooks WHERE workspace_id=? AND agent_id=? ORDER BY name").all(workspaceId, a) as Array<{ name: string; text: string; updated_at: string }>)
      .map((r) => ({ name: r.name, bytes: runbookBytes(r.text), updatedAt: r.updated_at })),
    runbook(a, name) {
      const r = q("SELECT name, text, updated_at FROM runbooks WHERE workspace_id=? AND agent_id=? AND name=?").get(workspaceId, a, name) as { name: string; text: string; updated_at: string } | undefined;
      return r && { name: r.name, text: r.text, bytes: runbookBytes(r.text), updatedAt: r.updated_at };
    },
    setRunbook(a, name, text, now) {
      if (text === null) q("DELETE FROM runbooks WHERE workspace_id=? AND agent_id=? AND name=?").run(workspaceId, a, name);
      else q("INSERT INTO runbooks (workspace_id, agent_id, name, text, updated_at) VALUES (?,?,?,?,?) ON CONFLICT (workspace_id, agent_id, name) DO UPDATE SET text=excluded.text, updated_at=excluded.updated_at").run(workspaceId, a, name, text, now.toISOString());
    },
    addVersion: (a, v) => tx(() => {
      const next = ((q("SELECT MAX(v) AS m FROM profile_versions WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as { m: number | null }).m ?? 0) + 1;
      const [f, rb] = tcols(v.target);
      q("INSERT INTO profile_versions (workspace_id, agent_id, v, at, by, field, runbook, from_text, to_text, revert_of) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(workspaceId, a, next, v.at.toISOString(), v.by, f, rb, v.from, v.to, v.revertOf ?? null);
      return vview(q("SELECT * FROM profile_versions WHERE workspace_id=? AND agent_id=? AND v=?").get(workspaceId, a, next) as VRow);
    }),
    versions: (a) => (q("SELECT * FROM profile_versions WHERE workspace_id=? AND agent_id=? ORDER BY v DESC").all(workspaceId, a) as VRow[]).map(vview),
    version(a, v) { const r = q("SELECT * FROM profile_versions WHERE workspace_id=? AND agent_id=? AND v=?").get(workspaceId, a, v) as VRow | undefined; return r && vview(r); },
    addProposal(p) {
      const id = `p-${randomBytes(6).toString("hex")}`, [f, rb] = tcols(p.target);
      q("INSERT INTO held_proposals (workspace_id, id, agent_id, created_at, reason, state, field, runbook, from_text, to_text) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(workspaceId, id, p.agentId, p.at.toISOString(), p.reason, "held", f, rb, p.from, p.to);
      return pview(prow(p.agentId, id)!);
    },
    proposal(a, id) { const r = prow(a, id); return r && pview(r); },
    proposals: (a, state) => (q("SELECT * FROM held_proposals WHERE workspace_id=? AND agent_id=? AND state=? ORDER BY created_at DESC, rowid DESC").all(workspaceId, a, state) as PRow[]).map(pview),
    decide(a, id, state, now) {
      const r = q("UPDATE held_proposals SET state=?, decided_at=? WHERE workspace_id=? AND agent_id=? AND id=? AND state='held'").run(state, now.toISOString(), workspaceId, a, id);
      return Number(r.changes) === 1 ? pview(prow(a, id)!) : undefined;
    },
    noteEdit(a, now) { q("INSERT INTO self_edits (workspace_id, agent_id, at) VALUES (?,?,?)").run(workspaceId, a, now.toISOString()); },
    editsSince: (a, since) => (q("SELECT COUNT(*) AS n FROM self_edits WHERE workspace_id=? AND agent_id=? AND at>=?").get(workspaceId, a, since) as { n: number }).n,
    close() { db.close(); },
  };
}
