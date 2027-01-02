// #1440 slice 2 [automapal-orcie-be]: core's plugin rows (docs/design/plugin-host.md §4, §7): each plugin's install id and the
// person.forget refs waiting for its next start, and which refs have linked an account on which channel. Refs only, never a person id.
// #1440 slice 3 [automapal-orcie-be-4]: plus each plugin's own key-value store (§4 `kv.*`), with its size kept per row for the cap.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { beginSetup } from "./sqlite-setup.js";
import type { PluginInstallSettings, PluginStore, PluginTarget } from "../ports.js";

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
    CREATE TABLE IF NOT EXISTS plugin_unbound_queue (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, binding_ref TEXT NOT NULL,
      PRIMARY KEY (workspace_id, plugin_id, binding_ref));
    CREATE TABLE IF NOT EXISTS plugin_link (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, entry_id TEXT NOT NULL, person_ref TEXT NOT NULL,
      PRIMARY KEY (workspace_id, plugin_id, entry_id, person_ref));
    CREATE TABLE IF NOT EXISTS plugin_kv (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL,
      bytes INTEGER NOT NULL, PRIMARY KEY (workspace_id, plugin_id, k));
    CREATE TABLE IF NOT EXISTS plugin_target (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, entry_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL, parent_seq INTEGER, as_member INTEGER NOT NULL, PRIMARY KEY (workspace_id, plugin_id, entry_id));
    CREATE TABLE IF NOT EXISTS plugin_thread (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      seq INTEGER NOT NULL, PRIMARY KEY (workspace_id, plugin_id, conversation_id, seq));
    CREATE TABLE IF NOT EXISTS plugin_post_key (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, k TEXT NOT NULL, answer TEXT NOT NULL,
      at INTEGER NOT NULL, PRIMARY KEY (workspace_id, plugin_id, k));
    CREATE TABLE IF NOT EXISTS plugin_install_settings (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, body TEXT NOT NULL,
      updated_at INTEGER NOT NULL, PRIMARY KEY (workspace_id, plugin_id));
  `);
  setupDone();
  const getInstall = db.prepare("SELECT install_id FROM plugin_install WHERE workspace_id=? AND plugin_id=?");
  const addInstall = db.prepare("INSERT OR IGNORE INTO plugin_install (workspace_id, plugin_id, install_id) VALUES (?,?,?)");
  const dropInstall = db.prepare("DELETE FROM plugin_install WHERE workspace_id=? AND plugin_id=?");
  // #2038 §6.2 [automapal-orcie-be]: the install form's saved choices, audience slots and mode (JSON, no secrets).
  const getSettings = db.prepare("SELECT body FROM plugin_install_settings WHERE workspace_id=? AND plugin_id=?");
  const putSettings = db.prepare("INSERT INTO plugin_install_settings (workspace_id, plugin_id, body, updated_at) VALUES (?,?,?,?) "
    + "ON CONFLICT (workspace_id, plugin_id) DO UPDATE SET body=excluded.body, updated_at=excluded.updated_at");
  const dropSettings = db.prepare("DELETE FROM plugin_install_settings WHERE workspace_id=? AND plugin_id=?");
  const queue = db.prepare("INSERT OR IGNORE INTO plugin_forget_queue (workspace_id, plugin_id, person_ref) VALUES (?,?,?)");
  const queued = db.prepare("SELECT person_ref FROM plugin_forget_queue WHERE workspace_id=? AND plugin_id=? ORDER BY rowid");
  const unqueue = db.prepare("DELETE FROM plugin_forget_queue WHERE workspace_id=? AND plugin_id=? AND person_ref=?");
  const dropQueue = db.prepare("DELETE FROM plugin_forget_queue WHERE workspace_id=? AND plugin_id=?");
  // #1662 slice 3 [automapal-orcie-be]: `channel.unbound` for a stopped plugin waits here, like `person.forget` (§9 step 4).
  const queueU = db.prepare("INSERT OR IGNORE INTO plugin_unbound_queue (workspace_id, plugin_id, binding_ref) VALUES (?,?,?)");
  const queuedU = db.prepare("SELECT binding_ref FROM plugin_unbound_queue WHERE workspace_id=? AND plugin_id=? ORDER BY rowid");
  const unqueueU = db.prepare("DELETE FROM plugin_unbound_queue WHERE workspace_id=? AND plugin_id=? AND binding_ref=?");
  const dropQueueU = db.prepare("DELETE FROM plugin_unbound_queue WHERE workspace_id=? AND plugin_id=?");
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
  // #1601 §3 [automapal-orcie-be-2]: targets, the threads an install started, and post keys.
  const setTarget = db.prepare("INSERT INTO plugin_target (workspace_id, plugin_id, entry_id, conversation_id, parent_seq, as_member) VALUES (?,?,?,?,?,?) "
    + "ON CONFLICT (workspace_id, plugin_id, entry_id) DO UPDATE SET conversation_id=excluded.conversation_id, parent_seq=excluded.parent_seq, as_member=excluded.as_member");
  const clearTarget = db.prepare("DELETE FROM plugin_target WHERE workspace_id=? AND plugin_id=? AND entry_id=?");
  const getTarget = db.prepare("SELECT entry_id, conversation_id, parent_seq, as_member FROM plugin_target WHERE workspace_id=? AND plugin_id=? AND entry_id=?");
  const allTargets = db.prepare("SELECT entry_id, conversation_id, parent_seq, as_member FROM plugin_target WHERE workspace_id=? AND plugin_id=? ORDER BY entry_id");
  const dropTargets = db.prepare("DELETE FROM plugin_target WHERE workspace_id=? AND plugin_id=?");
  const dropTargetsIn = db.prepare("DELETE FROM plugin_target WHERE workspace_id=? AND conversation_id=?");
  const addThread = db.prepare("INSERT OR IGNORE INTO plugin_thread (workspace_id, plugin_id, conversation_id, seq) VALUES (?,?,?,?)");
  const hasThread = db.prepare("SELECT 1 AS x FROM plugin_thread WHERE workspace_id=? AND plugin_id=? AND conversation_id=? AND seq=?");
  const dropThreads = db.prepare("DELETE FROM plugin_thread WHERE workspace_id=? AND plugin_id=?");
  const keyGet = db.prepare("SELECT answer FROM plugin_post_key WHERE workspace_id=? AND plugin_id=? AND k=? AND at>?");
  const keyPut = db.prepare("INSERT INTO plugin_post_key (workspace_id, plugin_id, k, answer, at) VALUES (?,?,?,?,?) "
    + "ON CONFLICT (workspace_id, plugin_id, k) DO UPDATE SET answer=excluded.answer, at=excluded.at");
  const keyPrune = db.prepare("DELETE FROM plugin_post_key WHERE workspace_id=? AND plugin_id=? AND at<=?");
  const keyCap = db.prepare("DELETE FROM plugin_post_key WHERE workspace_id=? AND plugin_id=? AND k NOT IN "
    + "(SELECT k FROM plugin_post_key WHERE workspace_id=? AND plugin_id=? ORDER BY at DESC, rowid DESC LIMIT ?)");
  const dropKeys = db.prepare("DELETE FROM plugin_post_key WHERE workspace_id=? AND plugin_id=?");
  const hasAnyLink = db.prepare("SELECT 1 AS x FROM plugin_link WHERE workspace_id=? AND plugin_id=? AND person_ref=? LIMIT 1");
  type TRow = { entry_id: string; conversation_id: string; parent_seq: number | bigint | null; as_member: number | bigint };
  const target = (r: TRow): PluginTarget => ({ conversationId: r.conversation_id, ...(r.parent_seq !== null ? { parentSeq: Number(r.parent_seq) } : {}), asMember: Number(r.as_member) === 1 });
  return {
    installId: (pluginId) => {
      addInstall.run(workspaceId, pluginId, randomBytes(16).toString("base64url"));
      return (getInstall.get(workspaceId, pluginId) as { install_id: string }).install_id;
    },
    dropInstall: (pluginId) => { dropInstall.run(workspaceId, pluginId); dropSettings.run(workspaceId, pluginId); },
    installSettings: (pluginId) => {
      const r = getSettings.get(workspaceId, pluginId) as { body: string } | undefined;
      return r ? (JSON.parse(r.body) as PluginInstallSettings) : undefined;
    },
    setInstallSettings: (pluginId, s, at) => { putSettings.run(workspaceId, pluginId, JSON.stringify(s), at); },
    queueForget: (pluginId, ref) => { queue.run(workspaceId, pluginId, ref); },
    queuedForgets: (pluginId) => (queued.all(workspaceId, pluginId) as Array<{ person_ref: string }>).map((r) => r.person_ref),
    unqueueForget: (pluginId, ref) => { unqueue.run(workspaceId, pluginId, ref); },
    dropQueue: (pluginId) => { dropQueue.run(workspaceId, pluginId); dropQueueU.run(workspaceId, pluginId); },
    queueUnbound: (pluginId, ref) => { queueU.run(workspaceId, pluginId, ref); },
    queuedUnbounds: (pluginId) => (queuedU.all(workspaceId, pluginId) as Array<{ binding_ref: string }>).map((r) => r.binding_ref),
    unqueueUnbound: (pluginId, ref) => { unqueueU.run(workspaceId, pluginId, ref); },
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
    setTarget: (pluginId, entryId, t) => {
      if (!t) clearTarget.run(workspaceId, pluginId, entryId);
      else setTarget.run(workspaceId, pluginId, entryId, t.conversationId, t.parentSeq ?? null, t.asMember ? 1 : 0);
    },
    getTarget: (pluginId, entryId) => { const r = getTarget.get(workspaceId, pluginId, entryId) as TRow | undefined; return r ? target(r) : undefined; },
    targets: (pluginId) => new Map((allTargets.all(workspaceId, pluginId) as TRow[]).map((r) => [r.entry_id, target(r)])),
    dropTargets: (pluginId) => Number(dropTargets.run(workspaceId, pluginId).changes),
    dropTargetsIn: (conversationId) => { dropTargetsIn.run(workspaceId, conversationId); },
    addThread: (pluginId, conversationId, seq) => { addThread.run(workspaceId, pluginId, conversationId, seq); },
    hasThread: (pluginId, conversationId, seq) => hasThread.get(workspaceId, pluginId, conversationId, seq) !== undefined,
    dropThreads: (pluginId) => { dropThreads.run(workspaceId, pluginId); },
    keyGet: (pluginId, key, now, ttlMs) => (keyGet.get(workspaceId, pluginId, key, now - ttlMs) as { answer: string } | undefined)?.answer,
    keyPut: (pluginId, key, answer, now, ttlMs, cap) => {
      keyPrune.run(workspaceId, pluginId, now - ttlMs);
      keyPut.run(workspaceId, pluginId, key, answer, now);
      keyCap.run(workspaceId, pluginId, workspaceId, pluginId, cap);
    },
    dropKeys: (pluginId) => { dropKeys.run(workspaceId, pluginId); },
    hasAnyLink: (pluginId, ref) => hasAnyLink.get(workspaceId, pluginId, ref) !== undefined,
    close: () => db.close(),
  };
}
