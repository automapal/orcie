// #568: the manifest of files the browser sidecar handed to an agent's storage (downloads/). Taint is on while an agent has any
// row; only the owner's Clear deletes them. Keyed on (agent_id, name). Never holds file bytes.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { downloadType } from "../domain/browser-downloads.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** #568: `type` is guessed from the file name's extension (the bytes are never parsed); `url` is the http(s) address the file came from, when known. */
export interface DownloadRow { readonly name: string; readonly size: number; readonly sha256: string; readonly savedAt: string; readonly type: string; readonly url?: string }
export interface DownloadStore {
  /** Records (or replaces) a file for the agent. */
  add(agentId: string, f: { name: string; size: number; sha256: string; url?: string }, at: Date): void;
  list(agentId: string): DownloadRow[];
  has(agentId: string): boolean;
  /** Deletes all of the agent's rows; returns how many. Used by the owner's Clear and when the agent is deleted. */
  clear(agentId: string): number;
  /** #636: deletes one row (the owner allowed the agent to read that file; the file stays). True when it was listed. */
  clearOne(agentId: string, name: string): boolean;
  /** The per-file cap in MB (setting browser.downloadMaxMb); 100 until the owner sets it. */
  maxMb(): number;
  /** The server bounds it by the browser disk (#633); this only refuses a non-positive or non-integer value. */
  setMaxMb(mb: number): void;
  /** #633: a download the owner was asked to let past the cap, keyed on the approval request's id. */
  addAsk(requestId: number, agentId: string, a: { url: string; name: string; size: number }): void;
  ask(requestId: number): DownloadAsk | undefined;
  /** The agent's asks, oldest first. */
  asksFor(agentId: string): DownloadAsk[];
  dropAsk(requestId: number): void;
  close(): void;
}

export interface DownloadAsk { readonly requestId: number; readonly agentId: string; readonly url: string; readonly name: string; readonly size: number }
export const DEFAULT_DOWNLOAD_MAX_MB = 100;

export function openSqliteDownloads(dataDir: string): DownloadStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS browser_downloads (agent_id TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
      saved_at TEXT NOT NULL, PRIMARY KEY (agent_id, name));
    CREATE TABLE IF NOT EXISTS browser_download_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS browser_download_asks (request_id INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, url TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS browser_download_asks_agent ON browser_download_asks (agent_id);
  `);
  const cols = (db.prepare("PRAGMA table_info(browser_downloads)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!cols.includes("url")) db.exec("ALTER TABLE browser_downloads ADD COLUMN url TEXT");
  type AskRow = { request_id: number; agent_id: string; url: string; name: string; size: number };
  const askOf = (r: AskRow): DownloadAsk => ({ requestId: Number(r.request_id), agentId: r.agent_id, url: r.url, name: r.name, size: Number(r.size) });
  setupDone();
  return {
    add: (a, f, at) => { db.prepare("INSERT OR REPLACE INTO browser_downloads (agent_id, name, size, sha256, saved_at, url) VALUES (?,?,?,?,?,?)").run(a, f.name, f.size, f.sha256, at.toISOString(), f.url ?? null); },
    list: (a) => (db.prepare("SELECT name, size, sha256, saved_at, url FROM browser_downloads WHERE agent_id=? ORDER BY saved_at, name").all(a) as Array<{ name: string; size: number; sha256: string; saved_at: string; url: string | null }>)
      .map((r) => ({ name: r.name, size: Number(r.size), sha256: r.sha256, savedAt: r.saved_at, type: downloadType(r.name), ...(r.url ? { url: r.url } : {}) })),
    has: (a) => db.prepare("SELECT 1 FROM browser_downloads WHERE agent_id=? LIMIT 1").get(a) !== undefined,
    clear: (a) => Number(db.prepare("DELETE FROM browser_downloads WHERE agent_id=?").run(a).changes),
    clearOne: (a, n) => Number(db.prepare("DELETE FROM browser_downloads WHERE agent_id=? AND name=?").run(a, n).changes) === 1,
    maxMb: () => { const r = db.prepare("SELECT value FROM browser_download_settings WHERE key='downloadMaxMb'").get() as { value: string } | undefined; const n = r ? Number(r.value) : NaN; return Number.isFinite(n) && n > 0 ? n : DEFAULT_DOWNLOAD_MAX_MB; },
    setMaxMb: (mb) => { if (!Number.isSafeInteger(mb) || mb <= 0) throw new Error("the cap must be a whole number of MB, at least 1"); db.prepare("INSERT OR REPLACE INTO browser_download_settings (key, value) VALUES ('downloadMaxMb', ?)").run(String(mb)); },
    addAsk: (id, a, f) => { db.prepare("INSERT OR REPLACE INTO browser_download_asks (request_id, agent_id, url, name, size) VALUES (?,?,?,?,?)").run(id, a, f.url, f.name, f.size); },
    ask: (id) => { const r = db.prepare("SELECT * FROM browser_download_asks WHERE request_id=?").get(id) as AskRow | undefined; return r ? askOf(r) : undefined; },
    asksFor: (a) => (db.prepare("SELECT * FROM browser_download_asks WHERE agent_id=? ORDER BY request_id").all(a) as AskRow[]).map(askOf),
    dropAsk: (id) => { db.prepare("DELETE FROM browser_download_asks WHERE request_id=?").run(id); },
    close: () => db.close(),
  };
}
