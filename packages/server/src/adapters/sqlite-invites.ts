// Invites (D78 part (c)): the owner names a Google email and its grants ahead of time. The invited person's first sign-in with a
// VERIFIED matching email becomes approved with exactly those grants (they still need two-step). An invite is single use, lasts
// 14 days, and binds to the Google `sub` that used it.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { InviteStatus } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export const INVITE_TTL_MS = 14 * 24 * 60 * 60_000;
export interface InviteGrants { role: "member" | "viewer"; canSend: boolean; rooms: readonly string[]; agents: readonly string[] }
export interface InviteRow { id: string; email: string; status: InviteStatus; createdAt: string; expiresAt: string; grants: InviteGrants }

export interface InviteStore {
  /** Undefined when an open invite for this email already exists. */
  create(email: string, grants: InviteGrants, now: Date): InviteRow | undefined;
  list(now: Date): InviteRow[];
  delete(id: string): boolean;
  /**
   * The first sign-in of a verified email: returns the grants once and marks the invite used, bound to `sub`. Undefined when the
   * email has no open invite (none, used, expired or deleted). The email match is case-insensitive.
   */
  consume(verifiedEmail: string, sub: string, now: Date): InviteGrants | undefined;
  close(): void;
}

export const normalizeEmail = (e: string) => e.trim().toLowerCase();

export function openSqliteInvites(dataDir: string, workspaceId: string): InviteStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS invites (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, email TEXT NOT NULL, grants TEXT NOT NULL,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT, used_by_sub TEXT, PRIMARY KEY (workspace_id, id));
  `);
  const q = (sql: string) => db.prepare(sql);
  type R = { id: string; email: string; grants: string; created_at: string; expires_at: string; used_at: string | null };
  const status = (r: R, now: Date): InviteStatus => (r.used_at ? "used" : Date.parse(r.expires_at) <= now.getTime() ? "expired" : "open");
  const view = (r: R, now: Date): InviteRow => ({ id: r.id, email: r.email, status: status(r, now), createdAt: r.created_at, expiresAt: r.expires_at, grants: JSON.parse(r.grants) as InviteGrants });
  return {
    create(email, grants, now) {
      const e = normalizeEmail(email);
      const open = q("SELECT 1 AS x FROM invites WHERE workspace_id=? AND email=? AND used_at IS NULL AND expires_at>?").get(workspaceId, e, now.toISOString());
      if (open) return undefined;
      const id = randomUUID();
      const createdAt = now.toISOString(), expiresAt = new Date(now.getTime() + INVITE_TTL_MS).toISOString();
      q("INSERT INTO invites (workspace_id, id, email, grants, created_at, expires_at) VALUES (?,?,?,?,?,?)").run(workspaceId, id, e, JSON.stringify(grants), createdAt, expiresAt);
      return { id, email: e, status: "open", createdAt, expiresAt, grants };
    },
    list: (now) => (q("SELECT id, email, grants, created_at, expires_at, used_at FROM invites WHERE workspace_id=? ORDER BY created_at DESC").all(workspaceId) as R[]).map((r) => view(r, now)),
    delete: (id) => Number(q("DELETE FROM invites WHERE workspace_id=? AND id=?").run(workspaceId, id).changes) > 0,
    consume(verifiedEmail, sub, now) {
      const e = normalizeEmail(verifiedEmail);
      const r = q("SELECT id, email, grants, created_at, expires_at, used_at FROM invites WHERE workspace_id=? AND email=? AND used_at IS NULL AND expires_at>? ORDER BY created_at LIMIT 1").get(workspaceId, e, now.toISOString()) as R | undefined;
      if (!r) return undefined;
      // Marked used in the same statement that matched it, so two sign-ins racing for one invite can't both take it.
      const taken = Number(q("UPDATE invites SET used_at=?, used_by_sub=? WHERE workspace_id=? AND id=? AND used_at IS NULL").run(now.toISOString(), sub, workspaceId, r.id).changes);
      return taken > 0 ? (JSON.parse(r.grants) as InviteGrants) : undefined;
    },
    close: () => db.close(),
  };
}
