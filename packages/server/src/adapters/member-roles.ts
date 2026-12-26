// [Codex] Optional workspace policy. It never replaces a person's native role or grants a platform privilege.
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export const memberCapabilities = ["room", "hire", "external", "own", "share", "assigned"] as const;
export type MemberCapability = (typeof memberCapabilities)[number];
type Preset = { id: string; name: string; permissions: MemberCapability[] };
type Policy = { version: number; defaultId: string; roles: Preset[]; assignments: Record<string, string> };

const initial = (): Policy => ({
  version: 1, defaultId: "native",
  roles: [{ id: "employee", name: "Employee", permissions: [...memberCapabilities] }],
  assignments: {},
});

export function openMemberRoles(dir: string, workspace: string) {
  const db = new DatabaseSync(join(dir, "orcie.db"));
  db.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS member_role_settings (workspace_id TEXT PRIMARY KEY, policy TEXT NOT NULL)");
  db.prepare("INSERT OR IGNORE INTO member_role_settings VALUES (?,?)").run(workspace, JSON.stringify(initial()));
  db.exec("CREATE TABLE IF NOT EXISTS member_role_shares (workspace_id TEXT, agent TEXT, recipient TEXT, issuer TEXT, PRIMARY KEY(workspace_id,agent,recipient))");
  const sharedBy = (agent: string, recipient: string, issuer: string) =>
    !!db.prepare("SELECT 1 FROM member_role_shares WHERE workspace_id=? AND agent=? AND recipient=? AND issuer=?").get(workspace,agent,recipient,issuer);
  const share = (agent: string, recipient: string, issuer: string) =>
    db.prepare("INSERT OR REPLACE INTO member_role_shares VALUES (?,?,?,?)").run(workspace,agent,recipient,issuer);
  const forget = (agent: string, recipient: string) =>
    db.prepare("DELETE FROM member_role_shares WHERE workspace_id=? AND agent=? AND recipient=?").run(workspace,agent,recipient);
  const read = () => JSON.parse((db.prepare("SELECT policy FROM member_role_settings WHERE workspace_id=?").get(workspace) as {policy: string}).policy) as Policy;
  let policy = read();
  const idFor = (pid: string) => Object.hasOwn(policy.assignments, pid) ? policy.assignments[pid]! : policy.defaultId;
  const custom = (pid: string) => idFor(pid) !== "native";
  const role = (pid: string) => policy.roles.find(r => r.id === idFor(pid));
  const allows = (pid: string, key: MemberCapability) => role(pid)?.permissions.includes(key) === true;
  // Native is a fixed fallback, not a list of positive permissions. In particular its original manager rules stay intact.
  function change(body: Record<string, unknown>, members: string[]): "ok" | "invalid" | "stale" | "in_use" {
    policy = read();
    if (body["version"] !== policy.version) return "stale";
    const next = structuredClone(policy);
    const id = body["id"];
    if (typeof id !== "string") return "invalid";
    const found = next.roles.find(r => r.id === id);
    switch (body["op"]) {
      case "save": {
        const name = body["name"], bits = body["permissions"];
        if (id !== "" && !found || !found && next.roles.length >= 64 || typeof name !== "string" ||
          !name.trim() || name.length > 50 || /[\u0000-\u001f\u007f]/.test(name) ||
          ["native","orcie default","orcie 默认","owner","所有者"].includes(name.trim().toLowerCase()) ||
          next.roles.some(r => r.id !== id && r.name.toLowerCase() === name.trim().toLowerCase()) ||
          !Array.isArray(bits) || bits.length > memberCapabilities.length ||
          !bits.every(k => memberCapabilities.includes(k)) || new Set(bits).size !== bits.length) return "invalid";
        const record = { name: name.trim(), permissions: [...bits] };
        if (found) Object.assign(found, record);
        else next.roles.push({ id: randomUUID(), ...record });
        break;
      }
      case "assign": {
        const pid = body["personId"];
        if ((!found && id !== "native") || typeof pid !== "string" || !members.includes(pid)) return "invalid";
        next.assignments[pid] = id;
        break;
      }
      case "default":
        if (!found && id !== "native") return "invalid";
        // A change to the signup default must not rewrite the rights of existing members.
        for (const pid of members) next.assignments[pid] = idFor(pid);
        next.defaultId = id;
        break;
      case "delete":
        if (!found || id === "employee") return "invalid";
        if (next.defaultId === id || Object.values(next.assignments).includes(id)) return "in_use";
        next.roles = next.roles.filter(r => r.id !== id);
        break;
      default: return "invalid";
    }
    next.version++;
    const saved = db.prepare("UPDATE member_role_settings SET policy=? WHERE workspace_id=? AND json_extract(policy,'$.version')=?")
      .run(JSON.stringify(next), workspace, policy.version);
    if (saved.changes !== 1) { policy = read(); return "stale"; }
    policy = next;
    return "ok";
  }
  return { share, sharedBy, forget, idFor, custom, role, allows, change, snapshot: () => structuredClone(policy), close: () => db.close() };
}
