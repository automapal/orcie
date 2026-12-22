// #568: the manifest of files the browser sidecar handed to an agent's storage (downloads/). Taint is on while an agent has any
// row; only the owner's Clear deletes them. Keyed on (agent_id, name). Never holds file bytes.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface DownloadRow { readonly name: string; readonly size: number; readonly sha256: string; readonly savedAt: string }
export interface DownloadStore {
  /** Records (or replaces) a file for the agent. */
  add(agentId: string, f: { name: string; size: number; sha256: string }, at: Date): void;
  list(agentId: string): DownloadRow[];
  has(agentId: string): boolean;
  /** Deletes all of the agent's rows; returns how many. Used by the owner's Clear and when the agent is deleted. */
  clear(agentId: string): number;
  /** #636: deletes one row (the owner allowed the agent to read that file; the file stays). True when it was listed. */
  clearOne(agentId: string, name: string): boolean;
  /** The per-file cap in MB (setting browser.downloadMaxMb); 100 until the owner sets it. */
  maxMb(): number;
  setMaxMb(mb: number): void;
  close(): void;
}

export const DEFAULT_DOWNLOAD_MAX_MB = 100;

export function openSqliteDownloads(dataDir: string): DownloadStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS browser_downloads (agent_id TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
      saved_at TEXT NOT NULL, PRIMARY KEY (agent_id, name));
    CREATE TABLE IF NOT EXISTS browser_download_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  return {
    add: (a, f, at) => { db.prepare("INSERT OR REPLACE INTO browser_downloads (agent_id, name, size, sha256, saved_at) VALUES (?,?,?,?,?)").run(a, f.name, f.size, f.sha256, at.toISOString()); },
    list: (a) => (db.prepare("SELECT name, size, sha256, saved_at FROM browser_downloads WHERE agent_id=? ORDER BY saved_at, name").all(a) as Array<{ name: string; size: number; sha256: string; saved_at: string }>)
      .map((r) => ({ name: r.name, size: Number(r.size), sha256: r.sha256, savedAt: r.saved_at })),
    has: (a) => db.prepare("SELECT 1 FROM browser_downloads WHERE agent_id=? LIMIT 1").get(a) !== undefined,
    clear: (a) => Number(db.prepare("DELETE FROM browser_downloads WHERE agent_id=?").run(a).changes),
    clearOne: (a, n) => Number(db.prepare("DELETE FROM browser_downloads WHERE agent_id=? AND name=?").run(a, n).changes) === 1,
    maxMb: () => { const r = db.prepare("SELECT value FROM browser_download_settings WHERE key='downloadMaxMb'").get() as { value: string } | undefined; const n = r ? Number(r.value) : NaN; return Number.isFinite(n) && n > 0 ? n : DEFAULT_DOWNLOAD_MAX_MB; },
    setMaxMb: (mb) => { if (!Number.isFinite(mb) || mb <= 0 || mb > 10_240) throw new Error("the cap must be between 1 and 10240 MB"); db.prepare("INSERT OR REPLACE INTO browser_download_settings (key, value) VALUES ('downloadMaxMb', ?)").run(String(mb)); },
    close: () => db.close(),
  };
}
