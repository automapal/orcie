// D88a, `orcie doctor`: a member who can send is now answered by every agent in the rooms they were given, not only the agents the
// owner ticked for them. This counts the rooms where that gives some member an agent they had not been granted, so the owner can
// review them. Read-only (the database is opened read-only, nothing is created or changed), and counts only: no names or ids.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface MemberReach {
  /** Rooms where at least one member who can send now reaches an agent they were not granted. */
  readonly rooms: number;
  /** Members who can send and now reach at least one agent they were not granted. */
  readonly members: number;
}

/** Undefined when there is no database yet (or it can't be read as one). */
export function memberReach(dataDir: string, workspaceId: string): MemberReach | undefined {
  const file = join(dataDir, "orcie.db");
  if (!existsSync(file)) return undefined;
  let db: InstanceType<typeof DatabaseSync> | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare(`
      SELECT g.target_id AS room, p.id AS person FROM people p
      JOIN people_grants g ON g.workspace_id = p.workspace_id AND g.person_id = p.id AND g.kind = 'room'
      JOIN room_members m ON m.workspace_id = p.workspace_id AND m.room_id = g.target_id
      WHERE p.workspace_id = ? AND p.role = 'member' AND p.state = 'approved' AND p.can_send = 1
        AND NOT EXISTS (SELECT 1 FROM people_grants a WHERE a.workspace_id = p.workspace_id AND a.person_id = p.id AND a.kind = 'agent' AND a.target_id = m.agent_id)
    `).all(workspaceId) as Array<{ room: string; person: string }>;
    return { rooms: new Set(rows.map((r) => r.room)).size, members: new Set(rows.map((r) => r.person)).size };
  } catch {
    return undefined;
  } finally { db?.close(); }
}

/** The doctor line. */
export function memberReachLine(r: MemberReach): { name: string; level: "ok" | "warn"; detail: string; fix?: string } {
  if (r.rooms === 0) return { name: "Member reach", level: "ok", detail: "no member reaches an agent they weren't given" };
  return {
    name: "Member reach", level: "warn",
    detail: `in ${r.rooms} room${r.rooms === 1 ? "" : "s"}, ${r.members} member${r.members === 1 ? "" : "s"} can now ask agents they weren't given (every agent in a member's rooms answers them)`,
    fix: "Check who can send in those rooms on the People page; take a room away or turn off sending if they shouldn't reach its agents.",
  };
}
