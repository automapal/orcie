// C3 shared agents (D82, docs/design/c3-shared-agents.md §5): which of this instance's own agents are shared with which paired peer,
// under a random `ref` (new on every share, never derived from the agent id), and each agent's one total peer budget. Default: nothing
// shared. Cutting a pairing drops that peer's shares, so re-pairing starts from none. Author: automapal-orcie-be.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { SHARED_AGENT_LIMITS } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface ShareRow { readonly peerId: string; readonly agentId: string; readonly ref: string; readonly sharedAt: string; readonly budgetPct: number }

export interface SharedAgentStore {
  /** The shares with one peer, oldest first. */
  shares(peerId: string): ShareRow[];
  share(peerId: string, agentId: string): ShareRow | undefined;
  /** The share behind a ref, for that peer only: a ref from another peer is as unknown as one that never existed. */
  byRef(peerId: string, ref: string): ShareRow | undefined;
  /** Creates the share with a new ref, or keeps the existing one (idempotent); `budgetPct` given changes it. */
  put(peerId: string, agentId: string, budgetPct: number | undefined, now: Date): { row: ShareRow; created: boolean };
  /** False when it wasn't shared. The ref goes with it: a re-share makes a new one. */
  remove(peerId: string, agentId: string): boolean;
  /** Every share with a cut peer. Returns how many went. */
  dropPeer(peerId: string): number;
  /** This agent's total cap for all peers' turns together, in percent of its daily budget. */
  totalPct(agentId: string): number;
  setTotalPct(agentId: string, pct: number): void;
  /** Peer turns' cost on one UTC day, per agent and pairing (the router adds it as each turn is charged). Older days are pruned. */
  addPeerUsage(agentId: string, peerId: string, day: string, tokens: number, actions: number): void;
  /** One pairing's peer usage for the day (`peerId` given) or all pairings' together. */
  peerUsage(agentId: string, day: string, peerId?: string): { tokens: number; actions: number };
}

const newRef = () => randomBytes(12).toString("base64url");

export function openSqliteSharedAgents(dataDir: string, workspaceId: string): SharedAgentStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS peer_shared_agents (workspace_id TEXT NOT NULL, peer_id TEXT NOT NULL, agent_id TEXT NOT NULL, ref TEXT NOT NULL,
      shared_at TEXT NOT NULL, budget_pct INTEGER NOT NULL, PRIMARY KEY (workspace_id, peer_id, agent_id));
    CREATE UNIQUE INDEX IF NOT EXISTS peer_shared_agents_ref ON peer_shared_agents (workspace_id, ref);
    CREATE TABLE IF NOT EXISTS agent_peer_budget (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, total_pct INTEGER NOT NULL, PRIMARY KEY (workspace_id, agent_id));
    CREATE TABLE IF NOT EXISTS peer_turn_usage (workspace_id TEXT NOT NULL, day TEXT NOT NULL, agent_id TEXT NOT NULL, peer_id TEXT NOT NULL,
      tokens INTEGER NOT NULL DEFAULT 0, actions INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id, day, agent_id, peer_id));
  `);
  const q = (sql: string) => db.prepare(sql);
  type R = { peer_id: string; agent_id: string; ref: string; shared_at: string; budget_pct: number };
  const view = (r: R): ShareRow => ({ peerId: r.peer_id, agentId: r.agent_id, ref: r.ref, sharedAt: r.shared_at, budgetPct: r.budget_pct });
  const one = (peerId: string, agentId: string) => q("SELECT * FROM peer_shared_agents WHERE workspace_id=? AND peer_id=? AND agent_id=?").get(workspaceId, peerId, agentId) as R | undefined;
  setupDone();
  return {
    shares: (peerId) => (q("SELECT * FROM peer_shared_agents WHERE workspace_id=? AND peer_id=? ORDER BY shared_at, rowid").all(workspaceId, peerId) as R[]).map(view),
    share: (peerId, agentId) => { const r = one(peerId, agentId); return r ? view(r) : undefined; },
    byRef: (peerId, ref) => { const r = q("SELECT * FROM peer_shared_agents WHERE workspace_id=? AND peer_id=? AND ref=?").get(workspaceId, peerId, ref) as R | undefined; return r ? view(r) : undefined; },
    put(peerId, agentId, budgetPct, now) {
      const was = one(peerId, agentId);
      if (was) {
        if (budgetPct !== undefined && budgetPct !== was.budget_pct) q("UPDATE peer_shared_agents SET budget_pct=? WHERE workspace_id=? AND peer_id=? AND agent_id=?").run(budgetPct, workspaceId, peerId, agentId);
        return { row: view({ ...was, budget_pct: budgetPct ?? was.budget_pct }), created: false };
      }
      const r: R = { peer_id: peerId, agent_id: agentId, ref: newRef(), shared_at: now.toISOString(), budget_pct: budgetPct ?? SHARED_AGENT_LIMITS.peerBudgetPctDefault };
      q("INSERT INTO peer_shared_agents (workspace_id, peer_id, agent_id, ref, shared_at, budget_pct) VALUES (?,?,?,?,?,?)").run(workspaceId, r.peer_id, r.agent_id, r.ref, r.shared_at, r.budget_pct);
      return { row: view(r), created: true };
    },
    remove: (peerId, agentId) => Number(q("DELETE FROM peer_shared_agents WHERE workspace_id=? AND peer_id=? AND agent_id=?").run(workspaceId, peerId, agentId).changes) > 0,
    dropPeer: (peerId) => Number(q("DELETE FROM peer_shared_agents WHERE workspace_id=? AND peer_id=?").run(workspaceId, peerId).changes),
    totalPct: (agentId) => (q("SELECT total_pct FROM agent_peer_budget WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { total_pct: number } | undefined)?.total_pct ?? SHARED_AGENT_LIMITS.peerBudgetTotalPctDefault,
    setTotalPct(agentId, pct) { q("INSERT INTO agent_peer_budget (workspace_id, agent_id, total_pct) VALUES (?,?,?) ON CONFLICT (workspace_id, agent_id) DO UPDATE SET total_pct=excluded.total_pct").run(workspaceId, agentId, pct); },
    addPeerUsage(agentId, peerId, day, tokens, actions) {
      q("DELETE FROM peer_turn_usage WHERE workspace_id=? AND day<?").run(workspaceId, day);
      q("INSERT INTO peer_turn_usage (workspace_id, day, agent_id, peer_id, tokens, actions) VALUES (?,?,?,?,?,?) ON CONFLICT (workspace_id, day, agent_id, peer_id) DO UPDATE SET tokens=tokens+excluded.tokens, actions=actions+excluded.actions").run(workspaceId, day, agentId, peerId, tokens, actions);
    },
    peerUsage(agentId, day, peerId) {
      const r = (peerId === undefined
        ? q("SELECT COALESCE(SUM(tokens),0) AS t, COALESCE(SUM(actions),0) AS a FROM peer_turn_usage WHERE workspace_id=? AND day=? AND agent_id=?").get(workspaceId, day, agentId)
        : q("SELECT COALESCE(SUM(tokens),0) AS t, COALESCE(SUM(actions),0) AS a FROM peer_turn_usage WHERE workspace_id=? AND day=? AND agent_id=? AND peer_id=?").get(workspaceId, day, agentId, peerId)) as { t: number; a: number };
      return { tokens: Number(r.t), actions: Number(r.a) };
    },
    close: () => db.close(),
  };
}
