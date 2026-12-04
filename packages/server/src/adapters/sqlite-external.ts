// External agents' tokens and deny lists (spec 07.5). Only the SHA-256 of a token is stored; the token itself is shown once.
import { createRequire } from "node:module";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface ExternalStore {
  /** A new token for the agent (replacing any older one, which stops at once). Returns the token, to be shown once. */
  issue(agentId: string, now: Date): string;
  revoke(agentId: string): boolean;
  hasToken(agentId: string): boolean;
  /** The agent a token belongs to, or undefined. */
  agentFor(token: string): string | undefined;
  /** The text holds a token that is live now (any agent's). Tokens have a fixed shape, so only candidates are hashed. */
  containsLiveToken(text: string): boolean;
  deny(agentId: string): string[];
  setDeny(agentId: string, ids: readonly string[]): void;
  touch(agentId: string, now: Date): void;
  lastSeen(agentId: string): string | undefined;
}

const hash = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

export function openSqliteExternal(dataDir: string, workspaceId: string): ExternalStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS external_agents (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, token_hash TEXT, deny TEXT NOT NULL DEFAULT '[]', issued_at TEXT, last_seen TEXT, PRIMARY KEY (workspace_id, agent_id));
    CREATE UNIQUE INDEX IF NOT EXISTS external_token ON external_agents (token_hash) WHERE token_hash IS NOT NULL;
  `);
  const q = (sql: string) => db.prepare(sql);
  const ensure = (a: string) => q("INSERT OR IGNORE INTO external_agents (workspace_id, agent_id) VALUES (?,?)").run(workspaceId, a);
  return {
    issue(a, now) {
      ensure(a);
      const t = `orx_${randomBytes(32).toString("base64url")}`;
      q("UPDATE external_agents SET token_hash=?, issued_at=? WHERE workspace_id=? AND agent_id=?").run(hash(t), now.toISOString(), workspaceId, a);
      return t;
    },
    revoke(a) { return Number(q("UPDATE external_agents SET token_hash=NULL WHERE workspace_id=? AND agent_id=? AND token_hash IS NOT NULL").run(workspaceId, a).changes) > 0; },
    hasToken(a) { return !!(q("SELECT token_hash FROM external_agents WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as { token_hash: string | null } | undefined)?.token_hash; },
    agentFor(t) {
      if (typeof t !== "string" || t.length < 20 || t.length > 200) return undefined;
      return (q("SELECT agent_id FROM external_agents WHERE workspace_id=? AND token_hash=?").get(workspaceId, hash(t)) as { agent_id: string } | undefined)?.agent_id;
    },
    containsLiveToken(text) {
      for (const m of text.matchAll(/orx_[A-Za-z0-9_-]{43}/g)) if (this.agentFor(m[0])) return true;
      return false;
    },
    deny(a) {
      const r = q("SELECT deny FROM external_agents WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as { deny: string } | undefined;
      try { const v = JSON.parse(r?.deny ?? "[]") as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
    },
    setDeny(a, ids) { ensure(a); q("UPDATE external_agents SET deny=? WHERE workspace_id=? AND agent_id=?").run(JSON.stringify([...new Set(ids)]), workspaceId, a); },
    touch(a, now) { q("UPDATE external_agents SET last_seen=? WHERE workspace_id=? AND agent_id=?").run(now.toISOString(), workspaceId, a); },
    lastSeen(a) { return (q("SELECT last_seen FROM external_agents WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as { last_seen: string | null } | undefined)?.last_seen ?? undefined; },
    close: () => db.close(),
  };
}
