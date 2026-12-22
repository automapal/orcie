import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { UsageRow, UsageStore } from "../domain/usage.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** D120: usage_by_person, counts only (no text, no conversation id), per provider and model so each row keeps its own price
 * (lead on d43bb5eb). `est_turns` counts the turns whose tokens are estimates;
 * usage_names keeps a person's last-seen name so a removed person keeps their rows under it. */
export function openSqliteUsage(dataDir: string, workspaceId: string): UsageStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS usage_names (workspace_id TEXT NOT NULL, person_key TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (workspace_id, person_key));`);
  const table = `CREATE TABLE IF NOT EXISTS usage_by_person (workspace_id TEXT NOT NULL, day TEXT NOT NULL, person_key TEXT NOT NULL, agent_id TEXT NOT NULL,
      provider_id TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', provider_account_id TEXT NOT NULL DEFAULT 'default',
      turns INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0, est_turns INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, day, person_key, agent_id, provider_id, model, provider_account_id))`;
  // A table from before the model was kept (a review build of d43bb5eb) is rebuilt with its rows kept, their model "".
  const cols = (db.prepare("PRAGMA table_info(usage_by_person)").all() as Array<{ name: string }>).map((c) => c.name);
  if (cols.length > 0 && !cols.includes("model")) {
    db.exec(`BEGIN; ALTER TABLE usage_by_person RENAME TO usage_by_person_old; ${table};
      INSERT INTO usage_by_person (workspace_id, day, person_key, agent_id, turns, input_tokens, output_tokens, est_turns)
        SELECT workspace_id, day, person_key, agent_id, turns, input_tokens, output_tokens, est_turns FROM usage_by_person_old;
      DROP TABLE usage_by_person_old; COMMIT;`);
  } else {
    db.exec(table);
    // #374: tables from before the cache buckets keep their rows; the old input_tokens stays the uncached input bucket and the
    // two cache buckets start at 0.
    const have = new Set(cols);
    if (have.size > 0 && !have.has("cache_write_tokens")) db.exec("ALTER TABLE usage_by_person ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0");
    if (have.size > 0 && !have.has("cache_read_tokens")) db.exec("ALTER TABLE usage_by_person ADD COLUMN cache_read_tokens INTEGER NOT NULL DEFAULT 0");
    // #474: rows keep the provider account they ran on (the key gains it, so the table is rebuilt; old rows are the Default account).
    if (have.size > 0 && !have.has("provider_account_id")) {
      db.exec(`BEGIN; ALTER TABLE usage_by_person RENAME TO usage_by_person_old; ${table};
        INSERT INTO usage_by_person (workspace_id, day, person_key, agent_id, provider_id, model, turns, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, est_turns)
          SELECT workspace_id, day, person_key, agent_id, provider_id, model, turns, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, est_turns FROM usage_by_person_old;
        DROP TABLE usage_by_person_old; COMMIT;`);
    }
  }
  const add = db.prepare(`INSERT INTO usage_by_person (workspace_id, day, person_key, agent_id, provider_id, model, provider_account_id, turns, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, est_turns) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT (workspace_id, day, person_key, agent_id, provider_id, model, provider_account_id) DO UPDATE SET turns = turns + excluded.turns, input_tokens = input_tokens + excluded.input_tokens,
    cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens, cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
    output_tokens = output_tokens + excluded.output_tokens, est_turns = est_turns + excluded.est_turns`);
  type R = { day: string; person_key: string; agent_id: string; provider_id: string; model: string; provider_account_id: string; turns: number; input_tokens: number; cache_write_tokens: number; cache_read_tokens: number; output_tokens: number; est_turns: number };
  setupDone();
  return {
    add(r: UsageRow) { add.run(workspaceId, r.day, r.personKey, r.agentId, r.providerId, r.model, r.providerAccountId ?? "default", r.turns, r.inputTokens, r.cacheWriteTokens, r.cacheReadTokens, r.outputTokens, r.estTurns); },
    rows(fromDay) {
      return (db.prepare("SELECT day, person_key, agent_id, provider_id, model, provider_account_id, turns, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, est_turns FROM usage_by_person WHERE workspace_id=? AND day>=? ORDER BY day").all(workspaceId, fromDay) as R[])
        .map((r) => ({ day: r.day, personKey: r.person_key, agentId: r.agent_id, providerId: r.provider_id, model: r.model, providerAccountId: r.provider_account_id, turns: Number(r.turns), inputTokens: Number(r.input_tokens), cacheWriteTokens: Number(r.cache_write_tokens), cacheReadTokens: Number(r.cache_read_tokens), outputTokens: Number(r.output_tokens), estTurns: Number(r.est_turns) }));
    },
    firstDay() { const r = db.prepare("SELECT MIN(day) AS d FROM usage_by_person WHERE workspace_id=?").get(workspaceId) as { d: string | null } | undefined; return r?.d ?? undefined; },
    prune(beforeDay) {
      db.prepare("DELETE FROM usage_by_person WHERE workspace_id=? AND day<?").run(workspaceId, beforeDay);
      // A name goes with its last row (QA on d43bb5eb): the 31-day rule covers names too.
      db.prepare("DELETE FROM usage_names WHERE workspace_id=? AND person_key NOT IN (SELECT person_key FROM usage_by_person WHERE workspace_id=?)").run(workspaceId, workspaceId);
    },
    setName(key, name) { db.prepare("INSERT INTO usage_names (workspace_id, person_key, name) VALUES (?,?,?) ON CONFLICT (workspace_id, person_key) DO UPDATE SET name=excluded.name").run(workspaceId, key, name.slice(0, 80)); },
    names() { return new Map((db.prepare("SELECT person_key, name FROM usage_names WHERE workspace_id=?").all(workspaceId) as Array<{ person_key: string; name: string }>).map((r) => [r.person_key, r.name])); },
    close() { db.close(); },
  };
}
