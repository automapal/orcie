// #1444: each member's on/off per notification channel [automapal-orcie-be]. No row means the channel's default.
// Holds person and channel ids only, never a channel's address or secret.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { beginSetup } from "./sqlite-setup.js";
import type { NotificationPrefs } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export function openSqliteNotificationPrefs(dataDir: string, workspaceId: string): NotificationPrefs & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS member_notify (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, channel_id TEXT NOT NULL, on_ INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, person_id, channel_id));
  `);
  setupDone();
  const get = db.prepare("SELECT on_ FROM member_notify WHERE workspace_id=? AND person_id=? AND channel_id=?");
  const set = db.prepare("INSERT INTO member_notify (workspace_id, person_id, channel_id, on_) VALUES (?,?,?,?) ON CONFLICT (workspace_id, person_id, channel_id) DO UPDATE SET on_=excluded.on_");
  const forget = db.prepare("DELETE FROM member_notify WHERE workspace_id=? AND person_id=?");
  const forgetChannel = db.prepare("DELETE FROM member_notify WHERE workspace_id=? AND channel_id=?");
  return {
    get: (personId, channelId) => { const r = get.get(workspaceId, personId, channelId) as { on_: number } | undefined; return r ? r.on_ === 1 : undefined; },
    set: (personId, channelId, on) => { set.run(workspaceId, personId, channelId, on ? 1 : 0); },
    forget: (personId) => { forget.run(workspaceId, personId); },
    forgetChannel: (channelId) => { forgetChannel.run(workspaceId, channelId); },
    close: () => db.close(),
  };
}
