// Pairing codes and paired instances (C2, D44). A code's secret is kept only until the code is used, cancelled or expires.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { PeerState } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface CodeRow { id: string; label: string; secret: Buffer; expiresAt: string }
export interface PeerRow {
  id: string; instanceId: string; name: string; key: Buffer; address: string; state: PeerState;
  confirmedByMe: boolean; confirmedByPeer: boolean; createdAt: string; lastSeenAt?: string;
}

export interface PeerStore {
  addCode(c: CodeRow): void;
  /** Pending codes not past `now`. */
  codes(now: Date): CodeRow[];
  /** Takes a pending code for use: removed whatever happens next, so it works once and a wrong proof uses it up. */
  takeCode(id: string, now: Date): CodeRow | undefined;
  cancelCode(id: string, now: Date): boolean;
  peers(): PeerRow[];
  peer(id: string): PeerRow | undefined;
  /** The paired (not cut) instance with this key. */
  byKey(key: Uint8Array): PeerRow | undefined;
  byInstance(instanceId: string): PeerRow | undefined;
  addPeer(p: PeerRow): void;
  update(id: string, change: Partial<Pick<PeerRow, "state" | "confirmedByMe" | "confirmedByPeer" | "name" | "lastSeenAt">>): void;
}

export function openSqlitePeers(dataDir: string, workspaceId: string): PeerStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS peer_codes (workspace_id TEXT NOT NULL, id TEXT NOT NULL, label TEXT NOT NULL, secret BLOB NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY (workspace_id, id));
    CREATE TABLE IF NOT EXISTS peers (workspace_id TEXT NOT NULL, id TEXT NOT NULL, instance_id TEXT NOT NULL, name TEXT NOT NULL, pub_key BLOB NOT NULL,
      address TEXT NOT NULL, state TEXT NOT NULL, confirmed_me INTEGER NOT NULL DEFAULT 0, confirmed_peer INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, last_seen TEXT, PRIMARY KEY (workspace_id, id));
  `);
  const q = (sql: string) => db.prepare(sql);
  type R = { id: string; instance_id: string; name: string; pub_key: Uint8Array; address: string; state: string; confirmed_me: number; confirmed_peer: number; created_at: string; last_seen: string | null };
  const view = (r: R): PeerRow => ({ id: r.id, instanceId: r.instance_id, name: r.name, key: Buffer.from(r.pub_key), address: r.address, state: r.state as PeerState,
    confirmedByMe: r.confirmed_me === 1, confirmedByPeer: r.confirmed_peer === 1, createdAt: r.created_at, ...(r.last_seen ? { lastSeenAt: r.last_seen } : {}) });
  const purge = (now: Date) => q("DELETE FROM peer_codes WHERE workspace_id=? AND expires_at<=?").run(workspaceId, now.toISOString());
  return {
    addCode(c) { q("INSERT INTO peer_codes (workspace_id, id, label, secret, expires_at) VALUES (?,?,?,?,?)").run(workspaceId, c.id, c.label, c.secret, c.expiresAt); },
    codes(now) {
      purge(now);
      return (q("SELECT id, label, secret, expires_at FROM peer_codes WHERE workspace_id=? ORDER BY expires_at").all(workspaceId) as Array<{ id: string; label: string; secret: Uint8Array; expires_at: string }>)
        .map((r) => ({ id: r.id, label: r.label, secret: Buffer.from(r.secret), expiresAt: r.expires_at }));
    },
    takeCode(id, now) {
      purge(now);
      const r = q("SELECT id, label, secret, expires_at FROM peer_codes WHERE workspace_id=? AND id=?").get(workspaceId, id) as { id: string; label: string; secret: Uint8Array; expires_at: string } | undefined;
      if (!r) return undefined;
      q("DELETE FROM peer_codes WHERE workspace_id=? AND id=?").run(workspaceId, id);
      return { id: r.id, label: r.label, secret: Buffer.from(r.secret), expiresAt: r.expires_at };
    },
    cancelCode(id, now) { purge(now); return Number(q("DELETE FROM peer_codes WHERE workspace_id=? AND id=?").run(workspaceId, id).changes) > 0; },
    peers: () => (q("SELECT * FROM peers WHERE workspace_id=? ORDER BY created_at").all(workspaceId) as R[]).map(view),
    peer: (id) => { const r = q("SELECT * FROM peers WHERE workspace_id=? AND id=?").get(workspaceId, id) as R | undefined; return r ? view(r) : undefined; },
    byKey(key) { const r = q("SELECT * FROM peers WHERE workspace_id=? AND pub_key=? AND state!='cut'").get(workspaceId, Buffer.from(key)) as R | undefined; return r ? view(r) : undefined; },
    byInstance(i) { const r = q("SELECT * FROM peers WHERE workspace_id=? AND instance_id=? AND state!='cut'").get(workspaceId, i) as R | undefined; return r ? view(r) : undefined; },
    addPeer(p) {
      q("INSERT INTO peers (workspace_id, id, instance_id, name, pub_key, address, state, confirmed_me, confirmed_peer, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(workspaceId, p.id, p.instanceId, p.name, p.key, p.address, p.state, p.confirmedByMe ? 1 : 0, p.confirmedByPeer ? 1 : 0, p.createdAt);
    },
    update(id, c) {
      const cur = this.peer(id); if (!cur) return;
      const n = { ...cur, ...c };
      q("UPDATE peers SET state=?, confirmed_me=?, confirmed_peer=?, name=?, last_seen=? WHERE workspace_id=? AND id=?")
        .run(n.state, n.confirmedByMe ? 1 : 0, n.confirmedByPeer ? 1 : 0, n.name, n.lastSeenAt ?? null, workspaceId, id);
    },
    close: () => db.close(),
  };
}
