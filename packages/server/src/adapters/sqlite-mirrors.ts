// C4 release 1, guest side: the rooms other Orcies have shared with this one ("mirrors"), and which of this Orcie's own agents
// the owner has added to each. One mirror per (pairing, host room). An ended mirror stays, read-only, and never comes back:
// a new share of the same room after an end is refused, so "left" and "removed" are final (design test 16).
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { MirrorEnd, MirrorState, RoomRosterEntry } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface MirrorRow {
  /** The local conversation that shows the room. */
  conversationId: string;
  peerId: string;
  /** The host's id for the room: only ever compared, never shown. */
  roomId: string;
  roomName: string;
  /** The pairing's name at the time of the share, from the pairing record. */
  hostOrg: string;
  state: MirrorState;
  ended?: MirrorEnd;
  createdAt: string;
}

export interface MirrorStore {
  /** A new mirror, or undefined when this (pairing, room) already has one, active or ended. */
  create(m: Omit<MirrorRow, "state" | "ended">): MirrorRow | undefined;
  byRoom(peerId: string, roomId: string): MirrorRow | undefined;
  byConversation(conversationId: string): MirrorRow | undefined;
  /** Every mirror of a pairing (for the pairing cut). */
  ofPeer(peerId: string): MirrorRow[];
  /** Marks it ended; its agents go. False when it was not active. */
  end(conversationId: string, why: MirrorEnd): boolean;
  addAgent(conversationId: string, agentId: string): boolean;
  removeAgent(conversationId: string, agentId: string): boolean;
  agents(conversationId: string): string[];
  /** The host removed this agent from the room: final, so the owner can't add it back to this mirror. */
  markHostRemoved(conversationId: string, agentId: string): void;
  hostRemoved(conversationId: string, agentId: string): boolean;
  hasAgent(conversationId: string, agentId: string): boolean;
  count(peerId: string): number;
  /** The other orgs the host says are in the room (replaced by each `room.orgs`). */
  orgs(conversationId: string): string[];
  setOrgs(conversationId: string, orgs: readonly string[]): void;
  /** #357: the host's roster of the room (replaced by each `room.roster`); empty until one arrives. */
  roster(conversationId: string): RoomRosterEntry[];
  setRoster(conversationId: string, roster: readonly RoomRosterEntry[]): void;
  /** C4 §4 [automapal-orcie-be-3]: the highest host roomSeq this mirror has taken (0 before the first); a resend at or below it is a duplicate. */
  lastSeq(conversationId: string): number;
  /** Raises lastSeq to `seq` (never lowers it). */
  setLastSeq(conversationId: string, seq: number): void;
}

