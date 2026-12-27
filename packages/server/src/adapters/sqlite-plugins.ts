// #1440 slice 2 [automapal-orcie-be]: core's plugin rows (docs/design/plugin-host.md §4, §7): each plugin's install id and the
// person.forget refs waiting for its next start, and which refs have linked an account on which channel. Refs only, never a person id.
// #1440 slice 3 [automapal-orcie-be-4]: plus each plugin's own key-value store (§4 `kv.*`), with its size kept per row for the cap.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { beginSetup } from "./sqlite-setup.js";
import type { PluginStore } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export function openSqlitePlugins(dataDir: string, workspaceId: string): PluginStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS plugin_install (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, install_id TEXT NOT NULL,
      PRIMARY KEY (workspace_id, plugin_id));
    CREATE TABLE IF NOT EXISTS plugin_forget_queue (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, person_ref TEXT NOT NULL,
      PRIMARY KEY (workspace_id, plugin_id, person_ref));
    CREATE TABLE IF NOT EXISTS plugin_link (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, entry_id TEXT NOT NULL, person_ref TEXT NOT NULL,
      PRIMARY KEY (workspace_id, plugin_id, entry_id, person_ref));
    CREATE TABLE IF NOT EXISTS plugin_kv (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL,
      bytes INTEGER NOT NULL, PRIMARY KEY (workspace_id, plugin_id, k));
  `);
  setupDone();
  const getInstall = db.prepare("SELECT install_id FROM plugin_install WHERE workspace_id=? AND plugin_id=?");
  const addInstall = db.prepare("INSERT OR IGNORE INTO plugin_install (workspace_id, plugin_id, install_id) VALUES (?,?,?)");
  const dropInstall = db.prepare("DELETE FROM plugin_install WHERE workspace_id=? AND plugin_id=?");
  const queue = db.prepare("INSERT OR IGNORE INTO plugin_forget_queue (workspace_id, plugin_id, person_ref) VALUES (?,?,?)");
  const queued = db.prepare("SELECT person_ref FROM plugin_forget_queue WHERE workspace_id=? AND plugin_id=? ORDER BY rowid");
  const unqueue = db.prepare("DELETE FROM plugin_forget_queue WHERE workspace_id=? AND plugin_id=? AND person_ref=?");
  const dropQueue = db.prepare("DELETE FROM plugin_forget_queue WHERE workspace_id=? AND plugin_id=?");
  const addLink = db.prepare("INSERT OR IGNORE INTO plugin_link (workspace_id, plugin_id, entry_id, person_ref) VALUES (?,?,?,?)");
  const hasLink = db.prepare("SELECT 1 AS x FROM plugin_link WHERE workspace_id=? AND plugin_id=? AND entry_id=? AND person_ref=?");
  const dropLink = db.prepare("DELETE FROM plugin_link WHERE workspace_id=? AND plugin_id=? AND entry_id=? AND person_ref=?");
  const dropRefLinks = db.prepare("DELETE FROM plugin_link WHERE workspace_id=? AND plugin_id=? AND person_ref=?");
  const dropLinks = db.prepare("DELETE FROM plugin_link WHERE workspace_id=? AND plugin_id=?");
  const kvGet = db.prepare("SELECT v FROM plugin_kv WHERE workspace_id=? AND plugin_id=? AND k=?");
  const kvOthers = db.prepare("SELECT COALESCE(SUM(bytes), 0) AS n FROM plugin_kv WHERE workspace_id=? AND plugin_id=? AND k<>?");
  const kvPut = db.prepare("INSERT INTO plugin_kv (workspace_id, plugin_id, k, v, bytes) VALUES (?,?,?,?,?) "
    + "ON CONFLICT (workspace_id, plugin_id, k) DO UPDATE SET v=excluded.v, bytes=excluded.bytes");
  const kvDelete = db.prepare("DELETE FROM plugin_kv WHERE workspace_id=? AND plugin_id=? AND k=?");
  const dropKv = db.prepare("DELETE FROM plugin_kv WHERE workspace_id=? AND plugin_id=?");
  return {
    installId: (pluginId) => {
      addInstall.run(workspaceId, pluginId, randomBytes(16).toString("base64url"));
      return (getInstall.get(workspaceId, pluginId) as { install_id: string }).install_id;
    },
    dropInstall: (pluginId) => { dropInstall.run(workspaceId, pluginId); },
    queueForget: (pluginId, ref) => { queue.run(workspaceId, pluginId, ref); },
    queuedForgets: (pluginId) => (queued.all(workspaceId, pluginId) as Array<{ person_ref: string }>).map((r) => r.person_ref),
    unqueueForget: (pluginId, ref) => { unqueue.run(workspaceId, pluginId, ref); },
    dropQueue: (pluginId) => { dropQueue.run(workspaceId, pluginId); },
    setLink: (pluginId, entryId, ref) => { addLink.run(workspaceId, pluginId, entryId, ref); },
    hasLink: (pluginId, entryId, ref) => hasLink.get(workspaceId, pluginId, entryId, ref) !== undefined,
    dropLink: (pluginId, entryId, ref) => { dropLink.run(workspaceId, pluginId, entryId, ref); },
    dropRefLinks: (pluginId, ref) => { dropRefLinks.run(workspaceId, pluginId, ref); },
    dropLinks: (pluginId) => { dropLinks.run(workspaceId, pluginId); },
    kvGet: (pluginId, key) => (kvGet.get(workspaceId, pluginId, key) as { v: string } | undefined)?.v,
    kvPut: (pluginId, key, value, capBytes) => {
      const bytes = Buffer.byteLength(key, "utf8") + Buffer.byteLength(value, "utf8");
      // The check and the write in one transaction, so another connection to the file can't slip in between and pass the cap.
      db.exec("BEGIN IMMEDIATE");
      try {
        const others = Number((kvOthers.get(workspaceId, pluginId, key) as { n: number | bigint }).n);
        if (others + bytes > capBytes) { db.exec("ROLLBACK"); return false; }
        kvPut.run(workspaceId, pluginId, key, value, bytes);
        db.exec("COMMIT");
        return true;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    kvDelete: (pluginId, key) => { kvDelete.run(workspaceId, pluginId, key); },
    dropKv: (pluginId) => { dropKv.run(workspaceId, pluginId); },
    close: () => db.close(),
  };
}
