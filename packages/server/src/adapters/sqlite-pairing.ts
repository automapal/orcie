// D98: the sqlite record behind pairing (invites and pinned key fingerprints). Rows hold fingerprints only, never a key.
// It writes no audit row: the Accept route records `pairing_approved`. The start-up sweep of unfinished rows is the PairingStore's.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { InviteRow, PairingRecord } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

type Row = { id: string; direction: string; peer_name: string; state: string; code: string | null; expires_at: string | null; created_at: string; updated_at: string };

export function openSqlitePairing(dataDir: string, workspaceId: string): PairingRecord & { close(): void } {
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
  // Never replaces a pin: true when stored or when the same fingerprint is already there, false for a different one.
  const pinOnce = (peer: string, fp: string, at: Date): boolean => {
    const existing = pinnedFp(peer);
    if (existing !== undefined) return existing === fp;
    insertPin(peer, fp, at);
    return true;
  };
  const tx = <T>(f: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try { const r = f(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  return {
    put(row) {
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
      const sets = ["state=?", "updated_at=?"]; const args: Array<string | null> = [to, at.toISOString()];
      if (patch && "code" in patch) { sets.push("code=?"); args.push(patch.code ?? null); }
      if (patch && "expiresAt" in patch) { sets.push("expires_at=?"); args.push(patch.expiresAt ?? null); }
      const r = q(`UPDATE pairing_invites SET ${sets.join(", ")} WHERE workspace_id=? AND id=? AND state=?`).run(...args, workspaceId, id, from);
      return Number(r.changes) === 1;
    },
    pinned: pinnedFp,
    pin: (peerName, fingerprint, at) => tx(() => pinOnce(peerName, fingerprint, at)),
    approved(id, peerFingerprint, at) {
      return tx(() => {
        const row = q("SELECT peer_name FROM pairing_invites WHERE workspace_id=? AND id=? AND state='confirming'").get(workspaceId, id) as { peer_name: string } | undefined;
        if (!row) return false;
        const existing = pinnedFp(row.peer_name);
        if (existing !== undefined && existing !== peerFingerprint) return false; // pinned to another key: refuse, leave `confirming`
        q("UPDATE pairing_invites SET state='paired', updated_at=? WHERE workspace_id=? AND id=?").run(at.toISOString(), workspaceId, id);
        insertPin(row.peer_name, peerFingerprint, at);
        return true;
      });
    },
    close: () => db.close(),
  };
}
