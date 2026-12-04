// Pause all and autonomy levels (spec 06.1-06.2, U8). Kept apart from the agent rows, so profile and resource edits can never
// change them (06.1). The pause flag is stored, so it survives a restart (QA test 3).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AUTONOMY_LEVELS, type AutonomyLevel, type PauseState } from "@orcie/contract";
import type { ControlStore } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export function openSqliteControl(dataDir: string, workspaceId: string): ControlStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS pause_state (workspace_id TEXT PRIMARY KEY, since TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_autonomy (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, level TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id));
  `);
  const q = (sql: string) => db.prepare(sql);
  // Read once and kept in memory: every wake checks it.
  let since = (q("SELECT since FROM pause_state WHERE workspace_id=?").get(workspaceId) as { since: string } | undefined)?.since;
  const state = (): PauseState => (since ? { paused: true, since } : { paused: false });
  return {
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
    close: () => db.close(),
  };
}