export function openSqliteMirrors(dataDir: string, workspaceId: string): MirrorStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`CREATE TABLE IF NOT EXISTS net_mirrors (
    workspace_id TEXT NOT NULL, conversation_id TEXT NOT NULL, peer_id TEXT NOT NULL, room_id TEXT NOT NULL, room_name TEXT NOT NULL,
    host_org TEXT NOT NULL, state TEXT NOT NULL, ended TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, conversation_id), UNIQUE (workspace_id, peer_id, room_id));
  CREATE TABLE IF NOT EXISTS net_mirror_agents (
    workspace_id TEXT NOT NULL, conversation_id TEXT NOT NULL, agent_id TEXT NOT NULL,
    PRIMARY KEY (workspace_id, conversation_id, agent_id));
  CREATE TABLE IF NOT EXISTS net_mirror_removed (
    workspace_id TEXT NOT NULL, conversation_id TEXT NOT NULL, agent_id TEXT NOT NULL,
    PRIMARY KEY (workspace_id, conversation_id, agent_id));`);
  try { db.exec("ALTER TABLE net_mirrors ADD COLUMN orgs TEXT NOT NULL DEFAULT '[]'"); } catch { /* column already there */ }
  try { db.exec("ALTER TABLE net_mirrors ADD COLUMN roster TEXT NOT NULL DEFAULT '[]'"); } catch { /* column already there */ }
  try { db.exec("ALTER TABLE net_mirrors ADD COLUMN last_seq INTEGER NOT NULL DEFAULT 0"); } catch { /* column already there */ }
  type Raw = { conversation_id: string; peer_id: string; room_id: string; room_name: string; host_org: string; state: string; ended: string | null; created_at: string };
  const row = (r: Raw | undefined): MirrorRow | undefined => r === undefined ? undefined : {
    conversationId: r.conversation_id, peerId: r.peer_id, roomId: r.room_id, roomName: r.room_name, hostOrg: r.host_org,
    state: r.state === "active" ? "active" : "ended", ...(r.ended ? { ended: r.ended as MirrorEnd } : {}), createdAt: r.created_at,
  };
  const w = workspaceId;
  setupDone();
  return {
    create(m) {
      const r = db.prepare(`INSERT OR IGNORE INTO net_mirrors (workspace_id, conversation_id, peer_id, room_id, room_name, host_org, state, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`).run(w, m.conversationId, m.peerId, m.roomId, m.roomName, m.hostOrg, m.createdAt);
      return Number(r.changes) === 1 ? { ...m, state: "active" } : undefined;
    },
    byRoom: (peerId, roomId) => row(db.prepare("SELECT * FROM net_mirrors WHERE workspace_id = ? AND peer_id = ? AND room_id = ?").get(w, peerId, roomId) as Raw | undefined),
    byConversation: (id) => row(db.prepare("SELECT * FROM net_mirrors WHERE workspace_id = ? AND conversation_id = ?").get(w, id) as Raw | undefined),
    ofPeer: (peerId) => (db.prepare("SELECT * FROM net_mirrors WHERE workspace_id = ? AND peer_id = ?").all(w, peerId) as Raw[]).map((r) => row(r)!),
    end(id, why) {
      const r = db.prepare("UPDATE net_mirrors SET state = 'ended', ended = ? WHERE workspace_id = ? AND conversation_id = ? AND state = 'active'").run(why, w, id);
      db.prepare("DELETE FROM net_mirror_agents WHERE workspace_id = ? AND conversation_id = ?").run(w, id);
      return Number(r.changes) === 1;
    },
    addAgent: (id, a) => Number(db.prepare("INSERT OR IGNORE INTO net_mirror_agents (workspace_id, conversation_id, agent_id) VALUES (?, ?, ?)").run(w, id, a).changes) === 1,
    removeAgent: (id, a) => Number(db.prepare("DELETE FROM net_mirror_agents WHERE workspace_id = ? AND conversation_id = ? AND agent_id = ?").run(w, id, a).changes) === 1,
    agents: (id) => (db.prepare("SELECT agent_id FROM net_mirror_agents WHERE workspace_id = ? AND conversation_id = ? ORDER BY agent_id").all(w, id) as { agent_id: string }[]).map((r) => r.agent_id),
    markHostRemoved: (id, a) => { db.prepare("INSERT OR IGNORE INTO net_mirror_removed (workspace_id, conversation_id, agent_id) VALUES (?, ?, ?)").run(w, id, a); },
    hostRemoved: (id, a) => db.prepare("SELECT 1 FROM net_mirror_removed WHERE workspace_id = ? AND conversation_id = ? AND agent_id = ?").get(w, id, a) !== undefined,
    hasAgent: (id, a) => db.prepare("SELECT 1 FROM net_mirror_agents WHERE workspace_id = ? AND conversation_id = ? AND agent_id = ?").get(w, id, a) !== undefined,
    count: (peerId) => (db.prepare("SELECT COUNT(*) AS n FROM net_mirrors WHERE workspace_id = ? AND peer_id = ? AND state = 'active'").get(w, peerId) as { n: number }).n,
    orgs: (id) => { const r = db.prepare("SELECT orgs FROM net_mirrors WHERE workspace_id = ? AND conversation_id = ?").get(w, id) as { orgs: string } | undefined; try { const v = JSON.parse(r?.orgs ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; } },
    setOrgs: (id, orgs) => { db.prepare("UPDATE net_mirrors SET orgs = ? WHERE workspace_id = ? AND conversation_id = ?").run(JSON.stringify([...orgs]), w, id); },
    roster: (id) => {
      const r = db.prepare("SELECT roster FROM net_mirrors WHERE workspace_id = ? AND conversation_id = ?").get(w, id) as { roster: string } | undefined;
      try {
        const v: unknown = JSON.parse(r?.roster ?? "[]");
        return Array.isArray(v) ? v.filter((e): e is RoomRosterEntry => typeof e === "object" && e !== null
          && typeof (e as RoomRosterEntry).org === "string" && typeof (e as RoomRosterEntry).name === "string"
          && ((e as RoomRosterEntry).kind === "person" || (e as RoomRosterEntry).kind === "agent"))
          .map((e) => ({ org: e.org, kind: e.kind, name: e.name })) : [];
      } catch { return []; }
    },
    setRoster: (id, roster) => { db.prepare("UPDATE net_mirrors SET roster = ? WHERE workspace_id = ? AND conversation_id = ?").run(JSON.stringify(roster.map((e) => ({ org: e.org, kind: e.kind, name: e.name }))), w, id); },
    lastSeq: (id) => Number((db.prepare("SELECT last_seq AS n FROM net_mirrors WHERE workspace_id = ? AND conversation_id = ?").get(w, id) as { n: number } | undefined)?.n ?? 0),
    setLastSeq: (id, seq) => { db.prepare("UPDATE net_mirrors SET last_seq = MAX(last_seq, ?) WHERE workspace_id = ? AND conversation_id = ?").run(seq, w, id); },
    close: () => db.close(),
  };
}
