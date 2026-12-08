// D98: the sqlite record behind pairing (invites and pinned key fingerprints). Rows hold fingerprints only, never a key, a nonce or
// a commit (lead's ruling in the D98 row, 82f5bf23): a handshake does not resume after a restart; `endUnfinished` ends it.
// It writes no audit rows: `pairing_approved` is the Accept route's (with the device), `peer.invite_accepted` the state machine's.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { InviteReceiverState, InviteRow, InviteSenderState, PairingRecord } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

type Row = { id: string; direction: string; peer_name: string; state: string; code: string | null; expires_at: string | null; created_at: string; updated_at: string };

const OUT_STATES: readonly InviteSenderState[] = ["waiting", "code", "paired", "not_accepted", "failed", "cancelled"];
const IN_STATES: readonly InviteReceiverState[] = ["code", "confirming", "paired", "failed", "declined"];
const OUT_DONE: readonly string[] = ["paired", "not_accepted", "failed", "cancelled"];
const IN_DONE: readonly string[] = ["paired", "failed", "declined"];
const allowed = (direction: string, state: string) => (direction === "out" ? (OUT_STATES as readonly string[]) : direction === "in" ? (IN_STATES as readonly string[]) : []).includes(state);

export type SqlitePairing = Omit<PairingRecord, "pin"> & {
  /** Pins `peerName` to `fingerprint` unless it is already pinned. True when the pin is (now) that fingerprint; false on a conflict. */
  pin(peerName: string, fingerprint: string, at: Date): boolean;
  /**
   * At start: ends every unfinished invite (no handshake resumes). Incoming ones become `failed` with nothing sent (a decline
   * would count toward the other side's block); outgoing ones `not_accepted` once past `expiresAt`, else `failed`. Returns the
   * outgoing ids it ended, for the adapter to withdraw at the cloud.
   */
  endUnfinished(at: Date): string[];
  close(): void;
};

export function openSqlitePairing(dataDir: string, workspaceId: string): SqlitePairing {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS pairing_invites (workspace_id TEXT NOT NULL, id TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('out','in')),
      peer_name TEXT NOT NULL, state TEXT NOT NULL, code TEXT, expires_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, id));
    CREATE TABLE IF NOT EXISTS pairing_pins (workspace_id TEXT NOT NULL, peer_name TEXT NOT NULL, fingerprint TEXT NOT NULL, pinned_at TEXT NOT NULL, PRIMARY KEY (workspace_id, peer_name));
  `);
  const q = (sql: string) => db.prepare(sql);
  const view = (r: Row): InviteRow => ({
    id: r.id, direction: r.direction as InviteRow["direction"], peerName: r.peer_name, state: r.state as InviteRow["state"],
    ...(r.code ? { code: r.code } : {}), ...(r.expires_at ? { expiresAt: r.expires_at } : {}), createdAt: r.created_at, updatedAt: r.updated_at,
  });
  const pinnedFp = (peer: string) => (q("SELECT fingerprint FROM pairing_pins WHERE workspace_id=? AND peer_name=?").get(workspaceId, peer) as { fingerprint: string } | undefined)?.fingerprint;
  const insertPin = (peer: string, fp: string, at: Date) =>
    q("INSERT OR IGNORE INTO pairing_pins (workspace_id, peer_name, fingerprint, pinned_at) VALUES (?,?,?,?)").run(workspaceId, peer, fp, at.toISOString());
  const tx = <T>(f: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try { const r = f(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  return {
    put(row) {
      if (!allowed(row.direction, row.state)) throw new Error(`pairing: no state ${row.state} for direction ${row.direction}`);
      q(`INSERT OR REPLACE INTO pairing_invites (workspace_id, id, direction, peer_name, state, code, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(workspaceId, row.id, row.direction, row.peerName, row.state, row.code ?? null, row.expiresAt ?? null, row.createdAt, row.updatedAt);
    },
    get(id) {
      const r = q("SELECT * FROM pairing_invites WHERE workspace_id=? AND id=?").get(workspaceId, id) as Row | undefined;
      return r ? view(r) : undefined;
    },
    list() {
      return (q("SELECT * FROM pairing_invites WHERE workspace_id=? ORDER BY created_at, id").all(workspaceId) as Row[]).map(view);
    },
    setState(id, from, to, at, patch) {
      const dir = (q("SELECT direction FROM pairing_invites WHERE workspace_id=? AND id=?").get(workspaceId, id) as { direction: string } | undefined)?.direction;
      if (dir === undefined) return false;
      if (!allowed(dir, to)) throw new Error(`pairing: no state ${to} for direction ${dir}`);
      const sets = ["state=?", "updated_at=?"]; const args: Array<string | null> = [to, at.toISOString()];
      if (patch && "code" in patch) { sets.push("code=?"); args.push(patch.code ?? null); }
      if (patch && "expiresAt" in patch) { sets.push("expires_at=?"); args.push(patch.expiresAt ?? null); }
      const r = q(`UPDATE pairing_invites SET ${sets.join(", ")} WHERE workspace_id=? AND id=? AND state=?`).run(...args, workspaceId, id, from);
      return Number(r.changes) === 1;
    },
    pinned: pinnedFp,
    // First pin wins: a later, different fingerprint never replaces it. Insert and compare in one transaction, so two frames at
    // once cannot both pass a separate check.
    pin(peerName, fingerprint, at) {
      return tx(() => { insertPin(peerName, fingerprint, at); return pinnedFp(peerName) === fingerprint; });
    },
    // The receiver reaches `paired` from `confirming` (on ack), the sender from `code` (on ready); either way the move and the pin
    // are one transaction. No audit row here (lead's ruling 1).
    approved(id, peerFingerprint, at) {
      return tx(() => {
        const row = q("SELECT peer_name FROM pairing_invites WHERE workspace_id=? AND id=? AND ((direction='in' AND state='confirming') OR (direction='out' AND state='code'))").get(workspaceId, id) as { peer_name: string } | undefined;
        if (!row) return false;
        const existing = pinnedFp(row.peer_name);
        if (existing !== undefined && existing !== peerFingerprint) return false; // pinned to another key: refuse, leave `confirming`
        q("UPDATE pairing_invites SET state='paired', updated_at=? WHERE workspace_id=? AND id=?").run(at.toISOString(), workspaceId, id);
        insertPin(row.peer_name, peerFingerprint, at);
        return true;
      });
    },
    endUnfinished(at) {
      return tx(() => {
        const now = at.toISOString(); const ended: string[] = [];
        for (const r of q("SELECT id, direction, state, expires_at FROM pairing_invites WHERE workspace_id=?").all(workspaceId) as Array<{ id: string; direction: string; state: string; expires_at: string | null }>) {
          if ((r.direction === "out" ? OUT_DONE : IN_DONE).includes(r.state)) continue;
          const to = r.direction === "out" && r.expires_at !== null && Date.parse(r.expires_at) <= at.getTime() ? "not_accepted" : "failed";
          q("UPDATE pairing_invites SET state=?, code=NULL, updated_at=? WHERE workspace_id=? AND id=?").run(to, now, workspaceId, r.id);
          if (r.direction === "out") ended.push(r.id);
        }
        return ended;
      });
    },
    close: () => db.close(),
  };
}
