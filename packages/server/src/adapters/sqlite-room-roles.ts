// D3667 slice 2 [automapal-orcie-be-2] (docs/design/d3667-workspace-permissions.md §2, §4, §5): room roles and the
// one-time move to fixed permissions, in orcie.db.
//   room_owners    who is a room owner of a room: a person or an agent. Space owners act as room owner everywhere without
//                  a row (the server checks that); a room member is anyone else who reads the room.
//   room_invites   a room member's invite of a person, waiting for a room owner to approve or decline. Only waiting
//                  invites are kept; approving or declining deletes the row.
//   d3667_moved    the marker of the migration below, one row per workspace.
// The migration runs once per workspace, in one transaction, after the store, people and policy tables exist:
//   - each room's owner is its creator (created_by, a person or agent that still exists) and the people holding a
//     `room.manage` allow on it; a room with none gets the first owner;
//   - viewers and custom-role people become members (a former viewer can post); chosen or suggested roles other than
//     owner and member are cleared;
//   - every stored policy row (share rows included) and every custom role is copied to an archive table and no longer
//     read; the role default goes. The archives are kept and never read.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { beginSetup } from "./sqlite-setup.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** The first owner's person id (sqlite-people OWNER_ID), repeated so this file doesn't open the people store. */
const FIRST_OWNER = "owner";

export type RoomPrincipal = { kind: "person" | "agent"; id: string };
export interface RoomInvite { id: string; roomId: string; personId: string; invitedBy: string; createdAt: string }

export interface RoomRolesStore {
  /** The room owners with a row, oldest first (space owners aren't listed unless they hold one). */
  owners(roomId: string): RoomPrincipal[];
  isOwner(roomId: string, p: RoomPrincipal): boolean;
  /** Adds a room owner; false when they already were one. */
  addOwner(roomId: string, p: RoomPrincipal, by: string, at: Date): boolean;
  /** Removes a room owner; false when they weren't one. */
  removeOwner(roomId: string, p: RoomPrincipal): boolean;
  /** The rooms where `p` is a room owner. */
  ownedBy(p: RoomPrincipal): string[];
  /** Drops every room-owner row and waiting invite of a room (the room is deleted). */
  forgetRoom(roomId: string): void;
  /** A waiting invite of `personId` to the room; the existing one when they were already invited. */
  invite(roomId: string, personId: string, invitedBy: string, at: Date): RoomInvite;
  invites(roomId: string): RoomInvite[];
  /** Every waiting invite sent by `personId` (any room). */
  invitesBy(personId: string): RoomInvite[];
  /** Deletes a waiting invite and returns it; undefined when there is none. */
  takeInvite(roomId: string, inviteId: string): RoomInvite | undefined;
  /** Deletes every waiting invite sent by or naming `personId`; returns how many went. */
  dropInvitesOf(personId: string): number;
  close(): void;
}

