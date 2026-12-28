// #1633 (D1632 §5 slice 6) [automapal-orcie-fe-3]: which shell areas a session's `perms` shows. With no `perms` (an older
// server) every gate is open, so today's view stays. Hiding is for comfort only: the server's own check is the rule.
import { PERMISSION_KEYS, type PermissionKey } from "./contract";

/** The known keys of a session's `perms`, in PERMISSION_KEYS order; undefined when the server sent none (an older server). */
export function parsePerms(v: unknown): PermissionKey[] | undefined {
  return Array.isArray(v) ? PERMISSION_KEYS.filter((k) => v.includes(k)) : undefined;
}

/** Whether `perms` allows `key`. With no `perms` (an older server) everything shows, as today. */
export function permitted(perms: readonly PermissionKey[] | undefined, key: PermissionKey): boolean {
  return perms === undefined || perms.includes(key);
}

export interface ShellGates {
  /** The org chart and the Agents page (agents.view). */ readonly agents: boolean;
  /** Hiring, the manager's add-to-room and a managed agent's stop/pause (agents.manage). */ readonly manageAgents: boolean;
  /** The People page (people.view). */ readonly people: boolean;
  /** The audit log (audit.view). */ readonly audit: boolean;
  /** Passwords, the vault (vault.use). */ readonly vault: boolean;
}

export function shellGates(perms: readonly PermissionKey[] | undefined): ShellGates {
  return {
    agents: permitted(perms, "agents.view"),
    manageAgents: permitted(perms, "agents.manage"),
    people: permitted(perms, "people.view"),
    audit: permitted(perms, "audit.view"),
    vault: permitted(perms, "vault.use"),
  };
}

/** The same list again, or undefined for none: lets a poll keep the old value when nothing changed (no re-render). */
export function samePerms(a: readonly PermissionKey[] | undefined, b: readonly PermissionKey[] | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((k, i) => k === b[i]));
}
