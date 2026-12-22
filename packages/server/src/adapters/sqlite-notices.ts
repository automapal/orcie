// D94: the owner's security notices (Needs you): today only `access.unusual_device`. Plain rows; the payload is stored as JSON
// and only fixed fields come back out.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { SensitiveAction } from "../domain/sensitive.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/**
 * `device` is a label from the User-Agent (can be faked; shown, never decided on). `deviceId` is the acting session's id in
 * `GET /api/sessions` (for "Sign out" on that session). `roomId` comes with `room` when a room is named (names are not unique).
 * `room` and `person` are user-supplied names, already stripped of control and bidi characters and capped.
 */
export interface UnusualDeviceNotice { readonly id: number; readonly type: "access.unusual_device"; readonly action: SensitiveAction; readonly room?: string; readonly roomId?: string; readonly person?: string; /** D99 `name_claimed`: the cloud name. */ readonly name?: string; readonly device: string; readonly deviceId?: string; readonly createdAt: string }
/** #636: the browser saved a file into the agent's downloads/; "Allow agent to read" clears that one file. `file` is chosen by the web page. */
export interface DownloadNotice { readonly id: number; readonly type: "browser.download"; readonly agentId: string; readonly file: string; readonly createdAt: string }
export type Notice = UnusualDeviceNotice | DownloadNotice;
type NewNotice = Omit<UnusualDeviceNotice, "id" | "createdAt"> | Omit<DownloadNotice, "id" | "createdAt">;
export interface NoticeStore {
  add(n: NewNotice, at: Date): Notice;
  /** Open ones, newest first (at most 200). */
  open(): Notice[];
  /** False when there is no such open notice. */
  dismiss(id: number): boolean;
  /** #636: dismisses the agent's open download notices (one file, or all of them); returns how many. */
  dismissDownloads(agentId: string, file?: string): number;
  close(): void;
}

export function openSqliteNotices(dataDir: string, workspaceId: string): NoticeStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS notices (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL,
      created TEXT NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0);
  `);
  const view = (r: { id: number; type: string; payload: string; created: string }): Notice => {
    const p = JSON.parse(r.payload) as Record<string, unknown>;
    if (r.type === "browser.download") return { id: Number(r.id), type: "browser.download", agentId: String(p["agentId"] ?? ""), file: String(p["file"] ?? ""), createdAt: r.created };
    return { id: Number(r.id), type: "access.unusual_device", action: p["action"] as SensitiveAction, ...(typeof p["room"] === "string" ? { room: p["room"] } : {}), ...(typeof p["roomId"] === "string" ? { roomId: p["roomId"] } : {}), ...(typeof p["person"] === "string" ? { person: p["person"] } : {}), ...(typeof p["name"] === "string" ? { name: p["name"] } : {}), device: String(p["device"] ?? ""), ...(typeof p["deviceId"] === "string" ? { deviceId: p["deviceId"] } : {}), createdAt: r.created };
  };
  setupDone();
  return {
    add(n, at) {
      const payload = n.type === "browser.download" ? JSON.stringify({ agentId: n.agentId, file: n.file }) : JSON.stringify({ action: n.action, ...(n.room !== undefined ? { room: n.room } : {}), ...(n.roomId !== undefined ? { roomId: n.roomId } : {}), ...(n.person !== undefined ? { person: n.person } : {}), device: n.device, ...(n.deviceId !== undefined ? { deviceId: n.deviceId } : {}) });
      const r = db.prepare("INSERT INTO notices (workspace_id, type, payload, created) VALUES (?,?,?,?)").run(workspaceId, n.type, payload, at.toISOString());
      return view({ id: Number(r.lastInsertRowid), type: n.type, payload, created: at.toISOString() });
    },
    open: () => (db.prepare("SELECT id, type, payload, created FROM notices WHERE workspace_id=? AND dismissed=0 ORDER BY id DESC LIMIT 200").all(workspaceId) as Array<{ id: number; type: string; payload: string; created: string }>).map(view),
    dismiss: (id) => Number(db.prepare("UPDATE notices SET dismissed=1 WHERE workspace_id=? AND id=? AND dismissed=0").run(workspaceId, id).changes) === 1,
    dismissDownloads: (agentId, file) => {
      let k = 0;
      for (const n of (db.prepare("SELECT id, type, payload, created FROM notices WHERE workspace_id=? AND dismissed=0 AND type='browser.download'").all(workspaceId) as Array<{ id: number; type: string; payload: string; created: string }>).map(view)) {
        if (n.type === "browser.download" && n.agentId === agentId && (file === undefined || n.file === file)) k += Number(db.prepare("UPDATE notices SET dismissed=1 WHERE id=?").run(n.id).changes);
      }
      return k;
    },
    close: () => db.close(),
  };
}
