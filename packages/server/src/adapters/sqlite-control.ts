// Pause all and autonomy levels (spec 06.1-06.2, U8). Kept apart from the agent rows, so profile and resource edits can never
// change them (06.1). The pause flag is stored, so it survives a restart (QA test 3).
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AUTONOMY_LEVELS, type AutonomyLevel, type PauseState } from "@orcie/contract";
import type { ControlStore } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export function openSqliteControl(dataDir: string, workspaceId: string): ControlStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS pause_state (workspace_id TEXT PRIMARY KEY, since TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_autonomy (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, level TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id));
    CREATE TABLE IF NOT EXISTS agent_pause (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, since TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id));
    CREATE TABLE IF NOT EXISTS agent_budget (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, daily_tokens INTEGER, daily_actions INTEGER, PRIMARY KEY (workspace_id, agent_id));
    CREATE TABLE IF NOT EXISTS agent_report (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id));
    CREATE TABLE IF NOT EXISTS relaxed_mode (workspace_id TEXT PRIMARY KEY, since TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_agents_on (workspace_id TEXT PRIMARY KEY, since TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_agent_folders (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, folder TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id));
    CREATE TABLE IF NOT EXISTS host_agent_links (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, session TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id), UNIQUE (workspace_id, session));
    CREATE TABLE IF NOT EXISTS room_name (workspace_id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_usage (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, day TEXT NOT NULL, tokens INTEGER NOT NULL DEFAULT 0, actions INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id, agent_id, day));
  `);
  // #1317 (lead): who paused the agent. NULL is an owner (and every pause stored before this column); a member's pause stores their person id.
  try { db.exec("ALTER TABLE agent_pause ADD COLUMN by_person TEXT"); } catch { /* already there */ }
  const q = (sql: string) => db.prepare(sql);
  // Read once and kept in memory: every wake checks it.
  let since = (q("SELECT since FROM pause_state WHERE workspace_id=?").get(workspaceId) as { since: string } | undefined)?.since;
  const state = (): PauseState => (since ? { paused: true, since } : { paused: false });
  // D102: read once and kept in memory, like the pause flag: every tool call asks.
  let relaxedSince = (q("SELECT since FROM relaxed_mode WHERE workspace_id=?").get(workspaceId) as { since: string } | undefined)?.since;
  // D114: the host-agents switch, read once and kept in memory like relaxed mode (every host turn and create checks it).
  let hostSince = (q("SELECT since FROM host_agents_on WHERE workspace_id=?").get(workspaceId) as { since: string } | undefined)?.since;
  let roomName = (q("SELECT name FROM room_name WHERE workspace_id=?").get(workspaceId) as { name: string } | undefined)?.name;
  setupDone();
  return {
    relaxedSince: () => relaxedSince,
    hostAgentsSince: () => hostSince,
    hostFolder: (agentId) => (q("SELECT folder FROM host_agent_folders WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { folder: string } | undefined)?.folder,
    setHostFolder(agentId, folder) { q("INSERT OR REPLACE INTO host_agent_folders (workspace_id, agent_id, folder) VALUES (?,?,?)").run(workspaceId, agentId, folder); },
    hostLink: (agentId) => (q("SELECT session FROM host_agent_links WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { session: string } | undefined)?.session,
    hostLinkedAgent: (session) => (q("SELECT agent_id FROM host_agent_links WHERE workspace_id=? AND session=?").get(workspaceId, session) as { agent_id: string } | undefined)?.agent_id,
    setHostLink(agentId, session) {
      if (session === undefined) q("DELETE FROM host_agent_links WHERE workspace_id=? AND agent_id=?").run(workspaceId, agentId);
      else q("INSERT OR REPLACE INTO host_agent_links (workspace_id, agent_id, session) VALUES (?,?,?)").run(workspaceId, agentId, session);
    },
    setHostAgents(on, now) {
      if (on === (hostSince !== undefined)) return false;
      if (on) { hostSince = now.toISOString(); q("INSERT OR REPLACE INTO host_agents_on (workspace_id, since) VALUES (?,?)").run(workspaceId, hostSince); }
      else { hostSince = undefined; q("DELETE FROM host_agents_on WHERE workspace_id=?").run(workspaceId); }
      return true;
    },
    roomName: () => roomName,
    setRoomName(name) {
      roomName = name;
      if (name === undefined) q("DELETE FROM room_name WHERE workspace_id=?").run(workspaceId);
      else q("INSERT OR REPLACE INTO room_name (workspace_id, name) VALUES (?,?)").run(workspaceId, name);
    },
    setRelaxed(on, now) {
      if (on === (relaxedSince !== undefined)) return false;
      if (on) { relaxedSince = now.toISOString(); q("INSERT OR REPLACE INTO relaxed_mode (workspace_id, since) VALUES (?,?)").run(workspaceId, relaxedSince); }
      else { relaxedSince = undefined; q("DELETE FROM relaxed_mode WHERE workspace_id=?").run(workspaceId); }
      return true;
    },
    pauseState: state,
    paused: () => since !== undefined,
    setPaused(on, now) {
      if (on === (since !== undefined)) return false;
      if (on) { since = now.toISOString(); q("INSERT OR REPLACE INTO pause_state (workspace_id, since) VALUES (?,?)").run(workspaceId, since); }
      else { since = undefined; q("DELETE FROM pause_state WHERE workspace_id=?").run(workspaceId); }
      return true;
    },
    autonomy(agentId) {
      const v = (q("SELECT level FROM agent_autonomy WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { level: string } | undefined)?.level;
      return AUTONOMY_LEVELS.includes(v as AutonomyLevel) ? (v as AutonomyLevel) : "off"; // unknown or corrupt reads as off
    },
    setAutonomy(agentId, level) {
      const before = this.autonomy(agentId);
      if (before !== level) q("INSERT OR REPLACE INTO agent_autonomy (workspace_id, agent_id, level) VALUES (?,?,?)").run(workspaceId, agentId, level);
      return before;
    },
    report(agentId) {
      return q("SELECT text, at FROM agent_report WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { text: string; at: string } | undefined;
    },
    setReport(agentId, r) {
      q("INSERT OR REPLACE INTO agent_report (workspace_id, agent_id, text, at) VALUES (?,?,?,?)").run(workspaceId, agentId, r.text, r.at);
    },
    clearReport(agentId) {
      const before = this.report(agentId);
      if (before) q("DELETE FROM agent_report WHERE workspace_id=? AND agent_id=?").run(workspaceId, agentId);
      return before;
    },
    agentPausedSince(agentId) {
      return (q("SELECT since FROM agent_pause WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { since: string } | undefined)?.since;
    },
    agentPausedBy(agentId) {
      return (q("SELECT by_person FROM agent_pause WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { by_person: string | null } | undefined)?.by_person ?? undefined;
    },
    setAgentPaused(agentId, on, now, byMember) {
      if (on === (this.agentPausedSince(agentId) !== undefined)) return false;
      if (on) q("INSERT INTO agent_pause (workspace_id, agent_id, since, by_person) VALUES (?,?,?,?)").run(workspaceId, agentId, now.toISOString(), byMember ?? null);
      else q("DELETE FROM agent_pause WHERE workspace_id=? AND agent_id=?").run(workspaceId, agentId);
      return true;
    },
    agentLimits(agentId) {
      const r = q("SELECT daily_tokens AS t, daily_actions AS a FROM agent_budget WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { t: number | null; a: number | null } | undefined;
      const ok = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null); // corrupt reads as default
      return { dailyTokens: ok(r?.t), dailyActions: ok(r?.a) };
    },
    setAgentLimits(agentId, l) {
      q("INSERT OR REPLACE INTO agent_budget (workspace_id, agent_id, daily_tokens, daily_actions) VALUES (?,?,?,?)").run(workspaceId, agentId, l.dailyTokens, l.dailyActions);
    },
    usage(agentId, day) {
      const r = q("SELECT tokens, actions FROM agent_usage WHERE workspace_id=? AND agent_id=? AND day=?").get(workspaceId, agentId, day) as { tokens: number; actions: number } | undefined;
      return { tokens: Number(r?.tokens ?? 0), actions: Number(r?.actions ?? 0) };
    },
    addUsage(agentId, day, tokens, actions) {
      q("INSERT INTO agent_usage (workspace_id, agent_id, day, tokens, actions) VALUES (?,?,?,?,?) ON CONFLICT (workspace_id, agent_id, day) DO UPDATE SET tokens = tokens + excluded.tokens, actions = actions + excluded.actions")
        .run(workspaceId, agentId, day, Math.max(0, Math.round(tokens)), Math.max(0, Math.round(actions)));
    },
    close: () => db.close(),
  };
}