export function openSqliteRoomRoles(dataDir: string, workspaceId: string, now: Date): RoomRolesStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS room_owners (
      workspace_id TEXT NOT NULL, room_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('person','agent')), principal_id TEXT NOT NULL,
      added_by TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (workspace_id, room_id, kind, principal_id));
    CREATE INDEX IF NOT EXISTS room_owners_by_principal ON room_owners (workspace_id, kind, principal_id);
    CREATE TABLE IF NOT EXISTS room_invites (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, room_id TEXT NOT NULL, person_id TEXT NOT NULL, invited_by TEXT NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY (workspace_id, id), UNIQUE (workspace_id, room_id, person_id));
    CREATE TABLE IF NOT EXISTS d3667_moved (workspace_id TEXT PRIMARY KEY, at TEXT NOT NULL);
  `);
  const q = (sql: string) => db.prepare(sql);
  const tx = <T>(f: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try { const v = f(); db.exec("COMMIT"); return v; } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  const table = (name: string) => q("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
  const column = (t: string, c: string) => (q(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).some((r) => r.name === c);
  const putOwner = q("INSERT OR IGNORE INTO room_owners (workspace_id, room_id, kind, principal_id, added_by, added_at) VALUES (?,?,?,?,?,?)");

  tx(() => {
    if (q("SELECT 1 FROM d3667_moved WHERE workspace_id=?").get(workspaceId)) return;
    const at = now.toISOString();
    const hasPeople = table("people"), hasAgents = table("agents"), hasPolicies = table("policies");
    // Room owners.
    if (table("conversations")) {
      const person = hasPeople ? q("SELECT 1 FROM people WHERE workspace_id=? AND id=?") : undefined;
      const agent = hasAgents ? q("SELECT 1 FROM agents WHERE workspace_id=? AND id=?") : undefined;
      const manage = hasPolicies
        ? q("SELECT principal_id FROM policies WHERE workspace_id=? AND principal_kind='person' AND effect='allow' AND perm='room.manage' AND resource=?")
        : undefined;
      const creatorCol = column("conversations", "created_by");
      const rooms = q(`SELECT id${creatorCol ? ", created_by" : ""} FROM conversations WHERE workspace_id=? AND kind='room'`).all(workspaceId) as Array<{ id: string; created_by?: string }>;
      for (const r of rooms) {
        const found: RoomPrincipal[] = [];
        const by = r.created_by ?? "";
        if (by && person?.get(workspaceId, by)) found.push({ kind: "person", id: by });
        else if (by && agent?.get(workspaceId, by)) found.push({ kind: "agent", id: by });
        for (const m of (manage?.all(workspaceId, `room:${r.id}`) ?? []) as Array<{ principal_id: string }>) {
          if (person?.get(workspaceId, m.principal_id)) found.push({ kind: "person", id: m.principal_id });
        }
        if (!found.length) found.push({ kind: "person", id: FIRST_OWNER });
        for (const p of found) putOwner.run(workspaceId, r.id, p.kind, p.id, "migration", at);
      }
    }
    // Space roles: owner and member only.
    if (hasPeople) {
      const cols = ["custom_role", "admit_role", "suggested_role", "can_send"].filter((c) => column("people", c));
      const sets = ["role='member'", ...(cols.includes("can_send") ? ["can_send=1"] : [])];
      q(`UPDATE people SET ${sets.join(", ")} WHERE workspace_id=? AND role='viewer'`).run(workspaceId);
      if (cols.includes("custom_role")) q("UPDATE people SET custom_role=NULL WHERE workspace_id=?").run(workspaceId);
      for (const c of ["admit_role", "suggested_role"].filter((x) => cols.includes(x))) {
        q(`UPDATE people SET ${c}=NULL WHERE workspace_id=? AND ${c} IS NOT NULL AND ${c} NOT IN ('owner','member')`).run(workspaceId);
      }
    }
    // Stored policies, share rows and custom roles: archived, no longer read.
    if (hasPolicies) {
      db.exec(`CREATE TABLE IF NOT EXISTS policies_archive (
        workspace_id TEXT NOT NULL, id TEXT NOT NULL, principal_kind TEXT NOT NULL, principal_id TEXT NOT NULL, effect TEXT NOT NULL,
        perm TEXT NOT NULL, resource TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, archived_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, id))`);
      q(`INSERT OR IGNORE INTO policies_archive SELECT workspace_id, id, principal_kind, principal_id, effect, perm, resource, created_by, created_at, ?
        FROM policies WHERE workspace_id=?`).run(at, workspaceId);
      q("DELETE FROM policies WHERE workspace_id=?").run(workspaceId);
    }
    if (table("custom_roles")) {
      db.exec(`CREATE TABLE IF NOT EXISTS custom_roles_archive (workspace_id TEXT NOT NULL, name TEXT NOT NULL, label TEXT NOT NULL,
        base TEXT NOT NULL, created_at INTEGER NOT NULL, archived_at TEXT NOT NULL, PRIMARY KEY (workspace_id, name))`);
      q("INSERT OR IGNORE INTO custom_roles_archive SELECT workspace_id, name, label, base, created_at, ? FROM custom_roles WHERE workspace_id=?").run(at, workspaceId);
      q("DELETE FROM custom_roles WHERE workspace_id=?").run(workspaceId);
    }
    if (table("role_default")) q("DELETE FROM role_default WHERE workspace_id=?").run(workspaceId);
    // A cached rows() in a policy store already open sees the version move and re-reads (now empty).
    if (table("policy_version")) q("INSERT INTO policy_version (workspace_id, version) VALUES (?, 1) ON CONFLICT(workspace_id) DO UPDATE SET version=version+1").run(workspaceId);
    q("INSERT INTO d3667_moved (workspace_id, at) VALUES (?, ?)").run(workspaceId, at);
  });
  setupDone();

  const ownerRows = q("SELECT kind, principal_id FROM room_owners WHERE workspace_id=? AND room_id=? ORDER BY added_at, rowid");
  const ownerOne = q("SELECT 1 FROM room_owners WHERE workspace_id=? AND room_id=? AND kind=? AND principal_id=?");
  const ownerDel = q("DELETE FROM room_owners WHERE workspace_id=? AND room_id=? AND kind=? AND principal_id=?");
  const ownedRows = q("SELECT room_id FROM room_owners WHERE workspace_id=? AND kind=? AND principal_id=? ORDER BY added_at, rowid");
  const inviteRow = (r: any): RoomInvite => ({ id: r.id, roomId: r.room_id, personId: r.person_id, invitedBy: r.invited_by, createdAt: r.created_at });
  const inviteCols = "id, room_id, person_id, invited_by, created_at";
  return {
    owners: (roomId) => (ownerRows.all(workspaceId, roomId) as Array<{ kind: "person" | "agent"; principal_id: string }>).map((r) => ({ kind: r.kind, id: r.principal_id })),
    isOwner: (roomId, p) => ownerOne.get(workspaceId, roomId, p.kind, p.id) !== undefined,
    addOwner: (roomId, p, by, at) => Number(putOwner.run(workspaceId, roomId, p.kind, p.id, by, at.toISOString()).changes) > 0,
    removeOwner: (roomId, p) => Number(ownerDel.run(workspaceId, roomId, p.kind, p.id).changes) > 0,
    ownedBy: (p) => (ownedRows.all(workspaceId, p.kind, p.id) as Array<{ room_id: string }>).map((r) => r.room_id),
    forgetRoom: (roomId) => tx(() => {
      q("DELETE FROM room_owners WHERE workspace_id=? AND room_id=?").run(workspaceId, roomId);
      q("DELETE FROM room_invites WHERE workspace_id=? AND room_id=?").run(workspaceId, roomId);
    }),
    invite: (roomId, personId, invitedBy, at) => tx(() => {
      q(`INSERT OR IGNORE INTO room_invites (workspace_id, ${inviteCols}) VALUES (?,?,?,?,?,?)`).run(workspaceId, randomUUID(), roomId, personId, invitedBy, at.toISOString());
      return inviteRow(q(`SELECT ${inviteCols} FROM room_invites WHERE workspace_id=? AND room_id=? AND person_id=?`).get(workspaceId, roomId, personId));
    }),
    invites: (roomId) => (q(`SELECT ${inviteCols} FROM room_invites WHERE workspace_id=? AND room_id=? ORDER BY created_at, rowid`).all(workspaceId, roomId)).map(inviteRow),
    invitesBy: (personId) => (q(`SELECT ${inviteCols} FROM room_invites WHERE workspace_id=? AND invited_by=? ORDER BY created_at, rowid`).all(workspaceId, personId)).map(inviteRow),
    takeInvite: (roomId, inviteId) => tx(() => {
      const r = q(`SELECT ${inviteCols} FROM room_invites WHERE workspace_id=? AND room_id=? AND id=?`).get(workspaceId, roomId, inviteId);
      if (!r) return undefined;
      q("DELETE FROM room_invites WHERE workspace_id=? AND id=?").run(workspaceId, inviteId);
      return inviteRow(r);
    }),
    dropInvitesOf: (personId) => Number(q("DELETE FROM room_invites WHERE workspace_id=? AND (invited_by=? OR person_id=?)").run(workspaceId, personId, personId).changes),
    close: () => db.close(),
  };
}
