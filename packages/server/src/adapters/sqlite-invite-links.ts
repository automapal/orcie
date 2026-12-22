// D113: invite links. The owner makes a link for anyone who holds it; only a hash of its token is stored. A link has a number of uses
// (1 to 25), an expiry (1 to 30 days) and the D78 grants. A use is taken by one guarded statement, so two people racing for the last
// use admit one.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { InviteGrants } from "./sqlite-invites.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export const LINK_USES_MAX = 25;
export const LINK_DAYS_MAX = 30;
export const LINK_DAYS_DEFAULT = 7;
/** How long an ended link stays in the list. */
export const LINK_KEEP_MS = 30 * 86_400_000;
export interface LinkRow { id: string; uses: number; used: number; createdAt: string; expiresAt: string; letInWithoutAsking: boolean; state: "active" | "used_up" | "expired" | "revoked"; grants: InviteGrants }
export interface LinkTaken { id: string; uses: number; letInWithoutAsking: boolean; grants: InviteGrants }

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
/** What a token looks like (43 base64url characters); anything else is unknown without touching the database. */
export const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export interface InviteLinkStore {
  /** The token comes back once, here, and is stored only as a hash. */
  create(o: { uses: number; days: number; letInWithoutAsking: boolean; grants: InviteGrants }, now: Date): { row: LinkRow; token: string };
  list(now: Date): LinkRow[];
  /** Whether the token names a link that can still be used (open, with uses left). Takes nothing. */
  usable(tokenHash: string, now: Date): boolean;
  /** Takes one use, atomically; undefined for an unknown, used-up, expired or revoked link. */
  take(tokenHash: string, now: Date): LinkTaken | undefined;
  /** Gives a taken use back (the person could not be created after all). */
  giveBack(id: string): void;
  revoke(id: string, now: Date): boolean;
  close(): void;
}

export function openSqliteInviteLinks(dataDir: string, workspaceId: string): InviteLinkStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS invite_links (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, token_hash TEXT NOT NULL, uses INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0,
      let_in INTEGER NOT NULL, grants TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, last_used_at TEXT,
      PRIMARY KEY (workspace_id, id));
    CREATE UNIQUE INDEX IF NOT EXISTS invite_links_hash ON invite_links (token_hash);
  `);
  const q = (sql: string) => db.prepare(sql);
  type R = { id: string; uses: number; used: number; let_in: number; grants: string; created_at: string; expires_at: string; revoked_at: string | null; last_used_at: string | null };
  // A used-up link stays used up after its expiry date passes.
  const state = (r: R, now: Date): LinkRow["state"] => (r.revoked_at ? "revoked" : r.used >= r.uses ? "used_up" : Date.parse(r.expires_at) <= now.getTime() ? "expired" : "active");
  const view = (r: R, now: Date): LinkRow => ({ id: r.id, uses: r.uses, used: r.used, createdAt: r.created_at, expiresAt: r.expires_at, letInWithoutAsking: r.let_in === 1, state: state(r, now), grants: JSON.parse(r.grants) as InviteGrants });
  setupDone();
  return {
    create(o, now) {
      const id = randomUUID(), token = randomBytes(32).toString("base64url");
      const createdAt = now.toISOString(), expiresAt = new Date(now.getTime() + o.days * 86_400_000).toISOString();
      q("INSERT INTO invite_links (workspace_id, id, token_hash, uses, let_in, grants, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)")
        .run(workspaceId, id, hashToken(token), o.uses, o.letInWithoutAsking ? 1 : 0, JSON.stringify(o.grants), createdAt, expiresAt);
      return { row: { id, uses: o.uses, used: 0, createdAt, expiresAt, letInWithoutAsking: o.letInWithoutAsking, state: "active", grants: o.grants }, token };
    },
    list(now) {
      const rows = q("SELECT id, uses, used, let_in, grants, created_at, expires_at, revoked_at, last_used_at FROM invite_links WHERE workspace_id=? ORDER BY created_at DESC").all(workspaceId) as R[];
      // Ended links stay listed for 30 days after they ended (expired: at its expiry; revoked: when revoked; used up: at its last use), then drop off.
      const endedAt = (r: R, st: LinkRow["state"]) => Date.parse(st === "revoked" ? r.revoked_at! : st === "expired" ? r.expires_at : (r.last_used_at ?? r.created_at));
      return rows.flatMap((r) => { const v = view(r, now); return v.state === "active" || endedAt(r, v.state) > now.getTime() - LINK_KEEP_MS ? [v] : []; });
    },
    usable: (h, now) => !!q("SELECT 1 AS x FROM invite_links WHERE workspace_id=? AND token_hash=? AND revoked_at IS NULL AND used<uses AND expires_at>?").get(workspaceId, h, now.toISOString()),
    take(h, now) {
      const r = q("UPDATE invite_links SET used=used+1, last_used_at=? WHERE workspace_id=? AND token_hash=? AND revoked_at IS NULL AND used<uses AND expires_at>? RETURNING id, uses, let_in, grants")
        .get(now.toISOString(), workspaceId, h, now.toISOString()) as { id: string; uses: number; let_in: number; grants: string } | undefined;
      return r ? { id: r.id, uses: r.uses, letInWithoutAsking: r.let_in === 1, grants: JSON.parse(r.grants) as InviteGrants } : undefined;
    },
    giveBack(id) { q("UPDATE invite_links SET used=MAX(used-1,0) WHERE workspace_id=? AND id=?").run(workspaceId, id); },
    revoke: (id, now) => Number(q("UPDATE invite_links SET revoked_at=? WHERE workspace_id=? AND id=? AND revoked_at IS NULL").run(now.toISOString(), workspaceId, id).changes) > 0,
    close: () => db.close(),
  };
}
