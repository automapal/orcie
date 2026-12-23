// #642 slice 1: which skills the owner picked for each agent, and the snapshot made from them (docs/design/agent-skills-mcp.md §2.1).
// `prev_hash` is the snapshot in use before the last pick: it is kept on disk until the agent next starts with the new one.
// Never holds skill files, only names and hashes. Author: [automapal-orcie-be-4].
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface AgentSkillsRow { readonly names: readonly string[]; /** The owner's project folders (absolute) read for this agent's picker. */ readonly folders: readonly string[]; readonly hash: string; readonly prevHash?: string; readonly updatedAt: string }
export interface SkillsStore {
  get(agentId: string): AgentSkillsRow | undefined;
  /** Sets the agent's pick; the hash in use until now becomes prevHash (unless it is the same). */
  set(agentId: string, names: readonly string[], hash: string, at: Date, folders?: readonly string[]): AgentSkillsRow;
  /** Forgets prevHash once the old snapshot is deleted. */
  clearPrev(agentId: string): void;
  /** Deletes the agent's row (no skills, or the agent is deleted); returns whether there was one. */
  remove(agentId: string): boolean;
  close(): void;
}

type Raw = { names: string; folders: string; hash: string; prev_hash: string | null; updated_at: string };
const strings = (t: string): string[] => {
  try { const j = JSON.parse(t) as unknown; return Array.isArray(j) ? j.filter((x): x is string => typeof x === "string") : []; } catch { return []; } // a bad row: none
};
const toRow = (r: Raw): AgentSkillsRow => {
  return { names: strings(r.names), folders: strings(r.folders), hash: r.hash, ...(r.prev_hash ? { prevHash: r.prev_hash } : {}), updatedAt: r.updated_at };
};

export function openSqliteSkills(dataDir: string): SkillsStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS agent_skills (agent_id TEXT PRIMARY KEY, names TEXT NOT NULL, folders TEXT NOT NULL DEFAULT '[]', hash TEXT NOT NULL, prev_hash TEXT,
      updated_at TEXT NOT NULL);
  `);
  const getQ = db.prepare("SELECT names, folders, hash, prev_hash, updated_at FROM agent_skills WHERE agent_id=?");
  const get = (a: string) => { const r = getQ.get(a) as Raw | undefined; return r ? toRow(r) : undefined; };
  return {
    get,
    set: (a, names, hash, at, folders = []) => {
      const old = get(a);
      // An older prevHash not yet deleted stays the one to keep: the agent may not have started since.
      const prev = old && old.hash !== hash ? (old.prevHash ?? old.hash) : old?.prevHash;
      db.prepare("INSERT OR REPLACE INTO agent_skills (agent_id, names, folders, hash, prev_hash, updated_at) VALUES (?,?,?,?,?,?)")
        .run(a, JSON.stringify([...names]), JSON.stringify([...folders]), hash, prev && prev !== hash ? prev : null, at.toISOString());
      return get(a)!;
    },
    clearPrev: (a) => { db.prepare("UPDATE agent_skills SET prev_hash=NULL WHERE agent_id=?").run(a); },
    remove: (a) => Number(db.prepare("DELETE FROM agent_skills WHERE agent_id=?").run(a).changes) > 0,
    close: () => db.close(),
  };
}
